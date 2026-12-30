import test from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createServer, request as httpRequest } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { chromium } from "playwright";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID, randomBytes, createHash } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { zipSync, strToU8 } from "fflate";
import sharp from "sharp";
const hash = (v) => createHash("sha256").update(v).digest("hex");
const date = "2026-01-12";

test("hosted HTTP restore uses durable owner reservation and conditional private R2; lost DB response keeps committed data", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "df-hosted-restore-")),
    db = join(dir, "book.json"),
    hook = join(dir, "fixture.cjs");
  const owner = randomUUID(),
    cookie = randomUUID(),
    password = randomUUID();
  let origin = "https://dayfolio.example.test";
  const fresh = () => ({
    sessions: [{ id: hash(cookie), until: Date.now() + 3600000 }],
  });
  const reset = async (extra = {}) =>
    writeFile(db, JSON.stringify({ body: fresh(), ...extra }));
  const read = async () => JSON.parse(await readFile(db, "utf8"));
  await reset();
  const objects = new Map(),
    storageCalls = [];
  let rejectPut = 0;
  const storage = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks),
      path = new URL(req.url, "http://localhost").pathname;
    // SDK path includes bucket, and the owner prefix. No external endpoint.
    assert(
      path.startsWith("/fixture-bucket/" + owner + "/") ||
        path.startsWith("/" + owner + "/"),
    );
    const key = path.split("/").at(-1);
    storageCalls.push({
      method: req.method,
      key,
      job: req.headers["x-amz-meta-restore-job"],
    });
    const old = objects.get(key);
    if (req.method === "PUT") {
      assert.equal(req.headers["if-none-match"], "*");
      assert.equal(req.headers["cache-control"], "private, no-store");
      if (old) {
        res.writeHead(412, { "content-type": "application/xml" });
        res.end("<Error><Code>PreconditionFailed</Code></Error>");
        return;
      }
      if (rejectPut > 0 && !--rejectPut) {
        res.writeHead(400, { "content-type": "application/xml" });
        res.end("<Error><Code>InvalidRequest</Code></Error>");
        return;
      }
      const marker = req.headers["x-amz-meta-restore-job"];
      const sha = req.headers["x-amz-meta-sha256"];
      assert(marker && sha === hash(body));
      objects.set(key, {
        body,
        marker,
        sha,
        mime: req.headers["content-type"],
        etag: '"' + hash(body).slice(0, 32) + '"',
      });
      res.writeHead(200, { etag: objects.get(key).etag });
      res.end();
      return;
    }
    if (!old) {
      res.writeHead(404, { "content-type": "application/xml" });
      res.end("<Error><Code>NoSuchKey</Code></Error>");
      return;
    }
    if (req.method === "HEAD" || req.method === "GET") {
      if (req.method === "GET") assert.equal(req.headers["if-match"], old.etag);
      const headers = {
        etag: old.etag,
        "content-type": old.mime,
        "content-length": old.body.length,
        "x-amz-meta-restore-job": old.marker,
        "x-amz-meta-sha256": old.sha,
      };
      if (req.method === "GET")
        headers["content-range"] =
          "bytes 0-" + (old.body.length - 1) + "/" + old.body.length;
      res.writeHead(req.method === "GET" ? 206 : 200, headers);
      res.end(req.method === "GET" ? old.body : undefined);
      return;
    }
    if (req.method === "DELETE") {
      objects.delete(key);
      res.writeHead(204);
      res.end();
      return;
    }
    throw Error("Unexpected synthetic storage method");
  });
  await new Promise((r) => storage.listen(0, "127.0.0.1", r));
  t.after(() => storage.close());
  await writeFile(
    hook,
    `
const Module=require("node:module"),fs=require("node:fs"),https=require("node:https"),http=require("node:http");
const file=process.env.DF_DB;
let queue=Promise.resolve();
const fake=()=>({begin:async fn=>{
 let release;const prior=queue;queue=new Promise(r=>release=r);await prior;
 try{
 const state=JSON.parse(fs.readFileSync(file));let scoped=false,dirty=false;
 const sql=async(strings,...values)=>{
 const q=strings.join("?");
 if(q.includes("set_config")){if(values[0]!==process.env.OWNER_AUTH_USER_ID)throw Error("owner scope");scoped=true;return [];}
 if(!scoped)throw Error("unscoped");
 if(q.startsWith("select body")){if(values[0]!==process.env.OWNER_AUTH_USER_ID)throw Error("wrong owner");return [{body:structuredClone(state.body)}];}
 if(q.startsWith("update journal.books")){if(values[1]!==process.env.OWNER_AUTH_USER_ID)throw Error("wrong owner");state.body=structuredClone(values[0]);dirty=true;return [];}
 throw Error("Unexpected fixture DB query");
 };
 sql.json=x=>x;
 const result=await fn(sql);
 if(dirty){
 const phase=state.body.hosted_restore?.phase;
 if(state.failBefore&&state.failBefore===phase)throw Error("synthetic before ledger commit");
 if(state.concurrentAfterReserve&&phase==="reserved"){state.body.days={"2026-01-13":{events:[],comics:[],revision:0,review:null}};delete state.concurrentAfterReserve;}
 const lose=state.loseAfter&&state.loseAfter===phase;if(lose)delete state.loseAfter;
 fs.writeFileSync(file,JSON.stringify(state));
 if(lose)throw Error("synthetic committed response lost");
 }
 return result;
 }finally{release();}
}});
globalThis.__dfRestorePG=fake;
Module.registerHooks({resolve(specifier,context,next){if(specifier==="postgres")return {url:"data:text/javascript,export default globalThis.__dfRestorePG",shortCircuit:true};return next(specifier,context);}});
const realFetch=globalThis.fetch;
globalThis.fetch=async(url,opts)=>{
 const target=new URL(typeof url==="string"||url instanceof URL?url:url.url);
 if(target.hostname==="example.invalid"){
 if(target.pathname==="/auth/v1/user"){
 if(new Headers(opts.headers).get("authorization")!=="Bearer "+process.env.DF_COOKIE)return Response.json({message:"invalid"},{status:401});
 return Response.json({id:process.env.OWNER_AUTH_USER_ID,email:"synthetic@example.invalid",aud:"authenticated"});
 }
 if(target.pathname==="/auth/v1/token"){
 const body=JSON.parse(opts.body);
 if(body.password!==process.env.DF_PASSWORD||body.email!=="synthetic@example.invalid")return Response.json({message:"invalid"},{status:400});
 return Response.json({access_token:"synthetic-login-token",refresh_token:"synthetic-refresh",expires_in:3600,token_type:"bearer",user:{id:process.env.OWNER_AUTH_USER_ID,email:"synthetic@example.invalid",aud:"authenticated"}});
 }
 throw Error("Unexpected auth request");
 }
 if(target.hostname==="127.0.0.1"||target.hostname==="localhost")return realFetch(url,opts);
 throw Error("External fetch blocked");
};
const oldRequest=https.request;
https.request=function(options,...rest){
 const hostname=typeof options==="object"&&(options.hostname||options.host);
 if(!["fixture.r2.cloudflarestorage.com","fixture-bucket.fixture.r2.cloudflarestorage.com"].includes(hostname)){throw Error("External HTTPS blocked");}
 return http.request({...options,protocol:"http:",hostname:"127.0.0.1",host:"127.0.0.1",port:Number(process.env.DF_R2_PORT),agent:undefined},...rest);
};
Module.syncBuiltinESMExports();
`,
  );
  const port = String(46000 + Math.floor(Math.random() * 3000)),
    base = "http://127.0.0.1:" + port + "/api/v1/";
  let proxy;
  if (process.env.DAYFOLIO_TEST_SKIP_BROWSER !== "1") {
    const key = join(dir, "fixture.key"),
      cert = join(dir, "fixture.cert");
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
        "-addext",
        "subjectAltName=IP:127.0.0.1",
      ],
      { stdio: "ignore" },
    );
    proxy = createHttpsServer(
      { key: await readFile(key), cert: await readFile(cert) },
      (req, res) => {
        const upstream = httpRequest(
          "http://127.0.0.1:" + port + req.url,
          {
            method: req.method,
            headers: {
              ...req.headers,
              "x-forwarded-proto": "https",
              "x-forwarded-host": req.headers.host,
            },
          },
          (response) => {
            res.writeHead(response.statusCode, response.headers);
            response.pipe(res);
          },
        );
        upstream.on("error", () => {
          res.writeHead(502);
          res.end();
        });
        req.pipe(upstream);
      },
    );
    await new Promise((r) => proxy.listen(0, "127.0.0.1", r));
    origin = "https://127.0.0.1:" + proxy.address().port;
  }
  const child = spawn(
    process.execPath,
    ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", port],
    {
      env: {
        ...process.env,
        NODE_OPTIONS: "--require=" + hook,
        DAYFOLIO_LOCAL: "0",
        DATABASE_URL: "postgres://synthetic:synthetic@example.invalid/book",
        OWNER_AUTH_USER_ID: owner,
        APP_ORIGIN: origin,
        NEXT_PUBLIC_SUPABASE_URL: "https://example.invalid",
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "synthetic",
        R2_BUCKET_NAME: "fixture-bucket",
        R2_ACCOUNT_ID: "fixture",
        R2_ACCESS_KEY_ID: "synthetic",
        R2_SECRET_ACCESS_KEY: "synthetic",
        DF_DB: db,
        DF_COOKIE: cookie,
        DF_PASSWORD: password,
        DF_R2_PORT: String(storage.address().port),
        NEXT_TELEMETRY_DISABLED: "1",
      },
      stdio: "inherit",
    },
  );
  t.after(async () => {
    if (child.exitCode === null) {
      const done = new Promise((r) => child.once("exit", r));
      child.kill("SIGTERM");
      await done;
    }
    storage.closeAllConnections();
    if (proxy) {
      proxy.closeAllConnections();
      await new Promise((r) => proxy.close(r));
    }
    await rm(dir, { recursive: true, force: true });
  });
  for (let i = 0; i < 100; i++) {
    assert.equal(child.exitCode, null);
    if (
      await fetch(base + "health")
        .then((r) => r.ok)
        .catch(() => false)
    )
      break;
    await wait(150);
  }
  const id = randomUUID();
  const image = await sharp({
    create: { width: 20, height: 20, channels: 3, background: "#c8ae88" },
  })
    .png()
    .toBuffer();
  const thumb = await sharp(image).webp().toBuffer();
  const event_id = randomUUID(),
    raw = {
      journal_date: date,
      kind: "water",
      source_system: "synthetic",
      source_type: "test",
      external_event_id: "synthetic-" + event_id,
      precision: "reported",
      raw_text: "synthetic",
      payload: { volume_ml: 123 },
    };
  const book = {
    days: {
      [date]: {
        revision: 1,
        events: [
          {
            ...raw,
            id: event_id,
            revision: 1,
            actor: "owner",
            digest: hash(JSON.stringify(raw)),
            media: [id],
          },
        ],
        comics: [],
        review: null,
        comic_pending: false,
      },
    },
    media: [
      {
        id,
        journal_date: date,
        kind: "photo",
        size: image.length,
        mime_type: "image/png",
        filename: "synthetic.png",
        source: "fixture",
        sha256: hash(image),
        received_at: date + "T00:00:00Z",
        dates: [date],
        actors: ["owner"],
        ready: true,
      },
    ],
    requests: {},
    goals: [],
    periods: [],
    characters: [],
    history: [],
    audit: [],
    tokens: [],
    sessions: [],
    pairings: [],
  };
  const entries = {
    "book.json": strToU8(JSON.stringify(book)),
    [id]: image,
    [id + "-thumb"]: thumb,
  };
  const checksums = Object.fromEntries(
    Object.entries(entries).map(([n, v]) => [n, hash(v)]),
  );
  const zip = Buffer.from(
    zipSync(
      { ...entries, "checksums.json": strToU8(JSON.stringify(checksums)) },
      { level: 0 },
    ),
  );
  const sha256 = hash(zip),
    ticket = randomBytes(32).toString("base64url");
  const req = async (path, body, headers = {}) => {
    const response = await fetch(base + path, {
      method: "POST",
      headers: {
        origin,
        cookie: "df=" + cookie,
        "content-type": Buffer.isBuffer(body)
          ? "application/zip"
          : "application/json",
        ...headers,
      },
      body: Buffer.isBuffer(body) ? body : JSON.stringify(body),
    });
    return { status: response.status, ...(await response.json()) };
  };
  const preview = (headers = {}) => req("backup/import-preview", zip, headers);
  const auth = (overrides = {}) =>
    req("backup/import-authorize", {
      sha256,
      ticket,
      password,
      confirm: true,
      ...overrides,
    });
  const restore = () =>
    req("backup/import-restore", zip, { "x-dayfolio-import-ticket": ticket });
  assert.equal((await preview({ cookie: "df=wrong" })).status, 401);
  assert.equal(
    (await preview({ authorization: "Bearer synthetic" })).status,
    403,
  );
  assert.equal((await preview({ origin: "https://other.test" })).status, 403);
  assert.equal((await auth({ password: "wrong" })).status, 401);
  assert.equal((await auth({ overwrite: true })).status, 400);
  assert.equal((await preview()).can_restore, true);
  assert.equal((await auth()).status, 200);
  assert.equal((await read()).body.hosted_restore.phase, "authorized");
  assert.equal(objects.size, 0);
  // Inject before the reservation commits: no storage writes.
  let state = await read();
  state.failBefore = "reserved";
  await writeFile(db, JSON.stringify(state));
  assert.equal((await restore()).status, 503);
  assert.equal(objects.size, 0);
  state = await read();
  delete state.failBefore;
  await writeFile(db, JSON.stringify(state));
  // Partial R2 failure leaves durable reservation and no published ledger.
  rejectPut = 2;
  const partial = await restore();
  assert.equal(partial.status, 503);
  assert.equal(partial.error?.code, "restore_storage");
  state = await read();
  assert.equal(state.body.hosted_restore.phase, "reserved");
  assert.equal(objects.size, 1);
  assert.deepEqual(state.body.days, {});
  state.failBefore = "committed";
  await writeFile(db, JSON.stringify(state));
  assert.equal((await restore()).status, 503);
  state = await read();
  assert.equal(state.body.hosted_restore.phase, "reserved");
  assert.deepEqual(state.body.days, {});
  assert.equal(objects.size, 2);
  delete state.failBefore;
  state.loseAfter = "committed";
  await writeFile(db, JSON.stringify(state));
  assert.equal((await restore()).status, 503);
  state = await read();
  assert.equal(state.body.hosted_restore.phase, "committed");
  assert.equal(objects.size, 2);
  assert.equal(state.body.days[date].events[0].id, event_id);
  assert.deepEqual(
    state.body.sessions,
    fresh().sessions.map((s) => ({
      ...s,
      until: state.body.sessions[0].until,
    })),
  );
  const same = await restore();
  assert.equal(same.status, 200);
  assert(same.ok);
  const historical = await preview();
  assert(historical.already_restored);
  assert(!historical.can_restore);
  const completeBackup = await req("backup/full", {
    email: "synthetic@example.invalid",
    password,
    confirm: true,
  });
  assert.equal(completeBackup.status, 200);
  assert(!Object.hasOwn(completeBackup.book, "hosted_restore"));
  assert(!JSON.stringify(completeBackup).includes(ticket));
  assert.deepEqual(completeBackup.book.sessions, []);
  assert.deepEqual(completeBackup.book.tokens, []);
  assert(!storageCalls.some((c) => c.method === "DELETE"));
  // New, explicitly reset synthetic destination: a competing writer between
  // reservation and staging must win, with no uploaded bytes.
  objects.clear();
  await reset({ concurrentAfterReserve: true });
  assert.equal((await auth()).status, 200);
  const before = storageCalls.length;
  const contested = await restore();
  assert.equal(contested.status, 409);
  assert.equal(contested.error.code, "restore_not_empty");
  assert.equal(storageCalls.length, before);
  assert((await read()).body.days["2026-01-13"]);
  // Pending media is not a fresh destination even without journal days.
  state = { body: { ...fresh(), media: [{ id: randomUUID(), ready: false }] } };
  await writeFile(db, JSON.stringify(state));
  assert.equal((await auth()).status, 409);
  // Failed partial upload has a durable reservation. Owner cleanup after
  // expiry removes only its marked original, not a foreign object's key.
  await reset();
  assert.equal((await auth()).status, 200);
  rejectPut = 2;
  assert.equal((await restore()).status, 503);
  state = await read();
  const job = state.body.hosted_restore;
  assert.equal(job.phase, "reserved");
  assert.equal(objects.size, 1);
  assert.equal(
    (await req("backup/import-cancel", { confirm: true, password })).status,
    409,
  );
  const foreignName = job.files.find((f) => !objects.has(f.name)).name;
  objects.set(foreignName, {
    body: Buffer.from("foreign"),
    marker: randomUUID(),
    sha: hash("foreign"),
    mime: "image/png",
    etag: '"foreign"',
  });
  state.body.hosted_restore.expires = Date.now() - 600000;
  await writeFile(db, JSON.stringify(state));
  assert.equal(
    (
      await req(
        "backup/import-cancel",
        { confirm: true, password },
        { authorization: "Bearer synthetic" },
      )
    ).status,
    403,
  );
  assert.equal(
    (await req("backup/import-cancel", { confirm: true, password: "wrong" }))
      .status,
    401,
  );
  assert.equal(objects.size, 2);
  const cancelled = await req("backup/import-cancel", {
    confirm: true,
    password,
  });
  assert.equal(cancelled.status, 200);
  assert.equal((await read()).body.hosted_restore, undefined);
  assert.equal(objects.size, 1);
  assert(objects.has(foreignName));
  if (proxy) {
    objects.clear();
    await reset();
    const browser = await chromium.launch(
      process.env.DAYFOLIO_TEST_CHROMIUM
        ? { executablePath: process.env.DAYFOLIO_TEST_CHROMIUM }
        : {},
    );
    try {
      const page = await browser.newPage({
        ignoreHTTPSErrors: true,
        viewport: { width: 390, height: 844 },
        serviceWorkers: "block",
      });
      await page.context().addCookies([
        {
          name: "df",
          value: cookie,
          url: origin,
          secure: true,
          sameSite: "Strict",
        },
      ]);
      await page.goto(origin + "/settings#data");
      const panel = page.locator(".backup-import");
      await panel.getByText("导入完整手账", { exact: true }).click();
      await panel.getByText(/线上只可恢复到完全空白/).waitFor();
      const input = panel.locator('input[type="file"]');
      await input.setInputFiles({
        name: "oversize.zip",
        mimeType: "application/zip",
        buffer: Buffer.alloc(3 * 1024 * 1024 + 1),
      });
      await panel.getByText(/线上单次恢复仅支持/).waitFor();
      assert.equal(
        await panel.getByRole("button", { name: "替换当前手账" }).count(),
        0,
      );
      await input.setInputFiles({
        name: "synthetic.zip",
        mimeType: "application/zip",
        buffer: zip,
      });
      await panel.getByText("备份校验通过", { exact: true }).waitFor();
      await panel
        .getByRole("button", { name: "恢复手账", exact: true })
        .click();
      await panel.getByRole("dialog").getByLabel("当前登录密码").fill(password);
      rejectPut = 2;
      await panel
        .getByRole("button", { name: "确认恢复", exact: true })
        .click();
      await panel.getByText(/未能确认结果。请重新选择同一 ZIP/).waitFor();
      assert.equal((await read()).body.hosted_restore.phase, "reserved");
      await input.setInputFiles({
        name: "synthetic.zip",
        mimeType: "application/zip",
        buffer: zip,
      });
      await panel.getByText("备份校验通过", { exact: true }).waitFor();
      await panel
        .getByRole("button", { name: "恢复手账", exact: true })
        .click();
      await panel.getByRole("dialog").getByLabel("当前登录密码").fill(password);
      await panel
        .getByRole("button", { name: "确认恢复", exact: true })
        .click();
      await panel
        .getByText("恢复成功！手账已保存。", { exact: true })
        .waitFor();
      assert.equal((await read()).body.hosted_restore.phase, "committed");
      assert.equal(objects.size, 2);
      // The success message precedes the background settings refresh. Wait for
      // the actual user-facing selector to become enabled before injecting a
      // file into the hidden input (which otherwise bypasses that guard).
      await panel
        .getByRole("button", { name: "选择备份 ZIP", exact: true })
        .click({ trial: true });
      await input.setInputFiles({
        name: "synthetic.zip",
        mimeType: "application/zip",
        buffer: zip,
      });
      await panel
        .getByText("此备份已恢复过，不会重复导入。", { exact: true })
        .waitFor();
      assert.equal(
        await panel
          .getByRole("button", { name: "恢复手账", exact: true })
          .count(),
        0,
      );
      assert.equal(
        await panel.getByRole("button", { name: "替换当前手账" }).count(),
        0,
      );
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth),
        390,
      );
    } finally {
      await browser.close();
    }
  }
});
