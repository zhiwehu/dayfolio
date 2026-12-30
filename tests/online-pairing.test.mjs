import test from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:https";
import { request as httpRequest } from "node:http";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import { chromium } from "playwright";

const hash = (s) => createHash("sha256").update(s).digest("hex");
const secret = () => randomBytes(32).toString("base64url");
const day = "2026-01-12";

test("hosted pairing requires owner approval, preserves existing grants, limits durable writes and fails closed", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "df-hosted-pair-"));
  const db = join(dir, "synthetic.json"),
    hook = join(dir, "mock.cjs");
  const ownerId = randomUUID(),
    session = secret(),
    old = secret(),
    oldId = randomUUID(),
    oldDay = "2026-01-10";
  await writeFile(
    db,
    JSON.stringify({
      writes: 0,
      body: {
        sessions: [{ id: hash(session), until: Date.now() + 3600000 }],
        tokens: [
          {
            id: oldId,
            hash: hash(old),
            name: "Existing agent",
            scopes: [
              "journal:write",
              "journal:correct",
              "journal:read-summary",
            ],
            summary_dates: [oldDay, "2026-01-09"],
            expires: Date.now() + 86400000,
            revoked: false,
          },
        ],
      },
    }),
  );
  // Actual Next routes/owner scoping with an isolated synthetic PostgreSQL ledger and
  // Supabase getUser response. No actual cloud services, credentials or health data.
  await writeFile(
    hook,
    `
const Module = require("node:module"), fs = require("node:fs"), orig = Module._load;
const file = process.env.DF_TEST_DB;
let queue = Promise.resolve();
const fake = () => ({ begin: async (fn) => {
  const previous = queue; let unlock; queue = new Promise((r) => unlock = r);
  await previous;
  try {
    const state = JSON.parse(fs.readFileSync(file, "utf8")); let dirty = false;
    const sql = async (strings, ...values) => {
      const query = strings.join("?");
      if (query.includes("set_config")) return [];
      if (query.startsWith("select body")) return [{ body: structuredClone(state.body) }];
      if (query.startsWith("update journal.books")) { state.body = structuredClone(values[0]); state.writes++; dirty = true; return []; }
      throw Error("unexpected synthetic query");
    };
    sql.json = (x) => x;
    const result = await fn(sql);
    if (dirty) {
      const fault = file + ".fail";
      if (fs.existsSync(fault)) { fs.unlinkSync(fault); throw Error("synthetic replacement commit failure"); }
      fs.writeFileSync(file, JSON.stringify(state));
    }
    return result;
  } finally { unlock(); }
}});
globalThis.__dfFakePostgres = fake;
Module.registerHooks({ resolve(specifier, context, next) {
  if (specifier === "postgres") return { url: "data:text/javascript,export default globalThis.__dfFakePostgres", shortCircuit: true };
  return next(specifier, context);
}});
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  const target = new URL(typeof url === "string" || url instanceof URL ? url : url.url);
  if (target.hostname === "example.invalid") {
    if (target.pathname === "/auth/v1/user" && new Headers(opts.headers).get("authorization") === "Bearer " + process.env.DF_TEST_SESSION)
      return Response.json({ id: process.env.OWNER_AUTH_USER_ID, email: "owner@example.org", aud: "authenticated" });
    return Response.json({ message: "invalid" }, { status: 401 });
  }
  if (["127.0.0.1", "localhost"].includes(target.hostname)) return realFetch(url, opts);
  throw Error("synthetic test blocks external requests");
};
`,
  );
  // Let the OS bind an available port atomically. Random high ports can collide
  // with concurrent tests or an ephemeral socket, including after a restart.
  let base = "";
  // The browser sees the same, actual HTTPS origin as the route guards. Use a
  // disposable certificate and loopback-only proxy rather than rewriting the
  // browser's protected Origin/Fetch-Metadata headers in Playwright.
  let proxy;
  let origin = "https://dayfolio.example.test";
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
        if (!base) {
          res.writeHead(502);
          res.end();
          return;
        }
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
    await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    origin = "https://127.0.0.1:" + proxy.address().port;
  }
  let child;
  const launch = async () => {
    base = "";
    const launched = (child = spawn(
      process.execPath,
      [
        "node_modules/next/dist/bin/next",
        "start",
        "-H",
        "127.0.0.1",
        "-p",
        "0",
      ],
      {
        env: {
          ...process.env,
          NODE_OPTIONS: "--require=" + hook,
          DF_TEST_DB: db,
          DF_TEST_SESSION: session,
          DAYFOLIO_LOCAL: "0",
          DATABASE_URL: "postgres://synthetic:synthetic@example.invalid/book",
          OWNER_AUTH_USER_ID: ownerId,
          APP_ORIGIN: origin,
          NEXT_PUBLIC_SUPABASE_URL: "https://example.invalid",
          NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "synthetic",
          NEXT_TELEMETRY_DISABLED: "1",
        },
        stdio: ["ignore", "pipe", "inherit"],
      },
    ));
    let output = "";
    launched.stdout.on("data", (chunk) => {
      process.stdout.write(chunk);
      if (child !== launched || base) return;
      output += chunk.toString();
      const address = output.match(/http:\/\/127\.0\.0\.1:(\d+)(?=\s|\x1b)/);
      if (address && Number(address[1]) > 0)
        base = "http://127.0.0.1:" + address[1];
    });
    for (let i = 0; i < 100; i++) {
      if (launched.exitCode !== null) throw Error("start failed");
      if (
        base &&
        (await fetch(base + "/api/v1/health")
          .then((r) => r.ok)
          .catch(() => false))
      )
        return;
      await wait(150);
    }
    throw Error("unready");
  };
  const stop = async () => {
    if (child && child.exitCode === null) {
      const exited = new Promise((r) => child.once("exit", r));
      child.kill("SIGTERM");
      await exited;
    }
  };
  t.after(async () => {
    await stop();
    if (proxy) {
      proxy.closeAllConnections();
      await new Promise((resolve) => proxy.close(resolve));
    }
    await rm(dir, { recursive: true, force: true });
  });
  await launch();
  const req = (
    path,
    body,
    headers = {},
    method = body === undefined ? "GET" : "POST",
  ) =>
    fetch(base + "/api/v1/" + path, {
      method,
      headers: { origin, "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const bearer = (token) => ({ authorization: "Bearer " + token });
  const owner = { cookie: "df=" + session };
  const state = async () => JSON.parse(await readFile(db, "utf8"));
  const modify = async (fn) => {
    const s = await state();
    fn(s.body);
    await writeFile(db, JSON.stringify(s));
  };
  const start = (name, token, headers, replace_grant_id) =>
    req(
      "pairing/start",
      {
        name,
        credential_hash: hash(token),
        ...(replace_grant_id ? { replace_grant_id } : {}),
      },
      headers,
    );
  const status = (id, token) => req("pairing/status", { id }, bearer(token));
  const approve = (id, headers = owner, replace_grant_id) =>
    req(
      "pairing/approve",
      { id, ...(replace_grant_id ? { replace_grant_id } : {}) },
      headers,
    );

  const token = secret();
  assert.equal(
    (await start("Hosted agent", token, { origin: "https://invalid.example" }))
      .status,
    403,
  );
  assert.equal(
    (await start("Hosted agent", token, { "sec-fetch-site": "cross-site" }))
      .status,
    403,
  );
  assert.equal((await start("Hosted agent", token, owner)).status, 403);
  assert.equal((await start("Hosted agent", token, bearer(token))).status, 403);
  const pending = await (await start("Hosted agent", token)).json();
  assert.equal(pending.status, "pending");
  assert.deepEqual(Object.keys(pending).sort(), ["expires", "id", "status"]);
  assert(!JSON.stringify(pending).includes(token));
  const writes = (await state()).writes;
  assert.deepEqual(await (await start("Hosted agent", token)).json(), pending);
  assert.equal((await state()).writes, writes);
  assert.equal((await status(pending.id, secret())).status, 410);
  assert.equal(
    (await (await status(pending.id, token)).json()).status,
    "pending",
  );
  assert.equal((await req("connection", undefined, bearer(token))).status, 401);
  assert.equal(
    (await req("days/" + day, undefined, bearer(token))).status,
    401,
  );
  assert.equal((await approve(pending.id, {})).status, 401);
  assert.equal((await approve(pending.id, bearer(old))).status, 403);
  const settings = await (await req("settings", undefined, owner)).json();
  assert.equal(settings.local, false);
  assert.equal(settings.pairings[0].id, pending.id);
  assert(!JSON.stringify(settings).includes(hash(token)));
  assert(!JSON.stringify(settings).includes(token));
  assert.equal((await req("settings", undefined, bearer(old))).status, 403);

  // Use the synthetic authenticated owner session over the real loopback HTTPS
  // origin. A local certificate is accepted only inside this test context.
  if (process.env.DAYFOLIO_TEST_SKIP_BROWSER !== "1") {
    const browser = await chromium.launch(
      process.env.DAYFOLIO_TEST_CHROMIUM
        ? { executablePath: process.env.DAYFOLIO_TEST_CHROMIUM }
        : {},
    );
    try {
      const page = await browser.newPage({
        serviceWorkers: "block",
        ignoreHTTPSErrors: true,
      });
      const browserContext = page.context();
      await browserContext.addCookies([
        {
          name: "df",
          value: session,
          url: origin,
          secure: true,
          sameSite: "Strict",
        },
      ]);
      await page.goto(origin + "/settings#connection");
      await page
        .getByText("Hosted agent · " + pending.id.slice(0, 8))
        .waitFor();
      const approvalResponse = page.waitForResponse(
        (res) =>
          res.url().endsWith("/api/v1/pairing/approve") &&
          res.request().method() === "POST",
      );
      page.once("dialog", async (dialog) => {
        assert.match(dialog.message(), new RegExp(pending.id.slice(0, 8)));
        await dialog.accept();
      });
      await page.getByRole("button", { name: "允许连接", exact: true }).click();
      const approvedResponse = await approvalResponse;
      assert.equal(
        approvedResponse.status(),
        200,
        "browser approval must succeed: " +
          JSON.stringify(await approvedResponse.json()),
      );
      await page
        .getByText("已允许连接。回到助手的聊天窗口，完成连接检查。")
        .waitFor();
      assert(!(await page.locator("body").innerText()).includes(token));
      await page.getByRole("button", { name: "连接新助手" }).click();
      await page
        .getByPlaceholder("例如：ChatGPT、Grok Bot")
        .fill("Next hosted");
      await page
        .locator("form.pairing-guide")
        .getByRole("button", { name: "复制连接文字", exact: true })
        .click();
      await page.getByText("等待 Next hosted 发起请求 · 自动检查").waitFor();
      assert(!(await page.locator(".pair-key").count()));
    } finally {
      await browser.close();
    }
  } else {
    assert.equal((await approve(pending.id)).status, 200);
  }
  const approved = await (await status(pending.id, token)).json();
  assert.equal(approved.status, "approved");
  assert.equal((await approve(pending.id)).status, 404);
  const connection = await (
    await req("connection", undefined, bearer(token))
  ).json();
  assert.equal(connection.grant_id, approved.grant_id);
  assert.equal((await req("connection", undefined, bearer(old))).status, 200);
  assert.equal(
    (await req("days/" + day, undefined, bearer(token))).status,
    403,
  );

  // Fresh worker receives the same credential only through synthetic secure
  // injection, not through chat or a server-side copy; missing injection fails.
  const worker = (token, event) =>
    new Promise((resolve, reject) => {
      const payload = `const token=process.env.DF_SECURE_TEST_TOKEN;
      if(!token){console.log(JSON.stringify({stopped:true}));process.exit(0)}
      const r=await fetch(process.env.DF_BASE+'/api/v1/'+(process.env.DF_EVENT?'events':'connection'),{
        method:process.env.DF_EVENT?'POST':'GET', headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','Idempotency-Key':'synthetic-fixed-id'},
        body: process.env.DF_EVENT||undefined
      }); console.log(JSON.stringify({status:r.status,data:await r.json()}));`;
      const env = {
        ...process.env,
        NODE_OPTIONS: "",
        DF_BASE: base,
        DF_SECURE_TEST_TOKEN: token || "",
        DF_EVENT: event ? JSON.stringify(event) : "",
      };
      const proc = spawn(
        process.execPath,
        ["--input-type=module", "-e", payload],
        { env, stdio: ["ignore", "pipe", "ignore"] },
      );
      let stdout = "";
      proc.stdout.on("data", (data) => (stdout += data));
      proc.on("error", reject);
      proc.on("exit", (code) =>
        code === 0
          ? resolve(JSON.parse(stdout))
          : reject(Error("worker failed")),
      );
    });
  const initialState = await state();
  assert.deepEqual(await worker(undefined), { stopped: true });
  assert.equal((await state()).writes, initialState.writes);
  assert.equal((await worker(token)).data.grant_id, connection.grant_id);
  const event = {
    journal_date: day,
    source_system: "synthetic",
    source_type: "test",
    external_event_id: randomUUID(),
    precision: "reported",
    raw_text: "synthetic",
    kind: "water",
    payload: { volume_ml: 200 },
  };
  const a = await worker(token, event),
    b = await worker(token, event);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.equal(a.data.event_id, b.data.event_id);
  assert.equal((await state()).body.days[day].events.length, 1);

  // An anonymous start has no active-name oracle. Only owner sees conflict on approval.
  const duplicate = await (await start("Existing agent", secret())).json();
  assert.equal(duplicate.status, "pending");
  assert.equal((await approve(duplicate.id)).status, 409);
  assert.equal((await approve(duplicate.id, owner, oldId)).status, 409);
  assert.equal((await worker(old)).status, 200);
  assert.equal(
    (await req("pairing/deny", { id: duplicate.id }, owner)).status,
    200,
  );
  const denied = secret(),
    deniedRequest = await (await start("Denied", denied)).json();
  assert.equal(
    (await req("pairing/deny", { id: deniedRequest.id }, owner)).status,
    200,
  );
  assert.equal((await status(deniedRequest.id, denied)).status, 410);
  const expiring = secret(),
    expiringRequest = await (await start("Expiring", expiring)).json();
  await modify((b) => {
    b.pairings.find((p) => p.id === expiringRequest.id).expires =
      Date.now() - 1;
  });
  assert.equal((await status(expiringRequest.id, expiring)).status, 410);
  assert.equal((await approve(expiringRequest.id)).status, 404);
  await modify((b) => {
    b.tokens.find((t) => t.id === connection.grant_id).expires = Date.now() - 1;
  });
  assert.equal((await worker(token)).data.error.code, "grant_expired");
  assert.equal(
    (await (await status(pending.id, token)).json()).error.code,
    "grant_expired",
  );
  assert.equal(
    (await req("tokens/" + connection.grant_id, {}, owner, "DELETE")).status,
    200,
  );
  const revoked = await worker(token, event);
  assert.equal(revoked.status, 401);
  assert.equal(revoked.data.error.code, "grant_revoked");
  assert.equal(revoked.data.error.stop_sync, true);
  assert.equal(
    (await (await status(pending.id, token)).json()).error.code,
    "grant_revoked",
  );
  assert.equal((await state()).body.days[day].events.length, 1);
  await stop();
  await launch();
  assert.equal((await worker(token)).data.error.code, "grant_revoked");
  assert.equal((await worker(old)).status, 200);

  // Persistent rate ceiling survives a new server process, even though pending
  // slots are freed by denial; rejected attempts do not mutate the ledger.
  for (let i = (await state()).body.pairing_budget.count; i < 10; i++) {
    const p = await start("Rate synthetic " + i, secret());
    assert.equal(p.status, 200);
    const { id } = await p.json();
    assert.equal((await req("pairing/deny", { id }, owner)).status, 200);
  }
  const before = (await state()).writes;
  const blocked = await start("Overflow", secret());
  assert.equal(blocked.status, 429);
  assert.equal((await blocked.json()).error.code, "pairing_limit");
  assert.equal((await state()).writes, before);

  // Simulate the durable rate window elapsing in the synthetic ledger and a
  // fresh service process. No real grant or clock modified.
  await stop();
  await modify((b) => {
    b.pairing_budget.until = Date.now() - 1;
  });
  await launch();
  const oldEvent = {
    ...event,
    journal_date: oldDay,
    external_event_id: randomUUID(),
  };
  const recordedOld = await worker(old, oldEvent);
  assert.equal(recordedOld.status, 200);
  assert.equal(
    (await req("days/" + oldDay + "/summary", undefined, bearer(old))).status,
    200,
  );
  const oldGrant = (await state()).body.tokens.find((t) => t.id === oldId);
  assert.equal(oldGrant.revoked, false);

  const wrongId = randomUUID(),
    randomTargetToken = secret();
  const randomTargetResponse = await start(
    "Existing agent",
    randomTargetToken,
    undefined,
    wrongId,
  );
  assert.equal(randomTargetResponse.status, 200);
  const randomTarget = await randomTargetResponse.json();
  assert.deepEqual(Object.keys(randomTarget).sort(), [
    "expires",
    "id",
    "status",
  ]);
  assert(!JSON.stringify(randomTarget).includes(wrongId));
  assert.equal((await approve(randomTarget.id, owner, wrongId)).status, 409);
  assert.equal(
    (await req("pairing/deny", { id: randomTarget.id }, owner)).status,
    200,
  );
  const wrongName = await (
    await start("Wrong assistant name", secret(), undefined, oldId)
  ).json();
  assert.deepEqual(Object.keys(wrongName).sort(), ["expires", "id", "status"]);
  assert.equal((await approve(wrongName.id, owner, oldId)).status, 409);
  assert.equal(
    (await req("pairing/deny", { id: wrongName.id }, owner)).status,
    200,
  );

  const deniedReplacementSecret = secret(),
    deniedReplacement = await (
      await start("Existing agent", deniedReplacementSecret, undefined, oldId)
    ).json();
  assert.equal(
    (await req("pairing/deny", { id: deniedReplacement.id }, owner)).status,
    200,
  );
  assert.equal(
    (await status(deniedReplacement.id, deniedReplacementSecret)).status,
    410,
  );
  const expiredReplacementSecret = secret(),
    expiredReplacement = await (
      await start("Existing agent", expiredReplacementSecret, undefined, oldId)
    ).json();
  await modify((b) => {
    b.pairings.find((p) => p.id === expiredReplacement.id).expires =
      Date.now() - 1;
  });
  assert.equal(
    (await approve(expiredReplacement.id, owner, oldId)).status,
    404,
  );
  assert.equal(
    (await status(expiredReplacement.id, expiredReplacementSecret)).status,
    410,
  );
  assert.equal((await worker(old)).status, 200);

  const replacementSecret = secret(),
    replacement = await (
      await start("Existing agent", replacementSecret, undefined, oldId)
    ).json();
  assert.deepEqual(Object.keys(replacement).sort(), [
    "expires",
    "id",
    "status",
  ]);
  assert(!JSON.stringify(replacement).includes(oldId));
  const repeated = await (
    await start("Existing agent", replacementSecret, undefined, oldId)
  ).json();
  assert.deepEqual(repeated, replacement);
  assert.equal(
    (await start("Existing agent", replacementSecret, undefined, randomUUID()))
      .status,
    409,
  );
  const competitorSecret = secret(),
    competitor = await (
      await start("Existing agent", competitorSecret, undefined, oldId)
    ).json();
  assert.equal((await approve(replacement.id)).status, 409);
  assert.equal(
    (await approve(replacement.id, owner, randomUUID())).status,
    409,
  );
  assert.equal((await approve(replacement.id, bearer(old), oldId)).status, 403);
  assert.equal((await worker(old)).status, 200);
  assert.equal(
    (await req("connection", undefined, bearer(replacementSecret))).status,
    401,
  );
  const replacementList = (
    await (await req("settings", undefined, owner)).json()
  ).pairings;
  assert.equal(
    replacementList.find((p) => p.id === replacement.id).replace_grant_id,
    oldId,
  );
  assert(!JSON.stringify(replacementList).includes(hash(replacementSecret)));

  // A failed transaction must leave the original grant and pending request intact.
  await writeFile(db + ".fail", "");
  assert.equal((await approve(replacement.id, owner, oldId)).status, 503);
  assert.equal((await worker(old)).status, 200);
  assert.equal(
    (await (await status(replacement.id, replacementSecret)).json()).status,
    "pending",
  );

  if (process.env.DAYFOLIO_TEST_SKIP_BROWSER !== "1") {
    const browser = await chromium.launch(
      process.env.DAYFOLIO_TEST_CHROMIUM
        ? { executablePath: process.env.DAYFOLIO_TEST_CHROMIUM }
        : {},
    );
    try {
      const page = await browser.newPage({
        serviceWorkers: "block",
        ignoreHTTPSErrors: true,
        viewport: { width: 320, height: 844 },
      });
      const context = page.context();
      await context.addCookies([
        {
          name: "df",
          value: session,
          url: origin,
          secure: true,
          sameSite: "Strict",
        },
      ]);
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      await page.goto(origin + "/settings#connection");
      const grantCard = page
        .locator(".grant")
        .filter({ hasText: "Existing agent" });
      await grantCard
        .getByRole("button", { name: "重新连接", exact: true })
        .click();
      const waiting = page.locator(".pairing-waiting");
      await waiting.waitFor();
      await page.waitForFunction(
        async (id) => (await navigator.clipboard.readText()).includes(id),
        oldId,
      );
      const prompt = await page.evaluate(() => navigator.clipboard.readText());
      assert.match(prompt, /我明确选择重新连接/);
      assert(!prompt.includes(old));
      await waiting.getByRole("button", { name: "助手说无法连接？" }).click();
      assert.match(
        await waiting.innerText(),
        /不保证助手能在下次环境重置后保存凭据/,
      );
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth),
        320,
      );
      const replacementCard = page
        .locator(".pair-step")
        .filter({ hasText: replacement.id.slice(0, 8) });
      await replacementCard.waitFor();
      assert.match(
        await replacementCard.innerText(),
        new RegExp(oldId.slice(0, 8)),
      );
      assert.match(await replacementCard.innerText(), /批准后旧授权立即停止/);
      const approvalResponse = page.waitForResponse(
        (r) =>
          r.url().endsWith("/api/v1/pairing/approve") &&
          r.request().method() === "POST",
      );
      page.once("dialog", async (d) => {
        assert(d.message().includes(oldId.slice(0, 8)));
        assert(d.message().includes(replacement.id.slice(0, 8)));
        await d.accept();
      });
      await replacementCard
        .getByRole("button", { name: "允许替换并连接" })
        .click();
      const response = await approvalResponse;
      assert.equal(
        response.status(),
        200,
        JSON.stringify(await response.json()),
      );
      await page
        .getByText(
          "已允许重新连接，旧授权已停止。回到助手的聊天窗口，完成连接检查。",
        )
        .waitFor();
      const staleCard = page
        .locator(".pair-step")
        .filter({ hasText: competitor.id.slice(0, 8) });
      await staleCard.getByText(/已失效、不匹配或有重复同名连接/).waitFor();
      assert.equal(
        await staleCard
          .getByRole("button", { name: "允许替换并连接" })
          .isDisabled(),
        true,
      );
    } finally {
      await browser.close();
    }
  } else {
    assert.equal((await approve(replacement.id, owner, oldId)).status, 200);
  }
  assert.equal(
    (await (await req("connection", undefined, bearer(old))).json()).error.code,
    "grant_revoked",
  );
  const newConnection = await (
    await req("connection", undefined, bearer(replacementSecret))
  ).json();
  assert.notEqual(newConnection.grant_id, oldId);
  assert.deepEqual(
    [...newConnection.scopes].sort(),
    [...oldGrant.scopes].sort(),
  );
  const newStored = (await state()).body.tokens.find(
    (t) => t.id === newConnection.grant_id,
  );
  assert.deepEqual(newStored.summary_dates, []);
  assert(!("last_used_at" in newStored));
  assert.equal(
    (await (await status(replacement.id, replacementSecret)).json()).grant_id,
    newConnection.grant_id,
  );
  assert.equal(
    (
      await req(
        "days/" + oldDay + "/summary",
        undefined,
        bearer(replacementSecret),
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await req(
        "events/" + recordedOld.data.event_id,
        { expected_revision: 1, payload: { volume_ml: 250 } },
        bearer(replacementSecret),
        "PATCH",
      )
    ).status,
    403,
  );
  assert.equal(
    (await worker(replacementSecret, oldEvent)).data.error.code,
    "external_id",
  );
  assert.equal((await approve(replacement.id, owner, oldId)).status, 404);
  assert.equal((await approve(competitor.id, owner, oldId)).status, 409);
  assert.equal((await status(competitor.id, competitorSecret)).status, 200);
  assert.equal((await worker(replacementSecret)).status, 200);

  // Reset only the synthetic rate clock/process so the independent contention
  // scenarios don't hit the intentional abuse caps.
  await stop();
  await modify((b) => {
    b.pairing_budget.until = Date.now() - 1;
  });
  await launch();
  const createRecorder = async (name) =>
    await (
      await req("tokens", { name, days: 1, scopes: ["journal:write"] }, owner)
    ).json();
  const selectedStale = await createRecorder("Stale target");
  const staleRequest = await (
    await start("Stale target", secret(), undefined, selectedStale.id)
  ).json();
  assert.equal(
    (await req("tokens/" + selectedStale.id, {}, owner, "DELETE")).status,
    200,
  );
  assert.equal(
    (await approve(staleRequest.id, owner, selectedStale.id)).status,
    409,
  );
  const duplicateA = await createRecorder("Duplicate target");
  const duplicateB = await createRecorder("Duplicate target");
  const duplicateRequest = await (
    await start("Duplicate target", secret(), undefined, duplicateA.id)
  ).json();
  assert.equal(
    (await approve(duplicateRequest.id, owner, duplicateA.id)).status,
    409,
  );
  assert.equal((await worker(duplicateA.token)).status, 200);
  assert.equal((await worker(duplicateB.token)).status, 200);
  const contested = await createRecorder("Concurrent target");
  const secrets = [secret(), secret()];
  const requests = await Promise.all(
    secrets.map(async (s) =>
      (await start("Concurrent target", s, undefined, contested.id)).json(),
    ),
  );
  const approvals = await Promise.all(
    requests.map((p) => approve(p.id, owner, contested.id)),
  );
  assert.deepEqual(approvals.map((r) => r.status).sort(), [200, 409]);
  const winner = approvals.findIndex((r) => r.status === 200),
    loser = 1 - winner;
  assert.equal(
    (await worker(contested.token)).data.error.code,
    "grant_revoked",
  );
  assert.equal((await worker(secrets[winner])).status, 200);
  assert.equal((await worker(secrets[loser])).status, 401);
  assert.equal((await worker(replacementSecret)).status, 200);
});

test("local pairing CLI remains compatible and stopped grants never auto-reissue", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "df-local-pair-"));
  const port = String(51000 + Math.floor(Math.random() * 4000)),
    host = "http://127.0.0.1:" + port;
  const child = spawn(process.execPath, ["scripts/local.mjs"], {
    env: { ...process.env, PORT: port, DAYFOLIO_HOME: dir },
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
      await fetch(host + "/api/v1/health")
        .then((r) => r.ok)
        .catch(() => false)
    )
      break;
    await wait(150);
  }
  const password = randomUUID();
  const setup = await fetch(host + "/api/v1/setup", {
    method: "POST",
    headers: { origin: host, "content-type": "application/json" },
    body: JSON.stringify({ password }),
  });
  assert.equal(setup.status, 200);
  const cookie = setup.headers.get("set-cookie").split(";")[0];
  const localReplacement = await fetch(host + "/api/v1/pairing/start", {
    method: "POST",
    headers: { origin: host, "content-type": "application/json" },
    body: JSON.stringify({
      name: "Local replacement",
      credential_hash: hash(secret()),
      replace_grant_id: randomUUID(),
    }),
  });
  assert.equal(localReplacement.status, 400);
  const req = (path, body, method = body === undefined ? "GET" : "POST") =>
    fetch(host + "/api/v1/" + path, {
      method,
      headers: { origin: host, cookie, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const cli = (cmd, name) =>
    new Promise((resolve, reject) => {
      const proc = spawn(
        process.execPath,
        ["scripts/connect-agent.mjs", cmd, name],
        {
          env: { ...process.env, DAYFOLIO_HOME: dir, DAYFOLIO_URL: host },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let out = "";
      proc.stdout.on("data", (x) => (out += x));
      proc.on("error", reject);
      proc.on("exit", (code) =>
        resolve({ code, result: out ? JSON.parse(out) : null }),
      );
    });
  const first = await cli("connect", "Local agent");
  assert.equal(first.result.status, "pending");
  assert.equal((await cli("connect", "Local agent")).result.status, "pending");
  const settings = await (await req("settings")).json();
  const pending = settings.pairings.find((p) =>
    p.id.startsWith(first.result.pairing_id),
  );
  assert.equal((await req("pairing/approve", { id: pending.id })).status, 200);
  assert.equal(
    (await cli("connect", "Local agent")).result.status,
    "connected",
  );
  const grant = (await (await req("settings")).json()).tokens.find(
    (t) => t.name === "Local agent",
  );
  assert.equal((await req("tokens/" + grant.id, {}, "DELETE")).status, 200);
  assert.equal((await cli("connect", "Local agent")).result.stop_sync, true);
  assert.notEqual((await cli("connect", "Local agent")).code, 0);
  assert.notEqual((await cli("start", "Local agent")).code, 0);
  assert.equal((await (await req("settings")).json()).pairings.length, 0);
  const denied = await cli("connect", "Denied local");
  const candidate = (await (await req("settings")).json()).pairings.find((p) =>
    p.id.startsWith(denied.result.pairing_id),
  );
  assert.equal((await req("pairing/deny", { id: candidate.id })).status, 200);
  assert.equal((await cli("connect", "Denied local")).result.stop_sync, true);
  assert.notEqual((await cli("connect", "Denied local")).code, 0);
  assert.equal((await (await req("settings")).json()).pairings.length, 0);
});
