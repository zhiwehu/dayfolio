import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { chromium } from "playwright";

test("cloud login recovery UI validates and never persists credentials", async (t) => {
  const port = String(40000 + Math.floor(Math.random() * 10000));
  const origin = "http://127.0.0.1:" + port;
  const child = spawn(
    process.execPath,
    ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", port],
    {
      // Synthetic cloud login page only. No database, cloud key, network auth or real user.
      env: {
        ...process.env,
        DAYFOLIO_LOCAL: "0",
        DATABASE_URL: "",
        OWNER_AUTH_USER_ID: randomUUID(),
        APP_ORIGIN: origin,
        NEXT_PUBLIC_SUPABASE_URL: "https://example.invalid",
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "synthetic",
        NEXT_TELEMETRY_DISABLED: "1",
      },
      stdio: "ignore",
    },
  );
  t.after(() => child.kill("SIGTERM"));
  let ready = false;
  for (let i = 0; i < 100; i++) {
    if (
      await fetch(origin + "/api/v1/health")
        .then((r) => r.ok)
        .catch(() => false)
    ) {
      ready = true;
      break;
    }
    if (child.exitCode !== null) throw Error("start failed");
    await wait(150);
  }
  assert(ready);
  const setup = await fetch(origin + "/api/v1/setup", {
    method: "POST",
    headers: { origin, "Content-Type": "application/json" },
    body: JSON.stringify({ password: randomUUID() }),
  });
  assert.equal(setup.status, 404);
  for (const path of ["generate", "complete"]) {
    const localRecovery = await fetch(
      origin + "/api/v1/local-recovery/" + path,
      {
        method: "POST",
        headers: { origin, "Content-Type": "application/json" },
        body: JSON.stringify({
          current: randomUUID(),
          code: randomUUID(),
          password: randomUUID(),
        }),
      },
    );
    assert.equal(localRecovery.status, 404);
  }

  // Actual endpoint rejects cross-origin and bearer callers, no provider/network.
  const post = (headers, body) =>
    fetch(origin + "/api/v1/password-recovery/request", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  assert.equal(
    (
      await post(
        { origin: "https://invalid.example" },
        { email: "owner@example.org" },
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await post(
        { origin, authorization: "Bearer synthetic" },
        { email: "owner@example.org" },
      )
    ).status,
    403,
  );
  assert.equal((await post({ origin }, { email: "invalid" })).status, 400);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 320, height: 800 },
    serviceWorkers: "block",
  });
  page.setDefaultTimeout(8000);
  let requests = 0,
    completions = 0;
  const email = "owner@example.org",
    password = randomUUID();
  await page.route("**/api/v1/password-recovery/request", (route) => {
    assert.deepEqual(route.request().postDataJSON(), { email });
    requests++;
    return route.fulfill({ json: { ok: true } });
  });
  await page.route("**/api/v1/password-recovery/complete", (route) => {
    const body = route.request().postDataJSON();
    assert.deepEqual(
      { email: body.email, password: body.password },
      { email, password },
    );
    completions++;
    return body.code === "11111111"
      ? route.fulfill({
          status: 400,
          json: { error: { code: "invalid_recovery_code" } },
        })
      : route.fulfill({ json: { ok: true } });
  });
  await page.goto(origin + "/login");
  await page.getByRole("button", { name: "忘记密码？" }).click();
  assert(await page.locator(".recovery-form .brand").isVisible());
  assert.equal(
    (
      await page.locator(".recovery-steps [aria-current=step]").innerText()
    ).replace(/\s+/g, " "),
    "1 获取验证码",
  );
  await page.getByLabel("登录邮箱").fill(email);
  await page.getByRole("button", { name: "发送验证码" }).click();
  await page.getByLabel("邮箱验证码").waitFor();
  assert(await page.locator(".recovery-form .brand").isVisible());
  assert(await page.locator(".recovery-address").isVisible());
  assert.equal(
    await page.locator(".recovery-form input[type=email]").count(),
    0,
  );
  assert.equal(
    (
      await page.locator(".recovery-steps [aria-current=step]").innerText()
    ).replace(/\s+/g, " "),
    "2 设置密码",
  );
  assert.equal(requests, 1);
  for (const width of [320, 390, 430]) {
    await page.setViewportSize({ width, height: 800 });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth),
      width,
    );
  }
  await page.getByLabel("邮箱验证码").fill("11111111");
  await page.getByLabel("新密码", { exact: true }).fill(password);
  await page.getByLabel("确认新密码").fill(randomUUID());
  await page.getByRole("button", { name: "重置密码" }).click();
  await page.getByText("两次输入的新密码不一致。").waitFor();
  assert.equal(completions, 0);
  await page.getByLabel("确认新密码").fill(password);
  await page.getByRole("button", { name: "重置密码" }).click();
  await page.getByText(/验证码错误/).waitFor();
  assert.equal(completions, 1);
  await page.getByLabel("邮箱验证码").fill("22222222");
  await page.getByRole("button", { name: "重置密码" }).click();
  await page.waitForURL("**/login?changed=password");
  await page.getByText(/登录信息已更新/).waitFor();
  assert.equal(completions, 2);
  assert.equal(
    await page.evaluate(
      (p) => JSON.stringify({ ...localStorage, ...sessionStorage }).includes(p),
      password,
    ),
    false,
  );
});
