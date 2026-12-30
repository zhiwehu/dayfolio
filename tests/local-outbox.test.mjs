import { startFixtureServer } from "./local-server-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  mkdtemp,
  readFile,
  writeFile,
  realpath,
  mkdir,
  rm,
  symlink,
  readdir,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import {
  queueCommand,
  validEvent,
  privateQueuePaths,
} from "../scripts/local-outbox.mjs";
import { event as serverEvent } from "../lib/model.ts";

const rawEvent = (n = 1) => ({
  journal_date: "2026-01-12",
  kind: "water",
  external_event_id: randomUUID(),
  source_system: "synthetic",
  source_type: "test",
  raw_text: "Synthetic private sentinel " + n,
  precision: "reported",
  payload: { volume_ml: n },
});
const digest = (v) => createHash("sha256").update(v).digest("hex");

async function closeHttpFixture(server) {
  if (!server.listening) {
    server.closeAllConnections();
    return;
  }
  const closed = new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  server.closeAllConnections();
  await closed;
}

async function waitForCli(child) {
  // Wait for stdio to drain, not just process exit. Bound fixture failures
  // so an unexpected child cannot keep the whole CI run alive indefinitely.
  const timer = setTimeout(() => child.kill("SIGKILL"), 60000);
  try {
    const [code, signal] = await once(child, "close");
    assert.equal(signal, null, "synthetic CLI terminated before completion");
    return code;
  } finally {
    clearTimeout(timer);
  }
}

test("explicit CLI outbox survives process restart, lost receipt and revocation without replay across grants", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "df-outbox-")));
  t.after(() => rm(root, { force: true, recursive: true }));
  let tokenHash,
    grant = randomUUID(),
    pairing = randomUUID(),
    mode = "normal",
    auth = true;
  let requests = 0,
    posts = 0;
  let crashCommitted,
    verificationStarted,
    releaseVerification,
    eventInFlightStarted,
    releaseEvent;
  const committed = new Map(),
    attempts = [];
  const server = createServer(async (req, res) => {
    requests++;
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks).toString();
    const out = (status, data) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(data));
    };
    if (req.url === "/api/v1/pairing/start") {
      tokenHash = JSON.parse(body).credential_hash;
      return out(200, { id: pairing, expires: Date.now() + 300000 });
    }
    if (
      req.headers.authorization === undefined ||
      digest(req.headers.authorization.slice(7)) !== tokenHash
    )
      return out(401, { error: { code: "unauthorized" } });
    if (req.url === "/api/v1/pairing/status")
      return out(200, { status: "approved", grant_id: grant });
    if (req.url === "/api/v1/connection") {
      if (mode === "hold-connection") {
        mode = "normal";
        await new Promise((resolve) => {
          releaseVerification = resolve;
          verificationStarted?.();
        });
      }
      if (!auth) return out(401, { error: { code: "grant_revoked" } });
      if (mode === "connection403")
        return out(403, { error: { code: "scope" } });
      return out(200, {
        grant_id: grant,
        scopes: ["journal:write"],
        expires: Date.now() + 86400000,
      });
    }
    assert.equal(req.url, "/api/v1/events");
    assert.equal(req.method, "POST");
    posts++;
    if (mode === "event403") return out(403, { error: { code: "scope" } });
    if (mode === "redirect") {
      mode = "normal";
      res.writeHead(302, { Location: proxyUrl + "/never-follow" });
      res.end();
      return;
    }
    if (mode === "event409")
      return out(409, { error: { code: "receipt_conflict" } });
    const key = req.headers["idempotency-key"];
    attempts.push({ key, body });
    let receipt = committed.get(key);
    if (receipt) assert.equal(receipt.body, body);
    const deduplicated = !!receipt;
    if (!receipt) {
      receipt = { body, event_id: randomUUID() };
      committed.set(key, receipt);
    }
    if (mode === "large") {
      mode = "normal";
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ untrusted: "x".repeat(100000) }));
      return;
    }
    if (mode === "lose") {
      mode = "normal";
      req.socket.destroy();
      return;
    }
    if (mode === "hold") {
      mode = "normal";
      crashCommitted?.();
      return;
    }
    if (mode === "hold-response") {
      mode = "normal";
      await new Promise((resolve) => {
        releaseEvent = resolve;
        eventInFlightStarted?.();
      });
    }
    return out(200, {
      event_id: receipt.event_id,
      revision: 1,
      source_revision: 1,
      deduplicated,
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => closeHttpFixture(server));
  let proxyHits = 0,
    proxyBearer = false;
  const proxy = createServer((req, res) => {
    proxyHits++;
    proxyBearer ||= typeof req.headers.authorization === "string";
    res.writeHead(403, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { code: "synthetic_proxy" } }));
  });
  proxy.on("connect", (_req, socket) => {
    proxyHits++;
    socket.destroy();
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  t.after(() => closeHttpFixture(proxy));
  const proxyUrl = "http://127.0.0.1:" + proxy.address().port;
  const hostileProxy = {
    NODE_USE_ENV_PROXY: "1",
    HTTP_PROXY: proxyUrl,
    HTTPS_PROXY: proxyUrl,
    ALL_PROXY: proxyUrl,
    http_proxy: proxyUrl,
    https_proxy: proxyUrl,
    all_proxy: proxyUrl,
    NO_PROXY: "",
    no_proxy: "",
  };
  const port = server.address().port,
    base = "http://127.0.0.1:" + port,
    profile = "synthetic";
  const env = { ...process.env, DAYFOLIO_HOME: root, DAYFOLIO_URL: base };
  async function cli(args, input, extraEnv = {}) {
    const child = spawn(
      process.execPath,
      ["scripts/connect-agent.mjs", ...args],
      { env: { ...env, ...extraEnv }, stdio: ["pipe", "pipe", "pipe"] },
    );
    const stdout = [],
      stderr = [];
    child.stdout.on("data", (v) => stdout.push(v));
    child.stderr.on("data", (v) => stderr.push(v));
    child.stdin.on("error", () => {});
    child.stdin.end(input);
    const code = await waitForCli(child);
    const raw = Buffer.concat(stdout).toString();
    return {
      code,
      result: raw ? JSON.parse(raw) : null,
      stderr: Buffer.concat(stderr).toString(),
    };
  }
  const connect = () => cli(["connect", profile]);
  const queued = (key, x) => cli(["queue", profile, key], JSON.stringify(x));
  const cmd = (name) => cli([name, profile]);
  assert.equal((await connect()).result.status, "pending");
  assert.equal((await connect()).result.status, "connected");
  const stateFile = join(
      root,
      "agent-links",
      digest(base + "\n" + profile) + ".json",
    ),
    queueFile = stateFile.replace(/\.json$/, ".outbox.sqlite");
  const state = JSON.parse(await readFile(stateFile, "utf8"));
  const fixtureEvent = rawEvent(123);
  await closeHttpFixture(server);
  const before = requests;
  assert.equal(
    (await queued("stable-one", fixtureEvent)).result.status,
    "queued",
  );
  assert.equal(
    (await queued("stable-one", fixtureEvent)).result.status,
    "already_queued",
  );
  assert.equal(
    (await queued("stable-one", rawEvent(12))).result.status,
    "key_conflict",
  );
  assert.equal((await cmd("pending")).result.pending, 1);
  assert.equal(requests, before, "enqueue/pending must not contact server");
  const dbBytes = await readFile(queueFile);
  for (const secret of [
    state.token,
    fixtureEvent.raw_text,
    fixtureEvent.external_event_id,
    "stable-one",
    base,
  ])
    assert(!dbBytes.includes(Buffer.from(secret)));
  for (const file of await readdir(join(root, "agent-links")))
    assert(!file.endsWith("-wal") && !file.endsWith("-journal"));
  const invalid = { ...fixtureEvent, attachment: "not allowed" };
  assert.notEqual((await queued("invalid", invalid)).code, 0);
  assert.notEqual((await queued("invalid", [fixtureEvent])).code, 0);
  assert.notEqual(
    (await cli(["queue", profile, "too-large"], "x".repeat(17000))).code,
    0,
  );
  assert.equal((await cmd("pending")).result.pending, 1);
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  mode = "lose";
  const lost = await cmd("flush");
  assert.equal(lost.result.status, "unconfirmed");
  assert.equal(lost.result.code, "receipt_unconfirmed");
  assert.equal(lost.result.pending, 1);
  assert.equal(posts, 1);
  const replay = await cmd("flush");
  assert.equal(replay.result.status, "confirmed");
  assert.equal(replay.result.pending, 0);
  assert.equal(replay.result.confirmed, 1);
  assert.equal(posts, 2);
  assert.deepEqual(attempts[0], attempts[1]);
  assert.equal(committed.size, 1);
  assert.equal(
    (await queued("crash-commit", rawEvent(11))).result.status,
    "queued",
  );
  mode = "hold";
  let crashTimer;
  const committedBeforeExit = new Promise((resolve, reject) => {
    crashCommitted = () => {
      clearTimeout(crashTimer);
      resolve();
    };
    crashTimer = setTimeout(
      () => reject(Error("synthetic commit not observed")),
      10000,
    );
  });
  const crashed = spawn(
    process.execPath,
    ["scripts/connect-agent.mjs", "flush", profile],
    { env, stdio: "ignore" },
  );
  const crashedExit = once(crashed, "exit");
  try {
    await committedBeforeExit;
  } finally {
    clearTimeout(crashTimer);
    crashed.kill("SIGKILL");
    await crashedExit;
  }
  assert.equal((await cmd("pending")).result.pending, 1);
  assert.equal((await cmd("flush")).result.confirmed, 1);
  assert.equal(committed.size, 2);
  assert.deepEqual(attempts.at(-2), attempts.at(-1));
  assert.equal(
    (await queued("large-response", rawEvent(17))).result.status,
    "queued",
  );
  mode = "large";
  const large = await cli(["flush", profile], undefined, hostileProxy);
  assert.equal(large.result.code, "receipt_unconfirmed");
  assert.equal(large.result.pending, 1);
  assert.equal(proxyHits, 0);
  assert.equal(proxyBearer, false);
  assert.equal(
    (await cli(["flush", profile], undefined, hostileProxy)).result.confirmed,
    1,
  );
  assert.equal(proxyHits, 0);
  assert.equal(
    (await queued("redirect-response", rawEvent(18))).result.status,
    "queued",
  );
  mode = "redirect";
  const redirect = await cli(["flush", profile], undefined, hostileProxy);
  assert.equal(redirect.result.code, "receipt_unconfirmed");
  assert.equal(redirect.result.pending, 1);
  assert.equal(proxyHits, 0);
  await cmd("discard");
  const parallel = rawEvent(88);
  // Hold the real SQLite file exclusively so contenders must wait even
  // during open/schema initialization, then release without replaying events.
  const exclusive = new DatabaseSync(queueFile);
  exclusive.exec("BEGIN EXCLUSIVE");
  const contenders = [
    queued("parallel", parallel),
    queued("parallel", parallel),
  ];
  try {
    await new Promise((resolve) => setTimeout(resolve, 500));
  } finally {
    exclusive.exec("ROLLBACK");
    exclusive.close();
  }
  const pair = await Promise.all(contenders);
  assert(
    pair.every((x) => x.code === 0),
    "contenders must succeed",
  );

  assert.deepEqual(pair.map((x) => x.result?.status).sort(), [
    "already_queued",
    "queued",
  ]);
  assert.equal((await cmd("pending")).result.pending, 1);
  await cmd("discard");
  assert.equal(
    (await queued("blocked-one", rawEvent(45))).result.status,
    "queued",
  );
  mode = "event409";
  const conflict = await cmd("flush");
  assert.equal(conflict.result.status, "blocked");
  assert.equal(conflict.result.code, "event_rejected");
  const oldPosts = posts;
  mode = "normal";
  assert.equal((await cmd("flush")).result.status, "blocked");
  assert.equal(posts, oldPosts);
  assert.equal((await cmd("discard")).result.status, "discarded");
  assert.equal(
    (await queued("blocked-two", rawEvent(46))).result.status,
    "queued",
  );
  mode = "event403";
  const forbidden = await cmd("flush");
  assert.equal(forbidden.result.stop_sync, true);
  assert.equal(forbidden.result.code, "grant_rejected");
  assert.equal((await cmd("pending")).result.blocked, true);
  const blockedPosts = posts;
  assert.equal((await cmd("flush")).result.status, "blocked");
  assert.equal(posts, blockedPosts);
  assert.equal((await cmd("discard")).result.status, "discarded");
  // The separate terminal marker survives queue lock and corrupted payload,
  // even if discard can no longer read its encrypted tombstone.
  const markerFiles = (await readdir(join(root, "agent-links"))).filter((f) =>
    /^stop-[a-f0-9]{64}\.marker$/.test(f),
  );
  assert.equal(markerFiles.length, 1);
  assert.equal(
    await readFile(join(root, "agent-links", markerFiles[0]), "utf8"),
    "DF-STOP-1",
  );
  // A malformed marker must still fail closed, not silently resume.
  await writeFile(join(root, "agent-links", markerFiles[0]), "garbled", {
    mode: 0o600,
  });
  assert.equal((await cmd("check")).result.stop_sync, true);
  const lockedDb = new DatabaseSync(queueFile);
  lockedDb.exec("BEGIN IMMEDIATE");
  try {
    const refused = await cmd("discard");
    assert.notEqual(refused.code, 0);
    const checked = await cmd("check");
    assert.equal(checked.result.stop_sync, true);
  } finally {
    lockedDb.exec("ROLLBACK");
    lockedDb.close();
  }
  const changedDb = new DatabaseSync(queueFile);
  changedDb
    .prepare("UPDATE outbox SET sealed=? WHERE id=1")
    .run(randomBytes(64));
  changedDb.close();
  assert.equal((await cmd("discard")).result.status, "discarded");
  // Even explicit payload discard cannot resume a terminal grant.
  assert.equal((await cmd("check")).result.stop_sync, true);
  const refusedApi = await cli(
    ["api", profile, "POST", "events", "must-not-send"],
    JSON.stringify(rawEvent(79)),
  );
  assert.equal(refusedApi.result.stop_sync, true);
  assert.equal(posts, blockedPosts);
  assert.equal(
    (await queued("blocked-again", rawEvent(55))).result.stop_sync,
    true,
  );
  const forgottenAfter403 = await cmd("forget");
  assert.equal(forgottenAfter403.result.status, "forgotten");
  mode = "normal";
  pairing = randomUUID();
  grant = randomUUID();
  assert.equal((await connect()).result.status, "pending");
  assert.equal((await connect()).result.status, "connected");
  assert.equal((await cmd("discard")).result.status, "discarded");
  assert.equal(
    (await queued("revoked-one", rawEvent(51))).result.status,
    "queued",
  );
  auth = false;
  const stopped = await cmd("flush");
  assert.equal(stopped.result.stop_sync, true);
  assert.equal(stopped.result.pending, 1);
  assert.equal(posts, blockedPosts);
  const forgotten = await cmd("forget");
  assert.equal(forgotten.result.status, "forgotten");
  assert.equal(forgotten.result.encrypted_queue_retained, true);
  await assert.rejects(readFile(stateFile), { code: "ENOENT" });
  assert.equal((await cmd("pending")).result.status, "locked");
  // The owner explicitly approves another grant; the old ciphertext is never
  // decrypted, re-bound or transmitted.
  auth = true;
  pairing = randomUUID();
  grant = randomUUID();
  assert.equal((await connect()).result.status, "pending");
  assert.equal((await connect()).result.status, "connected");
  assert.equal((await cmd("flush")).result.status, "locked");
  assert.equal(
    (await queued("new-grant", rawEvent(123))).result.status,
    "locked",
  );
  assert.equal(posts, blockedPosts);
  assert.equal((await cmd("discard")).result.status, "discarded");
  assert.equal(
    (await queued("new-grant", rawEvent(123))).result.status,
    "queued",
  );
  assert.equal((await cmd("flush")).result.confirmed, 1);
  assert.equal(posts, blockedPosts + 1);
  // Tamper with ciphertext; only a generic failure, no body in messages.
  assert.equal((await queued("tampered", rawEvent(5))).result.status, "queued");
  const db = new DatabaseSync(queueFile);
  db.prepare("UPDATE outbox SET sealed=? WHERE id=1").run(randomBytes(64));
  db.close();
  const bad = await cmd("flush");
  assert.equal(bad.result.status, "locked");
  assert(!JSON.stringify(bad).includes("Synthetic private sentinel"));
  assert.equal(posts, blockedPosts + 1);
  assert.equal((await cmd("discard")).result.status, "discarded");
  assert.equal(
    (await queued("forget-before-send", rawEvent(7))).result.status,
    "queued",
  );
  mode = "hold-connection";
  let holdTimer;
  const started = new Promise((resolve, reject) => {
    verificationStarted = () => {
      clearTimeout(holdTimer);
      resolve();
    };
    holdTimer = setTimeout(
      () => reject(Error("connection verification not observed")),
      10000,
    );
  });
  const waiting = cmd("flush");
  try {
    await started;
    const removed = await cmd("forget");
    assert.equal(removed.result.status, "forgotten");
    await assert.rejects(readFile(stateFile), { code: "ENOENT" });
  } finally {
    clearTimeout(holdTimer);
    releaseVerification?.();
  }
  const prevented = await waiting;
  assert.equal(prevented.result.code, "credential_changed");
  assert.equal(posts, blockedPosts + 1);
  // If an event is already in flight, it may commit. The helper must not
  // start a second request after explicit removal of its credential.
  pairing = randomUUID();
  grant = randomUUID();
  assert.equal((await connect()).result.status, "pending");
  assert.equal((await connect()).result.status, "connected");
  assert.equal((await cmd("discard")).result.status, "discarded");
  assert.equal(
    (await queued("inflight-first", rawEvent(8))).result.status,
    "queued",
  );
  assert.equal(
    (await queued("inflight-second", rawEvent(9))).result.status,
    "queued",
  );
  mode = "hold-response";
  let eventTimer;
  const inFlight = new Promise((resolve, reject) => {
    eventInFlightStarted = () => {
      clearTimeout(eventTimer);
      resolve();
    };
    eventTimer = setTimeout(
      () => reject(Error("event send not observed")),
      10000,
    );
  });
  const inFlightFlush = cmd("flush");
  try {
    await inFlight;
    assert.equal((await cmd("forget")).result.status, "forgotten");
    await assert.rejects(readFile(stateFile), { code: "ENOENT" });
  } finally {
    clearTimeout(eventTimer);
    releaseEvent?.();
  }
  const partial = await inFlightFlush;
  assert.equal(partial.result.confirmed, 1);
  assert.equal(partial.result.status, "locked");
  assert.equal(posts, blockedPosts + 2);
});

test("queue caps and private paths fail closed; event validation is compatible with the server", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "df-outbox-bounds-")),
  );
  t.after(() => rm(root, { force: true, recursive: true }));
  const dir = join(root, "agent-links");
  await mkdir(dir, { mode: 0o700 });
  const file = join(dir, "synthetic.json");
  const outbox = await privateQueuePaths(root, dir, file);
  const state = {
    name: "synthetic",
    active: true,
    token: randomBytes(32).toString("base64url"),
    grant_id: randomUUID(),
    grant_expires: Date.now() + 86400000,
    grant_scopes: ["journal:write"],
  };
  const cmd = (command, item) =>
    queueCommand({
      command,
      file: outbox,
      base: "http://127.0.0.1:3000",
      name: state.name,
      readState: async () => state,
      item,
    });
  const good = [
    rawEvent(),
    {
      ...rawEvent(),
      kind: "exercise",
      payload: { action: "walking", duration_s: 60 },
    },
    { ...rawEvent(), kind: "meal", payload: { meal: "午餐" } },
  ];
  for (const e of good) {
    assert(validEvent(e));
    assert(serverEvent.safeParse(e).success);
  }
  for (const invalid of [
    { ...rawEvent(), payload: { unknown: 1 } },
    { ...rawEvent(), kind: "photo" },
    { ...rawEvent(), occurred_at: "2026-01-14T00:00:00Z" },
  ]) {
    assert(!validEvent(invalid));
    assert(!serverEvent.safeParse(invalid).success);
  }
  for (let i = 0; i < 20; i++)
    assert.equal(
      (
        await cmd("queue", {
          key: "k" + i,
          body: JSON.stringify(rawEvent()),
          created: Date.now(),
        })
      ).status,
      "queued",
    );
  assert.equal(
    (
      await cmd("queue", {
        key: "overflow",
        body: JSON.stringify(rawEvent()),
        created: Date.now(),
      })
    ).status,
    "full",
  );
  assert.equal((await cmd("pending")).pending, 20);
  await cmd("discard");
  let byteCount = 0;
  for (let i = 0; i < 20; i++) {
    const r = await cmd("queue", {
      key: "bytes" + i,
      body: JSON.stringify({ ...rawEvent(), raw_text: "测".repeat(5000) }),
      created: Date.now(),
    });
    if (r.status === "full") break;
    assert.equal(r.status, "queued");
    byteCount++;
  }
  assert(byteCount < 20 && byteCount > 10);
  await cmd("discard");

  // Force a synthetic expired queued item without waiting seven days.
  assert.equal(
    (
      await cmd("queue", {
        key: "expired",
        body: JSON.stringify(rawEvent()),
        created: Date.now() - 8 * 86400000,
      })
    ).status,
    "queued",
  );
  const expired = await cmd("pending");
  assert.equal(expired.expired_discarded, 1);
  assert.equal(expired.pending, 0);
  if (process.platform !== "win32") {
    await rm(outbox, { force: true });
    const unrelated = join(root, "unrelated");
    await writeFile(unrelated, "untouched", { mode: 0o600 });
    await symlink(unrelated, outbox);
    await assert.rejects(
      cmd("queue", {
        key: "safe",
        body: JSON.stringify(rawEvent()),
        created: Date.now(),
      }),
    );
    assert.equal(await readFile(unrelated, "utf8"), "untouched");
  }
});

test("queue writes only the actual local server event endpoint after owner approval", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "df-outbox-real-")));
  const fixture = await startFixtureServer({ home: root });
  const { port, origin } = fixture,
    base = origin + "/api/v1/";
  const env = {
    ...process.env,
    DAYFOLIO_HOME: root,
    DAYFOLIO_URL: origin,
    PORT: port,
  };
  t.after(async () => {
    await fixture.close();
    await rm(root, { recursive: true, force: true });
  });
  const setup = await fetch(base + "setup", {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ password: randomUUID() }),
  });
  assert.equal(setup.status, 200);
  const cookie = setup.headers.get("set-cookie").split(";")[0];
  const req = (route, body, method = "GET") =>
    fetch(base + route, {
      method,
      headers: { origin, cookie, "content-type": "application/json" },
      body: method === "GET" ? undefined : JSON.stringify(body),
    });
  const cli = async (args, input) => {
    const proc = spawn(
      process.execPath,
      ["scripts/connect-agent.mjs", ...args],
      { env, stdio: ["pipe", "pipe", "ignore"] },
    );
    const chunks = [];
    proc.stdout.on("data", (c) => chunks.push(c));
    proc.stdin.on("error", () => {});
    proc.stdin.end(input);
    const code = await waitForCli(proc);
    return { code, result: JSON.parse(Buffer.concat(chunks).toString()) };
  };
  const name = "synthetic actual",
    connect = () => cli(["connect", name]),
    event = rawEvent(190);
  assert.equal((await connect()).result.status, "pending");
  const pending = (await req("settings").then((r) => r.json())).pairings.find(
    (x) => x.name === name,
  );
  assert.equal(
    (await req("pairing/approve", { id: pending.id }, "POST")).status,
    200,
  );
  const connected = await connect();
  assert.equal(connected.result.status, "connected");
  const grant = (await req("settings").then((r) => r.json())).tokens.find(
    (x) => x.name === name,
  );
  assert.equal(
    (await cli(["queue", name, "actual-one"], JSON.stringify(event))).result
      .status,
    "queued",
  );
  assert.equal(
    (await req("days/" + event.journal_date).then((r) => r.json())).events
      .length,
    0,
  );
  assert.equal((await cli(["flush", name])).result.confirmed, 1);
  const confirmed = (
    await req("days/" + event.journal_date).then((r) => r.json())
  ).events;
  assert.equal(confirmed.length, 1);
  assert.equal(confirmed[0].payload.volume_ml, 190);
  assert.equal(
    (
      await cli(
        ["api", name, "POST", "events", "actual-one"],
        JSON.stringify(event),
      )
    ).result.deduplicated,
    true,
  );
  assert.equal(
    (await cli(["queue", name, "actual-two"], JSON.stringify(rawEvent(191))))
      .result.status,
    "queued",
  );
  assert.equal((await req("tokens/" + grant.id, {}, "DELETE")).status, 200);
  const stopped = await cli(["flush", name]);
  assert.equal(stopped.result.stop_sync, true);
  assert.equal(stopped.result.pending, 1);
  assert.equal(
    (await req("days/" + event.journal_date).then((r) => r.json())).events
      .length,
    1,
  );
});
