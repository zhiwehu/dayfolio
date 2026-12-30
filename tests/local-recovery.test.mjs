import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { chromium } from "playwright";

test("local password recovery is one-use and survives failed ledger commit and rate-budget restart", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "df-local-recovery-"));
  const listener = createServer();
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const port = listener.address().port;
  await new Promise((resolve) => listener.close(resolve));
  const origin = "http://127.0.0.1:" + port;
  const base = origin + "/api/v1/";
  const hook = join(dir, "fault.cjs");
  await writeFile(
    hook,
    `
const fs=require("node:fs"),p=require("node:fs/promises"),path=require("node:path");
const rename=p.rename;
p.rename=async function(src,dst){
  if(path.dirname(String(dst))===process.env.DAYFOLIO_HOME){
    const marker=path.join(process.env.DAYFOLIO_HOME,"fail-"+path.basename(dst));
    if(fs.existsSync(marker)){fs.unlinkSync(marker);throw Error("synthetic commit failure");}
  }
  return rename.call(this,src,dst);
};
require("node:module").syncBuiltinESMExports();
`,
  );
  let child;
  async function stop() {
    if (child?.exitCode === null) {
      const exited = once(child, "exit");
      child.kill("SIGTERM");
      await exited;
    }
  }
  async function start() {
    child = spawn(process.execPath, ["scripts/local.mjs"], {
      env: {
        ...process.env,
        DAYFOLIO_HOME: dir,
        PORT: String(port),
        NODE_OPTIONS: "--require=" + hook,
      },
      stdio: "ignore",
    });
    for (let i = 0; i < 100; i++) {
      if (child.exitCode !== null) throw Error("synthetic test server failed");
      if (
        await fetch(base + "health")
          .then((r) => r.ok)
          .catch(() => false)
      )
        return;
      await wait(150);
    }
    throw Error("synthetic test server timeout");
  }
  t.after(async () => {
    await stop();
    await rm(dir, { recursive: true, force: true });
  });
  await start();
  const browser = await chromium.launch(
    process.env.DAYFOLIO_TEST_CHROMIUM
      ? {
          executablePath: process.env.DAYFOLIO_TEST_CHROMIUM,
          args: ["--no-sandbox"],
        }
      : {},
  );
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 320, height: 800 },
    serviceWorkers: "block",
  });
  page.setDefaultTimeout(15000);
  const password = randomUUID(),
    newPassword = randomUUID(),
    lastPassword = randomUUID();
  const req = (route, body, headers = {}, method = "POST") =>
    fetch(base + route, {
      method,
      headers: { origin, "content-type": "application/json", ...headers },
      body: method === "GET" ? undefined : JSON.stringify(body),
    });
  const cookieOf = (r) => r.headers.get("set-cookie").split(";")[0];
  const credential = join(dir, "password.txt");
  const getBook = () => readFile(join(dir, "book.json"), "utf8");
  const issue = () =>
    req("local-recovery/generate", { current: password }, { cookie });
  const reset = (code, next = newPassword) =>
    req("local-recovery/complete", { code, password: next });
  await page.goto(origin + "/login");
  await page.getByLabel("设置密码", { exact: true }).fill(password);
  await page.getByLabel("确认密码").fill(password);
  await page.getByLabel(/同时生成找回密码/).check();
  await page.getByRole("button", { name: "设置密码并打开手账" }).click();
  const panel = page.getByLabel("一次性恢复码");
  await panel.waitFor();
  const first = await panel.innerText();
  assert(/^DF-(?:[0-9A-F]{8}-){4}[0-9A-F]{8}$/.test(first));
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth),
      width,
    );
  }
  assert(!(await readFile(credential, "utf8")).includes(first));
  assert.equal(
    await page.evaluate(
      (code) =>
        JSON.stringify({ ...localStorage, ...sessionStorage }).includes(code),
      first,
    ),
    false,
  );
  await page.getByRole("button", { name: "保存好，继续" }).click();
  await page.waitForURL("**/journal");
  const logged = await req("login", { password });
  assert.equal(logged.status, 200);
  const cookie = cookieOf(logged);
  assert.equal(
    (await req("settings", undefined, { cookie }, "GET")).status,
    200,
  );
  assert.equal(
    (await req("local-recovery/generate", { current: password })).status,
    401,
  );
  assert.equal(
    (await req("local-recovery/generate", { current: "incorrect" }, { cookie }))
      .status,
    401,
  );
  assert.equal(
    (
      await req(
        "local-recovery/generate",
        { current: password },
        { cookie, origin: "https://invalid.example" },
      )
    ).status,
    403,
  );
  const rotated = await issue();
  assert.equal(rotated.status, 200);
  assert.match(rotated.headers.get("cache-control"), /no-store/);
  const code = (await rotated.json()).recovery_code;
  assert(code !== first);
  const settings = await req("settings", undefined, { cookie }, "GET");
  const visible = await settings.json();
  assert.equal(visible.localRecoveryEnabled, true);
  assert(!JSON.stringify(visible).includes(code));
  const event = await req(
    "events",
    {
      journal_date: "2026-01-12",
      source_system: "test",
      source_type: "test",
      external_event_id: randomUUID(),
      precision: "reported",
      raw_text: "synthetic",
      kind: "water",
      payload: { volume_ml: 200 },
    },
    { cookie, "Idempotency-Key": randomUUID() },
  );
  assert.equal(event.status, 200);
  const granted = await req(
    "tokens",
    {
      name: "synthetic",
      days: 1,
      scopes: ["journal:write", "journal:read-summary"],
    },
    { cookie },
  );
  assert.equal(granted.status, 200);
  const token = (await granted.json()).token;
  const bearer = { authorization: "Bearer " + token };
  assert.equal((await req("connection", undefined, bearer, "GET")).status, 200);
  assert.equal(
    (await req("local-recovery/generate", { current: password }, bearer))
      .status,
    403,
  );
  const pendingSecret = randomUUID();
  const pairing = await req("pairing/start", {
    name: "synthetic-pending",
    credential_hash: createHash("sha256").update(pendingSecret).digest("hex"),
  });
  assert.equal(pairing.status, 200);
  const pendingId = (await pairing.json()).id;
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVH0AAAAASUVORK5CYII=",
    "base64",
  );
  const pendingUpload = await req(
    "media/init",
    {
      journal_date: "2026-01-12",
      kind: "photo",
      size: png.length,
      mime_type: "image/png",
      filename: "synthetic.png",
      source: "test",
      sha256: createHash("sha256").update(png).digest("hex"),
    },
    { cookie },
  );
  assert.equal(pendingUpload.status, 200);
  const uploadUrl = (await pendingUpload.json()).put_url;
  const portable = await req(
    "backup/full",
    { confirm: true, password },
    { cookie },
  );
  assert.equal(portable.status, 200);
  const exported = await portable.text();
  assert(
    !exported.includes(code) &&
      !exported.includes("local_auth_epoch") &&
      !exported.includes("recovery_code"),
  );
  assert.equal((await reset(first)).status, 400);
  for (let i = 0; i < 4; i++)
    assert.equal((await reset("bad-code")).status, 400);
  assert.equal((await reset(code)).status, 429);
  await stop();
  await start();
  assert.equal((await reset(code)).status, 429);
  // Only the synthetic fixture advances the persisted time budget to avoid 15-minute wait.
  await stop();
  const fields = (await readFile(credential, "utf8")).split("$");
  const meta = JSON.parse(Buffer.from(fields[3], "base64url").toString());
  assert.equal(meta.attempts.count, 5);
  meta.attempts.until = Date.now() - 1000;
  fields[3] = Buffer.from(JSON.stringify(meta)).toString("base64url");
  await writeFile(credential, fields.join("$"), { mode: 0o600 });
  await start();
  const before = await readFile(credential, "utf8");
  const beforeBook = await getBook();
  await writeFile(join(dir, "fail-password.txt"), "");
  assert.equal((await reset(code)).status, 503);
  assert.equal(await readFile(credential, "utf8"), before);
  assert.equal(await getBook(), beforeBook);
  assert.equal(
    (await req("settings", undefined, { cookie }, "GET")).status,
    200,
  );
  assert.equal((await req("connection", undefined, bearer, "GET")).status, 200);
  // Lose response/ledger commit AFTER the durable password file has changed.
  await writeFile(join(dir, "fail-book.json"), "");
  assert.equal((await reset(code)).status, 503);
  assert.equal(await getBook(), beforeBook);
  assert((await readFile(credential, "utf8")) !== before);
  assert.equal(
    (await req("settings", undefined, { cookie }, "GET")).status,
    401,
  );
  assert.equal((await req("connection", undefined, bearer, "GET")).status, 401);
  assert.equal(
    (
      await req(
        "pairing/status",
        { id: pendingId },
        { authorization: "Bearer " + pendingSecret },
      )
    ).status,
    410,
  );
  assert.equal(
    (
      await fetch(uploadUrl, {
        method: "PUT",
        headers: { "content-type": "image/png" },
        body: png,
      })
    ).status,
    403,
  );
  assert.equal((await req("login", { password })).status, 401);
  assert.equal((await reset(code)).status, 400);
  const fresh = await req("login", { password: newPassword });
  assert.equal(fresh.status, 200);
  const freshCookie = cookieOf(fresh);
  const after = JSON.parse(await getBook());
  assert(after.local_auth_epoch);
  assert.equal(after.days["2026-01-12"].events[0].payload.volume_ml, 200);
  assert(after.tokens.every((grant) => grant.revoked));
  assert.equal(after.pairings.length, 0);
  assert.equal(
    (
      await req("settings", undefined, { cookie: freshCookie }, "GET").then(
        (r) => r.json(),
      )
    ).localRecoveryEnabled,
    false,
  );
  // Real login page, owner recovery settings, and recovery page work at phone width.
  await page.context().clearCookies();
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(origin + "/login");
  await page.getByLabel("密码", { exact: true }).fill(newPassword);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await page.waitForURL("**/journal");
  await page.goto(origin + "/settings#account");
  await page.getByRole("button", { name: "设置恢复码", exact: true }).click();
  await page
    .locator(".local-recovery-settings")
    .getByLabel("当前密码")
    .fill(newPassword);
  await page.getByRole("button", { name: "确认并生成恢复码" }).click();
  await page.getByLabel("一次性恢复码").waitFor();
  const finalCode = await page.getByLabel("一次性恢复码").innerText();
  await page.getByRole("button", { name: "保存好，继续" }).click();
  await page.context().clearCookies();
  await page.goto(origin + "/login");
  await page.getByRole("button", { name: "忘记密码？" }).click();
  await page.getByLabel("恢复码", { exact: true }).fill(finalCode);
  await page.getByLabel("新密码", { exact: true }).fill(lastPassword);
  await page.getByLabel("确认新密码").fill(lastPassword);
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth),
    390,
  );
  await page.route("**/api/v1/local-recovery/complete", (route) =>
    route.fulfill({ json: { unexpected: true } }),
  );
  await page.getByRole("button", { name: "重置本机密码" }).click();
  await page.getByText("重置未确认，请先尝试使用新密码登录。").waitFor();
  assert.equal(new URL(page.url()).pathname, "/login");
  await page.unroute("**/api/v1/local-recovery/complete");
  await page.getByRole("button", { name: "重置本机密码" }).click();
  await page.waitForURL("**/login?changed=recovery");
  assert.equal((await req("login", { password: lastPassword })).status, 200);
  assert.equal((await req("login", { password: newPassword })).status, 401);
});
