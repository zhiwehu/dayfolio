import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:https";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import sharp from "sharp";
import {
  reserveHostedUpload,
  uploadLifetimeMs,
  uploadLimits,
} from "../lib/upload-reservations.ts";
import { fullBackupManifest } from "../lib/full-backup.ts";
const MiB = 1024 * 1024,
  secret = () => randomBytes(32).toString("base64url"),
  hash = (x) => createHash("sha256").update(x).digest("hex");
const now = Date.parse("2026-01-12T12:00:00.123Z");
const empty = () => ({
  media: [],
  media_cleanup: [],
  days: {},
  requests: {},
  goals: [],
  periods: [],
  characters: [],
  history: [],
  audit: [],
  tokens: [],
  sessions: [],
  pairings: [],
});
function add(book, actor, bytes = 1, at = now, id = secret()) {
  book.upload_reservations = reserveHostedUpload(book, actor, id, bytes, at);
  return id;
}
const rejected = (fn, status, code) =>
  assert.throws(fn, { status, safe: code });
test("active signed capability reservations enforce independent count/byte limits and survive completion, deletion and revocation", () => {
  const a = randomUUID(),
    b = randomUUID(),
    book = empty();
  const ids = Array.from({ length: 8 }, () => add(book, a));
  // Changing media metadata or deleting it cannot release still-valid URLs.
  book.media = [
    {
      upload_id: ids[0],
      expires: now + uploadLifetimeMs,
      actors: [a],
      size: 1,
      ready: true,
    },
    {
      upload_id: ids[1],
      expires: now + uploadLifetimeMs,
      actors: [a],
      size: 1,
      alias: randomUUID(),
    },
  ];
  for (const flag of ["complete", "deleted", "revoked"]) {
    if (flag === "deleted") {
      book.media = [];
      book.media_cleanup = [
        { key: "staging-" + ids[0], after: now + uploadLifetimeMs + 60000 },
      ];
    }
    if (flag === "revoked") book.tokens = [{ id: a, revoked: true }];
    const prior = structuredClone(book);
    rejected(
      () => reserveHostedUpload(book, a, secret(), 1, now),
      429,
      "upload_reservation_limit",
    );
    assert.deepEqual(book, prior);
  }
  add(book, b);
  assert.equal(book.upload_reservations.length, 9);
  // Canonical reservations expire even if the old staging cleanup grace has
  // not ended. A retained receipt prevents inferring a phantom legacy slot.
  add(book, a, 1, now + uploadLifetimeMs);
  assert.equal(
    book.upload_reservations.filter((x) => x.until > now + uploadLifetimeMs)
      .length,
    1,
  );
  const oldID = hash(ids[0]);
  assert.ok(book.upload_reservations.some((x) => x.key === oldID));
  add(book, a, 1, now + uploadLifetimeMs + 60000);
  assert.ok(!book.upload_reservations.some((x) => x.key === oldID));

  const bytes = empty();
  for (let i = 0; i < 3; i++) add(bytes, a, 20 * MiB);
  add(bytes, a, 4 * MiB);
  rejected(
    () => reserveHostedUpload(bytes, a, secret(), 1, now),
    413,
    "upload_bytes_limit",
  );
  add(bytes, b, 20 * MiB);
  const ownerBytes = empty();
  for (let i = 0; i < 12; i++) add(ownerBytes, "owner", 20 * MiB);
  add(ownerBytes, "owner", 16 * MiB);
  rejected(
    () => reserveHostedUpload(ownerBytes, b, secret(), 1, now),
    413,
    "upload_bytes_limit",
  );

  const ownerCount = empty();
  const agents = Array.from({ length: 4 }, () => randomUUID());
  for (const agent of agents)
    for (let i = 0; i < 8; i++) add(ownerCount, agent);
  assert.equal(ownerCount.upload_reservations.length, uploadLimits.ownerCount);
  rejected(
    () => reserveHostedUpload(ownerCount, randomUUID(), secret(), 1, now),
    429,
    "upload_reservation_limit",
  );
  assert.equal(ownerCount.upload_reservations.length, 32);
  assert.ok(
    ownerCount.upload_reservations.every(
      (r) =>
        Object.keys(r).sort().join(",") === "actor,bytes,key,until" &&
        /^[0-9a-f]{64}$/.test(r.key),
    ),
  );
  assert.ok(
    !Object.hasOwn(fullBackupManifest(ownerCount).book, "upload_reservations"),
  );
});

test("legacy active uploads and deleted staging receipts fail closed, remain portable and expire conservatively", () => {
  const a = randomUUID(),
    b = randomUUID(),
    book = empty();
  book.media = Array.from({ length: 8 }, (_, i) => ({
    upload_id: secret(),
    expires: now + 300000,
    actors: [a, b],
    size: 1,
    ...(i === 0 ? { ready: true } : i === 1 ? { alias: randomUUID() } : {}),
  }));
  rejected(
    () => reserveHostedUpload(book, a, secret(), 1, now),
    429,
    "upload_reservation_limit",
  );
  const accepted = add(book, b);
  assert.equal(book.upload_reservations.length, 9);
  assert.equal(
    book.upload_reservations.find((r) => r.key === hash(accepted)).actor,
    b,
  );
  const old = empty();
  old.media_cleanup = Array.from({ length: 4 }, () => ({
    key: "staging-" + secret(),
    after: now + 360000,
  }));
  rejected(
    () => reserveHostedUpload(old, a, secret(), 1, now),
    413,
    "upload_bytes_limit",
  );
  add(old, "owner");
  assert.equal(
    old.upload_reservations.filter((x) => x.actor === "legacy").length,
    4,
  );
  add(old, a, 1, now + 360000);
  assert.equal(
    old.upload_reservations.filter((x) => x.until > now + 360000).length,
    1,
  );
  const expired = empty();
  expired.media = [
    { upload_id: secret(), expires: 0, actors: [a], size: 20 * MiB },
  ];
  expired.media_cleanup = [{ key: "staging-" + secret(), after: 0 }];
  add(expired, a);
  assert.equal(expired.upload_reservations.length, 1);
  const invalid = empty();
  invalid.media = [{ upload_id: secret(), actors: [a] }];
  rejected(
    () => reserveHostedUpload(invalid, a, secret(), 1, now),
    503,
    "upload_reservation_invalid",
  );
  invalid.media = [];
  invalid.upload_reservations = null;
  rejected(
    () => reserveHostedUpload(invalid, a, secret(), 1, now),
    503,
    "upload_reservation_invalid",
  );
});

test("actual AWS signer binds content length/type and reservation timestamp with dummy credentials", () => {
  const script = `
    import assert from "node:assert/strict";
    import {uploadURL} from "./lib/store.ts";
    const at=${now},id="a".repeat(43);
    const x=new URL(await uploadURL(id,"image/png",12345,at));
    const y=new URL(await uploadURL(id,"image/png",12346,at));
    const z=new URL(await uploadURL(id,"image/jpeg",12345,at));
    assert.equal(x.searchParams.get("X-Amz-SignedHeaders"),"content-length;content-type;host");
    assert.equal(x.searchParams.get("X-Amz-Date"),"20260112T120000Z");
    assert.equal(x.searchParams.get("X-Amz-Expires"),"300");
    assert.notEqual(x.searchParams.get("X-Amz-Signature"),y.searchParams.get("X-Amz-Signature"));
    assert.notEqual(x.searchParams.get("X-Amz-Signature"),z.searchParams.get("X-Amz-Signature"));
  `;
  execFileSync(process.execPath, ["--input-type=module", "-e", script], {
    env: {
      ...process.env,
      DAYFOLIO_LOCAL: "0",
      DATABASE_URL: "postgres://synthetic:synthetic@example.invalid/book",
      OWNER_AUTH_USER_ID: randomUUID(),
      R2_BUCKET_NAME: "fixture",
      R2_ACCOUNT_ID: "fixture",
      R2_ACCESS_KEY_ID: "synthetic",
      R2_SECRET_ACCESS_KEY: "synthetic",
    },
    stdio: "pipe",
  });
});

test("hosted API reservations serialize across two worker processes; complete, alias, delete, revoke and failure preserve them", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "df-upload-limit-"));
  const db = join(dir, "synthetic.json"),
    fault = join(dir, "commit-fault"),
    hook = join(dir, "mock.cjs"),
    lockPath = join(dir, "db-lock");
  const ownerId = randomUUID(),
    session = secret(),
    agentA = secret(),
    agentB = secret(),
    idA = randomUUID(),
    idB = randomUUID(),
    password = "synthetic-fixture-password";
  const png = await sharp({
    create: { width: 24, height: 24, channels: 3, background: "#99aa88" },
  })
    .png()
    .toBuffer();
  const initial = () => ({
    ...empty(),
    sessions: [{ id: hash(session), until: Date.now() + 3600000 }],
    tokens: [
      {
        id: idA,
        name: "Synthetic A",
        hash: hash(agentA),
        scopes: ["media:write"],
        expires: Date.now() + 3600000,
        revoked: false,
      },
      {
        id: idB,
        name: "Synthetic B",
        hash: hash(agentB),
        scopes: ["media:write"],
        expires: Date.now() + 3600000,
        revoked: false,
      },
    ],
  });
  const readState = async () => JSON.parse(await readFile(db, "utf8"));
  const writeState = async (body) =>
    writeFile(db, JSON.stringify({ body, writes: 0 }));
  await writeState(initial());
  // Real SDK request/response shape, but the test hook redirects its synthetic
  // R2 endpoint before networking to this disposable loopback TLS object store.
  const key = join(dir, "test.key"),
    cert = join(dir, "test.cert");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      key,
      "-out",
      cert,
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
    ],
    { stdio: "ignore" },
  );
  const objects = new Map(),
    calls = [];
  const s3 = createServer(
    { key: await readFile(key), cert: await readFile(cert) },
    async (req, res) => {
      const pathname = decodeURIComponent(
        new URL(req.url, "https://fixture").pathname,
      );
      const prefix = "/" + ownerId + "/";
      const pos = pathname.indexOf(prefix);
      if (pos < 0) {
        res.writeHead(403);
        res.end();
        return;
      }
      const name = pathname.slice(pos + prefix.length);
      calls.push({ method: req.method, name });
      if (req.method === "GET") {
        const bytes = objects.get(name);
        if (!bytes) {
          res.writeHead(404, { "content-type": "application/xml" });
          res.end("<Error><Code>NoSuchKey</Code></Error>");
          return;
        }
        res.writeHead(200, {
          "content-type": "image/png",
          "content-length": bytes.length,
          etag: '"fixture"',
        });
        res.end(bytes);
      } else if (req.method === "PUT") {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        objects.set(name, Buffer.concat(chunks));
        res.writeHead(200, { etag: '"fixture"' });
        res.end();
      } else if (req.method === "DELETE") {
        objects.delete(name);
        res.writeHead(204);
        res.end();
      } else {
        res.writeHead(405);
        res.end();
      }
    },
  );
  await new Promise((r) => s3.listen(0, "127.0.0.1", r));
  await writeFile(
    hook,
    `
const Module=require("node:module"),fs=require("node:fs"),https=require("node:https");
const file=process.env.DF_TEST_DB,lockPath=process.env.DF_TEST_LOCK;
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const fake=()=>({begin:async fn=>{
  // Cross-process synthetic owner-row lock, not a process-local queue.
  for(let n=0;;n++){try{fs.mkdirSync(lockPath);break;}catch(e){if(e.code!=="EEXIST"||n>2000)throw e;await wait(5);}}
  try{
    const state=JSON.parse(fs.readFileSync(file,"utf8"));let scoped=false,locked=false,dirty=false;
    const sql=async(strings,...values)=>{
      const query=strings.join("?");
      if(query.includes("set_config")){if(values[0]!==process.env.OWNER_AUTH_USER_ID)throw Error("wrong owner");scoped=true;return [];}
      if(!scoped)throw Error("unscoped query");
      if(query.startsWith("select body")){if(values[0]!==process.env.OWNER_AUTH_USER_ID)throw Error("wrong owner");locked=query.includes("for update");return [{body:structuredClone(state.body)}];}
      if(query.includes("hosted_media_projection")){
        const m=state.body.media.find(x=>x.id===values[1]);
        return [{supported:true,sessions:state.body.sessions.filter(x=>x.id===values[0]),media:m?{ready:m.ready}:null}];
      }
      if(query.startsWith("update journal.books")){
        if(!locked)throw Error("missing owner row lock");
        if(values[1]!==process.env.OWNER_AUTH_USER_ID)throw Error("wrong owner");
        state.body=structuredClone(values[0]);state.writes++;dirty=true;return [];
      }
      throw Error("unexpected synthetic query");
    };
    sql.json=x=>x;
    const result=await fn(sql);
    if(dirty){if(fs.existsSync(process.env.DF_TEST_FAULT)){fs.unlinkSync(process.env.DF_TEST_FAULT);throw Error("synthetic commit failure");}fs.writeFileSync(file,JSON.stringify(state));}
    return result;
  }finally{fs.rmdirSync(lockPath);}
}});
globalThis.__dfReservationPostgres=fake;
Module.registerHooks({resolve(specifier,context,next){if(specifier==="postgres")return {url:"data:text/javascript,export default globalThis.__dfReservationPostgres",shortCircuit:true};return next(specifier,context);}});
const originalRequest=https.request;
https.request=function(options,...args){
  const host=typeof options==="object"?(options.hostname||options.host||""):"";
  if(host.endsWith(".r2.cloudflarestorage.com")){
    return originalRequest.call(this,{...options,hostname:"127.0.0.1",port:Number(process.env.DF_TEST_R2_PORT),rejectUnauthorized:false},...args);
  }
  if(host==="127.0.0.1"||host==="localhost")return originalRequest.call(this,options,...args);
  throw Error("synthetic test blocks external HTTPS");
};
Module.syncBuiltinESMExports();
const realFetch=globalThis.fetch;
const user={id:process.env.OWNER_AUTH_USER_ID,email:"synthetic@example.invalid",aud:"authenticated"};
globalThis.fetch=async(url,opts)=>{
  const target=new URL(typeof url==="string"||url instanceof URL?url:url.url);
  if(target.hostname==="example.invalid"){
    if(target.pathname==="/auth/v1/user"&&new Headers(opts.headers).get("authorization")==="Bearer "+process.env.DF_TEST_SESSION)return Response.json(user);
    if(target.pathname==="/auth/v1/token"){
      const body=JSON.parse(opts.body);
      if(body.password===process.env.DF_TEST_PASSWORD)return Response.json({user,access_token:process.env.DF_TEST_SESSION,refresh_token:"unused",expires_in:3600,token_type:"bearer"});
    }
    return Response.json({message:"invalid"},{status:401});
  }
  if(["127.0.0.1","localhost"].includes(target.hostname))return realFetch(url,opts);
  throw Error("synthetic test blocks external fetch");
};
`,
  );
  const origin = "https://dayfolio.example.test";
  const port1 = String(57000 + Math.floor(Math.random() * 3000)),
    port2 = String(Number(port1) + 3100);
  const launch = (port) =>
    spawn(
      process.execPath,
      [
        "node_modules/next/dist/bin/next",
        "start",
        "-H",
        "127.0.0.1",
        "-p",
        port,
      ],
      {
        env: {
          ...process.env,
          NODE_OPTIONS: "--require=" + hook,
          DF_TEST_DB: db,
          DF_TEST_LOCK: lockPath,
          DF_TEST_FAULT: fault,
          DF_TEST_R2_PORT: String(s3.address().port),
          DF_TEST_SESSION: session,
          DF_TEST_PASSWORD: password,
          DAYFOLIO_LOCAL: "0",
          DATABASE_URL: "postgres://synthetic:synthetic@example.invalid/book",
          OWNER_AUTH_USER_ID: ownerId,
          APP_ORIGIN: origin,
          NEXT_PUBLIC_SUPABASE_URL: "https://example.invalid",
          NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "synthetic",
          R2_BUCKET_NAME: "fixture-bucket",
          R2_ACCOUNT_ID: "fixture",
          R2_ACCESS_KEY_ID: "synthetic-key",
          R2_SECRET_ACCESS_KEY: "synthetic-secret",
          NEXT_TELEMETRY_DISABLED: "1",
        },
        stdio: "inherit",
      },
    );
  const children = [launch(port1), launch(port2)];
  t.after(async () => {
    for (const child of children)
      if (child.exitCode === null) {
        const done = new Promise((r) => child.once("exit", r));
        child.kill("SIGTERM");
        await done;
      }
    s3.closeAllConnections();
    await new Promise((r) => s3.close(r));
    await rm(dir, { recursive: true, force: true });
  });
  for (const [index, port] of [port1, port2].entries()) {
    for (let i = 0; i < 150; i++) {
      if (children[index].exitCode !== null) throw Error("worker start failed");
      if (
        await fetch("http://127.0.0.1:" + port + "/api/v1/health")
          .then((r) => r.ok)
          .catch(() => false)
      )
        break;
      await wait(150);
    }
  }
  const owner = { cookie: "df=" + session },
    bearerA = { authorization: "Bearer " + agentA },
    bearerB = { authorization: "Bearer " + agentB };
  const req = (
    port,
    path,
    body,
    headers = owner,
    method = body === undefined ? "GET" : "POST",
  ) =>
    fetch("http://127.0.0.1:" + port + "/api/v1/" + path, {
      redirect: "manual",
      method,
      headers: { origin, "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const payload = (size = png.length) => ({
    journal_date: "2026-01-12",
    kind: "photo",
    size,
    mime_type: "image/png",
    filename: "synthetic.png",
    source: "fixture",
    sha256: hash(png),
  });
  const init = (port, headers = bearerA, size = png.length) =>
    req(port, "media/init", payload(size), headers);
  const rejects = async (res, status, code) => {
    assert.equal(res.status, status);
    const body = await res.json();
    assert.equal(body.error.code, code);
    assert.equal(Object.hasOwn(body, "put_url"), false);
    assert.equal(Object.hasOwn(body, "upload_id"), false);
  };
  const results = await Promise.all(
    Array.from({ length: 12 }, (_, i) => init(i % 2 ? port1 : port2)),
  );
  const accepted = [];
  for (const res of results) {
    if (res.status === 200) {
      const data = await res.json(),
        url = new URL(data.put_url);
      assert.equal(
        url.searchParams.get("X-Amz-SignedHeaders"),
        "content-length;content-type;host",
      );
      assert.equal(url.searchParams.get("X-Amz-Expires"), "300");
      accepted.push(data);
    } else await rejects(res, 429, "upload_reservation_limit");
  }
  assert.equal(accepted.length, 8);
  let state = await readState();
  assert.equal(state.writes, 8);
  assert.equal(state.body.upload_reservations.length, 8);
  assert.equal(
    new Set(state.body.upload_reservations.map((r) => r.key)).size,
    8,
  );
  assert.ok(
    state.body.upload_reservations.every(
      (r) =>
        r.actor === idA &&
        r.bytes === png.length &&
        accepted.some((x) => hash(x.upload_id) === r.key),
    ),
  );
  assert.deepEqual(calls, []); // signing never contacts the object store
  for (const x of accepted.slice(0, 2))
    objects.set("staging-" + x.upload_id, png);
  const done1 = await req(
    port2,
    "media/" + accepted[0].media_id + "/complete",
    { upload_id: accepted[0].upload_id },
    bearerA,
  );
  assert.equal(done1.status, 200);
  assert.equal((await done1.json()).media_id, accepted[0].media_id);
  const done2 = await req(
    port1,
    "media/" + accepted[1].media_id + "/complete",
    { upload_id: accepted[1].upload_id },
    bearerA,
  );
  assert.equal(done2.status, 200);
  assert.deepEqual(await done2.json(), {
    media_id: accepted[0].media_id,
    deduplicated: true,
  });
  assert.ok(objects.has(accepted[0].media_id + "-thumb"));
  assert.equal((await readState()).body.upload_reservations.length, 8);
  await rejects(await init(port2), 429, "upload_reservation_limit");
  const repeat = await req(
    port2,
    "media/" + accepted[1].media_id + "/complete",
    { upload_id: accepted[1].upload_id },
    bearerA,
  );
  assert.equal(repeat.status, 200);
  assert.equal((await repeat.json()).media_id, accepted[0].media_id);
  const image = await req(
    port2,
    "media/" + accepted[0].media_id + "/access?thumb",
    undefined,
    owner,
  );
  assert.equal(image.status, 307);
  const backup = await req(
    port1,
    "backup/full",
    { email: "synthetic@example.invalid", password, confirm: true },
    owner,
  );
  assert.equal(backup.status, 200);
  const manifest = await backup.json();
  assert.equal(Object.hasOwn(manifest.book, "upload_reservations"), false);
  assert.ok(manifest.book.media.every((m) => !Object.hasOwn(m, "upload_id")));
  // Actual owner deletion invalidates metadata/read, but the staging PUT
  // capabilities remain valid up to expiry and therefore remain reserved.
  const deletion = await req(
    port2,
    "media/" + accepted[0].media_id,
    { email: "synthetic@example.invalid", password, confirm: true },
    owner,
    "DELETE",
  );
  assert.equal(deletion.status, 202);
  assert.equal(
    (
      await req(
        port1,
        "media/" + accepted[0].media_id + "/access",
        undefined,
        owner,
      )
    ).status,
    404,
  );
  assert.equal((await readState()).body.upload_reservations.length, 8);
  await rejects(await init(port1), 429, "upload_reservation_limit");
  const revoke = await req(port1, "tokens/" + idA, {}, owner, "DELETE");
  assert.equal(revoke.status, 200);
  await rejects(await init(port2), 401, "grant_revoked");
  assert.equal((await readState()).body.upload_reservations.length, 8);
  const next = await init(port2, bearerB);
  assert.equal(next.status, 200);
  // A transaction commit failure exposes neither a URL nor the reservation.
  const beforeFault = await readState();
  await writeFile(fault, "fail");
  const failed = await init(port1, bearerB);
  assert.equal(failed.status, 503);
  assert.equal(Object.hasOwn(await failed.json(), "put_url"), false);
  assert.deepEqual(await readState(), beforeFault);
  assert.equal((await init(port2, bearerB)).status, 200);
  // Distinct agents and revoked-grant reservations still compete for the
  // same owner cap across both worker processes. 8 revoked A + 2 active B
  // leave exactly 22 new capabilities, not 32.
  const existing = await readState();
  const extraAgents = Array.from({ length: 4 }, () => ({
    value: secret(),
    id: randomUUID(),
  }));
  for (const { id, value } of extraAgents)
    existing.body.tokens.push({
      id,
      name: "Synthetic extra",
      hash: hash(value),
      scopes: ["media:write"],
      expires: Date.now() + 3600000,
      revoked: false,
    });
  await writeFile(db, JSON.stringify(existing));
  const crossOwner = await Promise.all(
    extraAgents.flatMap(({ value }) =>
      Array.from({ length: 8 }, (_, i) =>
        init(i % 2 ? port1 : port2, { authorization: "Bearer " + value }),
      ),
    ),
  );
  let ownerAccepted = 0;
  for (const res of crossOwner)
    if (res.status === 200) {
      ownerAccepted++;
      await res.json();
    } else await rejects(res, 429, "upload_reservation_limit");
  assert.equal(ownerAccepted, 22);
  const ownerAtCap = await readState();
  assert.equal(ownerAtCap.body.upload_reservations.length, 32);
  assert.equal(
    ownerAtCap.body.upload_reservations.filter((r) => r.actor === idA).length,
    8,
  );
  assert.equal(ownerAtCap.writes, existing.writes + 22);
  await rejects(await init(port2, owner), 429, "upload_reservation_limit");
  // Byte quota is durable, independent of worker-local request rate.
  await writeState(initial());
  for (const [i, size] of [20 * MiB, 20 * MiB, 20 * MiB, 4 * MiB].entries()) {
    assert.equal(
      (await init(i % 2 ? port1 : port2, bearerA, size)).status,
      200,
    );
  }
  const fullBytes = await readState();
  await rejects(await init(port2, bearerA, 1), 413, "upload_bytes_limit");
  assert.deepEqual(await readState(), fullBytes);
  // Age the synthetic canonical permits and media rows to demonstrate that
  // completed or pending entries do not falsely create phantom reservations.
  state = await readState();
  const expiry = Date.now() - 1;
  for (const r of state.body.upload_reservations) r.until = expiry;
  for (const m of state.body.media) m.expires = expiry;
  await writeFile(db, JSON.stringify(state));
  assert.equal((await init(port1, bearerA, 1)).status, 200);
  assert.equal(
    (await readState()).body.upload_reservations.filter(
      (r) => r.until > Date.now(),
    ).length,
    1,
  );
  await writeState(initial());
  const ownerByteResults = await Promise.all(
    Array.from({ length: 14 }, (_, i) =>
      init(i % 2 ? port1 : port2, owner, 20 * MiB),
    ),
  );
  let byteAccepted = 0;
  for (const res of ownerByteResults)
    if (res.status === 200) {
      byteAccepted++;
      await res.json();
    } else await rejects(res, 413, "upload_bytes_limit");
  assert.equal(byteAccepted, 12);
  assert.equal((await init(port1, owner, 16 * MiB)).status, 200);
  const exactOwnerBytes = await readState();
  assert.equal(
    exactOwnerBytes.body.upload_reservations.reduce((n, r) => n + r.bytes, 0),
    256 * MiB,
  );
  await rejects(await init(port2, owner, 1), 413, "upload_bytes_limit");
  assert.deepEqual(await readState(), exactOwnerBytes);
});
