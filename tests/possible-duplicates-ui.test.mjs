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

test("owner-only possible duplicate hint keeps every synthetic record and total on mobile and desktop", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "df-duplicate-hint-"));
  const listener = createServer();
  await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve));
  const port = String(listener.address().port);
  await new Promise((resolve) => listener.close(resolve));
  const origin = "http://127.0.0.1:" + port,
    base = origin + "/api/v1/";
  const proc = spawn(process.execPath, ["scripts/local.mjs"], {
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
    proc.kill("SIGTERM");
    await wait(500);
    await rm(dir, { recursive: true, force: true });
  });
  let ready = false;
  for (let i = 0; i < 120; i++) {
    if (proc.exitCode !== null) throw Error("local start failed");
    if (
      await fetch(base + "health")
        .then((r) => r.ok)
        .catch(() => false)
    ) {
      ready = true;
      break;
    }
    await wait(250);
  }
  assert(ready);
  let owner = {};
  const request = async (path, body, headers = owner, expected = 200) => {
    const r = await fetch(base + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        origin,
        "content-type": "application/json",
        "Idempotency-Key": randomUUID(),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    assert.equal(r.status, expected, path);
    if (r.headers.get("set-cookie"))
      owner = { cookie: r.headers.get("set-cookie").split(";")[0] };
    return r.json();
  };
  await request("setup", { password: randomUUID() });
  const grant = async (name) => {
    const r = await request("tokens", {
      name,
      days: 1,
      scopes: ["journal:write", "journal:read-summary", "journal:correct"],
    });
    return { authorization: "Bearer " + r.token };
  };
  const a = await grant("Synthetic A"),
    b = await grant("Synthetic B");
  const date = "2026-01-03",
    otherDate = "2026-01-04";
  const event = (source, id, time, volume, journal_date = date) => ({
    journal_date,
    kind: "water",
    occurred_at: time ? journal_date + "T" + time + "+08:00" : null,
    source_system: source,
    source_type: "test",
    external_event_id: id,
    precision: "reported",
    raw_text: id,
    payload: { volume_ml: volume },
  });
  // Cross-grant, distinct-source possible copies close in time.
  const first = await request(
    "events",
    event("Synthetic A", "first synthetic water", "10:00:00", 300),
    a,
  );
  const second = await request(
    "events",
    event("Synthetic B", "second synthetic water", "10:00:30", 300),
    b,
  );
  // Same-source repeated drinks, equal value/time, at another part of day.
  await request(
    "events",
    event("Synthetic A", "third synthetic water", "11:00:00", 300),
    a,
  );
  await request(
    "events",
    event("Synthetic A", "fourth synthetic water", "11:00:30", 300),
    a,
  );
  // No occurrence time - never compare receipt times.
  await request(
    "events",
    event("Synthetic B", "unknown-time synthetic water", null, 300),
    b,
  );
  await request(
    "events",
    event("Synthetic B", "other measurement synthetic water", "10:00:00", 400),
    b,
  );
  await request(
    "events",
    event(
      "Synthetic A",
      "other-date synthetic water",
      "10:00:00",
      300,
      otherDate,
    ),
    a,
  );
  const day = await request("days/" + date);
  assert.equal(day.events.length, 6);
  assert.equal(
    day.events.reduce((n, e) => n + e.payload.volume_ml, 0),
    1900,
  );
  assert.equal(Object.hasOwn(day, "possible_duplicate_hints"), false);
  await request("days/" + date, undefined, a, 403);
  const summary = await request("days/" + date + "/summary", undefined, a);
  assert.equal(summary.metrics.water, 1900);
  assert.ok(summary.events.some((e) => e.id === first.event_id));
  assert.ok(!summary.events.some((e) => e.id === second.event_id));
  assert.ok(!JSON.stringify(summary).includes("second synthetic water"));
  const before = JSON.parse(await readFile(join(dir, "book.json"), "utf8"));
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.DAYFOLIO_TEST_CHROMIUM
      ? { executablePath: process.env.DAYFOLIO_TEST_CHROMIUM }
      : {}),
  });
  t.after(() => browser.close());
  const [cookieName, cookieValue] = owner.cookie.split("=");
  const context = await browser.newContext({
    viewport: { width: 320, height: 780 },
    deviceScaleFactor: 1,
  });
  await context.addCookies([
    { name: cookieName, value: cookieValue, url: origin },
  ]);
  const page = await context.newPage();
  await page.goto(origin + "/journal/" + date);
  const note = page.locator(".duplicate-note"),
    tags = page.locator(".duplicate-tag");
  await note.waitFor();
  assert.match(await note.innerText(), /有 2 条相近记录/);
  assert.match(await note.innerText(), /全部保留，仍按原记录统计/);
  assert.equal(await tags.count(), 2);
  assert.match(
    await page
      .locator(".moment")
      .filter({ hasText: "first synthetic water" })
      .innerText(),
    /可能重复/,
  );
  assert.match(
    await page
      .locator(".moment")
      .filter({ hasText: "second synthetic water" })
      .innerText(),
    /可能重复/,
  );
  assert.equal(
    await page
      .locator(".moment")
      .filter({ hasText: "third synthetic water" })
      .locator(".duplicate-tag")
      .count(),
    0,
  );
  assert.equal(
    await page
      .locator(".moment")
      .filter({ hasText: "fourth synthetic water" })
      .locator(".duplicate-tag")
      .count(),
    0,
  );
  const overflow = () =>
    page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
  assert.equal(await overflow(), false);
  await page.setViewportSize({ width: 1440, height: 900 });
  assert.equal(await overflow(), false);
  await page.reload();
  await note.waitFor();
  assert.equal(await tags.count(), 2);
  await page.goto(origin + "/journal/" + otherDate);
  await page
    .locator(".moment")
    .filter({ hasText: "other-date synthetic water" })
    .waitFor();
  assert.equal(await note.count(), 0);
  assert.equal(await tags.count(), 0);
  const after = JSON.parse(await readFile(join(dir, "book.json"), "utf8"));
  assert.deepEqual(after.days, before.days);
  assert.deepEqual(after.requests, before.requests);
});
