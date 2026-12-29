import { autumn } from "./autumn.mjs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { writeFile } from "node:fs/promises";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import sharp from "sharp";
import { chromium } from "playwright";
const port = String(40000 + Math.floor(Math.random() * 10000)),
  origin = "http://127.0.0.1:" + port,
  base = origin + "/api/v1/";
const day = new Date(Date.now() + 28800000).toISOString().slice(0, 10),
  path = "days/" + day;
const digest = (b) => createHash("sha256").update(b).digest("hex");
test("isolated local production server", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "df-check-"));
  const child = spawn(process.execPath, ["scripts/local.mjs"], {
    env: { ...process.env, DAYFOLIO_DEMO: "1", DAYFOLIO_HOME: dir, PORT: port },
    stdio: "inherit",
  });
  t.after(async () => {
    child.kill("SIGTERM");
    await wait(500);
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
  const password = (await readFile(join(dir, "password.txt"), "utf8")).trim();
  let owner = {},
    agent = {},
    eventId,
    tokenId,
    mid;
  async function req(
    url,
    data,
    headers = owner,
    status = 200,
    method = data ? "POST" : "GET",
  ) {
    const r = await fetch(base + url, {
      method,
      headers: { origin, "Content-Type": "application/json", ...headers },
      body: JSON.stringify(data),
    });
    const result = await r.json();
    assert.equal(
      r.status,
      status,
      url + " " + r.status + " " + (result.error?.code || ""),
    );
    if (url === "login" && r.ok)
      owner = { cookie: r.headers.get("set-cookie").split(";")[0] };
    return result;
  }
  const get = (url, h = owner, status) => req(url, undefined, h, status);
  await t.test("authentication, CSRF, anonymous and empty day", async () => {
    await get(path, {}, 401);
    await req("login", { password: randomUUID() }, {}, 401);
    await req("login", { password });
    await req(
      "events",
      {},
      { ...owner, origin: "https://invalid.example" },
      403,
    );
    assert.equal((await get(path)).events.length, 0);
    assert.equal((await get("trends")).rows[0].water, null);
    const auth = await req("tokens", {
      name: "test",
      days: 1,
      scopes: [
        "journal:write",
        "media:write",
        "journal:read-summary",
        "journal:correct",
      ],
    });
    agent = { authorization: "Bearer " + auth.token };
    tokenId = auth.id;
    await get("connection", {}, 401);
    await get("connection", owner, 403);
    const grant = await get("connection", agent);
    assert.equal(grant.grant_id, auth.id);
    assert.deepEqual(Object.keys(grant).sort(), [
      "expires",
      "grant_id",
      "scopes",
    ]);
    assert.equal((await get(path)).revision, 0);
    await get(path, agent, 403);
    await get(path + "/summary", agent, 403);
    await get("export", agent, 403);
  });
  await t.test(
    "long-term and temporary goals, endpoints inclusive",
    async () => {
      const plus = (n) =>
        new Date(Date.parse(day) + 86400000 * n).toISOString().slice(0, 10);
      const base = { date: day, kind: "water", value: 1 };
      await req("goals", base);
      await req("goals", { ...base, date: plus(1), until: plus(7), value: 2 });
      await req("goals", { ...base, date: plus(1), until: day }, owner, 400);
      assert.deepEqual(
        (await get("trends?from=" + day + "&to=" + plus(8))).rows.map(
          (r) => r.goals.water,
        ),
        [1, 2, 2, 2, 2, 2, 2, 2, 1],
      );
      await req("goals", base, agent, 403);
    },
  );
  await t.test("concurrent named grants and revocation", async () => {
    const issue = () =>
      fetch(base + "tokens", {
        method: "POST",
        headers: { ...owner, origin, "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "race",
          unique_name: true,
          days: 1,
          scopes: ["journal:write"],
        }),
      });
    const replies = await Promise.all([issue(), issue()]);
    assert.deepEqual(replies.map((r) => r.status).sort(), [200, 409]);
    const grant = await replies.find((r) => r.ok).json();
    await req("tokens/" + grant.id, {}, owner, 200, "DELETE");
    await get("connection", { authorization: "Bearer " + grant.token }, 401);
  });
  const e = {
    journal_date: day,
    source_system: "test",
    source_type: "test",
    external_event_id: randomUUID(),
    precision: "reported",
    raw_text: randomUUID(),
    kind: "water",
    payload: { volume_ml: Math.ceil(Math.random() * 500) },
  };
  const write = (data, key = randomUUID(), status = 200) =>
    req("events", data, { ...agent, "Idempotency-Key": key }, status);
  await t.test(
    "strict payload, batch rollback, concurrency, idempotency, identity",
    async () => {
      await write([e, { ...e, payload: { kg: 1 } }], randomUUID(), 400);
      await write({ ...e, owner_id: randomUUID() }, randomUUID(), 400);
      assert.equal((await get(path)).events.length, 0);
      const key = randomUUID(),
        items = await Promise.all(
          Array.from({ length: 4 }, () => write(e, key)),
        );
      eventId = items[0].event_id;
      assert.equal((await get(path)).events[0].received_at, undefined);
      assert.equal(new Set(items.map((x) => x.event_id)).size, 1);
      assert.equal((await write(e)).deduplicated, true);
      await write({ ...e, raw_text: randomUUID() }, key, 409);
      await write({ ...e, external_event_id: randomUUID() });
      assert.equal(
        (await get(path + "/summary", agent)).metrics.water,
        e.payload.volume_ml * 2,
      );
    },
  );
  await t.test(
    "revision conflicts, stale review and scoped correction",
    async () => {
      const review = {
        source_revision: 2,
        title: "",
        reflection: "",
        daily_summary: "",
        next_steps: "",
      };
      await req(path + "/review", review, agent);
      const url = "events/" + eventId,
        patch = { expected_revision: 1, payload: { volume_ml: 1 } };
      await req(url, patch, agent, 200, "PATCH");
      await req(url, patch, agent, 409, "PATCH");
      await req(url, {}, agent, 403, "DELETE");
      await req(path + "/review", review, agent, 409);
      const a = await get(path);
      assert.notEqual(a.review.source_revision, a.revision);
      assert.equal(
        (await get("trends")).rows.at(-1).water,
        1 + e.payload.volume_ml,
      );
      const read = await req("tokens", {
        name: "test",
        scopes: ["journal:read-summary"],
        summary_dates: [day],
        days: 1,
      });
      const h = { authorization: "Bearer " + read.token };
      await get(path + "/summary", h);
      await req("events", e, h, 403);
      await get(path, h, 403);
    },
  );
  await t.test(
    "original bytes, duplicate, thumbnail, false MIME, bad hash, size, association",
    async () => {
      const buf = await sharp({
        create: { width: 4, height: 4, channels: 3, background: "white" },
      })
        .png()
        .toBuffer();
      const meta = {
        journal_date: day,
        kind: "original_screenshot",
        sha256: digest(buf),
        source: "test",
        filename: "test.png",
        size: buf.length,
        mime_type: "image/png",
      };
      await req("media/init", { ...meta, size: 20971521 }, agent, 400);
      async function upload(info, status = 200) {
        const m = await req("media/init", info, agent);
        await get("media/" + m.media_id + "/access", owner, 404);
        assert.equal(
          (
            await fetch(m.put_url, {
              method: "PUT",
              headers: { "content-type": info.mime_type },
              body: buf,
            })
          ).status,
          200,
        );
        const finish = () =>
          req(
            "media/" + m.media_id + "/complete",
            { upload_id: m.upload_id },
            agent,
            status,
          );
        const result = await finish();
        if (status === 200)
          assert.equal((await finish()).media_id, result.media_id);
        return result.media_id;
      }
      await upload({ ...meta, mime_type: "image/jpeg" }, 422);
      await upload({ ...meta, sha256: digest("") }, 422);
      mid = await upload(meta);
      assert.equal(mid, await upload(meta));
      const url = "media/" + mid + "/access";
      await get(url, {}, 401);
      await get(url, agent, 403);
      const orig = await fetch(base + url + "?download", { headers: owner });
      assert.equal(digest(Buffer.from(await orig.arrayBuffer())), meta.sha256);
      assert.equal(
        (await fetch(base + url + "?thumb", { headers: owner })).headers.get(
          "content-type",
        ),
        "image/webp",
      );
      await req("events/" + eventId + "/media", { media_id: mid }, agent);
      await get("export", owner, 400);
      const backup = await get("export", {
        ...owner,
        "X-Confirm-Export": "yes",
      });
      assert.equal(backup.manifest[0].linked_event_ids[0], eventId);
    },
  );
  await t.test("revocation, reauthentication and actual removal", async () => {
    await req("tokens/" + tokenId, {}, owner, 200, "DELETE");
    await get(path + "/summary", agent, 401);
    await req(
      "media/" + mid,
      { confirm: true, password: randomUUID() },
      owner,
      401,
      "DELETE",
    );
    await req(
      "media/" + mid,
      { confirm: true, password },
      owner,
      200,
      "DELETE",
    );
    await get("media/" + mid + "/access", owner, 404);
    await assert.rejects(readFile(join(dir, mid)), { code: "ENOENT" });
    await req(
      "events/" + eventId,
      { confirm: true, password },
      owner,
      200,
      "DELETE",
    );
    await req("logout", {});
    await get(path, owner, 401);
  });
  await t.test(
    "login, automatic agent refresh, calendar, trends and narrow screens",
    async () => {
      const browser = await chromium.launch();
      try {
        const page = await browser.newPage();
        page.setDefaultTimeout(8000);
        await page.goto(origin + "/journal");
        await page.locator("input[type=password]").fill(password);
        await page.getByText("登录", { exact: true }).click();
        await page.locator(".folio").waitFor();
        assert.equal(
          await page.locator("textarea,input[type=file]").count(),
          0,
        );
        await req("login", { password });
        const auth = await req("tokens", {
          name: "test",
          days: 1,
          scopes: ["journal:write", "journal:read-summary", "media:write"],
        });
        const client = new Client({ name: "integration", version: "1" });
        try {
          await client.connect(
            new StdioClientTransport({
              command: process.execPath,
              args: ["scripts/agent.mjs"],
              env: {
                DAYFOLIO_URL: origin,
                DAYFOLIO_TOKEN: auth.token,
                DAYFOLIO_INBOX: dir,
              },
            }),
          );
          const invoke = async (name, args) => {
            const res = await client.callTool({ name, arguments: args });
            assert(!res.isError, res.content[0].text);
            return JSON.parse(res.content[0].text);
          };
          const probe = await invoke("check_connection", {});
          assert.equal(probe.grant_id, auth.id);
          assert.ok(probe.scopes.includes("journal:write"));
          const input = {
            message_id: randomUUID(),
            journal_date: day,
            events: [
              {
                kind: "life",
                precision: "reported",
                payload: {},
                occurred_at: null,
                raw_text: "UI test",
              },
            ],
          };
          const r = await invoke("record_message", input);
          const eid = r.results[0].event_id;
          assert.equal(
            (await invoke("record_message", input)).results[0].event_id,
            eid,
          );
          const file = await sharp({
            create: { width: 10, height: 10, channels: 3, background: "green" },
          })
            .png()
            .toBuffer();
          await writeFile(join(dir, "sample.png"), file);
          const image = await invoke("attach_image", {
            filename: "sample.png",
            kind: "photo",
            event_ids: [eid],
            journal_date: day,
          });
          assert(
            (await get(path)).events
              .find((x) => x.id === eid)
              .media.includes(image.media_id),
          );
          const summary = await invoke("check_day", { journal_date: day });
          assert.match(summary.comic_brief, /成年男性/);
          assert.equal(summary.events.length, 1);
          await invoke("write_review", {
            journal_date: day,
            title: "test",
            source_revision: summary.source_revision,
            reflection: "",
            daily_summary: "",
            next_steps: "",
          });
          await invoke("write_period", { from: day, to: day, content: "test" });
          const c = await invoke("propose_character", {
            name: "test",
            description: "test",
          });
          const art = await invoke("attach_image", {
            filename: "sample.png",
            kind: "comic",
            event_ids: [],
            journal_date: day,
          });
          const comic = {
            journal_date: day,
            media_id: art.media_id,
            character_version: c.character_version,
            source_revision: summary.source_revision,
            generation_source: "test",
            style: "test",
            panels: [{ caption: "test", time: "", linked_event_ids: [eid] }],
          };
          assert(
            (
              await client.callTool({
                name: "register_comic",
                arguments: comic,
              })
            ).isError,
          );
          await req("characters/" + c.character_version + "/approve", {});
          await invoke("register_comic", comic);
          await page
            .locator(".moment")
            .filter({ hasText: "UI test" })
            .waitFor({ timeout: 15000 });
          await page.getByLabel("放大漫画").waitFor();
          await req("tokens/" + auth.id, {}, owner, 200, "DELETE");
          assert(
            (
              await client.callTool({
                name: "check_day",
                arguments: { journal_date: day },
              })
            ).isError,
          );
        } finally {
          await client.close();
        }
        for (const width of [1440, 390, 320]) {
          await page.setViewportSize({ width, height: 844 });
          assert.equal(
            await page.evaluate(() => document.documentElement.scrollWidth),
            width,
          );
          await page.getByLabel("日历").click();
          await page.keyboard.press("Escape");
        }
        assert.equal(await page.locator(".sync").innerText(), "已同步");
        await page.getByLabel("个人菜单").click();
        await page.getByText("设置 · 目标与连接").click();
        await page.locator("#connection").waitFor();
        assert.equal(await page.locator(".sync").count(), 0);
        const issue = page.getByText("授权对话助手 · 30 天", { exact: true });
        const before = (await get("settings")).tokens.length;
        await issue.click();
        await page.getByText("已保存，隐藏密钥").click();
        await page.locator(".grant").filter({ hasText: "对话助手" }).waitFor();
        assert.equal(await issue.count(), 0);
        await page.reload();
        await page.locator("#connection").waitFor();
        assert.equal(await issue.count(), 0);
        assert.equal((await get("settings")).tokens.length, before + 1);
        await page.getByText("连接另一位助手或更换密钥").click();
        await page.getByLabel("新的授权名称").fill("对话助手");
        assert.ok(await page.getByText("创建新授权 · 30 天").isDisabled());
        await page.getByText("首次连接怎么配置？").click();
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth),
          320,
        );
        await page.getByText("自定义", { exact: true }).click();
        await page.getByLabel("持续天数").fill("14");
        await page.getByLabel("体重目标值").fill("60");
        await page.getByText("保存目标").click();
        await page.getByRole("status").waitFor();
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth),
          320,
        );
        const settings = await get("settings");
        const goal = settings.goals.at(-1);
        assert.equal(
          Date.parse(goal.until) - Date.parse(goal.date),
          13 * 86400000,
        );
        await page.getByText("趋势", { exact: true }).click();
        await page.locator(".charts").waitFor();
        assert.equal(await page.locator(".sync").count(), 0);
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth),
          320,
        );
      } finally {
        await browser.close();
      }
    },
  );
  await t.test("21 events, four images, comics and goals", () =>
    autumn({ req, get, origin, password }),
  );
});
