import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { zipSync, strToU8 } from "fflate";
import sharp from "sharp";
import { chromium } from "playwright";
const digest = (data) => createHash("sha256").update(data).digest("hex");
const day = "2026-01-12";
test("owner-only browser ZIP restore, exact attachments and nonempty protection", async (t) => {
  const port = String(51000 + Math.floor(Math.random() * 7000)),
    origin = "http://127.0.0.1:" + port,
    base = origin + "/api/v1/";
  const dir = await mkdtemp(join(tmpdir(), "df-import-"));
  const child = spawn(process.execPath, ["scripts/local.mjs"], {
    env: { ...process.env, DAYFOLIO_HOME: dir, PORT: port },
    stdio: "inherit",
  });
  t.after(async () => {
    child.kill("SIGTERM");
    await wait(300);
    await rm(dir, { recursive: true, force: true });
  });
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw Error("start failed");
    if (
      await fetch(base + "health")
        .then((r) => r.ok)
        .catch(() => false)
    )
      break;
    await wait(150);
  }
  const password = randomUUID();
  const setup = await fetch(base + "setup", {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ password }),
  });
  assert.equal(setup.status, 200);
  const cookie = setup.headers.get("set-cookie").split(";")[0];
  const req = (path, body, headers = {}) =>
    fetch(base + "backup/" + path, {
      method: "POST",
      headers: {
        origin,
        cookie,
        "content-type": Buffer.isBuffer(body)
          ? "application/zip"
          : "application/json",
        ...headers,
      },
      body: Buffer.isBuffer(body) ? body : JSON.stringify(body),
    });
  const png = await sharp({
    create: { width: 24, height: 24, channels: 3, background: "#99aa88" },
  })
    .png()
    .toBuffer();
  const thumb = await sharp(png).webp().toBuffer(),
    mid = randomUUID(),
    cid = randomUUID(),
    eid = randomUUID();
  const raw = {
    schema_version: "1.0",
    timezone: "Asia/Shanghai",
    journal_date: day,
    kind: "water",
    occurred_at: null,
    source_system: "synthetic",
    source_type: "test",
    external_event_id: "water-1",
    raw_text: "300 ml",
    precision: "reported",
    payload: { volume_ml: 300 },
  };
  const event = {
    ...raw,
    id: eid,
    actor: "owner",
    digest: digest(JSON.stringify(raw)),
    revision: 2,
    media: [mid],
  };
  const image = (id, kind) => ({
    id,
    journal_date: day,
    kind,
    size: png.length,
    mime_type: "image/png",
    filename: "example.png",
    source: "fixture",
    sha256: digest(png),
    received_at: day + "T00:00:00Z",
    dates: [day],
    actors: ["owner"],
    ready: true,
  });
  const book = {
    days: {
      [day]: {
        comic_pending: false,
        revision: 3,
        events: [event],
        comics: [
          {
            media_id: cid,
            character_version: null,
            source_revision: 3,
            generation_source: "fixture",
            style: "通用插画",
            panels: [
              { caption: "喝水", time: "早晨", linked_event_ids: [eid] },
            ],
          },
        ],
        review: {
          title: "Today",
          daily_summary: "Synthetic",
          reflection: "",
          next_steps: "",
          source_revision: 3,
        },
      },
    },
    media: [image(mid, "photo"), image(cid, "comic")],
    goals: [{ date: day, kind: "water", value: 2500 }],
    requests: {},
    history: [{ ...event, revision: 1 }],
    audit: [],
    periods: [],
    characters: [],
    tokens: [],
    sessions: [],
    pairings: [],
  };
  const makeArchive = (b, corrupt = false) => {
    const entries = {
      "book.json": strToU8(JSON.stringify(b)),
      [mid]: png,
      [mid + "-thumb"]: thumb,
      [cid]: png,
      [cid + "-thumb"]: thumb,
    };
    const sums = Object.fromEntries(
      Object.entries(entries).map(([k, v]) => [k, digest(v)]),
    );
    if (corrupt) sums[mid] = "0".repeat(64);
    return Buffer.from(
      zipSync(
        { ...entries, "checksums.json": strToU8(JSON.stringify(sums)) },
        { level: 0 },
      ),
    );
  };
  // A cloud journal migrated before comic_pending was introduced is valid.
  // Restore the old schema and assert that it is normalized, not rejected.
  const legacyBook = structuredClone(book);
  delete legacyBook.days[day].comic_pending;
  const archive = makeArchive(legacyBook);
  assert.equal(
    (await req("import-preview", archive, { cookie: "" })).status,
    401,
  );
  assert.equal(
    (await req("import-preview", archive, { authorization: "Bearer fake" }))
      .status,
    403,
  );
  assert.equal(
    (await req("import-preview", makeArchive(book, true))).status,
    422,
  );
  assert.equal(
    (
      await req(
        "import-preview",
        makeArchive({ ...book, tokens: [{ hash: "invalid" }] }),
      )
    ).status,
    422,
  );
  const preview = await req("import-preview", archive);
  assert.equal(preview.status, 200);
  const summary = await preview.json();
  assert.equal(summary.can_restore, true);
  assert.equal(summary.events, 1);
  assert.equal(summary.images, 2);
  assert.deepEqual(
    JSON.parse(await readFile(join(dir, "book.json"), "utf8")).days,
    {},
  );
  assert.equal(
    (
      await req("import-authorize", {
        sha256: summary.sha256,
        password: "wrong",
        confirm: true,
      })
    ).status,
    401,
  );
  assert.equal((await req("import-restore", archive)).status, 403);
  if (!process.env.DAYFOLIO_TEST_SKIP_BROWSER) {
    const browser = await chromium.launch(
      process.env.DAYFOLIO_TEST_CHROMIUM
        ? { executablePath: process.env.DAYFOLIO_TEST_CHROMIUM }
        : {},
    );
    try {
      const page = await browser.newPage({
        viewport: { width: 320, height: 844 },
        serviceWorkers: "block",
      });
      await page.context().addCookies([
        {
          name: cookie.split("=")[0],
          value: cookie.slice(cookie.indexOf("=") + 1),
          url: origin,
        },
      ]);
      await page.goto(origin + "/settings");
      const panel = page.locator(".backup-import");
      await panel.getByText("导入完整手账").click();
      await panel.locator('input[type="file"]').setInputFiles({
        name: "test.zip",
        mimeType: "application/zip",
        buffer: archive,
      });
      await panel.getByRole("button", { name: "查看备份内容" }).click();
      await panel.getByText("备份校验通过，请确认下面的内容。").waitFor();
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth),
        320,
      );
      await panel.getByLabel("导入确认密码").fill(password);
      await panel.getByRole("button", { name: "确认恢复手账" }).click();
      await panel.getByText(/恢复成功/).waitFor();
    } finally {
      await browser.close();
    }
  } else {
    const auth = await req("import-authorize", {
      sha256: summary.sha256,
      password,
      confirm: true,
    });
    assert.equal(auth.status, 200);
    const { ticket } = await auth.json();
    assert.equal(
      (
        await req("import-restore", archive, {
          "x-dayfolio-import-ticket": ticket,
        })
      ).status,
      200,
    );
  }
  const result = JSON.parse(await readFile(join(dir, "book.json"), "utf8"));
  assert.deepEqual(result.days, book.days);
  const legacyDay = await fetch(base + "days/" + day, {
    headers: { origin, cookie },
  });
  assert.equal(legacyDay.status, 200);
  assert.equal((await legacyDay.json()).review_revision, 1);
  assert.deepEqual(result.goals, book.goals);
  assert.deepEqual(result.history, book.history);
  assert.equal(result.sessions.length, 1);
  assert.deepEqual(result.tokens, []);
  for (const [file, bytes] of [
    [mid, png],
    [mid + "-thumb", thumb],
    [cid, png],
    [cid + "-thumb", thumb],
  ])
    assert.deepEqual(await readFile(join(dir, file)), bytes);
  const repeat = await req("import-preview", archive);
  assert.equal((await repeat.json()).can_restore, false);
  assert.equal(
    (
      await req("import-authorize", {
        sha256: summary.sha256,
        password,
        confirm: true,
      })
    ).status,
    409,
  );
  assert.equal((await req("import-restore", archive)).status, 409);
});
