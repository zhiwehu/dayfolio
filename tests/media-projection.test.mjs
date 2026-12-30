import test from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:https";
import { request as httpRequest } from "node:http";
import { randomUUID, createHash } from "node:crypto";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import { chromium } from "playwright";
import sharp from "sharp";

const hash = (v) => createHash("sha256").update(v).digest("hex");
const day = "2026-01-12";
const port = String(52000 + Math.floor(Math.random() * 5000));
const base = "http://127.0.0.1:" + port;

test("hosted owner media projection preserves authorization, snapshot and private signed redirects", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "df-media-projection-"));
  const db = join(dir, "synthetic.json"),
    log = join(dir, "queries.jsonl"),
    hook = join(dir, "mock.cjs");
  const ownerId = randomUUID(),
    cookie = randomUUID(),
    agent = randomUUID(),
    mediaId = randomUUID(),
    missing = randomUUID();
  const goodSession = { id: hash(cookie), until: Date.now() + 3600000 };
  const media = (id = mediaId, ready = true) => ({
    id,
    ready,
    kind: "photo",
    filename: "synthetic.png",
    dates: [day],
    journal_date: day,
    mime_type: "image/png",
    size: 100,
    source: "fixture",
    actors: ["owner"],
    sha256: "a".repeat(64),
    received_at: day + "T08:00:00Z",
  });
  const standard = () => ({
    sessions: [goodSession],
    tokens: [
      {
        id: randomUUID(),
        hash: hash(agent),
        expires: Date.now() + 3600000,
        scopes: ["media:write"],
        revoked: false,
      },
    ],
    media: [media()],
    days: {
      [day]: {
        revision: 1,
        events: [],
        comics: [],
        review: null,
        comic_pending: false,
      },
    },
  });
  await writeFile(db, JSON.stringify({ body: standard(), auth: "owner" }));
  await writeFile(log, "");
  // Fake PostgreSQL provides only the exact projection fields; real SQL is
  // independently exercised on a disposable PostgreSQL-compatible engine.
  // Unknown queries or external auth requests fail instead of falling through.
  await writeFile(
    hook,
    `
const Module=require("node:module"),fs=require("node:fs");
const file=process.env.DF_TEST_DB,log=process.env.DF_TEST_LOG;
const emit=(v)=>fs.appendFileSync(log,JSON.stringify(v)+"\\n");
const fake=()=>({begin:async fn=>{
  const state=JSON.parse(fs.readFileSync(file,"utf8"));let scoped=false,dirty=false;
  const sql=async(strings,...values)=>{
    const query=strings.join("?");
    if(query.includes("set_config")){if(values[0]!==process.env.OWNER_AUTH_USER_ID)throw Error("wrong owner");scoped=true;emit({kind:"scope"});return [];}
    if(!scoped)throw Error("unscoped query");
    if(query.includes("hosted_media_projection")){
      if(values.length!==3 || values[2]!==process.env.OWNER_AUTH_USER_ID)throw Error("wrong projection owner");
      const body=state.body, sessions=body.sessions===undefined?[]:body.sessions, media=body.media===undefined?[]:body.media;
      const valid=x=>Array.isArray(x)&&x.every(y=>y!==null&&typeof y==="object"&&!Array.isArray(y));
      const supported=body&&typeof body==="object"&&valid(sessions)&&valid(media);
      const row={supported:Boolean(supported),sessions:Array.isArray(sessions)?sessions.filter(s=>s?.id===values[0]).map(s=>({id:s.id,until:s.until??null})):[],media:null};
      const match=Array.isArray(media)?media.find(m=>m?.id===values[1]):null;
      if(match)row.media={ready:match.ready??null};
      emit({kind:"projection",bytes:Buffer.byteLength(JSON.stringify(row))});
      // Model a delete committing immediately after the shared read snapshot:
      // this request has the old snapshot, the next must observe removal.
      if(state.deleteAfterProjection){const latest=JSON.parse(fs.readFileSync(file));latest.body.media=latest.body.media.filter(m=>m.id!==values[1]);delete latest.deleteAfterProjection;fs.writeFileSync(file,JSON.stringify(latest));}
      return [row];
    }
    if(query.startsWith("select body")){if(values[0]!==process.env.OWNER_AUTH_USER_ID)throw Error("wrong owner");emit({kind:"full",bytes:Buffer.byteLength(JSON.stringify({body:state.body}))});return [{body:structuredClone(state.body)}];}
    if(query.startsWith("update journal.books")){if(values[1]!==process.env.OWNER_AUTH_USER_ID)throw Error("wrong owner");state.body=structuredClone(values[0]);dirty=true;emit({kind:"write"});return [];}
    throw Error("unexpected synthetic query");
  };
  sql.json=x=>x;
  const result=await fn(sql);if(dirty)fs.writeFileSync(file,JSON.stringify(state));return result;
}});
globalThis.__dfMediaPostgres=fake;
Module.registerHooks({resolve(specifier,context,next){if(specifier==="postgres")return {url:"data:text/javascript,export default globalThis.__dfMediaPostgres",shortCircuit:true};return next(specifier,context);}});
const realFetch=globalThis.fetch;
globalThis.fetch=async(url,opts)=>{
 const target=new URL(typeof url==="string"||url instanceof URL?url:url.url);
 if(target.hostname==="example.invalid"){
  if(target.pathname!=="/auth/v1/user")throw Error("unexpected synthetic auth");
  emit({kind:"auth"});
  const state=JSON.parse(fs.readFileSync(file,"utf8"));
  if(new Headers(opts.headers).get("authorization")!=="Bearer "+process.env.DF_TEST_COOKIE||state.auth==="invalid")return Response.json({message:"invalid"},{status:401});
  return Response.json({id:state.auth==="other"?"other-owner":process.env.OWNER_AUTH_USER_ID,email:"synthetic@example.invalid",aud:"authenticated"});
 }
 if(["127.0.0.1","localhost"].includes(target.hostname))return realFetch(url,opts);
 throw Error("synthetic test blocks external fetch");
};
`,
  );
  let proxy,
    origin = "https://dayfolio.example.test";
  if (process.env.DAYFOLIO_TEST_SKIP_BROWSER !== "1") {
    const key = join(dir, "test-tls.key"),
      cert = join(dir, "test-tls.cert");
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
    proxy = createServer(
      { key: await readFile(key), cert: await readFile(cert) },
      (req, res) => {
        const upstream = httpRequest(
          base + req.url,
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
        OWNER_AUTH_USER_ID: ownerId,
        APP_ORIGIN: origin,
        NEXT_PUBLIC_SUPABASE_URL: "https://example.invalid",
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "synthetic",
        R2_BUCKET_NAME: "fixture-bucket",
        R2_ACCOUNT_ID: "fixture",
        R2_ACCESS_KEY_ID: "synthetic-key",
        R2_SECRET_ACCESS_KEY: "synthetic-secret",
        DF_TEST_DB: db,
        DF_TEST_LOG: log,
        DF_TEST_COOKIE: cookie,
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
    if (proxy) {
      proxy.closeAllConnections();
      await new Promise((r) => proxy.close(r));
    }
    await rm(dir, { recursive: true, force: true });
  });
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw Error("start failed");
    if (
      await fetch(base + "/api/v1/health")
        .then((r) => r.ok)
        .catch(() => false)
    )
      break;
    await wait(150);
  }
  const reset = async (body = standard(), extra = {}) => {
    await writeFile(db, JSON.stringify({ body, auth: "owner", ...extra }));
    await writeFile(log, "");
  };
  const trace = async () =>
    (await readFile(log, "utf8"))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map(JSON.parse);
  const req = (id = mediaId, query = "", headers = {}) =>
    fetch(base + "/api/v1/media/" + id + "/access" + query, {
      redirect: "manual",
      headers: { origin, cookie: "df=" + cookie, ...headers },
    });
  const verify = async (res, thumb = false, download = false) => {
    assert.equal(res.status, 307);
    assert.equal(
      res.headers.get("cache-control").replace(/\s+/g, ""),
      "private,no-store",
    );
    const url = new URL(res.headers.get("location"));
    assert.ok(url.hostname.endsWith(".r2.cloudflarestorage.com"));
    assert.ok(
      url.pathname.endsWith(
        "/" + ownerId + "/" + mediaId + (thumb ? "-thumb" : ""),
      ),
    );
    assert.equal(url.searchParams.get("X-Amz-Expires"), "60");
    assert.equal(
      url.searchParams.get("response-cache-control"),
      "private, no-store",
    );
    assert.equal(
      url.searchParams.get("response-content-disposition"),
      download ? "attachment" : "inline",
    );
  };
  await verify(await req(mediaId, "?thumb"), true);
  assert.deepEqual(
    (await trace()).map((x) => x.kind),
    ["scope", "projection", "auth"],
  );
  await reset();
  await verify(await req(mediaId, "?download"), false, true);
  assert.deepEqual(
    (await trace()).map((x) => x.kind),
    ["scope", "projection", "auth"],
  );
  await reset();
  await verify(await req(), false);
  assert.deepEqual(
    (await trace()).map((x) => x.kind),
    ["scope", "projection", "auth"],
  );
  await reset();
  assert.equal((await req(missing)).status, 404);
  assert.deepEqual(
    (await trace()).map((x) => x.kind),
    ["scope", "projection", "auth"],
  );
  await reset();
  assert.equal((await req(mediaId, "", { cookie: "df=unknown" })).status, 401);
  assert.deepEqual(
    (await trace()).map((x) => x.kind),
    ["scope", "projection"],
  );
  await reset();
  assert.equal((await req(mediaId, "", { cookie: "" })).status, 401);
  assert.deepEqual(
    (await trace()).map((x) => x.kind),
    ["scope", "full"],
  );
  await reset();
  assert.equal(
    (await req(mediaId, "", { origin: "https://other.example" })).status,
    403,
  );
  assert.deepEqual(await trace(), []);
  for (const auth of ["invalid", "other"]) {
    await reset(standard(), { auth });
    assert.equal((await req()).status, 401);
    assert.deepEqual(
      (await trace()).map((x) => x.kind),
      ["scope", "projection", "auth"],
    );
  }
  const expired = standard();
  expired.sessions = [{ ...goodSession, until: 1 }];
  await reset(expired);
  assert.equal((await req()).status, 401);
  assert.deepEqual(
    (await trace()).map((x) => x.kind),
    ["scope", "projection"],
  );
  await reset();
  await verify(await req());
  const logout = await fetch(base + "/api/v1/logout", {
    method: "POST",
    headers: {
      origin,
      cookie: "df=" + cookie,
      "content-type": "application/json",
    },
    body: "{}",
  });
  assert.equal(logout.status, 200);
  assert.equal((await req()).status, 401);
  assert.deepEqual(
    (await trace()).map((x) => x.kind),
    [
      "scope",
      "projection",
      "auth",
      "scope",
      "full",
      "auth",
      "write",
      "scope",
      "projection",
    ],
  );
  const noSession = standard();
  delete noSession.sessions;
  await reset(noSession);
  assert.equal((await req()).status, 401);
  const duplicateSession = standard();
  duplicateSession.sessions = [{ ...goodSession, until: 1 }, goodSession];
  await reset(duplicateSession);
  await verify(await req());
  const dup = standard();
  dup.media = [media(mediaId, false), media()];
  await reset(dup);
  assert.equal((await req()).status, 404);
  dup.media.reverse();
  await reset(dup);
  await verify(await req());
  const legacy = standard();
  delete legacy.media;
  await reset(legacy);
  assert.equal((await req()).status, 404);
  const malformed = standard();
  malformed.media = [null, media()];
  await reset(malformed);
  assert.equal((await req()).status, 503);
  assert.deepEqual(
    (await trace()).map((x) => x.kind),
    ["scope", "projection", "scope", "full", "auth"],
  );
  const aliases = standard();
  aliases.media = [{ ...media(mediaId, false), alias: randomUUID() }];
  await reset(aliases);
  assert.equal((await req()).status, 404);
  await reset();
  assert.equal(
    (await req(mediaId, "", { authorization: "Bearer " + agent })).status,
    403,
  );
  assert.deepEqual(
    (await trace()).map((x) => x.kind),
    ["scope", "full"],
  );
  await reset();
  assert.equal(
    (await req(mediaId, "", { authorization: "Bearer unknown" })).status,
    401,
  );
  assert.deepEqual(
    (await trace()).map((x) => x.kind),
    ["scope", "full"],
  );
  await reset();
  assert.equal((await req(missing, "?pdf")).status, 404);
  assert.deepEqual(
    (await trace()).map((x) => x.kind),
    ["scope", "full", "auth"],
  );
  await reset();
  assert.equal((await req("not-a-uuid")).status, 404);
  assert.deepEqual(
    (await trace()).map((x) => x.kind),
    ["scope", "full", "auth"],
  );
  await reset(standard(), { deleteAfterProjection: true });
  await verify(await req());
  assert.equal((await req()).status, 404);
  assert.deepEqual(
    (await trace()).map((x) => x.kind),
    ["scope", "projection", "auth", "scope", "projection", "auth"],
  );
  // Compare exactly the same access request via unknown-query legacy fallback.
  // This is a synthetic in-process adapter measurement, not production latency.
  const measured = [];
  for (const [days, images] of [
    [1, 1],
    [30, 20],
    [365, 2000],
  ]) {
    const body = standard();
    body.days = {};
    for (let i = 0; i < days; i++) {
      const d = new Date(Date.UTC(2025, 0, i + 1)).toISOString().slice(0, 10);
      body.days[d] = {
        revision: 10,
        events: Array.from({ length: 10 }, (_, j) => ({
          id: "fixture-" + i + "-" + j,
          raw_text: "synthetic ".repeat(20),
          payload: { value: j },
        })),
        review: null,
        comics: [],
      };
    }
    body.media = [
      media(),
      ...Array.from({ length: images - 1 }, () => media(randomUUID())),
    ];
    await reset(body);
    const timing = { full: [], projection: [] };
    for (let i = 0; i < 12; i++)
      for (const mode of ["full", "projection"]) {
        const start = performance.now();
        const response = await req(
          mediaId,
          mode === "full" ? "?thumb&legacy-test=1" : "?thumb",
        );
        const elapsed = performance.now() - start;
        await verify(response, true);
        if (i >= 2) timing[mode].push(elapsed);
      }
    const traces = await trace();
    assert.equal(traces.filter((x) => x.kind === "scope").length, 24);
    assert.equal(traces.filter((x) => x.kind === "auth").length, 24);
    assert.equal(traces.filter((x) => x.kind === "projection").length, 12);
    assert.equal(traces.filter((x) => x.kind === "full").length, 12);
    const stats = (mode) => {
      const sorted = timing[mode].sort((a, b) => a - b);
      return {
        bytes: traces.find((x) => x.kind === mode).bytes,
        p50: +sorted[Math.floor(sorted.length * 0.5)].toFixed(2),
        p95: +sorted[Math.ceil(sorted.length * 0.95) - 1].toFixed(2),
      };
    };
    const result = {
      days,
      images,
      full: stats("full"),
      projection: stats("projection"),
    };
    assert.ok(result.projection.bytes < result.full.bytes);
    measured.push(result);
  }
  console.log(
    "SYNTHETIC media projection comparison (bytes returned by adapter; API ms, no external latency):",
    JSON.stringify(measured),
  );
  if (process.env.DAYFOLIO_TEST_SKIP_BROWSER !== "1") {
    const browser = await chromium.launch(
      process.env.DAYFOLIO_TEST_CHROMIUM
        ? { executablePath: process.env.DAYFOLIO_TEST_CHROMIUM }
        : {},
    );
    try {
      const body = standard();
      const image = await sharp({
        create: { width: 24, height: 24, channels: 3, background: "#aacc88" },
      })
        .png()
        .toBuffer();
      body.media = [media(), media(randomUUID()), media(randomUUID())];
      await reset(body);
      for (const viewport of [
        { width: 320, height: 844 },
        { width: 1440, height: 900 },
      ]) {
        const page = await browser.newPage({
          viewport,
          ignoreHTTPSErrors: true,
          serviceWorkers: "block",
        });
        await page
          .context()
          .addCookies([{ name: "df", value: cookie, url: origin }]);
        await page.route("**/*", async (route) => {
          const target = new URL(route.request().url());
          if (
            target.origin === origin &&
            /\/api\/v1\/media\/[^/]+\/access$/.test(target.pathname)
          ) {
            // Exercise the real redirect, but never follow its dummy R2 URL.
            const response = await route.fetch({ maxRedirects: 0 });
            assert.equal(response.status(), 307);
            assert.ok(
              new URL(response.headers().location).hostname.endsWith(
                ".r2.cloudflarestorage.com",
              ),
            );
            return route.fulfill({ contentType: "image/png", body: image });
          }
          if (target.origin === origin) return route.continue();
          return route.abort();
        });
        await page.goto(origin + "/journal/" + day);
        const img = page.locator(".evidence img").first();
        await img.scrollIntoViewIfNeeded();
        await img.waitFor();
        await page.waitForFunction(() =>
          Array.from(document.querySelectorAll(".evidence img")).some(
            (i) => i.complete && i.naturalWidth > 0,
          ),
        );
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth),
          viewport.width,
        );
        await page.close();
      }
      assert.ok(
        (await trace()).filter((x) => x.kind === "projection").length >= 2,
      );
    } finally {
      await browser.close();
    }
  }
});
