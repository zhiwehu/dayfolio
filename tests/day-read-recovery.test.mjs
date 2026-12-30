import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { spawn } from "node:child_process";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { chromium } from "playwright";

test(
  "slow day reads have a bound, retain cached records, retry in place and ignore canceled navigation responses",
  { timeout: 120000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "df-day-read-recovery-"));
    // OS-assigned candidate port and child's own Ready output; don't trust
    // a health response from a different concurrent synthetic server.
    let proc, origin, base;
    const stop = async () => {
      if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
      const exited = new Promise((resolve) => proc.once("exit", resolve));
      proc.kill("SIGTERM");
      await Promise.race([exited, wait(3000)]);
      assert.ok(
        proc.exitCode !== null || proc.signalCode !== null,
        "fixture did not stop",
      );
    };
    t.after(async () => {
      await stop();
      await rm(dir, { recursive: true, force: true });
    });
    let ready = false;
    for (let attempt = 0; attempt < 3 && !ready; attempt++) {
      const listener = createServer();
      await new Promise((resolve, reject) => {
        listener.once("error", reject);
        listener.listen(0, "127.0.0.1", resolve);
      });
      const port = String(listener.address().port);
      await new Promise((resolve) => listener.close(resolve));
      origin = "http://127.0.0.1:" + port;
      base = origin + "/api/v1/";
      proc = spawn(process.execPath, ["scripts/local.mjs"], {
        env: {
          PATH: process.env.PATH,
          HOME: dir,
          DAYFOLIO_HOME: dir,
          PORT: port,
          NEXT_TELEMETRY_DISABLED: "1",
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let ownReady = false,
        collision = false,
        failed = false,
        tail = "";
      proc.once("error", () => {
        failed = true;
      });
      const observe = (chunk) => {
        tail = (tail + chunk.toString()).slice(-2048);
        ownReady ||= /Ready in/.test(tail);
        collision ||= /EADDRINUSE/.test(tail);
      };
      proc.stdout.on("data", observe);
      proc.stderr.on("data", observe);
      for (let i = 0; i < 120; i++) {
        if (
          collision ||
          failed ||
          proc.exitCode !== null ||
          proc.signalCode !== null
        )
          break;
        if (
          ownReady &&
          (await fetch(base + "health", { signal: AbortSignal.timeout(1200) })
            .then((r) => r.ok)
            .catch(() => false))
        ) {
          ready = true;
          break;
        }
        await wait(250);
      }
      if (!ready) {
        await stop();
        if (!collision)
          throw Error("isolated local fixture did not become ready");
      }
    }
    assert.ok(ready, "could not acquire an isolated local fixture port");
    let cookie = "";
    const request = async (path, body) => {
      const r = await fetch(base + path, {
        method: "POST",
        headers: {
          origin,
          "content-type": "application/json",
          cookie,
          "Idempotency-Key": randomUUID(),
        },
        body: JSON.stringify(body),
      });
      assert.equal(r.status, 200, path);
      if (r.headers.get("set-cookie"))
        cookie = r.headers.get("set-cookie").split(";")[0];
      return r.json();
    };
    await request("setup", { password: randomUUID() });
    assert.match(
      await readFile(join(dir, "password.txt"), "utf8"),
      /^scrypt-v1\$/,
    );
    const [a, b, c] = ["2026-01-05", "2026-01-06", "2026-01-07"];
    for (const d of [a, b, c])
      await request("events", {
        journal_date: d,
        kind: "water",
        source_system: "synthetic",
        source_type: "test",
        external_event_id: "synthetic-" + d,
        precision: "reported",
        raw_text: "Synthetic record " + d,
        payload: { volume_ml: 123 },
      });
    const before = JSON.parse(await readFile(join(dir, "book.json"), "utf8"));
    const browser = await chromium.launch({
      headless: true,
      ...(process.env.DAYFOLIO_TEST_CHROMIUM
        ? { executablePath: process.env.DAYFOLIO_TEST_CHROMIUM }
        : {}),
    });
    t.after(() => browser.close());
    const context = await browser.newContext({
      viewport: { width: 320, height: 780 },
    });
    const [name, value] = cookie.split("=");
    await context.addCookies([{ name, value, url: origin }]);
    const page = await context.newPage();
    const planned = new Map(),
      counts = new Map(),
      cancels = [];
    page.on("requestfailed", (r) => {
      if (r.url().includes("/api/v1/days/")) cancels.push(r.url());
    });
    await page.route("**/api/v1/days/*", async (route) => {
      const d = new URL(route.request().url()).pathname.split("/").at(-1);
      counts.set(d, (counts.get(d) ?? 0) + 1);
      const action = planned.get(d);
      if (action) {
        planned.delete(d);
        await action(route);
      } else await route.continue().catch(() => {});
    });
    const hold = (d) => {
      let enter, release, done;
      const entered = new Promise((r) => (enter = r)),
        gate = new Promise((r) => (release = r)),
        completed = new Promise((r) => (done = r));
      planned.set(d, async (route) => {
        enter();
        const status = await gate;
        try {
          if (status === 401)
            await route.fulfill({
              status: 401,
              contentType: "application/json",
              body: JSON.stringify({ error: { code: "unauthorized" } }),
            });
          else if (status === "abort") await route.abort("failed");
          else await route.continue();
        } catch {
        } finally {
          done();
        }
      });
      return {
        entered: Promise.race([
          entered,
          wait(15000, undefined, { ref: false }).then(() => {
            throw Error("expected read did not start: " + d);
          }),
        ]),
        release,
        completed,
      };
    };
    const moment = (d) =>
      page.locator(".moment").filter({ hasText: "Synthetic record " + d });
    const notice = page.locator(".day-read-notice");
    const click = (d) =>
      page.getByRole("button", { name: d, exact: true }).click();
    const overflow = () =>
      page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth,
      );
    await page.goto(origin + "/journal/" + a);
    await moment(a).waitFor();
    await page.clock.install({ time: new Date() });
    console.log("phase: Stalled uncached read");
    // Stalled uncached read times out instead of loading indefinitely.
    const stalled = hold(b);
    await click(b);
    await stalled.entered;
    await page.clock.fastForward(16_000);
    await notice.getByText("暂时无法翻开这一天，请检查网络。").waitFor();
    assert.equal(await moment(a).count(), 0);
    assert.equal(await overflow(), false);
    assert.equal(counts.get(b), 1);
    const nav = await page.evaluate(
      () => performance.getEntriesByType("navigation").length,
    );
    console.log("phase: Recovery in place");
    // Recovery in place: no page reload; delayed old response cannot overwrite.
    await notice.getByRole("button", { name: "重试", exact: true }).click();
    await moment(b).waitFor();
    await notice.waitFor({ state: "hidden" });
    stalled.release(401);
    await stalled.completed;
    assert.equal(page.url(), origin + "/journal/" + b);
    assert.equal(
      await page.evaluate(
        () => performance.getEntriesByType("navigation").length,
      ),
      nav,
    );
    assert.equal(counts.get(b), 2);
    console.log("phase: A real slow success");
    // A real slow success below the deadline is not dropped.
    const slow = hold(c);
    await click(c);
    await slow.entered;
    await page.clock.fastForward(9_000);
    assert.equal(await notice.count(), 0);
    assert.ok(
      await page
        .getByRole("status")
        .filter({ hasText: "翻开手账" })
        .isVisible(),
    );
    slow.release();
    await slow.completed;
    await moment(c).waitFor();
    assert.equal(await notice.count(), 0);
    console.log("phase: Cache remains readable");
    // Cache remains readable while retry fails. Online recovery refreshes and clears note.
    planned.set(b, async (route) => {
      await route.abort("failed");
    });
    await click(b);
    await moment(b).waitFor();
    await notice
      .getByText("暂时无法同步，正在显示上次成功加载的内容。")
      .waitFor();
    assert.equal(await moment(c).count(), 0);
    assert.equal(await overflow(), false);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await notice.waitFor({ state: "hidden" });
    await moment(b).waitFor();
    console.log("phase: Different day during");
    // Different day during a stalled cached fetch: no stale response/401/status.
    const stale = hold(c);
    await click(c);
    await stale.entered;
    const responseA = page.waitForResponse(
      (r) => r.url() === base + "days/" + a && r.ok(),
    );
    await click(a);
    await (await responseA).finished();
    await moment(a).waitFor();
    stale.release(401);
    await stale.completed;
    assert.equal(page.url(), origin + "/journal/" + a);
    assert.equal(await moment(c).count(), 0);
    assert.equal(await notice.count(), 0);
    // Allow the completed new-day response to settle before deliberate
    // focus/visibility bursts (a cached moment alone is not a receipt).
    await page.evaluate(() => Promise.resolve());
    await wait(100);
    assert.ok(
      cancels.some((url) => url.endsWith("/" + c)),
      "navigation canceled its old day read",
    );
    console.log("phase: Focus/visibility");
    // Focus/visibility/online bursts coalesce into one in-flight read.
    const visible = hold(a);
    const previous = counts.get(a) ?? 0;
    await page.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
    await visible.entered;
    await page.evaluate(() => {
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("online"));
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await wait(100);
    assert.equal(counts.get(a), previous + 1);
    visible.release();
    await visible.completed;
    await moment(a).waitFor();
    console.log("phase: Actual offline");
    // Actual offline/online notification and desktop layout.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await notice
      .getByText("暂时无法同步，正在显示上次成功加载的内容。")
      .waitFor();
    assert.equal(await overflow(), false);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await notice.waitFor({ state: "hidden" });
    console.log("phase: Stale read canceled");
    // Stale read canceled while leaving journal entirely.
    const leave = hold(a);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await leave.entered;
    await page.getByRole("button", { name: "个人设置", exact: true }).click();
    await page.waitForURL("**/settings");
    leave.release(401);
    await leave.completed;
    assert.equal(page.url(), origin + "/settings");
    assert.equal(await notice.count(), 0);
    console.log("phase: A current real 401");
    // A current real 401 still redirects to login (not hidden as offline).
    planned.set(b, async (route) =>
      route.fulfill({
        status: 401,
        contentType: "application/json",
        body: JSON.stringify({ error: { code: "unauthorized" } }),
      }),
    );
    await page.goBack();
    await page.waitForURL("**/journal/" + a);
    await click(b);
    await page.waitForURL("**/login");
    assert.ok(
      cancels.some(
        (url) =>
          url.endsWith("/" + b) ||
          url.endsWith("/" + c) ||
          url.endsWith("/" + a),
      ),
    );
    const after = JSON.parse(await readFile(join(dir, "book.json"), "utf8"));
    assert.deepEqual(after.days, before.days);
    assert.deepEqual(after.requests, before.requests);
  },
);
