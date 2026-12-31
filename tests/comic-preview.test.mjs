import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { chromium } from "playwright";
import sharp from "sharp";

test("comic preview displays promptly, upgrades when needed, and preserves original gallery", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "df-comic-preview-"));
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
  let cookie = "";
  const request = async (path, body) => {
    const res = await fetch(origin + "/api/v1/" + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Origin: origin,
        Cookie: cookie,
        "Idempotency-Key": randomUUID(),
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.headers.get("set-cookie"))
      cookie = res.headers.get("set-cookie").split(";")[0];
    assert.equal(res.status, 200, path);
    return res.json();
  };
  await request("setup", { password });
  const days = ["2025-01-03", "2025-01-04"],
    ids = [];
  for (const [i, day] of days.entries()) {
    const art = await sharp({
      create: {
        width: 1440,
        height: 1800,
        channels: 3,
        background: i ? "#e9c6a3" : "#8899dd",
      },
    })
      .jpeg()
      .toBuffer();
    const event = await request("events", {
      journal_date: day,
      source_system: "synthetic",
      source_type: "conversation",
      external_event_id: "synthetic-comic-" + i,
      kind: "water",
      raw_text: "合成测试记录 " + i,
      payload: { volume_ml: 200 },
      precision: "reported",
    });
    const init = await request("media/init", {
      journal_date: day,
      kind: "comic",
      size: art.length,
      mime_type: "image/jpeg",
      filename: "synthetic.jpg",
      source: "synthetic",
      sha256: createHash("sha256").update(art).digest("hex"),
    });
    assert.equal(
      (
        await fetch(init.put_url, {
          method: "PUT",
          headers: { "Content-Type": "image/jpeg" },
          body: art,
        })
      ).status,
      200,
    );
    const { media_id } = await request("media/" + init.media_id + "/complete", {
      upload_id: init.upload_id,
    });
    const d = await request("days/" + day);
    await request("days/" + day + "/comics", {
      media_id,
      character_version: null,
      source_revision: d.revision,
      generation_source: "synthetic",
      style: "通用插画",
      panels: [
        { time: "", caption: "合成画", linked_event_ids: [event.event_id] },
      ],
    });
    ids.push(media_id);
    assert.equal(
      (await fetch(origin + "/api/v1/media/" + media_id + "/access?thumb"))
        .status,
      401,
    );
    assert.equal(
      (await fetch(origin + "/api/v1/media/" + media_id + "/access")).status,
      401,
    );
  }
  const browser = await chromium.launch(
    process.env.DAYFOLIO_TEST_CHROMIUM
      ? { executablePath: process.env.DAYFOLIO_TEST_CHROMIUM }
      : {},
  );
  t.after(() => browser.close());
  async function pageFor(width, deviceScaleFactor) {
    const p = await browser.newPage({
      viewport: { width, height: 844 },
      deviceScaleFactor,
      serviceWorkers: "block",
    });
    const [name, value] = cookie.split("=");
    await p.context().addCookies([{ name, value, url: origin }]);
    return p;
  }
  const target = (id) => origin + "/api/v1/media/" + id + "/access";
  const p = await pageFor(390, 3);
  const seen = [];
  p.on("request", (r) => seen.push(r.url()));
  let release,
    originalContinued = false,
    frame;
  const gate = new Promise((resolve) => (release = resolve));
  await p.route(target(ids[1]), async (route) => {
    await gate;
    originalContinued = true;
    await route.continue().catch(() => {});
  });
  const originalRequested = p.waitForRequest((r) => r.url() === target(ids[1]));
  try {
    // The deliberately blocked original may start during hydration, before the
    // window load event. Waiting for load would wait for our own unreleased gate.
    await p.goto(origin + "/journal/" + days[1], {
      waitUntil: "domcontentloaded",
    });
    // A delayed 1440x1800 original must not block the exact 480px preview.
    const preview = p.locator(".comic-art img.loaded");
    await preview.waitFor();
    assert.equal(
      await preview.evaluate((x) => x.currentSrc),
      target(ids[1]) + "?thumb",
    );
    await originalRequested;
    assert(seen.includes(target(ids[1])));
    assert.equal(originalContinued, false);
    frame = await p.locator(".comic-art").boundingBox();
  } finally {
    release();
  }
  await p.waitForFunction(
    (url) =>
      document.querySelector(".comic-art img.loaded")?.currentSrc === url,
    target(ids[1]),
  );
  const full = await p.locator(".comic-art").boundingBox();
  assert(
    Math.abs(full.width - frame.width) < 1 &&
      Math.abs(full.height - frame.height) < 1,
  );
  const loaded = await p.locator(".comic-art img.loaded").evaluate((x) => ({
    width: x.naturalWidth,
    height: x.naturalHeight,
    fit: getComputedStyle(x).objectFit,
  }));
  assert.deepEqual(loaded, { width: 1440, height: 1800, fit: "contain" });
  await p.getByLabel("放大漫画").click();
  await p.locator(".viewer img").waitFor();
  assert.equal(
    await p.locator(".viewer img").getAttribute("src"),
    "/api/v1/media/" + ids[1] + "/access",
  );
  await p.getByLabel("关闭", { exact: true }).click();
  await p.unroute(target(ids[1]));
  // Original failed and preview remains usable; switching days never shows an old preview.
  await p.route(target(ids[0]), (r) => r.fulfill({ status: 503 }));
  const failedOriginal = p.waitForResponse(
    (r) => r.url() === target(ids[0]) && r.status() === 503,
  );
  await p.getByLabel("前一天").click();
  await p.waitForFunction(
    (url) =>
      document.querySelector(".comic-art img.loaded")?.currentSrc === url,
    target(ids[0]) + "?thumb",
  );
  await failedOriginal;
  assert.equal(
    await p.locator(".comic-art img.loaded").evaluate((x) => x.currentSrc),
    target(ids[0]) + "?thumb",
  );
  // Navigate away while an original is still in flight. Its completion cannot
  // replace the already selected new day's artwork.
  await p.unroute(target(ids[0]));
  await p.getByLabel("后一天").click();
  await p.waitForFunction(
    (url) =>
      document.querySelector(".comic-art img.loaded")?.currentSrc === url,
    target(ids[1]),
  );
  let releaseOld;
  const oldGate = new Promise((resolve) => (releaseOld = resolve));
  await p.route(target(ids[0]), async (route) => {
    await oldGate;
    await route.continue().catch(() => {});
  });
  const oldRequest = p.waitForRequest((r) => r.url() === target(ids[0]));
  try {
    await p.getByLabel("前一天").click();
    await oldRequest;
    await p.getByLabel("后一天").click();
    await p.waitForFunction(
      (url) =>
        document.querySelector(".comic-art img.loaded")?.currentSrc === url,
      target(ids[1]),
    );
  } finally {
    releaseOld();
  }
  await wait(300);
  assert.equal(
    await p.locator(".comic-art img.loaded").evaluate((x) => x.currentSrc),
    target(ids[1]),
  );
  await p.close();
  // Small 1x display does not request an unneeded original; thumb failure does.
  const small = await pageFor(320, 1);
  const smallRequests = [];
  small.on("request", (r) => smallRequests.push(r.url()));
  await small.goto(origin + "/journal/" + days[1]);
  await small.locator(".comic-art img.loaded").waitFor();
  await wait(300);
  assert(!smallRequests.includes(target(ids[1])));
  await small.route(target(ids[0]) + "?thumb", (r) =>
    r.fulfill({ status: 503 }),
  );
  await small.getByLabel("前一天").click();
  await small.waitForFunction(
    (url) =>
      document.querySelector(".comic-art img.loaded")?.currentSrc === url,
    target(ids[0]),
  );
  assert(smallRequests.includes(target(ids[0])));
});
