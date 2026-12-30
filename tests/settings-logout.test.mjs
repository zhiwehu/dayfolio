import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { createServer } from "node:net";
import { chromium } from "playwright";

test("settings logout below categories, accessible on phone and desktop", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "df-settings-logout-"));
  const listener = createServer();
  await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve));
  const port = String(listener.address().port);
  await new Promise((resolve) => listener.close(resolve));
  const origin = "http://127.0.0.1:" + port;
  const child = spawn(process.execPath, ["scripts/local.mjs"], {
    env: {
      PATH: process.env.PATH,
      HOME: dir,
      DAYFOLIO_HOME: dir,
      PORT: port,
      NEXT_TELEMETRY_DISABLED: "1",
    },
    stdio: "ignore",
  });
  t.after(async () => {
    child.kill("SIGTERM");
    await wait(500);
    await rm(dir, { recursive: true, force: true });
  });
  let ready = false;
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) throw Error("start failed");
    if (
      await fetch(origin + "/api/v1/health")
        .then((r) => r.ok)
        .catch(() => false)
    ) {
      ready = true;
      break;
    }
    await wait(250);
  }
  assert(ready);
  const password = randomUUID();
  const setup = await fetch(origin + "/api/v1/setup", {
    method: "POST",
    headers: { origin, "Content-Type": "application/json" },
    body: JSON.stringify({ password }),
  });
  assert.equal(setup.status, 200);
  const browser = await chromium.launch(
    process.env.DAYFOLIO_TEST_CHROMIUM
      ? { executablePath: process.env.DAYFOLIO_TEST_CHROMIUM }
      : {},
  );
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 320, height: 844 },
    serviceWorkers: "block",
  });
  page.setDefaultTimeout(10000);
  await page.goto(origin + "/journal");
  await page.locator("input[type=password]").fill(password);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await page.locator(".folio").waitFor();
  await page.getByLabel("个人设置").click();
  await page.getByRole("navigation", { name: "设置分类" }).waitFor();
  const logout = page.getByRole("button", { name: "退出登录", exact: true });
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    await page
      .locator(".settings-panel")
      .waitFor({ state: width >= 880 ? "visible" : "detached" });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth),
      width,
    );
    assert.equal(await logout.count(), 1);
    assert(await logout.isVisible());
    assert(
      await logout.evaluate((el) => {
        const b = el.getBoundingClientRect();
        const menu = el.closest(".settings-menu");
        const about = menu
          .querySelector(".settings-about")
          .getBoundingClientRect();
        return (
          el === menu.lastElementChild &&
          b.top >= about.bottom &&
          b.height >= 44 &&
          b.width >= 44
        );
      }),
      "logout is at the bottom and touch-friendly",
    );
  }
  await page.getByRole("link", { name: /账号与安全/ }).click();
  await page
    .getByRole("heading", { name: "账号与安全", exact: true })
    .waitFor();
  assert.equal(await page.locator(".settings-panel .signout").count(), 0);
  assert.equal(await logout.count(), 1);
  await page.setViewportSize({ width: 390, height: 844 });
  await logout.waitFor({ state: "hidden" });
  await page.reload();
  await page
    .getByRole("heading", { name: "账号与安全", exact: true })
    .waitFor();
  await page.getByRole("link", { name: "返回设置" }).click();
  await logout.waitFor();
  await page.goBack();
  await page
    .getByRole("heading", { name: "账号与安全", exact: true })
    .waitFor();
  await page.goForward();
  await logout.waitFor();
  await page.evaluate(() => sessionStorage.setItem("trend", "synthetic"));
  await logout.focus();
  await page.keyboard.press("Enter");
  await page.waitForURL(origin + "/login");
  assert.equal(
    await page.evaluate(() => sessionStorage.getItem("trend")),
    null,
  );
  assert.equal(
    (await page.request.get(origin + "/api/v1/settings")).status(),
    401,
  );
});
