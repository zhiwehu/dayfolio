import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";
import { chromium } from "playwright";

export async function autumn({ req, get, origin, password }) {
  const day = "2025-11-09",
    path = "days/" + day;
  const token = await req("tokens", {
    name: "autumn",
    days: 1,
    scopes: ["journal:write", "journal:read-summary", "media:write"],
  });
  const agent = { authorization: "Bearer " + token.token };
  const when = (t) => day + "T" + t + ":00+08:00";
  const rows = [
    [
      "07:00",
      "sleep",
      "一觉醒来，窗外已经亮了。",
      {
        duration_s: 27000,
        stages: [
          { stage: "deep", duration_s: 7200 },
          { stage: "light", duration_s: 19800 },
        ],
      },
    ],
    ["07:10", "weight", "早餐前称了体重。", { kg: 58.2 }],
    ["07:20", "water", "窗边喝了一杯水。", { volume_ml: 250 }],
    ["08:00", "meal", "吐司和煎蛋。", { meal: "早餐" }],
    ["09:15", "life", "给绿萝浇了水。"],
    ["10:05", "water", "添了杯温水。", { volume_ml: 200 }],
    ["11:30", "note", "记下了南瓜的做法。"],
    ["12:05", "meal", "午饭是米饭、蔬菜和南瓜。", { meal: "午餐" }],
    ["13:20", "water", "饭后喝水。", { volume_ml: 250 }],
    ["14:15", "meditation", "静坐片刻。", { duration_s: 600 }],
    [
      "15:10",
      "exercise",
      "沿着河岸散步，银杏黄了。",
      { action: "步行", duration_s: 1800, distance_m: 2100 },
    ],
    [
      "16:05",
      "exercise",
      "回程慢跑了一小段。",
      { action: "慢跑", duration_s: 600, distance_m: 1200 },
    ],
    ["16:30", "water", "回家后补水。", { volume_ml: 300 }],
    ...["引体向上", "俯卧撑", "卷腹", "深蹲"].map((action, i) => [
      "17:30",
      "exercise",
      "傍晚做了一组力量训练。",
      { action, reps: 5 + i * 5 },
    ]),
    ["18:20", "meal", "晚餐煮了一碗面。", { meal: "晚餐" }],
    ["19:35", "life", "整理了书架。"],
    ["20:15", "water", "倒了半杯水。", { volume_ml: 150 }],
    ["21:40", "reading", "在灯下读完了最后一章。", { duration_s: 2100 }],
  ];
  const inputs = rows.map(([t, kind, raw_text, payload = {}], i) => ({
    journal_date: day,
    source_system: "秋日示例",
    source_type: "conversation",
    external_event_id: "autumn-" + i,
    kind,
    raw_text,
    payload,
    precision: "reported",
    occurred_at: [0, 1, 10].includes(i) ? when(t) : null,
    received_at:
      i === 2 ? "2025-11-08T23:20:00Z" : i === 0 ? when("08:10") : when(t),
  }));
  const { results } = await req(
    "events",
    [...inputs.slice(10), ...inputs.slice(0, 10)],
    { ...agent, "Idempotency-Key": randomUUID() },
  );
  const ids = results
    .slice(-10)
    .concat(results.slice(0, -10))
    .map((x) => x.event_id);
  const upload = async (buf, kind, captured_at) => {
    const mime_type = kind === "comic" ? "image/webp" : "image/png";
    const init = await req(
      "media/init",
      {
        kind,
        journal_date: day,
        mime_type,
        filename: kind === "comic" ? "autumn.webp" : "sample.png",
        size: buf.length,
        source: "合成示例",
        captured_at,
        sha256: createHash("sha256").update(buf).digest("hex"),
      },
      agent,
    );
    assert.equal(
      (
        await fetch(init.put_url, {
          method: "PUT",
          headers: { "Content-Type": mime_type },
          body: buf,
        })
      ).status,
      200,
    );
    return (
      await req(
        "media/" + init.media_id + "/complete",
        { upload_id: init.upload_id },
        agent,
      )
    ).media_id;
  };
  for (const [i, label] of [
    "7h 30m",
    "58.2 kg",
    "2.1 km",
    "35 min",
  ].entries()) {
    const buf = await sharp(
      Buffer.from(
        `<svg width="320" height="400" xmlns="http://www.w3.org/2000/svg"><rect width="320" height="400" fill="#e2efe7"/><text x="30" y="50" fill="#427465" font-size="20">DEMO / 0${i + 1}</text><text x="30" y="160" font-size="53" fill="#264d44">${label}</text><path d="M30 320L90 270L130 290L200 210L260 240L290 190" fill="none" stroke="#609480" stroke-width="7"/></svg>`,
      ),
    )
      .png()
      .toBuffer();
    const media_id = await upload(
      buf,
      "original_screenshot",
      when(["07:01", "07:10", "15:41", "22:15"][i]),
    );
    for (const j of [[0, 1], [1], [10], []][i])
      await req("events/" + ids[j] + "/media", { media_id }, agent);
  }
  const { metrics, source_revision } = await get(path + "/summary", agent);
  assert.equal(metrics.aerobic, 2400);
  assert.equal(metrics.aerobic_distance_m, 3300);
  assert.equal(metrics.strength, 1);
  assert.equal(metrics.reading, 2100);
  for (const kind of ["reading", "walking", "walk"])
    await req("goals", { kind, date: day, value: 1 }, undefined, 400);
  await req(
    "goals",
    { kind: "strength", date: day, value: 1.5 },
    undefined,
    400,
  );
  for (const [kind, value] of [
    ["aerobic", 1800],
    ["strength", 1],
  ])
    await req("goals", { kind, date: day, value });
  const trend = (await get("trends?from=" + day + "&to=" + day)).rows[0];
  assert.equal(trend.strength, 1);
  assert.equal(trend.goals.aerobic, 1800);
  // The optional local preview artwork is never part of the repository.
  const art =
    process.env.DAYFOLIO_PREVIEWS && process.env.DAYFOLIO_PREVIEW_ART
      ? await readFile(process.env.DAYFOLIO_PREVIEW_ART)
      : await sharp({
          create: {
            width: 1200,
            height: 800,
            channels: 3,
            background: "#e0f2ff",
          },
        })
          .webp()
          .toBuffer();
  const comic = {
    media_id: await upload(art, "comic"),
    generation_source: "秋日示例",
    style: "通用插画",
    character_version: null,
    source_revision,
    panels: [2, 7, 10, 20].map((j, i) => ({
      time: "",
      caption: ["清晨的一杯水", "午餐的颜色", "河岸的秋风", "灯下的最后一章"][
        i
      ],
      linked_event_ids: [ids[j]],
    })),
  };
  await req(
    path + "/comics",
    {
      ...comic,
      panels: [{ ...comic.panels[0], linked_event_ids: [randomUUID()] }],
    },
    agent,
    400,
  );
  await req(path + "/comics", comic, agent);
  await req(path + "/comics", comic, agent);
  await req(path + "/comic-pending", { source_revision }, agent);
  const pending = await get(path);
  assert.equal(pending.comic_pending, true);
  assert.equal(pending.comics.length, 1);
  assert.equal(pending.events.length, 21);
  assert.equal(
    pending.events.filter((x) => !x.occurred_at && x.received_at).length,
    18,
  );
  const second = {
    ...comic,
    media_id: await upload(
      await sharp(art).resize(1024).webp().toBuffer(),
      "comic",
    ),
  };
  await req(path + "/comics", second, agent);
  await req(path + "/comics", comic, agent);
  const saved = await get(path);
  assert.equal(saved.comic_pending, false);
  assert.deepEqual(
    saved.comics.map((x) => x.media_id),
    [second.media_id, comic.media_id],
  );
  await req(
    path + "/review",
    {
      title: "沿河走过秋天",
      daily_summary: "从窗边的一杯水，到河岸的银杏，再到灯下的最后一章。",
      reflection: "散步时留意到了树叶的颜色，夜里也给自己留出了读书的时间。",
      next_steps: "明天继续读几页书。",
      source_revision,
    },
    agent,
  );
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(6000);
    await page.goto(origin + "/journal");
    const preview = async (name) => {
      if (process.env.DAYFOLIO_PREVIEWS)
        await page.screenshot({
          path: "previews/" + name + ".png",
          animations: "disabled",
        });
    };
    await page.locator(".frontispiece").waitFor();
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(
        ["/cat.webp", "/seaside.webp"].map((src) => {
          const image = new Image();
          image.src = src;
          return image.decode();
        }),
      );
    });
    await preview("login");
    await page.locator("input[type=password]").fill(password);
    await page.getByText("登录", { exact: true }).click();
    await page.locator(".folio").waitFor();
    await page.goto(origin + "/journal/" + day);
    await page.locator(".health").waitFor();
    const exportButton = page.getByLabel("导出当天 PDF");
    const downloading = page.waitForEvent("download", { timeout: 20000 });
    await exportButton.click();
    const file = await downloading;
    assert.equal(file.suggestedFilename(), "Dayfolio-" + day + ".pdf");
    const pdf = await PDFDocument.load(await readFile(await file.path()));
    assert(pdf.getPageCount() >= 2);
    assert(pdf.getTitle().startsWith(day));
    if (process.env.DAYFOLIO_PREVIEWS) await file.saveAs("previews/day.pdf");
    await page.route("**/access?pdf", (r) => r.fulfill({ status: 503 }));
    await exportButton.click();
    await page.getByText(/未能生成完整 PDF/).waitFor();
    await page.unroute("**/access?pdf");
    assert.deepEqual(
      await page
        .locator(".moment time")
        .evaluateAll((nodes) => nodes.map((n) => n.firstChild.textContent)),
      [...new Set(rows.map((x) => x[0])), "22:15"],
    );
    assert.equal(await page.locator(".moment time small").count(), 15);
    assert.equal(await page.locator(".evidence img").count(), 4);
    assert.equal(await page.locator(".health details").count(), 0);
    assert.doesNotMatch(await page.locator(".health").innerText(), /阅读|冥想/);
    assert.equal(await page.locator(".opening .chapters").count(), 0);
    assert.equal(
      await page.locator(".comic-chapter-nav").getAttribute("open"),
      null,
    );
    assert.match(
      await page
        .locator(".comic-chapter-buttons button")
        .last()
        .getAttribute("aria-label"),
      /21:40 记录时间/,
    );
    assert.equal(
      (await page.locator(".moments").innerText()).split(
        "傍晚做了一组力量训练。",
      ).length - 1,
      1,
    );
    await page.locator(".evidence img").evaluateAll((nodes) =>
      Promise.all(
        nodes.map((n) => {
          n.loading = "eager";
          return n.decode();
        }),
      ),
    );
    for (const width of [1440, 1024, 844, 768, 390, 375, 320]) {
      await page.setViewportSize({ width, height: width === 844 ? 390 : 900 });
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth),
        width,
      );
      await page.locator(".art img").evaluate((n) => n.decode());
      await page.evaluate(() => window.scrollTo(0, 0));
      if (width === 390) await preview("phone");
      if (width === 1440) await preview("desktop");
      if (process.env.DAYFOLIO_PREVIEWS && [1440, 390, 320].includes(width))
        await page.screenshot({
          path: "previews/autumn-" + width + ".png",
          fullPage: true,
          animations: "disabled",
        });
      const moment = page.locator(".moment").nth(5);
      await moment.evaluate((node) => node.scrollIntoView({ block: "start" }));
      assert.ok(await page.evaluate(() => window.scrollY > 0));
      const header = await page.locator("header").boundingBox();
      assert.equal(header.y, 0);
      assert.ok((await moment.boundingBox()).y >= header.height);
      if (width > 810)
        assert.ok(
          (await page.locator(".notepaper").boundingBox()).y >= header.height,
        );
      if (width <= 760) {
        const nav = await page.locator("nav").boundingBox();
        assert.equal(nav.y + nav.height, page.viewportSize().height);
      }
      if (width === 390 || width === 1440) await preview("sticky-" + width);
      await page.getByLabel("放大漫画").click();
      await page.locator(".viewer img").evaluate((n) => n.decode());
      await page.keyboard.press("Escape");
    }
    await page.locator(".comic-chapter-nav summary").click();
    await page.locator(".comic-chapter-buttons button").last().click();
    assert.match(await page.locator(".moment.lit").innerText(), /灯下读完/);
    assert.equal(
      await page.getByRole("img", { name: "选中的记录" }).count(),
      await page.locator(".moment.lit").count(),
    );
    assert.equal(
      await page.locator(".moment:not(.lit) .moment-paw").count(),
      0,
    );
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth),
        width,
      );
      assert(await page.locator(".moment.lit .moment-paw").first().isVisible());
      assert(
        await page
          .locator(".moment.lit")
          .first()
          .evaluate((n) => {
            const style = getComputedStyle(n);
            return (
              parseFloat(style.paddingLeft) >= 10 &&
              parseFloat(style.paddingRight) >= 10
            );
          }),
      );
      if (width === 390) {
        await page.locator(".moment.lit").first().scrollIntoViewIfNeeded();
        await preview("selected-paw");
      }
    }
    await page.locator(".comic-chapter-buttons button").last().click();
    assert.equal(await page.locator(".moment-paw").count(), 0);
    await page.locator(".moment summary").click();
    assert.match(await page.locator(".moment details").innerText(), /深睡/);
    assert.equal(await page.getByLabel("查看漫画版本").count(), 0);
    assert.equal(
      await page.locator(".art img").getAttribute("src"),
      "/api/v1/media/" + second.media_id + "/access",
    );
    assert.equal((await get(path)).comics.length, 2);
    await page.locator(".evidence button").first().click();
    await page.locator(".viewer img").evaluate((n) => n.decode());
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.locator("a[download]").click(),
    ]);
    assert.equal(await download.failure(), null);
    await page.keyboard.press("Escape");
    await page.goto(origin + "/settings");
    const options = await page.locator(".target-grid").innerText();
    assert.match(options, /有氧运动/);
    assert.match(options, /力量训练/);
    assert.doesNotMatch(options, /步行|阅读/);
    await page.getByRole("button", { name: "松烟" }).click();
    await page.reload();
    await page.locator('body[data-ink="pine"] .target-grid').waitFor();
    await page.setViewportSize({ width: 1280, height: 900 });
    await preview("settings");
    await page.locator("#connection").evaluate((n) => n.scrollIntoView());
    await preview("connection");
    await page.goto(origin + "/trends");
    await page.getByText("全部", { exact: true }).click();
    await page.locator(".coverage").filter({ hasText: day }).waitFor();
    await page.locator(".trend-plot").first().waitFor();
    assert(await page.getByRole("heading", { name: "身体趋势" }).isVisible());
    assert(await page.getByRole("heading", { name: "生活习惯" }).isVisible());
    assert.equal(
      await page.locator(".trend-card .trend-sticker").count(),
      await page.locator(".trend-card").count(),
    );
    for (const width of [320, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth),
        width,
      );
      if (width === 390) await preview("trends-phone");
      if (width === 1280) await preview("trends");
    }
    await page.setViewportSize({ width: 320, height: 900 });
    await page.getByRole("button", { name: "自定义" }).click();
    await page.locator(".trend-custom").waitFor();
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth),
      320,
    );
    await page.getByRole("button", { name: "全部", exact: true }).click();
    await page.locator(".coverage").filter({ hasText: day }).waitFor();
    await page.setViewportSize({ width: 1280, height: 900 });
    for (const [label, minutes] of [
      ["阅读", 35],
      ["冥想", 10],
    ]) {
      const chart = page
        .locator(".trends article")
        .filter({ has: page.locator("h2", { hasText: label }) });
      assert.equal(await chart.count(), 1);
      assert.match(await chart.innerText(), /1 天 · 1 次/);
      assert.ok(
        (await chart.innerText()).includes("累计 " + minutes + " 分钟"),
      );
      await chart.locator("summary").click();
      assert.match(
        await chart.locator("details button").innerText(),
        /分钟 · 1 次/,
      );
    }
    const prior = "2025-11-08";
    await req(
      "events",
      inputs
        .filter((_, i) => [2, 7, 11, 20].includes(i))
        .map((x) => ({
          ...x,
          external_event_id: "previous-" + x.external_event_id,
          journal_date: prior,
          received_at: new Date(
            Date.parse(x.received_at) - 86400000,
          ).toISOString(),
        })),
      { ...agent, "Idempotency-Key": randomUUID() },
    );
    await page.goto(origin + "/journal/" + day);
    await page.getByRole("button", { name: /上一篇/ }).click();
    await page.locator(".landscape img").evaluate((img) => img.decode());
    assert.equal(await page.locator(".opening .chapters").count(), 0);
    assert.equal(await page.locator(".comic-chapter-nav").count(), 0);
    assert.match(await page.locator(".opening").innerText(), /今日小记/);
    await page.getByLabel("个人设置").click();
    await page.getByRole("button", { name: "赤陶" }).click();
    await page.getByRole("button", { name: "日记", exact: true }).click();
    await page.locator(".landscape img").evaluate((img) => img.decode());
    await preview("seaside");
    await page.locator(".day-scale button").last().click();
    assert.match(await page.locator(".moment.lit").innerText(), /灯下读完/);
    assert(await page.locator(".moment.lit .moment-paw").first().isVisible());
    await page.getByRole("button", { name: /下一篇/ }).click();
    await page.getByLabel("放大漫画").waitFor();
  } finally {
    await browser.close();
  }
}
