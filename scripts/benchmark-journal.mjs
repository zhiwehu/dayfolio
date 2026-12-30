// Synthetic local benchmark: run npm run build first, then node scripts/benchmark-journal.mjs.
// A random isolated local journal is created and removed; no private account or server is accessed.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, writeFile, readFile, link, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { createServer } from "node:net";
import { chromium } from "playwright";
import sharp from "sharp";
const directory = await mkdtemp(join(tmpdir(), "df-perf-"));
const listener = createServer();
await new Promise((r) => listener.listen(0, "127.0.0.1", r));
const port = String(listener.address().port);
await new Promise((r) => listener.close(r));
const origin = "http://127.0.0.1:" + port;
const child = spawn(process.execPath, ["scripts/local.mjs"], {
  env: {
    PATH: process.env.PATH,
    HOME: directory,
    DAYFOLIO_HOME: directory,
    PORT: port,
    NEXT_TELEMETRY_DISABLED: "1",
  },
  stdio: "ignore",
});
let browser;
const date = (n) =>
  new Date(Date.now() + 28800000 - n * 86400000).toISOString().slice(0, 10);
const id = (n) => "10000000-0000-4000-8000-" + String(n).padStart(12, "0");
try {
  let ready = false;
  for (let i = 0; i < 120; i++) {
    if (
      await fetch(origin + "/api/v1/health")
        .then((x) => x.ok)
        .catch(() => false)
    ) {
      ready = true;
      break;
    }
    await wait(250);
  }
  assert(ready);
  const password = randomUUID();
  assert.equal(
    (
      await fetch(origin + "/api/v1/setup", {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      })
    ).status,
    200,
  );
  const book = JSON.parse(await readFile(join(directory, "book.json"), "utf8"));
  const w = 1440,
    h = 1800,
    buf = Buffer.alloc(w * h * 3);
  let seed = 1;
  for (let i = 0; i < buf.length; i++) {
    seed = (1664525 * seed + 1013904223) >>> 0;
    buf[i] = ((seed >>> 24) * 0.72 + ((i / 7) % 256) * 0.28) | 0;
  }
  const original = await sharp(buf, {
    raw: { width: w, height: h, channels: 3 },
  })
    .jpeg({ quality: 92 })
    .toBuffer();
  const thumb = await sharp(original)
    .resize(480, 480, { fit: "inside" })
    .webp()
    .toBuffer();
  await writeFile(join(directory, "synthetic-original"), original, {
    mode: 0o600,
  });
  await writeFile(join(directory, "synthetic-thumb"), thumb, { mode: 0o600 });
  const sha256 = createHash("sha256").update(original).digest("hex");
  book.goals = [
    { kind: "water", date: date(90), value: 2400 },
    { kind: "strength", date: date(90), value: 100 },
    { kind: "sleep", date: date(90), value: 25200 },
  ];
  for (let n = 0; n < 90; n++) {
    const d = date(n),
      time = d + "T08:00:00+08:00",
      events = [];
    for (let i = 0; i < 16; i++) {
      const [kind, payload] = [
        ["sleep", { duration_s: 25200 }],
        ["weight", { kg: 67 }],
        ["water", { volume_ml: 300 }],
        ["meal", { meal: "早餐" }],
        ["exercise", { action: "步行", duration_s: 1800 }],
        ["meditation", { duration_s: 900 }],
        ["reading", { duration_s: 1800 }],
        ["water", { volume_ml: 200 }],
      ][i % 8];
      events.push({
        id: id(n * 100 + i + 10000),
        revision: 1,
        media: i === 0 ? [id(n * 10 + 2)] : i === 3 ? [id(n * 10 + 3)] : [],
        journal_date: d,
        timezone: "Asia/Shanghai",
        schema_version: "1.0",
        kind,
        occurred_at: d + "T" + String(i + 6).padStart(2, "0") + ":00:00+08:00",
        received_at: time,
        source_system: "Synthetic",
        source_type: "conversation",
        external_event_id: "synthetic-" + n + "-" + i,
        raw_text: "合成性能测试记录 " + i + "，不是真实健康数据。",
        payload,
        precision: "reported",
        actor: "synthetic",
      });
    }
    for (let m = 1; m <= 3; m++) {
      const key = id(n * 10 + m),
        kind = m === 1 ? "comic" : "original_screenshot";
      book.media.push({
        id: key,
        kind,
        filename: "synthetic-" + n + "-" + m + ".jpg",
        mime_type: "image/jpeg",
        size: original.length,
        sha256,
        source: "Synthetic",
        captured_at: time,
        received_at: time,
        journal_date: d,
        dates: [d],
        actors: ["synthetic"],
        ready: true,
      });
      await link(join(directory, "synthetic-original"), join(directory, key));
      await link(
        join(directory, "synthetic-thumb"),
        join(directory, key + "-thumb"),
      );
    }
    book.days[d] = {
      events,
      revision: 16,
      comic_pending: false,
      comics: [
        {
          media_id: id(n * 10 + 1),
          generation_source: "Synthetic",
          style: "合成示意",
          character_version: null,
          source_revision: 16,
          panels: [
            { time: "", caption: "合成漫画", linked_event_ids: [events[0].id] },
          ],
        },
      ],
      review: {
        title: "合成测试日记",
        daily_summary: "性能测试样例，不是真实健康数据。",
        reflection: "合成内容",
        next_steps: "合成内容",
        source_revision: 16,
      },
    };
  }
  await writeFile(join(directory, "book.json"), JSON.stringify(book), {
    mode: 0o600,
  });
  console.log(
    JSON.stringify({
      fixture: {
        days: 90,
        records: 1440,
        media: 270,
        originalBytes: original.length,
        thumbBytes: thumb.length,
        bookBytes: Buffer.byteLength(JSON.stringify(book)),
      },
    }),
  );
  browser = await chromium.launch({
    ...(process.env.DAYFOLIO_TEST_CHROMIUM
      ? { executablePath: process.env.DAYFOLIO_TEST_CHROMIUM }
      : {}),
  });
  const stats = [];
  for (const width of [390, 1440]) {
    const context = await browser.newContext({
      viewport: { width, height: 844 },
      deviceScaleFactor: width === 390 ? 3 : 1,
      serviceWorkers: "block",
    });
    const p = await context.newPage();
    p.on("pageerror", (e) => console.log("PAGEERROR", e.message));
    p.on("response", (r) => {
      if (r.status() >= 400)
        console.log("HTTP", r.status(), new URL(r.url()).pathname);
    });
    p.setDefaultTimeout(40000);
    const cdp = await context.newCDPSession(p);
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: 80,
      downloadThroughput: 3_000_000 / 8,
      uploadThroughput: 1_500_000 / 8,
    });
    const responses = [];
    let phase = "login";
    const req = new Map();
    cdp.on("Network.requestWillBeSent", (e) =>
      req.set(e.requestId, { url: e.request.url, phase }),
    );
    cdp.on("Network.loadingFinished", (e) => {
      if (req.has(e.requestId))
        responses.push({ ...req.get(e.requestId), bytes: e.encodedDataLength });
    });
    await p.goto(origin + "/journal");
    await p.waitForLoadState("networkidle");
    await p.getByLabel("密码", { exact: true }).fill(password);
    await p.getByRole("button", { name: "登录", exact: true }).waitFor();
    phase = "first";
    let start = performance.now();
    await p.getByRole("button", { name: "登录", exact: true }).click();
    await p
      .locator(".folio")
      .waitFor()
      .catch(async (e) => {
        console.log("UI", p.url(), await p.locator("body").innerText());
        throw e;
      });
    const firstText = performance.now() - start;
    await p.locator('img[alt="今日漫画"].loaded').waitFor();
    const firstComic = performance.now() - start;
    const firstSrc = await p
      .locator('img[alt="今日漫画"]')
      .evaluate((x) => x.currentSrc);
    await p.waitForFunction(() => {
      const x = document.querySelector('img[alt="今日漫画"].loaded');
      return !!x && !new URL(x.currentSrc).searchParams.has("thumb");
    });
    const firstFull = performance.now() - start;
    const geometry = await p.locator('img[alt="今日漫画"]').evaluate((x) => ({
      width: x.getBoundingClientRect().width,
      height: x.getBoundingClientRect().height,
      naturalWidth: x.naturalWidth,
      naturalHeight: x.naturalHeight,
      dpr: devicePixelRatio,
    }));
    await wait(700);
    phase = "switch";
    start = performance.now();
    await p.getByRole("button", { name: "前一天", exact: true }).click();
    await p.locator(".folio").waitFor();
    await p.waitForFunction(
      (d) =>
        location.pathname.endsWith(d) &&
        !!document.querySelector(".folio .moment"),
      date(1),
    );
    const switchText = performance.now() - start;
    await p.locator('img[alt="今日漫画"].loaded').waitFor();
    const switchComic = performance.now() - start;
    await p.waitForFunction(() => {
      const x = document.querySelector('img[alt="今日漫画"].loaded');
      return !!x && !new URL(x.currentSrc).searchParams.has("thumb");
    });
    const switchFull = performance.now() - start;
    await wait(700);
    phase = "trends";
    start = performance.now();
    await p.getByRole("button", { name: "趋势", exact: true }).click();
    await p.locator(".trend-coverage").waitFor();
    const trend = performance.now() - start;
    await wait(300);
    phase = "trends90";
    start = performance.now();
    await p.getByRole("button", { name: "90 天", exact: true }).click();
    await p.getByText("90 天有记录", { exact: false }).waitFor();
    const trend90 = performance.now() - start;
    await wait(500);
    const phases = Object.fromEntries(
      ["first", "switch", "trends", "trends90"].map((k) => [
        k,
        {
          bytes: Math.round(
            responses
              .filter((x) => x.phase === k)
              .reduce((a, x) => a + x.bytes, 0),
          ),
          mediaBytes: Math.round(
            responses
              .filter((x) => x.phase === k && x.url.includes("/media/"))
              .reduce((a, x) => a + x.bytes, 0),
          ),
          requests: responses.filter((x) => x.phase === k).length,
        },
      ]),
    );
    stats.push({
      width,
      firstText,
      firstComic,
      firstFull,
      switchText,
      switchComic,
      switchFull,
      trend,
      trend90,
      firstSrc: new URL(firstSrc).pathname + new URL(firstSrc).search,
      geometry,
      phases,
    });
    await context.close();
  }
  console.log(JSON.stringify(stats, null, 2));
} finally {
  if (browser) await browser.close();
  child.kill("SIGTERM");
  await wait(500);
  await rm(directory, { recursive: true, force: true });
}
