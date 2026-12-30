import test from "node:test";
import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { verify, restore } from "../scripts/snapshot.mjs";
import { mkdtemp, rm, readFile, writeFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { zipSync, unzipSync, strToU8 } from "fflate";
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
      ...Object.fromEntries(
        b.media.flatMap((m) => [
          [m.id, png],
          [m.id + "-thumb", thumb],
        ]),
      ),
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
      await page.goto(origin + "/settings#data");
      const panel = page.locator(".backup-import");
      await panel.getByText("导入完整手账").click();
      const input = panel.locator('input[type="file"]');
      const slow = makeArchive({
        ...book,
        days: {
          ...book.days,
          "2026-01-11": {
            revision: 0,
            events: [],
            comics: [],
            review: null,
            comic_pending: false,
          },
        },
      });
      let releaseSlow, markSlow;
      const held = new Promise((r) => (releaseSlow = r)),
        seen = new Promise((r) => (markSlow = r));
      await page.route("**/api/v1/backup/import-preview", async (route) => {
        if (route.request().postDataBuffer()?.equals(slow)) {
          const response = await route.fetch();
          markSlow();
          await held;
          await route.fulfill({ response }).catch(() => {});
        } else await route.continue();
      });
      await input.setInputFiles({
        name: "old-selection.zip",
        mimeType: "application/zip",
        buffer: slow,
      });
      await Promise.race([
        seen,
        wait(10000).then(() => {
          throw Error("slow preview not observed");
        }),
      ]);
      await input.setInputFiles({
        name: "test.zip",
        mimeType: "application/zip",
        buffer: archive,
      });
      await panel.getByText("备份校验通过", { exact: true }).waitFor();
      releaseSlow();
      await page.unroute("**/api/v1/backup/import-preview");
      assert.equal(
        await panel.getByText("test.zip", { exact: true }).count(),
        1,
      );
      assert.equal(
        await panel.getByText("old-selection.zip", { exact: true }).count(),
        0,
      );
      assert.equal(
        await panel.getByText(/1 天 · 1 条记录 · 2 个附件/).count(),
        1,
      );
      assert.equal(
        await panel.getByRole("button", { name: "查看备份内容" }).count(),
        0,
      );
      assert.equal(await panel.locator(".backup-recoveries").count(), 0);
      await panel.getByRole("button", { name: "移除所选备份" }).click();
      assert.equal(
        await panel
          .getByRole("button", { name: "恢复手账", exact: true })
          .count(),
        0,
      );
      await input.setInputFiles({
        name: "empty.zip",
        mimeType: "application/zip",
        buffer: Buffer.alloc(0),
      });
      await panel.getByRole("alert").waitFor();
      assert.equal(
        await panel
          .getByRole("button", { name: "恢复手账", exact: true })
          .count(),
        0,
      );
      // Re-select the original file, even after the native input was reset.
      await input.setInputFiles({
        name: "test.zip",
        mimeType: "application/zip",
        buffer: archive,
      });
      await panel.getByText("备份校验通过", { exact: true }).waitFor();
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth),
        320,
      );
      assert.equal(await panel.getByRole("dialog").count(), 0);
      await panel
        .getByRole("button", { name: "恢复手账", exact: true })
        .click();
      const dialog = panel.getByRole("dialog");
      await dialog.waitFor();
      await dialog.getByRole("button", { name: "取消" }).click();
      await dialog.waitFor({ state: "hidden" });
      assert.deepEqual(
        JSON.parse(await readFile(join(dir, "book.json"), "utf8")).days,
        {},
      );
      await panel
        .getByRole("button", { name: "恢复手账", exact: true })
        .click();
      await dialog.getByLabel("当前登录密码").fill(password);
      await dialog
        .getByRole("button", { name: "确认恢复", exact: true })
        .click();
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
  // Simulated authorized destination writer; no real identities or secrets.
  const oldToken = randomUUID(),
    oldId = randomUUID();
  const seeded = JSON.parse(await readFile(join(dir, "book.json"), "utf8"));
  seeded.tokens = [
    {
      id: oldId,
      name: "fixture",
      hash: digest(oldToken),
      scopes: ["journal:write"],
      expires: Date.now() + 3600000,
      revoked: false,
    },
  ];
  await writeFile(join(dir, "book.json"), JSON.stringify(seeded));
  // Exercise the documented large-capacity owner CLI against this actual
  // production build, independent of browser availability. No real identities.
  const download = (root) =>
    promisify(execFile)(
      process.execPath,
      ["scripts/full-backup.mjs", root, "--confirm"],
      {
        env: {
          ...process.env,
          DAYFOLIO_URL: origin,
          DAYFOLIO_PASSWORD: password,
        },
        timeout: 30000,
      },
    );
  const backupRoot = join(dir, "cli-backup");
  await download(backupRoot);
  const [snapshot] = await readdir(join(backupRoot, "snapshots"));
  const snapshotPath = join(backupRoot, "snapshots", snapshot);
  const verified = await verify(snapshotPath);
  assert.deepEqual(verified.tokens, []);
  assert.deepEqual(verified.sessions, []);
  assert.deepEqual(verified.pairings, []);
  assert(!JSON.stringify(verified).includes(digest(oldToken)));
  assert.deepEqual(verified.days, seeded.days);
  const restoredHome = join(dir, "cli-restored");
  await restore(snapshotPath, restoredHome);
  assert.deepEqual(await readFile(join(restoredHome, mid)), png);
  assert.deepEqual(await readFile(join(restoredHome, mid + "-thumb")), thumb);
  assert.deepEqual(JSON.parse(await readFile(join(dir, "book.json"))), seeded);
  // A current manifest can reference a missing object. A fresh backup attempt
  // must not publish a partial directory or mutate journal metadata.
  const failedRoot = join(dir, "cli-backup-failure");
  await rm(join(dir, mid));
  try {
    await assert.rejects(download(failedRoot));
    assert.deepEqual(await readdir(join(failedRoot, "snapshots")), []);
    assert.deepEqual(
      JSON.parse(await readFile(join(dir, "book.json"))),
      seeded,
    );
  } finally {
    await writeFile(join(dir, mid), png);
  }
  const incoming = structuredClone(book);
  incoming.goals[0].value = 2800;
  incoming.days[day].events[0].payload.volume_ml = 500;
  incoming.days[day].events[0].digest = digest(
    JSON.stringify({ ...raw, payload: { volume_ml: 500 } }),
  );
  const replacementComic = randomUUID();
  incoming.media[1].id = replacementComic;
  incoming.days[day].comics[0].media_id = replacementComic;
  const replacement = makeArchive(incoming);
  const current = await (await req("import-preview", replacement)).json();
  assert.equal(current.current.events, 1);
  assert.equal(current.current.connections, 1);
  assert.equal(current.can_restore, false);
  const opts = {
    sha256: current.sha256,
    password,
    confirm: true,
    overwrite: true,
    destination: current.destination,
  };
  assert.equal(
    (await req("import-authorize", { ...opts, destination: "0".repeat(64) }))
      .status,
    409,
  );
  const authorized = await req("import-authorize", opts);
  assert.equal(authorized.status, 200);
  const replacementTicket = (await authorized.json()).ticket;
  // Parallel journal change invalidates this authorization before any snapshot.
  seeded.goals[0].value = 2600;
  await writeFile(join(dir, "book.json"), JSON.stringify(seeded));
  assert.equal(
    (
      await req("import-restore", replacement, {
        "x-dayfolio-import-ticket": replacementTicket,
      })
    ).status,
    409,
  );
  assert.equal((await req("import-recovery-list", {})).status, 200);
  assert.deepEqual(
    (await (await req("import-recovery-list", {})).json()).recoveries,
    [],
  );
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
      await page.goto(origin + "/settings#data");
      const panel = page.locator(".backup-import");
      await panel.getByText("导入完整手账").click();
      await panel.locator('input[type="file"]').setInputFiles({
        name: "replacement.zip",
        mimeType: "application/zip",
        buffer: replacement,
      });
      await panel.getByText("备份校验通过", { exact: true }).waitFor();
      assert.equal(await panel.getByRole("dialog").count(), 0);
      assert.equal(await panel.getByLabel("当前登录密码").count(), 0);
      const replace = panel.getByRole("button", {
        name: "替换当前手账",
        exact: true,
      });
      await replace.click();
      const dialog = panel.getByRole("dialog");
      await dialog.getByText("当前手账", { exact: true }).waitFor();
      await dialog.getByText(/将被替换，不会合并/).waitFor();
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth),
        320,
      );
      await dialog.getByRole("button", { name: "取消" }).click();
      await dialog.waitFor({ state: "hidden" });
      assert.deepEqual(
        JSON.parse(await readFile(join(dir, "book.json"), "utf8")),
        seeded,
      );
      // Simulate a ticket expiration at the UI boundary; no second automatic
      // authorize/restore attempt and no actual ledger mutation.
      let authorizeCalls = 0,
        restoreCalls = 0;
      await page.route("**/api/v1/backup/import-authorize", async (route) => {
        authorizeCalls++;
        const request = route.request().postDataJSON();
        assert.equal(request.overwrite, true);
        assert.equal(request.confirm, true);
        assert.equal(typeof request.destination, "string");
        await route.fulfill({
          status: 200,
          json: { ticket: "synthetic-expired-ticket" },
        });
      });
      await page.route("**/api/v1/backup/import-restore", async (route) => {
        restoreCalls++;
        await route.fulfill({
          status: 403,
          json: { error: { code: "restore_ticket" } },
        });
      });
      await replace.click();
      await dialog.getByLabel("当前登录密码").fill(password);
      await dialog
        .getByRole("button", { name: "确认替换", exact: true })
        .click();
      await dialog.getByText("确认已过期，请重新输入密码。").waitFor();
      assert.equal(authorizeCalls, 1);
      assert.equal(restoreCalls, 1);
      assert.equal(await dialog.getByLabel("当前登录密码").inputValue(), "");
      await dialog.getByRole("button", { name: "取消" }).click();
      await dialog.waitFor({ state: "hidden" });
      assert.deepEqual(
        JSON.parse(await readFile(join(dir, "book.json"), "utf8")),
        seeded,
      );
    } finally {
      await browser.close();
    }
  }
  const fresh = await (await req("import-preview", replacement)).json();
  const freshOpts = { ...opts, destination: fresh.destination };
  const auth2 = await req("import-authorize", freshOpts);
  const ticket2 = (await auth2.json()).ticket;
  // Existing conflicting bytes must be refused before snapshot/replacement.
  await writeFile(
    join(dir, mid + "-thumb"),
    await sharp(png).flop().resize(12, 12).webp().toBuffer(),
  );
  const conflict = await req("import-restore", replacement, {
    "x-dayfolio-import-ticket": ticket2,
  });
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).error.code, "restore_media_conflict");
  await writeFile(join(dir, mid + "-thumb"), thumb);
  assert.deepEqual(
    JSON.parse(await readFile(join(dir, "book.json"), "utf8")),
    seeded,
  );
  // Incomplete old data cannot be backed up: fail before changing the ledger.
  const incompleteAuth = await req("import-authorize", freshOpts);
  assert.equal(incompleteAuth.status, 200);
  const incompleteTicket = (await incompleteAuth.json()).ticket;
  await rm(join(dir, cid));
  const incomplete = await req("import-restore", replacement, {
    "x-dayfolio-import-ticket": incompleteTicket,
  });
  assert.equal(incomplete.status, 409);
  assert.equal((await incomplete.json()).error.code, "restore_recovery_failed");
  assert.deepEqual(
    JSON.parse(await readFile(join(dir, "book.json"), "utf8")),
    seeded,
  );
  await writeFile(join(dir, cid), png);
  const auth3 = await req("import-authorize", freshOpts);
  assert.equal(auth3.status, 200);
  const ticket3 = (await auth3.json()).ticket;
  const header = { "x-dayfolio-import-ticket": ticket3 };
  const pair = await Promise.all([
    req("import-restore", replacement, header),
    req("import-restore", replacement, header),
  ]);
  assert.deepEqual(pair.map((r) => r.status).sort(), [200, 409]);
  const replaced = await pair.find((r) => r.ok).json();
  assert.ok(replaced.recovery_id);
  const after = JSON.parse(await readFile(join(dir, "book.json"), "utf8"));
  assert.equal(after.goals[0].value, 2800);
  assert.equal(after.days[day].events[0].payload.volume_ml, 500);
  assert.equal(after.tokens[0].revoked, true);
  assert.deepEqual(await readFile(join(dir, replacementComic)), png);
  await assert.rejects(readFile(join(dir, cid)), { code: "ENOENT" });
  assert.deepEqual(after.sessions, seeded.sessions);
  const revoked = await fetch(base + "connection", {
    headers: { authorization: "Bearer " + oldToken },
  });
  assert.equal(revoked.status, 401);
  assert.equal((await revoked.json()).error.code, "grant_revoked");
  const list = await (await req("import-recovery-list", {})).json();
  assert.equal(list.recoveries.length, 1);
  assert.equal(list.recoveries[0].id, replaced.recovery_id);
  assert.equal(
    (
      await req(
        "import-recovery",
        { id: replaced.recovery_id, password, confirm: true },
        { authorization: "Bearer " + oldToken },
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await req("import-recovery", {
        id: replaced.recovery_id,
        password: "wrong",
        confirm: true,
      })
    ).status,
    401,
  );
  const oldZip = await req("import-recovery", {
    id: replaced.recovery_id,
    password,
    confirm: true,
  });
  assert.equal(oldZip.status, 200);
  const saved = Buffer.from(await oldZip.arrayBuffer());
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
        acceptDownloads: true,
      });
      await page.context().addCookies([
        {
          name: cookie.split("=")[0],
          value: cookie.slice(cookie.indexOf("=") + 1),
          url: origin,
        },
      ]);
      await page.goto(origin + "/settings#data");
      const panel = page.locator(".backup-import");
      await panel.getByText("导入完整手账").click();
      const old = panel.locator(".backup-recoveries");
      await old.locator("summary").waitFor();
      await old.locator("summary").click();
      assert.equal(await old.locator("select,input[type=password]").count(), 0);
      assert.match(await old.innerText(), /KB/);
      assert.doesNotMatch(await old.innerText(), /0\.0 MB|请选择/);
      await old.getByRole("button", { name: /下载.*恢复备份/ }).click();
      const dialog = panel.getByRole("dialog");
      await dialog.getByLabel("当前登录密码").fill(password);
      const downloading = page.waitForEvent("download");
      await dialog
        .getByRole("button", { name: "确认下载", exact: true })
        .click();
      const download = await downloading;
      assert.equal(
        download.suggestedFilename(),
        "Dayfolio-pre-import-" + replaced.recovery_id + ".zip",
      );
      assert.deepEqual(await readFile(await download.path()), saved);
      await dialog.waitFor({ state: "hidden" });
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth),
        320,
      );
    } finally {
      await browser.close();
    }
  }

  const oldEntries = unzipSync(saved),
    prior = JSON.parse(Buffer.from(oldEntries["book.json"]).toString());
  assert.equal(prior.goals[0].value, 2600);
  assert.deepEqual(prior.tokens, []);
  assert.deepEqual(prior.sessions, []);
  assert.deepEqual(Buffer.from(oldEntries[mid + "-thumb"]), thumb);
  assert.deepEqual(Buffer.from(oldEntries[cid]), png);
  // The private recovery archive is independently accepted by the same
  // portable parser; actual recovery into a fresh separate fixture follows.
  const freshDir = await mkdtemp(join(tmpdir(), "df-recover-"));
  const nextPort = String(Number(port) + 7001),
    nextOrigin = "http://127.0.0.1:" + nextPort,
    nextBase = nextOrigin + "/api/v1/";
  const freshChild = spawn(process.execPath, ["scripts/local.mjs"], {
    env: { ...process.env, DAYFOLIO_HOME: freshDir, PORT: nextPort },
    stdio: "inherit",
  });
  t.after(async () => {
    freshChild.kill("SIGTERM");
    await wait(300);
    await rm(freshDir, { recursive: true, force: true });
  });
  for (let i = 0; i < 100; i++) {
    if (
      await fetch(nextBase + "health")
        .then((r) => r.ok)
        .catch(() => false)
    )
      break;
    await wait(150);
  }
  const setup2 = await fetch(nextBase + "setup", {
    method: "POST",
    headers: { origin: nextOrigin, "content-type": "application/json" },
    body: JSON.stringify({ password }),
  });
  assert.equal(setup2.status, 200);
  const cookie2 = setup2.headers.get("set-cookie").split(";")[0];
  const recoverReq = (p, b, h = {}) =>
    fetch(nextBase + "backup/" + p, {
      method: "POST",
      headers: {
        origin: nextOrigin,
        cookie: cookie2,
        "content-type": Buffer.isBuffer(b)
          ? "application/zip"
          : "application/json",
        ...h,
      },
      body: Buffer.isBuffer(b) ? b : JSON.stringify(b),
    });
  const recoveredPreview = await (
    await recoverReq("import-preview", saved)
  ).json();
  assert.equal(recoveredPreview.can_restore, true);
  const recoveredAuth = await (
    await recoverReq("import-authorize", {
      sha256: recoveredPreview.sha256,
      password,
      confirm: true,
    })
  ).json();
  assert.equal(
    (
      await recoverReq("import-restore", saved, {
        "x-dayfolio-import-ticket": recoveredAuth.ticket,
      })
    ).status,
    200,
  );
  const recovered = JSON.parse(
    await readFile(join(freshDir, "book.json"), "utf8"),
  );
  assert.equal(recovered.goals[0].value, 2600);
  assert.deepEqual(recovered.tokens, []);
  assert.deepEqual(await readFile(join(freshDir, mid + "-thumb")), thumb);
});
