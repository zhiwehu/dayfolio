// Explicit local-only outbox. No timer, background worker, remote queue or
// automatic retry. Only the event endpoint is eligible. All journal data and
// queue keys live inside authenticated ciphertext, never SQLite plaintext.
import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import { constants } from "node:fs";
import { directLoopbackTransport, readBounded } from "./local-transport.mjs";
import { lstat, realpath, open } from "node:fs/promises";
import { resolve, join, dirname } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { z } from "zod";
import { agentRequest, RequestUnconfirmed } from "./agent-request.mjs";
const MAX_ITEMS = 20,
  MAX_BODY = 16384,
  MAX_QUEUE = 256 * 1024,
  RETENTION = 7 * 86400000;
const VERSION = 1,
  tokenPattern = /^[A-Za-z0-9_-]{43}$/,
  idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const safeKey = /^[A-Za-z0-9._:-]{1,200}$/;
const text = z.string().trim().min(1).max(200),
  num = z.number().positive().max(1e7),
  duration = z.number().int().positive().max(86400);
const payloads = {
  sleep: z.strictObject({
    duration_s: duration,
    stages: z
      .array(
        z.strictObject({
          stage: z.enum(["deep", "light", "rem", "awake"]),
          duration_s: duration,
        }),
      )
      .max(300)
      .optional(),
  }),
  weight: z.strictObject({ kg: num, morning: z.boolean().optional() }),
  water: z.strictObject({ volume_ml: num }),
  exercise: z.strictObject({
    action: text,
    training_type: z.enum(["aerobic", "strength", "other"]).optional(),
    session_id: text.optional(),
    duration_s: duration.optional(),
    distance_m: num.optional(),
    sets: num.int().optional(),
    reps: num.int().optional(),
  }),
  meal: z.strictObject({ meal: z.enum(["早餐", "午餐", "晚餐", "加餐"]) }),
  reading: z.strictObject({ duration_s: duration }),
  meditation: z.strictObject({ duration_s: duration }),
  mood: z.strictObject({}),
  life: z.strictObject({}),
  note: z.strictObject({}),
};
// The queue is deliberately a strict subset of the server event contract:
// a single event, no attachment or review fields, size and key limits.
const event = z
  .strictObject({
    schema_version: z.literal("1.0").optional(),
    timezone: z.literal("Asia/Shanghai").optional(),
    journal_date: z.iso.date(),
    kind: z.enum(Object.keys(payloads)),
    occurred_at: z.iso.datetime({ offset: true }).nullable().optional(),
    received_at: z.iso.datetime({ offset: true }).optional(),
    source_system: text,
    source_type: text,
    source_ref: text.optional(),
    external_event_id: text,
    raw_text: z.string().trim().min(1).max(8000),
    precision: z.enum(["reported", "measured", "estimated"]),
    payload: z.record(z.string(), z.any()),
  })
  .superRefine((e, c) => {
    if (
      !payloads[e.kind].safeParse(e.payload).success ||
      (e.occurred_at &&
        new Date(Date.parse(e.occurred_at) + 28800000)
          .toISOString()
          .slice(0, 10) !== e.journal_date)
    )
      c.addIssue({ code: "custom", message: "invalid event" });
  });
export function validEvent(data) {
  return event.safeParse(data).success;
}
export async function readQueuedEvent(input, key) {
  if (!safeKey.test(key || "")) throw Error("invalid queue key");
  const raw = new TextDecoder("utf-8", { fatal: true }).decode(
    await readBounded(input, MAX_BODY),
  );
  const data = JSON.parse(raw);
  if (!validEvent(data)) throw Error("invalid queued event");
  const body = JSON.stringify(data);
  if (Buffer.byteLength(body) > MAX_BODY) throw Error("queue body too large");
  return { key, body, created: Date.now() };
}
const platformPath = (p) =>
  process.platform === "win32" ? resolve(p).toLowerCase() : resolve(p);
async function inspect(p, directory, optional = false) {
  let info;
  try {
    info = await lstat(p);
  } catch (e) {
    if (optional && e.code === "ENOENT") return null;
    throw e;
  }
  if (
    info.isSymbolicLink() ||
    !(directory ? info.isDirectory() : info.isFile())
  )
    throw Error("untrusted local queue path");
  let canonical;
  try {
    canonical = await realpath(p);
  } catch (e) {
    // SQLite may unlink its optional rollback journal between lstat and
    // realpath when another process finishes. Never tolerate links or
    // non-ENOENT errors.
    if (optional && e.code === "ENOENT") return null;
    throw e;
  }
  if (platformPath(canonical) !== platformPath(p))
    throw Error("untrusted local queue path");
  if (
    process.platform !== "win32" &&
    ((info.mode & 0o077) !== 0 || info.uid !== process.getuid())
  )
    throw Error("local queue path is not private");
  return info;
}
export async function privateQueuePaths(root, dir, file) {
  // Queue operations require the already approved existing local profile.
  // No mkdir/chmod through a link, and no broad filesystem search.
  await inspect(root, true);
  await inspect(dir, true);
  await inspect(file, false, true);
  return file.replace(/\.json$/, ".outbox.sqlite");
}
async function openDatabase(file, create) {
  const prior = await inspect(file, false, true);
  if (!prior && !create) return null;
  for (const suffix of ["-journal", "-wal", "-shm"])
    await inspect(file + suffix, false, true);
  if (!prior) {
    try {
      const f = await open(
        file,
        constants.O_CREAT |
          constants.O_EXCL |
          constants.O_RDWR |
          constants.O_NOFOLLOW,
        0o600,
      );
      await f.close();
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    }
  }
  await inspect(file, false);
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(file);
  try {
    db.exec(
      "PRAGMA busy_timeout=0; PRAGMA trusted_schema=OFF; PRAGMA secure_delete=ON; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS outbox (id INTEGER PRIMARY KEY CHECK(id=1), sealed BLOB NOT NULL)",
    );
    return db;
  } catch (e) {
    db.close();
    throw e;
  }
}
function grantIdentity(base, name, state) {
  if (
    !state?.active ||
    state.name !== name ||
    !tokenPattern.test(state.token || "") ||
    !idPattern.test(state.grant_id || "")
  )
    throw Error("verified connection required");
  return JSON.stringify([VERSION, base, name, state.grant_id]);
}
function binding(base, name, state) {
  const identity = grantIdentity(base, name, state);
  if (
    !Number.isFinite(state.grant_expires) ||
    !Array.isArray(state.grant_scopes) ||
    !state.grant_scopes.includes("journal:write")
  )
    throw Error("verified writable connection required");
  return identity;
}
// Terminal grant markers are independent of the encrypted payload database.
// The filename is a keyed digest, not the grant, token, site, name or event.
// A marker for a different grant is never looked up or scanned.
function markerPath(file, base, name, state) {
  const identity = grantIdentity(base, name, state);
  const key = Buffer.from(state.token, "base64url");
  try {
    const marker = createHmac("sha256", key)
      .update("Dayfolio local outbox terminal v1:" + identity)
      .digest("hex");
    return join(dirname(file), "stop-" + marker + ".marker");
  } finally {
    key.fill(0);
  }
}
async function markerExists(file, base, name, state) {
  let marker;
  try {
    marker = markerPath(file, base, name, state);
  } catch {
    return false;
  }
  // Exact path existence is a stop even if corrupt/symlink/unreadable. No
  // external contents are read and no marker is ever removed automatically.
  try {
    await lstat(marker);
    return true;
  } catch (e) {
    return e.code !== "ENOENT";
  }
}
async function markTerminal(file, base, name, state) {
  const marker = markerPath(file, base, name, state);
  try {
    const fd = await open(
      marker,
      constants.O_CREAT |
        constants.O_EXCL |
        constants.O_WRONLY |
        constants.O_NOFOLLOW,
      0o600,
    );
    try {
      await fd.writeFile("DF-STOP-1");
      await fd.sync();
    } finally {
      await fd.close();
    }
    if (process.platform !== "win32") {
      const directory = await open(dirname(marker), "r");
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
    }
    return true;
  } catch {
    // An existing marker, including a malformed one, conservatively stops.
    // A failed fresh write cannot be reported as durable unless path exists.
    return markerExists(file, base, name, state);
  }
}
function keyFor(state, aad) {
  return Buffer.from(
    hkdfSync(
      "sha256",
      Buffer.from(state.token, "base64url"),
      Buffer.from("Dayfolio outbox v1"),
      Buffer.from(aad),
      32,
    ),
  );
}
function seal(queue, key, aad) {
  const plain = Buffer.from(JSON.stringify(queue));
  if (plain.length > MAX_QUEUE) throw Error("queue full");
  const iv = randomBytes(12),
    cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(aad));
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
  plain.fill(0);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
}
function unseal(bytes, key, aad) {
  if (!bytes || bytes.length < 29 || bytes.length > MAX_QUEUE + 28)
    throw Error("invalid encrypted queue");
  const b = Buffer.from(bytes),
    decipher = createDecipheriv("aes-256-gcm", key, b.subarray(0, 12));
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(b.subarray(12, 28));
  const plain = Buffer.concat([
    decipher.update(b.subarray(28)),
    decipher.final(),
  ]);
  try {
    const q = JSON.parse(plain.toString("utf8"));
    if (
      q.version !== VERSION ||
      typeof q.blocked !== "boolean" ||
      (q.stop_sync !== undefined && typeof q.stop_sync !== "boolean") ||
      (q.blocked_code !== undefined &&
        ![
          "grant_stopped_or_expired",
          "connection_rejected",
          "grant_mismatch",
          "grant_rejected",
          "event_rejected",
        ].includes(q.blocked_code)) ||
      !Array.isArray(q.items) ||
      q.items.length > MAX_ITEMS ||
      q.items.some(
        (item) =>
          !item ||
          !safeKey.test(item.key) ||
          typeof item.body !== "string" ||
          Buffer.byteLength(item.body) > MAX_BODY ||
          !Number.isFinite(item.created) ||
          !validEvent(JSON.parse(item.body)),
      )
    )
      throw Error("invalid queue");
    return q;
  } finally {
    plain.fill(0);
  }
}
const blank = () => ({ version: VERSION, blocked: false, items: [] });
// SQLite can report BUSY/LOCKED while initializing the schema or journal
// mode, not only at BEGIN IMMEDIATE. Retry only these lock errors, within
// one bounded budget. Never rerun fn (it may have sent a network request).
async function retryBusy(fn, until) {
  for (;;) {
    try {
      return await fn();
    } catch (e) {
      if (![5, 6].includes(e.errcode & 255)) throw e;
      if (Date.now() >= until) throw Error("queue busy");
      await wait(50);
    }
  }
}
async function transaction(file, create, fn) {
  const until = Date.now() + 3000;
  const db = await retryBusy(() => openDatabase(file, create), until);
  if (!db) return fn(null);
  let active = false;
  try {
    await retryBusy(() => db.exec("BEGIN IMMEDIATE"), until);
    active = true;
    const value = await fn(db);
    // COMMIT returning SQLITE_BUSY leaves the same transaction active.
    // A retry of COMMIT is not a replay of the event.
    await retryBusy(() => db.exec("COMMIT"), Date.now() + 3000);
    active = false;
    return value;
  } finally {
    try {
      if (active) db.exec("ROLLBACK");
    } finally {
      db.close();
    }
  }
}
function getQueue(db, key, aad) {
  const row = db?.prepare("SELECT sealed FROM outbox WHERE id=1").get();
  if (!row) return blank();
  return unseal(row.sealed, key, aad);
}
function putQueue(db, q, key, aad) {
  if (!db) throw Error("queue unavailable");
  if (!q.items.length && !q.blocked) {
    db.prepare("DELETE FROM outbox WHERE id=1").run();
    return;
  }
  db.prepare(
    "INSERT INTO outbox(id,sealed) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET sealed=excluded.sealed",
  ).run(seal(q, key, aad));
}
function expire(q, now = Date.now()) {
  const old = q.items.length;
  q.items = q.items.filter(
    (x) => x.created <= now && x.created > now - RETENTION,
  );
  return old - q.items.length;
}
function connectionMatches(c, state) {
  return (
    c?.grant_id === state.grant_id &&
    Array.isArray(c.scopes) &&
    c.scopes.includes("journal:write") &&
    Number.isFinite(c.expires) &&
    c.expires > Date.now()
  );
}
export function sameQueueGrant(a, b) {
  return (
    !!a &&
    !!b &&
    a.token === b.token &&
    a.name === b.name &&
    a.grant_id === b.grant_id &&
    !b.stopped &&
    b.active &&
    b.grant_expires > Date.now() &&
    b.grant_scopes?.includes("journal:write")
  );
}
const counts = (q, extra = {}) => ({
  pending: q.items.length,
  blocked: q.blocked,
  ...(q.stop_sync ? { stop_sync: true } : {}),
  ...(q.blocked_code ? { code: q.blocked_code } : {}),
  ...extra,
});
export async function queueCommand({
  command,
  file,
  base,
  name,
  readState,
  item,
}) {
  let state = await readState(),
    aad,
    key;
  const terminalMarker = await markerExists(file, base, name, state);

  if (command === "discard") {
    // Explicitly remove pending payloads, never erase a matching terminal
    // grant tombstone. After credential removal/new authorization, an
    // inaccessible old queue can be discarded without decrypting it.
    return transaction(file, false, (db) => {
      if (!db)
        return {
          status: "discarded",
          pending: 0,
          ...(terminalMarker ? { stop_sync: true } : {}),
        };
      let q;
      try {
        aad = binding(base, name, state);
        key = keyFor(state, aad);
        q = getQueue(db, key, aad);
      } catch {}
      try {
        if (q?.stop_sync) {
          q.items = [];
          putQueue(db, q, key, aad);
          return { status: "discarded", pending: 0, stop_sync: true };
        }
      } finally {
        key?.fill(0);
      }
      db.prepare("DELETE FROM outbox WHERE id=1").run();
      return {
        status: "discarded",
        pending: 0,
        ...(terminalMarker ? { stop_sync: true } : {}),
      };
    });
  }
  if (terminalMarker && command !== "pending")
    return { status: "blocked", code: "queue_grant_stopped", stop_sync: true };
  if (!state) {
    return transaction(file, false, (db) =>
      db?.prepare("SELECT 1 FROM outbox WHERE id=1").get()
        ? { status: "locked", code: "credential_unavailable" }
        : { status: "empty", pending: 0 },
    );
  }
  try {
    aad = binding(base, name, state);
    key = keyFor(state, aad);
  } catch {
    return { status: "blocked", code: "verified_write_grant_required" };
  }
  try {
    return await transaction(file, command === "queue", async (db) => {
      let q;
      try {
        q = getQueue(db, key, aad);
      } catch {
        return terminalMarker
          ? { status: "blocked", code: "queue_grant_stopped", stop_sync: true }
          : {
              status: "locked",
              code: "different_or_invalid_encrypted_queue",
            };
      }
      let expired = expire(q);
      if (expired && db) putQueue(db, q, key, aad);
      if (
        terminalMarker ||
        (await markerExists(file, base, name, state)) ||
        state.stopped ||
        state.grant_expires <= Date.now()
      ) {
        q.blocked = true;
        q.stop_sync = true;
        q.blocked_code = q.blocked_code || "grant_stopped_or_expired";
        if (db) putQueue(db, q, key, aad);
        return counts(q, {
          status: "blocked",
          code: "grant_stopped_or_expired",
          expired_discarded: expired,
        });
      }
      if (command === "pending")
        return counts(q, {
          status: q.blocked ? "blocked" : "pending",
          expired_discarded: expired,
        });
      if (q.blocked)
        return counts(q, {
          status: "blocked",
          code: q.blocked_code || "queue_stopped",
          expired_discarded: expired,
        });
      if (command === "queue") {
        if (
          !item ||
          !safeKey.test(item.key || "") ||
          typeof item.body !== "string" ||
          Buffer.byteLength(item.body) > MAX_BODY ||
          !Number.isFinite(item.created) ||
          !validEvent(JSON.parse(item.body))
        )
          throw Error("invalid queue event");
        item = { key: item.key, body: item.body, created: item.created };
        if (
          (await markerExists(file, base, name, state)) ||
          !sameQueueGrant(state, await readState())
        )
          return counts(q, {
            status: "blocked",
            code: "credential_changed",
            expired_discarded: expired,
          });
        const old = q.items.find((x) => x.key === item.key);
        if (old)
          return counts(q, {
            status: old.body === item.body ? "already_queued" : "key_conflict",
            expired_discarded: expired,
          });
        if (
          q.items.length >= MAX_ITEMS ||
          Buffer.byteLength(
            JSON.stringify({ ...q, items: [...q.items, item] }),
          ) > MAX_QUEUE
        )
          return counts(q, { status: "full", expired_discarded: expired });
        q.items.push(item);
        putQueue(db, q, key, aad);
        return counts(q, {
          status: "queued",
          saved_to_journal: false,
          expired_discarded: expired,
        });
      }
      if (command !== "flush") throw Error("invalid queue command");
      if (!q.items.length)
        return counts(q, { status: "empty", expired_discarded: expired });
      // One item per invocation, one explicit user-approved flush; the helper
      // repeats this loop outside the transaction only while a receipt arrives.
      if (
        (await markerExists(file, base, name, state)) ||
        !sameQueueGrant(state, await readState())
      )
        return counts(q, {
          status: "blocked",
          code: "credential_changed",
          expired_discarded: expired,
        });
      const queueTransport = directLoopbackTransport(base, {
        maxResponseBytes: 65536,
      });
      const headers = {
        Origin: base,
        Authorization: "Bearer " + state.token,
        "Content-Type": "application/json",
      };
      let verification;
      try {
        verification = await agentRequest(base + "/api/v1/connection", {
          method: "GET",
          headers,
          timeout: 10000,
          maxAttempts: 1,
          transport: queueTransport,
        });
      } catch (e) {
        if (e instanceof RequestUnconfirmed)
          return counts(q, {
            status: "unconfirmed",
            code: "connection_unconfirmed",
            expired_discarded: expired,
          });
        throw e;
      }
      async function block(code, stop) {
        q.blocked = true;
        q.blocked_code = code;
        q.stop_sync = stop;
        const markerWritten =
          !stop || (await markTerminal(file, base, name, state));
        putQueue(db, q, key, aad);
        // Do not rewrite the credential file: concurrent explicit forget must
        // never resurrect a credential. The encrypted queue remains blocked.
        return counts(q, {
          status: "blocked",
          code,
          ...(stop ? { stop_sync: true } : {}),
          ...(!markerWritten ? { durable_stop_unconfirmed: true } : {}),
          expired_discarded: expired,
        });
      }
      if (!verification.response.ok)
        return block(
          "connection_rejected",
          verification.response.status === 401 ||
            verification.response.status === 403,
        );
      if (!connectionMatches(verification.result, state))
        return block("grant_mismatch", true);
      if (
        (await markerExists(file, base, name, state)) ||
        !sameQueueGrant(state, await readState())
      )
        return counts(q, {
          status: "blocked",
          code: "credential_changed",
          expired_discarded: expired,
        });
      const next = q.items[0];
      let receipt;
      try {
        receipt = await agentRequest(base + "/api/v1/events", {
          method: "POST",
          headers: { ...headers, "Idempotency-Key": next.key },
          body: next.body,
          eventKey: next.key,
          eventCount: 1,
          eventBatch: false,
          timeout: 10000,
          maxAttempts: 1,
          transport: queueTransport,
        });
      } catch (e) {
        if (e instanceof RequestUnconfirmed)
          return counts(q, {
            status: "unconfirmed",
            code: "receipt_unconfirmed",
            expired_discarded: expired,
          });
        throw e;
      }
      if (!receipt.response.ok)
        return block(
          receipt.response.status === 401 || receipt.response.status === 403
            ? "grant_rejected"
            : "event_rejected",
          receipt.response.status === 401 || receipt.response.status === 403,
        );
      // Only the existing receipt validator can reach this point. A lost local
      // commit leaves the same idempotency key for the next explicit flush.
      q.items.shift();
      putQueue(db, q, key, aad);
      return counts(q, {
        status: "confirmed",
        confirmed: 1,
        expired_discarded: expired,
      });
    });
  } finally {
    key?.fill(0);
  }
}

// Non-queue connector operations only consult an existing terminal marker for
// the exact same grant, read-only. New approval cannot decrypt or inherit it.
export async function outboxGrantStopped({
  root,
  dir,
  file,
  base,
  name,
  state,
}) {
  let db, key;
  if (await markerExists(file, base, name, state)) return true;
  try {
    const outbox = await privateQueuePaths(root, dir, file);
    if (!(await inspect(outbox, false, true))) return false;
    for (const suffix of ["-journal", "-wal", "-shm"])
      await inspect(outbox + suffix, false, true);
    const aad = binding(base, name, state);
    key = keyFor(state, aad);
    const { DatabaseSync } = await import("node:sqlite");
    db = new DatabaseSync(outbox, { readOnly: true });
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=0");
    return getQueue(db, key, aad).stop_sync === true;
  } catch {
    // Old inaccessible/corrupt optional outbox is never replayed. Ordinary
    // API operations still depend on current server-side grant validation.
    return false;
  } finally {
    db?.close();
    key?.fill(0);
  }
}
