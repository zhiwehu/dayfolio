import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm, readFile, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { zipSync, strToU8 } from "fflate";

const hash = (data) => createHash("sha256").update(data).digest("hex");
const day = "2026-01-12";
const event = (external_event_id, journal_date = day) => ({
  journal_date,
  source_system: "synthetic",
  source_type: "test",
  external_event_id,
  precision: "reported",
  raw_text: "synthetic water",
  kind: "water",
  payload: { volume_ml: 200 },
});
async function journal(t) {
  const dir = await mkdtemp(join(tmpdir(), "df-sync-"));
  const port = String(46000 + Math.floor(Math.random() * 4000));
  const origin = "http://127.0.0.1:" + port,
    base = origin + "/api/v1/";
  const hook = join(dir, "fault.cjs"),
    failFile = join(dir, "fail-next-book-rename");
  await writeFile(
    hook,
    `
const fs = require("node:fs"), promise = require("node:fs/promises");
const rename = promise.rename;
promise.rename = async function(src,dst) {
 if(String(dst)===process.env.DAYFOLIO_HOME+"/book.json" && fs.existsSync(process.env.DAYFOLIO_HOME+"/fail-next-book-rename")){
  fs.unlinkSync(process.env.DAYFOLIO_HOME+"/fail-next-book-rename"); throw Error("synthetic commit failure");
 }
 return rename.call(this,src,dst);
};
require("node:module").syncBuiltinESMExports();
`,
  );
  const child = spawn(process.execPath, ["scripts/local.mjs"], {
    env: {
      ...process.env,
      DAYFOLIO_HOME: dir,
      PORT: port,
      NODE_OPTIONS: "--require=" + hook,
    },
    stdio: "inherit",
  });
  t.after(async () => {
    child.kill("SIGTERM");
    await wait(500);
    await rm(dir, { recursive: true, force: true });
  });
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw Error("start failed");
    if (
      await fetch(base + "health")
        .then((r) => r.ok)
        .catch(() => false)
    )
      break;
    await wait(150);
  }
  const password = randomUUID();
  const setup = await fetch(base + "setup", {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ password }),
  });
  assert.equal(setup.status, 200);
  const owner = { cookie: setup.headers.get("set-cookie").split(";")[0] };
  const req = async (
    path,
    body,
    headers = owner,
    method = body === undefined ? "GET" : "POST",
    expected = 200,
  ) => {
    const res = await fetch(base + path, {
      method,
      headers: {
        origin,
        "content-type": Buffer.isBuffer(body)
          ? "application/zip"
          : "application/json",
        ...headers,
      },
      body:
        body === undefined
          ? undefined
          : Buffer.isBuffer(body)
            ? body
            : JSON.stringify(body),
    });
    const out = await res.json();
    if (expected !== null)
      assert.equal(
        res.status,
        expected,
        path + ": " + JSON.stringify(out.error || ""),
      );
    return { status: res.status, ...out };
  };
  const grant = async (name) => {
    const res = await req("tokens", {
      name,
      days: 1,
      scopes: ["journal:write", "journal:read-summary", "journal:correct"],
    });
    return { id: res.id, headers: { authorization: "Bearer " + res.token } };
  };
  const write = (data, key, headers, status = 200) =>
    req("events", data, { ...headers, "Idempotency-Key": key }, "POST", status);
  const book = async () =>
    JSON.parse(await readFile(join(dir, "book.json"), "utf8"));
  return { req, grant, write, book, owner, password, failFile, origin };
}

test("multi-agent event receipts follow live versions; failed batches and deletes cannot resurrect data", async (t) => {
  const j = await journal(t);
  const a = await j.grant("Synthetic A"),
    b = await j.grant("Synthetic B");
  const rows = [
    event("synthetic-identity-for-first-deleted-event"),
    event("a-2"),
    event("a-3", "2026-01-13"),
  ];
  const key = randomUUID();
  await writeFile(j.failFile, "");
  assert.equal(
    (await j.write(rows, key, a.headers, 503)).error.code,
    "unavailable",
  );
  assert.deepEqual((await j.book()).days, {});
  const concurrent = await Promise.all([
    j.write(rows, key, a.headers),
    j.write(rows, key, a.headers),
  ]);
  const fresh = concurrent.find((x) =>
    x.results.every((row) => !row.deduplicated),
  );
  const replay = concurrent.find((x) =>
    x.results.every((row) => row.deduplicated),
  );
  assert(fresh);
  assert(replay);
  assert.deepEqual(
    fresh.results.map((r) => r.source_revision),
    [2, 2, 1],
  );
  assert.deepEqual(
    replay.results.map((r) => r.event_id),
    fresh.results.map((r) => r.event_id),
  );
  assert.deepEqual(
    replay.results.map((r) => r.source_revision),
    [2, 2, 1],
  );
  const [one, two] = fresh.results;
  assert.equal(
    (
      await j.write(
        [{ ...rows[0], raw_text: "different" }],
        key,
        a.headers,
        409,
      )
    ).error.code,
    "key_reused",
  );
  const clash = await j.write(rows[0], randomUUID(), b.headers, 409);
  assert.equal(clash.error.code, "external_id");
  assert(!JSON.stringify(clash).includes(one.event_id));
  await j.write(event("b-1"), randomUUID(), b.headers);
  assert.equal(
    (
      await j.req(
        "events/" + one.event_id,
        { expected_revision: 1, payload: { volume_ml: 400 } },
        b.headers,
        "PATCH",
        403,
      )
    ).error.code,
    "actor",
  );
  await j.req(
    "events/" + one.event_id,
    { expected_revision: 1, payload: { volume_ml: 400 } },
    a.headers,
    "PATCH",
  );
  const editedReplay = await j.write(rows, key, a.headers);
  assert.deepEqual(
    editedReplay.results.map((r) => r.revision),
    [2, 1, 1],
  );
  assert.deepEqual(
    editedReplay.results.map((r) => r.source_revision),
    [4, 4, 1],
  );
  assert(editedReplay.results.every((r) => r.deduplicated));
  const externalReplay = await j.write(rows[0], randomUUID(), a.headers);
  assert.equal(externalReplay.event_id, one.event_id);
  assert.equal(externalReplay.revision, 2);
  assert.equal(externalReplay.source_revision, 4);
  const beforeConflict = (await j.book()).days[day].events.length;
  const failedBatchKey = randomUUID();
  assert.equal(
    (
      await j.write(
        [event("never-saved"), rows[0]],
        failedBatchKey,
        b.headers,
        409,
      )
    ).error.code,
    "external_id",
  );
  assert.equal((await j.book()).days[day].events.length, beforeConflict);
  assert.equal(
    (await j.write(event("never-saved"), failedBatchKey, b.headers))
      .deduplicated,
    false,
  );
  // Owner-confirmed deletion; exact key cannot report success, and no new key
  // (even another grant) can accidentally resurrect that external identity.
  await j.req(
    "events/" + one.event_id,
    { confirm: true, password: j.password },
    j.owner,
    "DELETE",
  );
  assert.equal(
    (await j.write(rows, key, a.headers, 409)).error.code,
    "event_deleted",
  );
  assert.equal(
    (await j.write(rows[0], randomUUID(), a.headers, 409)).error.code,
    "external_id",
  );
  assert.equal(
    (await j.write(rows[0], randomUUID(), b.headers, 409)).error.code,
    "external_id",
  );
  const snapshot = await j.book();
  assert(snapshot.days[day].events.some((e) => e.id === two.event_id));
  assert(!snapshot.days[day].events.some((e) => e.id === one.event_id));
  const audit = snapshot.audit.find((x) => x.id === one.event_id);
  assert.deepEqual(Object.keys(audit).sort(), ["event_key", "id", "now"]);
  assert.equal(
    audit.event_key,
    hash(
      JSON.stringify([
        "event_identity",
        rows[0].source_system,
        rows[0].external_event_id,
      ]),
    ),
  );
  assert(!JSON.stringify(audit).includes(rows[0].raw_text));
  assert(!JSON.stringify(audit).includes(rows[0].external_event_id));
  // Intentional new owner record is allowed when it has a new external identity.
  await j.write(event("owner-intentional-new"), randomUUID(), j.owner);
  await j.req("tokens/" + a.id, {}, j.owner, "DELETE");
  assert.equal(
    (await j.write(rows, key, a.headers, 401)).error.code,
    "grant_revoked",
  );
});

test("same-day review CAS protects distinct reviews and full restore preserves version and deletion receipts", async (t) => {
  const j = await journal(t);
  const a = await j.grant("Synthetic review A"),
    b = await j.grant("Synthetic review B");
  const erased = event("erase-before-backup");
  const row = await j.write(erased, randomUUID(), a.headers);
  await j.write(event("a-kept"), randomUUID(), a.headers);
  await j.write(event("b-kept"), randomUUID(), b.headers);
  await j.req(
    "events/" + row.event_id,
    { confirm: true, password: j.password },
    j.owner,
    "DELETE",
  );
  const summary = () => j.req("days/" + day + "/summary", undefined, b.headers);
  const initial = await summary();
  assert.equal(initial.review_revision, 0);
  assert.equal(initial.source_revision, 4);
  assert.equal(initial.events.length, 1);
  assert(!("review" in initial));
  const review = (
    title,
    source_revision = initial.source_revision,
    expected_review_revision = 0,
  ) => ({
    title,
    daily_summary: "synthetic summary",
    reflection: "",
    next_steps: "",
    source_revision,
    ...(expected_review_revision === null ? {} : { expected_review_revision }),
  });
  const save = (data, headers, status = 200) =>
    j.req("days/" + day + "/review", data, headers, "POST", status);
  const bodies = [review("A"), review("B")];
  const sameFacts = await Promise.all([
    save(bodies[0], a.headers, null),
    save(bodies[1], b.headers, null),
  ]);
  const winner = sameFacts.findIndex((r) => r.status === 200),
    loser = 1 - winner;
  assert(winner === 0 || winner === 1);
  assert.equal(sameFacts[winner].review_revision, 1);
  assert.equal(sameFacts[loser].status, 409);
  assert.equal(sameFacts[loser].error.code, "review_conflict");
  const actors = [a.headers, b.headers];
  assert.equal((await save(bodies[winner], actors[winner])).review_revision, 1);
  assert.equal(
    (
      await save(
        review("legacy conflict", initial.source_revision, null),
        actors[loser],
        409,
      )
    ).error.code,
    "review_conflict",
  );
  assert.equal((await summary()).review_revision, 1);
  // An explicitly version-checked replacement is authorized by the same-day
  // write scope, but a stale review expectation may never override it.
  const updated = review("explicit replacement", initial.source_revision, 1);
  assert.equal((await save(updated, j.owner)).review_revision, 2);
  const staleReview = await save(
    review("blind stale", initial.source_revision, 1),
    actors[loser],
    409,
  );
  assert.equal(staleReview.error.code, "review_conflict");
  assert(!JSON.stringify(staleReview).includes(updated.title));
  await j.write(event("new-fact"), randomUUID(), b.headers);
  assert.equal((await save(updated, j.owner, 409)).error.code, "stale");
  const current = await summary();
  assert.equal(current.review_revision, 2);
  assert.equal(current.source_revision, 5);
  assert.equal(
    (
      await save(
        review("legacy fresh facts", current.source_revision, null),
        b.headers,
      )
    ).review_revision,
    3,
  );
  const finalSummary = await summary();
  assert.equal(finalSummary.review_revision, 3);
  assert(!JSON.stringify(finalSummary).includes("legacy fresh facts"));
  const full = await j.req(
    "backup/full",
    { confirm: true, password: j.password },
    j.owner,
  );
  assert.equal(full.book.days[day].review_revision, 3);
  assert.equal(
    full.book.audit.find((x) => x.id === row.event_id).event_key,
    hash(
      JSON.stringify([
        "event_identity",
        erased.source_system,
        erased.external_event_id,
      ]),
    ),
  );
  assert.deepEqual(full.book.tokens, []);
  assert.deepEqual(full.files, []);
  const json = strToU8(JSON.stringify(full.book));
  const zip = Buffer.from(
    zipSync(
      {
        "book.json": json,
        "checksums.json": strToU8(JSON.stringify({ "book.json": hash(json) })),
      },
      { level: 0 },
    ),
  );
  const dest = await journal(t);
  const preview = await dest.req("backup/import-preview", zip, dest.owner);
  assert.equal(preview.can_restore, true);
  const ticket = await dest.req("backup/import-authorize", {
    sha256: preview.sha256,
    password: dest.password,
    confirm: true,
  });
  await dest.req("backup/import-restore", zip, {
    ...dest.owner,
    "x-dayfolio-import-ticket": ticket.ticket,
  });
  const restored = await dest.req("days/" + day, undefined, dest.owner);
  assert.equal(restored.review_revision, 3);
  assert.equal(restored.review.title, "legacy fresh facts");
  const newGrant = await dest.grant("Restored new agent");
  assert.equal(
    (await dest.write(erased, randomUUID(), newGrant.headers, 409)).error.code,
    "external_id",
  );
  assert.equal(
    (await dest.book()).audit.find((x) => x.id === row.event_id).event_key,
    full.book.audit.find((x) => x.id === row.event_id).event_key,
  );
});

test("actual local CLI and MCP recover a lost committed event receipt without replaying unsafe mutations or switching grants", async (t) => {
  const j = await journal(t);
  const a = await j.grant("Synthetic CLI");
  const b = await j.grant("Synthetic MCP");
  const denied = await j.req("tokens", {
    name: "Synthetic read only",
    days: 1,
    scopes: ["journal:read-summary"],
  });
  const calls = [];
  let fault = null;
  const expiringMedia = randomUUID();
  const expiringUpload = randomBytes(32).toString("base64url");
  let expiryFixture = false;
  const proxy = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    calls.push({
      method: req.method,
      path: req.url,
      key: req.headers["idempotency-key"],
      hash: hash(body),
      actor: hash(req.headers.authorization || ""),
    });
    const route = req.url;
    // Only synthetic media transport is intercepted; the authorized
    // connection read after a 410 is sent to the real local backend.
    if (expiryFixture && route === "/api/v1/media/init") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          media_id: expiringMedia,
          upload_id: expiringUpload,
          put_url: origin + "/api/v1/upload/" + expiringUpload,
        }),
      );
      return;
    }
    if (
      expiryFixture &&
      route === "/api/v1/upload/" + expiringUpload &&
      req.method === "PUT"
    ) {
      res.writeHead(200);
      res.end();
      return;
    }
    if (
      expiryFixture &&
      route === "/api/v1/media/" + expiringMedia + "/complete"
    ) {
      res.writeHead(410, { "content-type": "application/json" });
      res.end('{"error":{"code":"expired"}}');
      return;
    }
    if (fault?.route === route && fault.mode === "5xx") {
      res.writeHead(503, { "content-type": "application/json" });
      res.end('{"error":{"code":"unavailable"}}');
      return;
    }
    const response = await fetch(j.origin + route, {
      method: req.method,
      headers: {
        origin: j.origin,
        "content-type": "application/json",
        authorization: req.headers.authorization || "",
        ...(req.headers["idempotency-key"]
          ? { "idempotency-key": req.headers["idempotency-key"] }
          : {}),
      },
      body: body.length ? body : undefined,
    });
    const bytes = Buffer.from(await response.arrayBuffer());
    if (fault?.route === route && fault.mode === "lost") {
      fault = null;
      req.socket.destroy();
      return;
    }
    if (fault?.route === route && fault.mode === "malformed") {
      fault = null;
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"results":[]}');
      return;
    }
    res.writeHead(response.status, { "content-type": "application/json" });
    res.end(bytes);
  });
  await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  t.after(() => proxy.close());
  const origin = "http://127.0.0.1:" + proxy.address().port;
  const home = await mkdtemp(join(tmpdir(), "df-sync-cli-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const links = join(home, "agent-links");
  await mkdir(links, { mode: 0o700 });
  const cliName = "Synthetic CLI";
  const profile = join(links, hash(origin + "\n" + cliName) + ".json");
  await writeFile(
    profile,
    JSON.stringify({
      token: a.headers.authorization.slice(7),
      name: cliName,
      active: true,
    }),
    { mode: 0o600 },
  );
  const cli = async (method, path, body, key) => {
    const args = [
      "scripts/connect-agent.mjs",
      "api",
      cliName,
      method,
      path,
      ...(key ? [key] : []),
    ];
    const proc = spawn(process.execPath, args, {
      env: { ...process.env, DAYFOLIO_HOME: home, DAYFOLIO_URL: origin },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    proc.stdout.on("data", (c) => (out += c));
    proc.stderr.resume();
    proc.stdin.end(JSON.stringify(body || {}));
    const code = await new Promise((resolve, reject) => {
      proc.on("close", resolve);
      proc.on("error", reject);
    });
    return { code, result: out ? JSON.parse(out) : null };
  };
  const clients = [];
  const connect = async (token, source) => {
    const client = new Client({ name: "recovery-test", version: "1" });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ["scripts/agent.mjs"],
        env: {
          DAYFOLIO_URL: origin,
          DAYFOLIO_TOKEN: token,
          DAYFOLIO_SOURCE: source,
          DAYFOLIO_INBOX: home,
        },
      }),
    );
    clients.push(client);
    return client;
  };
  t.after(async () => {
    for (const c of clients) await c.close();
  });
  const invoke = async (client, name, args) => {
    const r = await client.callTool({ name, arguments: args });
    return { error: !!r.isError, result: JSON.parse(r.content[0].text) };
  };
  const key = randomUUID(),
    row = event("cli-lost-" + key);
  fault = { route: "/api/v1/events", mode: "lost" };
  let start = calls.length;
  const receipt = await cli("POST", "events", row, key);
  assert.equal(receipt.code, 0);
  assert.equal(receipt.result.deduplicated, true);
  assert.equal(calls.length - start, 2);
  assert.deepEqual(calls[start], calls[start + 1]);
  assert.equal((await j.book()).days[day].events.length, 1);
  const mcp = await connect(b.headers.authorization.slice(7), "synthetic-mcp");
  const input = {
    message_id: randomUUID(),
    journal_date: day,
    events: [
      {
        kind: "water",
        raw_text: "synthetic",
        precision: "reported",
        occurred_at: null,
        payload: { volume_ml: 300 },
      },
    ],
  };
  fault = { route: "/api/v1/events", mode: "malformed" };
  start = calls.length;
  const recovered = await invoke(mcp, "record_message", input);
  assert(!recovered.error);
  assert.equal(recovered.result.results[0].deduplicated, true);
  assert.deepEqual(calls[start], calls[start + 1]);
  assert.equal((await j.book()).days[day].events.length, 2);

  const exhausted = { ...input, message_id: randomUUID() };
  fault = { route: "/api/v1/events", mode: "5xx" };
  start = calls.length;
  const pending = await invoke(mcp, "record_message", exhausted);
  assert(pending.error);
  assert.equal(pending.result.code, "receipt_unconfirmed");
  assert.equal(pending.result.retry_same_request, true);
  assert.equal(calls.length - start, 4);
  for (const call of calls.slice(start)) assert.deepEqual(call, calls[start]);
  assert.equal((await j.book()).days[day].events.length, 2);
  fault = null;
  assert(!(await invoke(mcp, "record_message", exhausted)).error);
  assert.equal((await j.book()).days[day].events.length, 3);

  fault = { route: "/api/v1/characters", mode: "5xx" };
  start = calls.length;
  const unsafe = await invoke(mcp, "propose_character", {
    name: "Synthetic",
    description: "Synthetic",
  });
  assert(unsafe.error);
  assert.equal(unsafe.result.code, "receipt_unconfirmed");
  assert.equal(unsafe.result.retry_same_request, false);
  assert.equal(calls.length - start, 1);
  fault = null;
  expiryFixture = true;
  await writeFile(join(home, "synthetic.png"), Buffer.from([1, 2, 3]));
  const mediaPath = "media/" + expiringMedia + "/complete";
  start = calls.length;
  const cliExpired = await cli("POST", mediaPath, {
    upload_id: expiringUpload,
  });
  assert.equal(cliExpired.code, 1);
  assert.equal(cliExpired.result.status, 410);
  assert.equal(cliExpired.result.code, "expired");
  assert.equal(cliExpired.result.stop_sync, undefined);
  assert.equal(calls.length - start, 1);
  const cliStill = await cli("GET", "connection");
  assert.equal(cliStill.code, 0);
  assert.equal(cliStill.result.grant_id, a.id);
  start = calls.length;
  const mcpExpired = await invoke(mcp, "attach_image", {
    journal_date: day,
    filename: "synthetic.png",
    kind: "photo",
    event_ids: [recovered.result.results[0].event_id],
  });
  assert(mcpExpired.error);
  assert.equal(mcpExpired.result.status, 410);
  assert.equal(mcpExpired.result.code, "expired");
  assert.equal(mcpExpired.result.stop_sync, undefined);
  assert.equal(
    calls.slice(start).filter((c) => c.path === "/api/v1/" + mediaPath).length,
    1,
  );
  const mcpStill = await invoke(mcp, "check_connection", {});
  assert(!mcpStill.error);
  assert.equal(mcpStill.result.grant_id, b.id);
  expiryFixture = false;
  const readonly = await connect(denied.token, "synthetic-read-only");
  start = calls.length;
  const refusal = await invoke(readonly, "record_message", input);
  assert(refusal.error);
  assert.equal(refusal.result.status, 403);
  assert.equal(calls.length - start, 1);
  // Explicitly revoke instead of replacing the original connection.
  await j.req("tokens/" + b.id, {}, j.owner, "DELETE");
  start = calls.length;
  const revoked = await invoke(mcp, "record_message", input);
  assert(revoked.error);
  assert.equal(revoked.result.status, 401);
  assert.equal(revoked.result.stop_sync, true);
  assert.equal(calls.length - start, 1);
  assert.equal(
    (await invoke(mcp, "record_message", input)).result.code,
    revoked.result.code,
  );
  assert.equal(calls.length - start, 1);
  const independent = await j.grant("New grant");
  const newMcp = await connect(
    independent.headers.authorization.slice(7),
    "synthetic-mcp",
  );
  start = calls.length;
  const conflict = await invoke(newMcp, "record_message", input);
  assert(conflict.error);
  assert.equal(conflict.result.status, 409);
  assert.equal(calls.length - start, 1);
  assert.equal((await j.book()).days[day].events.length, 3);
});
