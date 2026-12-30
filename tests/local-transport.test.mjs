import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, rm, writeFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { agentRequest } from "../scripts/agent-request.mjs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  directLoopbackTransport,
  localOrigin,
  readBounded,
} from "../scripts/local-transport.mjs";
const digest = (v) => createHash("sha256").update(v).digest("hex");
const date = "2026-01-12";
async function listen(server, t) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  return "http://127.0.0.1:" + server.address().port;
}
test("actual local helper and MCP API/upload bypass hostile HTTP CONNECT proxy", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "df-direct-local-")),
  );
  t.after(() => rm(root, { force: true, recursive: true }));
  const inbox = join(root, "inbox");
  await mkdir(inbox, { mode: 0o700 });
  const bytes = Buffer.from("synthetic upload only");
  await writeFile(join(inbox, "fixture.png"), bytes);
  const grant = randomUUID(),
    pairing = randomUUID(),
    mediaId = randomUUID(),
    uploadId = randomBytes(32).toString("base64url");
  let hash,
    origin,
    proxyHits = 0,
    proxyBearer = false,
    apiEvents = 0,
    mcpEvents = 0,
    uploads = 0,
    connections = 0;
  let revoked = false,
    remoteUpload = false,
    uploadStatus = 200;
  const received = [];
  const backend = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const json = (status, value) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    const path = req.url;
    received.push({ method: req.method, path });
    if (path === "/api/v1/pairing/start") {
      assert(!req.headers.authorization);
      hash = JSON.parse(body).credential_hash;
      return json(200, { id: pairing, expires: Date.now() + 300000 });
    }
    if (path === "/api/v1/upload/" + uploadId) {
      uploads++;
      assert.deepEqual(body, bytes);
      assert.equal(req.headers["content-type"], "image/png");
      if (req.headers.authorization)
        assert.equal(digest(req.headers.authorization.slice(7)), hash);
      return json(
        uploadStatus,
        uploadStatus === 200
          ? { ok: true }
          : {
              error: {
                code: uploadStatus === 401 ? "unauthorized" : "upload_expired",
              },
            },
      );
    }
    assert.equal(digest(req.headers.authorization.slice(7)), hash);
    if (path === "/api/v1/pairing/status")
      return json(200, { status: "approved", grant_id: grant });
    if (path === "/api/v1/connection") {
      connections++;
      if (revoked) return json(401, { error: { code: "grant_revoked" } });
      return json(200, {
        grant_id: grant,
        scopes: ["journal:write", "media:write", "journal:read-summary"],
        expires: Date.now() + 86400000,
      });
    }
    if (path === "/api/v1/events") {
      assert.equal(req.method, "POST");
      assert(req.headers["idempotency-key"]);
      const value = JSON.parse(body);
      const receipt = () => ({
        event_id: randomUUID(),
        revision: 1,
        source_revision: 1,
        deduplicated: false,
      });
      if (Array.isArray(value)) {
        mcpEvents++;
        return json(200, { results: value.map(receipt) });
      }
      apiEvents++;
      return json(200, receipt());
    }
    if (path === "/api/v1/media/init") {
      const value = JSON.parse(body);
      assert.equal(value.sha256, digest(bytes));
      assert.equal(value.size, bytes.length);
      return json(200, {
        media_id: mediaId,
        upload_id: uploadId,
        put_url: remoteUpload
          ? "https://fixture.r2.cloudflarestorage.com/private-object"
          : origin + "/api/v1/upload/" + uploadId,
      });
    }
    if (path === "/api/v1/media/" + mediaId + "/complete")
      return json(200, { media_id: mediaId });
    if (/^\/api\/v1\/events\/[a-f0-9-]+\/media$/.test(path))
      return json(200, { source_revision: 2 });
    return json(404, { error: { code: "unexpected" } });
  });
  origin = await listen(backend, t);
  const proxy = createServer((req, res) => {
    proxyHits++;
    proxyBearer ||= !!req.headers.authorization;
    res.writeHead(403, { "content-type": "application/json" });
    res.end("{}");
  });
  proxy.on("connect", (req, socket) => {
    proxyHits++;
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    socket.on("data", (chunk) => {
      proxyBearer ||= /Authorization: Bearer /i.test(chunk.toString());
      socket.end(
        "HTTP/1.1 403 Forbidden\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}",
      );
    });
  });
  const proxyURL = await listen(proxy, t);
  const hostile = {
    NODE_USE_ENV_PROXY: "1",
    HTTP_PROXY: proxyURL,
    HTTPS_PROXY: proxyURL,
    ALL_PROXY: proxyURL,
    http_proxy: proxyURL,
    https_proxy: proxyURL,
    all_proxy: proxyURL,
    NO_PROXY: "",
    no_proxy: "",
  };
  const env = {
    ...process.env,
    ...hostile,
    DAYFOLIO_HOME: root,
    DAYFOLIO_URL: origin,
    DAYFOLIO_INBOX: inbox,
  };
  const name = "synthetic proxy guard";
  async function cli(args, input) {
    const child = spawn(
      process.execPath,
      ["scripts/connect-agent.mjs", ...args],
      { env, stdio: ["pipe", "pipe", "pipe"] },
    );
    const chunks = [];
    child.stdout.on("data", (b) => chunks.push(b));
    child.stderr.resume();
    child.stdin.on("error", () => {});
    child.stdin.end(input);
    const [code] = await once(child, "exit");
    const raw = Buffer.concat(chunks).toString();
    return { code, result: raw ? JSON.parse(raw) : null };
  }
  assert.equal((await cli(["connect", name])).result.status, "pending");
  assert.equal((await cli(["connect", name])).result.status, "connected");
  const event = {
    journal_date: date,
    kind: "water",
    source_system: "synthetic",
    source_type: "test",
    external_event_id: randomUUID(),
    raw_text: "synthetic",
    precision: "reported",
    payload: { volume_ml: 123 },
  };
  assert.equal(
    (
      await cli(
        ["api", name, "POST", "events", "local-key"],
        JSON.stringify(event),
      )
    ).code,
    0,
  );
  assert.equal(apiEvents, 1);
  assert.equal(
    (await cli(["upload", name, "image/png", uploadId], bytes)).result.ok,
    true,
  );
  assert.equal(uploads, 1);
  const client = new Client({ name: "synthetic-test", version: "1" });
  t.after(() => client.close());
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["scripts/connect-agent.mjs", "mcp", name],
      env,
      stderr: "pipe",
    }),
  );
  const invoke = async (name, args) => {
    const r = await client.callTool({ name, arguments: args });
    assert(!r.isError, name);
    return JSON.parse(r.content[0].text);
  };
  assert.equal((await invoke("check_connection", {})).grant_id, grant);
  const recorded = await invoke("record_message", {
    message_id: "mcp-synthetic",
    journal_date: date,
    events: [
      {
        kind: "water",
        raw_text: "synthetic",
        payload: { volume_ml: 12 },
        precision: "reported",
        occurred_at: null,
      },
    ],
  });
  assert.equal(mcpEvents, 1);
  const attached = await invoke("attach_image", {
    journal_date: date,
    filename: "fixture.png",
    kind: "photo",
    event_ids: [recorded.results[0].event_id],
  });
  assert.equal(attached.media_id, mediaId);
  assert.equal(uploads, 2);
  const attachArgs = {
    journal_date: date,
    filename: "fixture.png",
    kind: "photo",
    event_ids: [recorded.results[0].event_id],
  };
  remoteUpload = true;
  const rejectedRemote = await client.callTool({
    name: "attach_image",
    arguments: attachArgs,
  });
  assert(rejectedRemote.isError);
  assert.match(rejectedRemote.content[0].text, /不可信的本机上传地址/);
  assert.equal(uploads, 2);
  assert.equal(proxyHits, 0);
  remoteUpload = false;
  uploadStatus = 410;
  const expired = await client.callTool({
    name: "attach_image",
    arguments: attachArgs,
  });
  assert(expired.isError);
  assert.match(expired.content[0].text, /附件上传未确认/);
  assert.equal(uploads, 3);
  assert.equal((await invoke("check_connection", {})).grant_id, grant);
  uploadStatus = 401;
  const ended = await client.callTool({
    name: "attach_image",
    arguments: attachArgs,
  });
  assert(ended.isError);
  assert.equal(JSON.parse(ended.content[0].text).stop_sync, true);
  assert.equal(uploads, 4);
  revoked = true;
  const before = connections;
  const blocked = await client.callTool({
    name: "check_connection",
    arguments: {},
  });
  assert(blocked.isError);
  assert.equal(connections, before);
  await client.close();
  const final = await cli(["api", name, "GET", "connection"]);
  assert.equal(final.result.stop_sync, true);
  assert.notEqual(final.code, 0);
  assert.equal(proxyHits, 0);
  assert.equal(proxyBearer, false);
  assert(
    received.some(
      (x) => x.path === "/api/v1/upload/" + uploadId && x.method === "PUT",
    ),
  );
});
test("direct local transport rejects wrong origin, redirects, oversized frames and timeouts", async (t) => {
  let hits = 0;
  const server = createServer((req, res) => {
    hits++;
    if (req.url === "/api/v1/redirect") {
      res.writeHead(302, { location: "http://127.0.0.1:1/never" });
      res.end();
      return;
    }
    if (req.url === "/api/v1/revoked-slow") {
      res.writeHead(401, { "content-type": "application/json" });
      res.flushHeaders();
      return;
    }
    if (req.url === "/api/v1/revoked-big") {
      res.writeHead(401, { "content-type": "application/json" });
      res.end("x".repeat(2048));
      return;
    }
    if (req.url === "/api/v1/large") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("x".repeat(2048));
      return;
    }
    if (req.url === "/api/v1/declared") {
      res.writeHead(200, { "content-length": 2048 });
      res.end("short");
      return;
    }
    if (req.url === "/api/v1/timeout") return;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
  });
  const origin = await listen(server, t),
    transport = directLoopbackTransport(origin, { maxResponseBytes: 1024 });
  assert.equal(localOrigin(origin + "/"), origin);
  for (const raw of [
    "http://localhost:3000",
    "http://127.1:3000",
    "http://2130706433:3000",
    "http://127.0.0.1:3000/path",
    "http://user@127.0.0.1:3000",
    "https://example.invalid",
    "http://127.0.0.1:80",
  ])
    assert.throws(() => localOrigin(raw));
  for (const path of ["redirect", "large", "declared"])
    await assert.rejects(
      transport(origin + "/api/v1/" + path, {
        method: "GET",
        signal: AbortSignal.timeout(1000),
      }),
    );
  await assert.rejects(
    transport(origin + "/api/v1/timeout", {
      method: "GET",
      signal: AbortSignal.timeout(150),
    }),
  );
  const beforeRevoked = hits;
  const revoked = await agentRequest(origin + "/api/v1/revoked-big", {
    method: "GET",
    transport,
  });
  assert.equal(revoked.response.status, 401);
  assert.equal(hits, beforeRevoked + 1);
  const revokedSlow = await agentRequest(origin + "/api/v1/revoked-slow", {
    method: "GET",
    transport,
    timeout: 150,
  });
  assert.equal(revokedSlow.response.status, 401);
  assert.equal(hits, beforeRevoked + 2);
  const before = hits;
  for (const target of [
    "http://127.0.0.1:1/api/v1/connection",
    origin.replace("127.0.0.1", "127.1") + "/api/v1/connection",
    "https://example.invalid/api/v1/connection",
    origin + "/unapproved",
  ])
    await assert.rejects(transport(target, { method: "GET" }));
  await assert.rejects(
    transport(origin + "/api/v1/events", {
      method: "POST",
      body: "x".repeat(512001),
    }),
  );
  await assert.rejects(
    transport(origin + "/api/v1/upload/" + "A".repeat(43), {
      method: "PUT",
      body: Buffer.alloc(20971521),
    }),
  );
  await assert.rejects(
    transport(origin + "/api/v1/events", { method: "PUT", body: "x" }),
  );
  assert.equal(hits, before);
  assert.equal(
    (
      await transport(origin + "/api/v1/connection", { method: "GET" }).then(
        (r) => r.json(),
      )
    ).ok,
    true,
  );
  await assert.rejects(readBounded([Buffer.alloc(6)], 5));
});

test("hosted MCP preserves signed R2 upload without forwarding API bearer", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "df-hosted-transport-fixture-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const inbox = join(root, "inbox");
  await mkdir(inbox, { mode: 0o700 });
  const bytes = Buffer.from("synthetic hosted R2 image bytes");
  await writeFile(join(inbox, "fixture.png"), bytes);
  const hook = join(root, "fetch-fixture.cjs");
  // All request targets are synthetic; preload intercepts every fetch so no
  // real hosted account or object storage is contacted.
  await writeFile(
    hook,
    `
const assert=require("node:assert/strict");
const base="https://dayfolio.example.invalid";
const storage="https://fixture.r2.cloudflarestorage.com/staging?signed=synthetic";
let uploaded=false;
globalThis.fetch=async (input,options)=>{
 const u=new URL(input);const headers=new Headers(options.headers);
 if(u.href===storage){
   assert.equal(options.method,"PUT");
   assert.equal(options.redirect,"error");
   assert.equal(headers.get("authorization"),null);
   assert.equal(headers.get("content-type"),"image/png");
   assert.equal(Buffer.from(options.body).toString(),"synthetic hosted R2 image bytes");
   uploaded=true;return new Response("",{status:200});
 }
 assert.equal(u.origin,base);
 assert.equal(headers.get("authorization"),"Bearer "+process.env.DAYFOLIO_TOKEN);
 if(u.pathname==="/api/v1/media/init")return Response.json({media_id:"550e8400-e29b-41d4-a716-446655440000",upload_id:"synthetic-stage",put_url:storage});
 if(u.pathname==="/api/v1/media/550e8400-e29b-41d4-a716-446655440000/complete"){assert(uploaded);return Response.json({media_id:"550e8400-e29b-41d4-a716-446655440000"});}
 if(/^\\/api\\/v1\\/events\\/[a-f0-9-]+\\/media$/.test(u.pathname)){assert(uploaded);return Response.json({source_revision:1});}
 throw Error("Unexpected synthetic route");
};
`,
  );
  const client = new Client({ name: "hosted-synthetic", version: "1" });
  t.after(() => client.close());
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["--require", hook, "scripts/agent.mjs"],
      env: {
        ...process.env,
        DAYFOLIO_URL: "https://dayfolio.example.invalid",
        DAYFOLIO_TOKEN: randomBytes(32).toString("base64url"),
        DAYFOLIO_INBOX: inbox,
      },
      stderr: "pipe",
    }),
  );
  const r = await client.callTool({
    name: "attach_image",
    arguments: {
      journal_date: date,
      filename: "fixture.png",
      kind: "photo",
      event_ids: [randomUUID()],
    },
  });
  assert(!r.isError);
  assert.equal(
    JSON.parse(r.content[0].text).media_id,
    "550e8400-e29b-41d4-a716-446655440000",
  );
  await client.close();
});
