import { autumn } from "./autumn.mjs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { writeFile } from "node:fs/promises";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { unzipSync, strFromU8 } from "fflate";
import { verify, restore } from "../scripts/snapshot.mjs";
import { mkdtemp, rm, readFile, readdir, mkdir } from "node:fs/promises";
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
  const skill = await readFile("skills/dayfolio/SKILL.md", "utf8");
  await t.test(
    "public setup resources match the packaged skill and API contract",
    async () => {
      const discovery = await (await fetch(base + "health")).json();
      const publicArt = await fetch(origin + "/cat.webp");
      assert.match(
        publicArt.headers.get("cache-control") || "",
        /public.*max-age=3600/,
      );
      const healthResponse = await fetch(base + "health");
      assert.match(
        healthResponse.headers.get("cache-control") || "",
        /no-store/,
      );
      for (const [url, content, type] of [
        [discovery.skill, skill, "text/markdown"],
        [
          discovery.openapi,
          await readFile("docs/openapi.yaml", "utf8"),
          "application/yaml",
        ],
      ]) {
        const response = await fetch(origin + url);
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("content-type").split(";")[0], type);
        assert.equal(await response.text(), content);
      }
    },
  );
  const password = randomUUID();
  await assert.rejects(readFile(join(dir, "password.txt")), { code: "ENOENT" });
  const blocked = await fetch(base + "pairing/start", {
    method: "POST",
    headers: { origin, "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Not initialized",
      credential_hash: digest(randomUUID()),
    }),
  });
  assert.equal(blocked.status, 409);
  await assert.rejects(readFile(join(dir, "book.json")), { code: "ENOENT" });
  const setupPost = (body, headers = { origin }) =>
    fetch(base + "setup", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  await t.test(
    "fresh local setup is same-origin, one-time and hashes the chosen password",
    async () => {
      assert.equal(
        (await setupPost({ password }, { origin: "https://invalid.example" }))
          .status,
        403,
      );
      assert.equal(
        (
          await setupPost(
            { password },
            { origin, authorization: "Bearer synthetic" },
          )
        ).status,
        403,
      );
      assert.equal(
        (await setupPost({ password }, { origin: "http://localhost:" + port }))
          .status,
        403,
      );
      assert.equal((await setupPost({ password: "short" })).status, 400);
      const browser = await chromium.launch(
        process.env.DAYFOLIO_TEST_CHROMIUM
          ? { executablePath: process.env.DAYFOLIO_TEST_CHROMIUM }
          : {},
      );
      try {
        const page = await browser.newPage({
          viewport: { width: 320, height: 800 },
          serviceWorkers: "block",
        });
        await page.goto("http://localhost:" + port + "/login?next=%2Fjournal");
        await page.waitForURL(origin + "/login?next=%2Fjournal");
        assert.equal(page.url(), origin + "/login?next=%2Fjournal");
        await page.getByRole("heading", { name: "创建我的私人手账" }).waitFor();
        await page.getByLabel("设置密码", { exact: true }).fill(password);
        await page.getByLabel("确认密码", { exact: true }).fill(randomUUID());
        await page.getByRole("button", { name: "设置密码并打开手账" }).click();
        await page
          .getByRole("alert")
          .filter({ hasText: "两次输入的密码不一致" })
          .waitFor();
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth),
          320,
        );
        await page.getByLabel("确认密码", { exact: true }).fill(password);
        await page.getByRole("button", { name: "设置密码并打开手账" }).click();
        await page.locator(".folio").waitFor();
      } finally {
        await browser.close();
      }
      const stored = (await readFile(join(dir, "password.txt"), "utf8")).trim();
      assert(stored.startsWith("scrypt-v1$"));
      assert(!stored.includes(password));
      assert.equal((await setupPost({ password: randomUUID() })).status, 409);
      assert.equal(
        (await readFile(join(dir, "password.txt"), "utf8")).trim(),
        stored,
      );
    },
  );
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
    await req(
      "password-recovery/request",
      { email: "owner@example.org" },
      {},
      404,
    );
    await req(
      "password-recovery/complete",
      {
        email: "owner@example.org",
        code: "22222222",
        password: randomUUID(),
      },
      {},
      404,
    );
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
    const proof = {
      side: "current",
      target: "new@example.org",
      code: "01234567",
    };
    await req("account/verify-email", proof, {}, 401);
    await req("account/verify-email", proof, agent, 403);
    await req(
      "account/verify-email",
      proof,
      { ...owner, origin: "https://invalid.example" },
      403,
    );
    await req(
      "account/verify-email",
      { ...proof, code: "invalid" },
      owner,
      400,
    );
    await req("account/verify-email", proof, owner, 409);
    await req(
      "account",
      { current: password, change: { password: randomUUID() } },
      agent,
      403,
    );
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
    "local pairing requires explicit owner approval and never returns the token",
    async () => {
      const raw = randomUUID() + randomUUID();
      const credential = { authorization: "Bearer " + raw };
      const input = { name: "Pairing test", credential_hash: digest(raw) };
      await req(
        "pairing/start",
        input,
        { origin: "https://invalid.example" },
        403,
      );
      const pending = await req("pairing/start", input, {});
      assert.equal(pending.status, "pending");
      assert(!JSON.stringify(pending).includes(raw));
      const status = await req(
        "pairing/status",
        { id: pending.id },
        credential,
      );
      assert.equal(status.status, "pending");
      await get("connection", credential, 401);
      await req("pairing/approve", { id: pending.id }, {}, 401);
      await req("pairing/approve", { id: pending.id }, agent, 403);
      const list = await get("settings");
      const candidate = list.pairings.find((p) => p.id === pending.id);
      assert.equal(candidate.name, "Pairing test");
      assert(!JSON.stringify(candidate).includes(input.credential_hash));
      await req("pairing/approve", { id: pending.id }, owner);
      const approved = await req(
        "pairing/status",
        { id: pending.id },
        credential,
      );
      assert.equal(approved.status, "approved");
      const connected = await get("connection", credential);
      assert.equal(connected.grant_id, approved.grant_id);
      await req("pairing/approve", { id: pending.id }, owner, 404);
      await get(path, credential, 403);
      await req("tokens/" + connected.grant_id, {}, owner, 200, "DELETE");
      const stopped = await req(
        "pairing/status",
        { id: pending.id },
        credential,
        401,
      );
      assert.equal(stopped.error.stop_sync, true);
      assert.equal((await get(path)).revision, 0);
    },
  );
  await t.test(
    "paired CLI and browser approval require no copied secret",
    async () => {
      const run = async (...args) =>
        JSON.parse(
          (
            await promisify(execFile)(
              process.execPath,
              ["scripts/connect-agent.mjs", ...args],
              {
                env: {
                  ...process.env,
                  DAYFOLIO_HOME: dir,
                  DAYFOLIO_URL: origin,
                },
              },
            )
          ).stdout,
        );
      const name = "Grok Bot synthetic";
      const start = await run("connect", name);
      assert.equal(start.status, "pending");
      assert.equal(start.approval_url, origin + "/settings#connection");
      assert.equal((await run("connect", name)).status, "pending");
      const list = await get("settings");
      const pending = list.pairings.find((p) => p.name === name);
      assert.equal(pending.id.slice(0, 8), start.pairing_id);
      const browser = await chromium.launch(
        process.env.DAYFOLIO_TEST_CHROMIUM
          ? { executablePath: process.env.DAYFOLIO_TEST_CHROMIUM }
          : {},
      );
      try {
        const context = await browser.newContext({
          viewport: { width: 375, height: 800 },
          serviceWorkers: "block",
        });
        const [cookieName, cookieValue] = owner.cookie.split("=");
        await context.addCookies([
          { name: cookieName, value: cookieValue, url: origin },
        ]);
        const page = await context.newPage();
        await page.goto(start.approval_url);
        const region = page.getByRole("region", { name: "等待确认的连接请求" });
        await region.getByText(name + " · " + start.pairing_id).waitFor();
        await region.getByRole("button", { name: "允许连接" }).click();
        await page.getByText(/已允许连接/).waitFor();
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth),
          375,
        );
      } finally {
        await browser.close();
      }
      const finish = await run("connect", name);
      assert.equal(finish.status, "connected");
      assert(finish.scopes.includes("journal:write"));
      const grant = (await get("settings")).tokens.find((t) => t.name === name);
      assert.equal(grant.id.slice(0, 8), finish.grant_id);
      assert.equal((await run("connect", name)).grant_id, finish.grant_id);
      const connection = await run("api", name, "GET", "connection");
      assert.equal(connection.grant_id, grant.id);
      assert.equal((await get(path)).revision, 0);
      await req("tokens/" + grant.id, {}, owner, 200, "DELETE");
      await assert.rejects(
        run("connect", name),
        (e) => JSON.parse(e.stdout).stop_sync === true,
      );
      await assert.rejects(run("connect", name), /No active connection/);
      await run("forget", name);
    },
  );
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
      await req(
        "goals",
        [
          { kind: "sleep", value: 28800 },
          { kind: "strength", value: 0.5 },
        ],
        owner,
        400,
      );
      assert.equal((await get("settings")).currentGoals.sleep, undefined);
      await req("goals", { kind: "meditation", value: 600 });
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
    const revoked = await req("tokens/" + grant.id, {}, owner, 200, "DELETE");
    const ended = { authorization: "Bearer " + grant.token };
    const refused = await get("connection", ended, 401);
    assert.equal(refused.error.code, "grant_revoked");
    assert.equal(refused.error.stop_sync, true);
    assert.equal(
      (
        await req(
          "events",
          [],
          { ...ended, "Idempotency-Key": randomUUID() },
          401,
        )
      ).error.code,
      "grant_revoked",
    );
    assert.equal(
      (
        await get(
          "connection",
          { authorization: "Bearer " + randomUUID() },
          401,
        )
      ).error.code,
      "unauthorized",
    );
    assert.equal(
      (await req("tokens/" + grant.id, {}, owner, 200, "DELETE")).revoked_at,
      revoked.revoked_at,
    );
    const metadata = (await get("settings")).tokens.find(
      (x) => x.id === grant.id,
    );
    assert.equal(metadata.revoked_at, revoked.revoked_at);
    assert.equal(metadata.hash, undefined);
    // An expired fixture is isolated in this test's temporary local store.
    const exp = await req("tokens", {
      name: "expired fixture",
      days: 1,
      scopes: ["journal:write"],
    });
    const book = JSON.parse(await readFile(join(dir, "book.json"), "utf8"));
    book.tokens.find((t) => t.id === exp.id).expires = Date.now() - 1000;
    await writeFile(join(dir, "book.json"), JSON.stringify(book), {
      mode: 0o600,
    });
    const expired = await get(
      "connection",
      { authorization: "Bearer " + exp.token },
      401,
    );
    assert.equal(expired.error.code, "grant_expired");
    assert.equal(expired.error.stop_sync, true);
    assert.equal((await get(path)).events.length, 0);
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
      for (const item of items)
        assert.deepEqual(item.goal_progress.water, {
          actual: e.payload.volume_ml,
          target: 1,
          unit: "mL",
          difference: e.payload.volume_ml - 1,
          status: "met",
        });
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
  await t.test(
    "complete backup is owner-only, reauthenticated, read-only and restorable",
    async () => {
      const credentials = { confirm: true, password };
      await req("backup/full", credentials, {}, 401);
      await req("backup/full", credentials, agent, 403);
      await req(
        "backup/full",
        credentials,
        { ...owner, origin: "https://invalid.example" },
        403,
      );
      await req("backup/full", { password }, owner, 400);
      await req(
        "backup/full",
        { ...credentials, password: randomUUID() },
        owner,
        401,
      );
      const before = await readFile(join(dir, "book.json"));
      const m = await req("backup/full", credentials);
      assert.equal(m.schema_version, 1);
      assert(m.book.history.length > 0);
      assert(
        m.book.days[day].events.some(
          (e) => e.id === eventId && e.media.includes(mid),
        ),
      );
      assert.deepEqual(m.book.tokens, []);
      assert.deepEqual(m.book.pairings, []);
      assert.deepEqual(m.book.sessions, []);
      assert(
        m.book.media.every((x) => !("upload_id" in x) && !("expires" in x)),
      );
      assert.equal(m.files.length, 2);
      assert(!JSON.stringify(m).includes(agent.authorization.slice(7)));
      assert.deepEqual(await readFile(join(dir, "book.json")), before);
      const backupRoot = join(dir, "full-backup-cli");
      await promisify(execFile)(
        process.execPath,
        ["scripts/full-backup.mjs", backupRoot, "--confirm"],
        {
          env: {
            ...process.env,
            DAYFOLIO_URL: origin,
            DAYFOLIO_PASSWORD: password,
          },
          timeout: 30000,
        },
      );
      const [name] = await readdir(join(backupRoot, "snapshots"));
      const source = join(backupRoot, "snapshots", name),
        destination = join(dir, "full-backup-restored");
      const b = await verify(source);
      assert.deepEqual(b, m.book);
      await restore(source, destination);
      assert.deepEqual(
        await readFile(join(destination, mid)),
        await readFile(join(dir, mid)),
      );
      assert.deepEqual(
        await readFile(join(destination, mid + "-thumb")),
        await readFile(join(dir, mid + "-thumb")),
      );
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
      const browser = await chromium.launch(
        process.env.DAYFOLIO_TEST_CHROMIUM
          ? { executablePath: process.env.DAYFOLIO_TEST_CHROMIUM }
          : {},
      );
      try {
        const page = await browser.newPage();
        page.setDefaultTimeout(8000);
        let dayRequests = 0;
        page.on("request", (request) => {
          if (request.url().startsWith(base + "days/")) dayRequests++;
        });
        await page.goto(origin + "/journal");
        await page.locator("input[type=password]").fill(password);
        await page.getByText("登录", { exact: true }).click();
        await page.locator(".folio").waitFor();
        assert.equal(
          dayRequests,
          0,
          "initial journal should come from the authenticated page request",
        );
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
          assert.equal(client.getInstructions(), skill);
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
          assert.equal(r.goal_progress.meditation.target, 600);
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
          assert.equal(summary.goals.meditation, 600);
          assert.equal(summary.goal_progress.meditation.status, "unrecorded");
          assert.equal(summary.goal_progress.meditation.difference, null);
          assert.match(summary.review_brief, /goal_progress/);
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
          let releaseImage;
          const imageGate = new Promise((resolve) => {
            releaseImage = resolve;
          });
          await page.route(
            "**/api/v1/media/" + art.media_id + "/access*",
            async (route) => {
              await imageGate;
              await route.continue();
            },
          );
          await invoke("register_comic", comic);
          await page
            .locator(".moment")
            .filter({ hasText: "UI test" })
            .waitFor({ timeout: 15000 });
          const frame = page.locator(".print");
          await page.getByLabel("放大漫画").waitFor();
          await page.getByText("漫画正在加载…", { exact: true }).waitFor();
          const bounds = [];
          for (const width of [1440, 390]) {
            await page.setViewportSize({ width, height: 900 });
            const box = await frame.boundingBox();
            assert(box.height > 200, "loading artwork reserves a full frame");
            bounds.push(box);
          }
          releaseImage();
          await page.locator(".comic-art img.loaded").waitFor();
          for (const [index, width] of [1440, 390].entries()) {
            await page.setViewportSize({ width, height: 900 });
            const box = await frame.boundingBox();
            assert(Math.abs(box.height - bounds[index].height) < 1);
            assert(Math.abs(box.width - bounds[index].width) < 1);
          }
          await req("tokens/" + auth.id, {}, owner, 200, "DELETE");
          const stopped = await client.callTool({
            name: "check_day",
            arguments: { journal_date: day },
          });
          assert(stopped.isError);
          const detail = JSON.parse(stopped.content[0].text);
          assert.equal(detail.code, "grant_revoked");
          assert.equal(detail.stop_sync, true);
          const latched = await client.callTool({
            name: "record_message",
            arguments: input,
          });
          assert(latched.isError);
          assert.equal(latched.content[0].text, stopped.content[0].text);
          assert.equal(
            (await get(path)).events.filter((x) => x.id === eid).length,
            1,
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
          const pdf = page.getByRole("button", { name: "导出当天 PDF" });
          assert(await pdf.isVisible());
          assert.match(await pdf.innerText(), /PDF/);
          assert(
            await pdf.evaluate((el) => {
              const box = el.getBoundingClientRect();
              const bar = el.closest(".datebar").getBoundingClientRect();
              return (
                box.width >= 44 &&
                box.height >= 44 &&
                box.left >= bar.left - 1 &&
                box.right <= bar.right + 1
              );
            }),
            "PDF button is easy to tap and fits at " + width,
          );
          await page.getByLabel("日历").click();
          await page.keyboard.press("Escape");
        }
        assert.equal(await page.locator(".sync").innerText(), "已同步");
        await page.getByLabel("个人设置").click();
        assert.equal(await page.locator("dialog").count(), 0);
        await page.getByRole("navigation", { name: "设置分类" }).waitFor();
        assert.equal(await page.locator(".settings-category").count(), 5);
        assert.equal(await page.locator(".settings-panel").count(), 0);
        const github = page.getByRole("link", { name: "GitHub · 开源项目" });
        assert.equal(
          await github.getAttribute("href"),
          "https://github.com/zhiwehu/dayfolio",
        );
        assert.equal(await github.getAttribute("target"), "_blank");
        assert.equal(await page.locator(".sync").count(), 0);
        await page.goBack();
        await page.locator(".folio").waitFor();
        await page.goForward();
        await page.getByRole("navigation", { name: "设置分类" }).waitFor();
        for (const width of [320, 390, 1440]) {
          await page.setViewportSize({ width, height: 844 });
          assert.equal(
            await page.evaluate(() => document.documentElement.scrollWidth),
            width,
          );
          assert.equal(await page.locator(".settings-category").count(), 5);
          await page.locator(".settings-panel").waitFor({
            state: width >= 880 ? "visible" : "detached",
          });
          assert.equal(
            await page.locator(".settings-panel").count(),
            width >= 880 ? 1 : 0,
          );
        }
        await page.getByRole("link", { name: /数据与备份/ }).click();
        await page.locator(".download-journal").waitFor();
        assert.equal(await page.locator(".target-sheet").count(), 0);
        assert.equal(await page.locator("#connection").count(), 0);
        const desktopMenu = await page.locator(".settings-menu").boundingBox();
        const desktopPanel = await page
          .locator(".settings-panel")
          .boundingBox();
        assert(desktopMenu.x + desktopMenu.width < desktopPanel.x);
        assert.equal(
          await page
            .locator('[aria-current="page"].settings-category')
            .getAttribute("href"),
          "/settings#data",
        );
        await page.goBack();
        await page.locator(".target-sheet").waitFor();
        await page.setViewportSize({ width: 320, height: 844 });
        await page.getByRole("link", { name: /外观与漫画/ }).focus();
        await page.keyboard.press("Enter");
        await page.getByText("手账配色", { exact: true }).waitFor();
        assert.equal(await page.locator(".target-sheet").count(), 0);
        assert.equal(await page.locator("#connection").count(), 0);
        await page.getByRole("button", { name: "松烟" }).click();
        assert.equal(
          await page.locator("body").getAttribute("data-ink"),
          "pine",
        );
        await page.goBack();
        await page.getByRole("navigation", { name: "设置分类" }).waitFor();
        await page.goForward();
        await page.getByText("手账配色", { exact: true }).waitFor();
        await page.reload();
        await page.getByText("手账配色", { exact: true }).waitFor();
        assert.equal(
          await page.locator("body").getAttribute("data-ink"),
          "pine",
        );
        await page.getByRole("button", { name: "靛海" }).click();
        await page.getByRole("link", { name: "返回设置" }).click();
        await page.getByRole("link", { name: /账号与安全/ }).click();
        await page.getByText("修改密码", { exact: true }).click();
        await page.getByLabel("当前密码").fill(password);
        await page.getByLabel("新密码", { exact: true }).fill(randomUUID());
        await page.getByLabel("确认新密码").fill(randomUUID());
        await page.getByRole("button", { name: "保存新密码" }).click();
        await page.getByText("两次输入的新密码不一致").waitFor();
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth),
          320,
        );
        await page.getByText("修改密码", { exact: true }).click();
        // Verify the actual UI emits PowerShell-safe Windows helper instructions,
        // without requiring a Windows device or exposing a connection secret.
        const windowsPage = await browser.newPage({
          viewport: { width: 320, height: 800 },
        });
        try {
          await windowsPage
            .context()
            .addCookies(await page.context().cookies());
          await windowsPage
            .context()
            .grantPermissions(["clipboard-read", "clipboard-write"]);
          const executable =
            "C:\\Program Files\\Dayfolio 测试\\connect\\dayfolio-connect.exe";
          await windowsPage.route("**/api/v1/settings", async (route) => {
            const data = await (await route.fetch()).json();
            await route.fulfill({
              json: {
                ...data,
                agentPlatform: "windows",
                agentConnectTool: executable,
              },
            });
          });
          await windowsPage.goto(origin + "/settings#connection");
          await windowsPage
            .getByRole("button", { name: "连接新助手", exact: true })
            .click();
          await windowsPage.getByLabel("给助手起个名字").fill("测试 '助手'");
          await windowsPage
            .locator("form.pairing-guide")
            .getByRole("button", { name: "复制连接文字", exact: true })
            .click();
          const prompt = await windowsPage.evaluate(() =>
            navigator.clipboard.readText(),
          );
          assert(
            prompt.includes(
              "& '" +
                executable +
                "' --url '" +
                origin +
                "' connect '测试 ''助手'''",
            ),
          );
          assert(prompt.includes("本机 PowerShell"));
          assert(!prompt.includes("DAYFOLIO_URL="));
        } finally {
          // prepareQuick refreshes settings after copying; let the synthetic
          // response finish before disposing the isolated browser context.
          await windowsPage.unrouteAll({ behavior: "wait" });
          await windowsPage.close();
        }
        // Exercise the cloud UI with synthetic responses, never contacting Supabase.
        const security = await browser.newPage({
          viewport: { width: 320, height: 800 },
        });
        security.setDefaultTimeout(5000);
        await security.context().addCookies(await page.context().cookies());
        let noviceGrant;
        await security.route("**/api/v1/settings", async (route) => {
          const original = await route.fetch();
          const data = await original.json();
          await route.fulfill({
            json: {
              ...data,
              tokens: noviceGrant ? [...data.tokens, noviceGrant] : data.tokens,
              local: false,
              email: "old@example.org",
            },
          });
        });
        await security.route("**/api/v1/account", (route) =>
          route.fulfill({ json: { pending: true } }),
        );
        await security.route("**/api/v1/account/verify-email", (route) => {
          const { side, code, target } = route.request().postDataJSON();
          assert.equal(target, "new@example.org");
          return code === "11111111"
            ? route.fulfill({
                status: 400,
                json: { error: { code: "invalid_email_code" } },
              })
            : route.fulfill({ json: { pending: side === "current" } });
        });
        await security.goto(origin + "/settings#connection");
        const novice = security.locator("#connection");
        await novice.waitFor();
        assert(await novice.innerText());
        if (await novice.locator(".grant").count())
          assert.equal(await novice.locator(".connection-example").count(), 0);
        else assert.match(await novice.innerText(), /边聊边记，不用填表/);
        assert.doesNotMatch(
          await novice.innerText(),
          /HTTPS|MCP|HTTP API|localhost/,
        );
        await security.route("**/api/v1/tokens", (route) => {
          assert.equal(route.request().method(), "POST");
          assert.equal(route.request().postDataJSON().name, "入门助手");
          noviceGrant = {
            id: randomUUID(),
            name: "入门助手",
            revoked: false,
            expires: Date.now() + 86400000,
            scopes: ["journal:write"],
          };
          return route.fulfill({
            json: { id: noviceGrant.id, token: "synthetic-connection-token" },
          });
        });
        await security
          .context()
          .grantPermissions(["clipboard-read", "clipboard-write"]);
        await novice.getByRole("button", { name: "连接新助手" }).click();
        await novice.getByLabel("给助手起个名字").fill("入门助手");
        await novice
          .locator("form.pairing-guide")
          .getByRole("button", { name: "复制连接文字", exact: true })
          .click();
        const hostedWait = novice.locator(".pairing-waiting");
        await hostedWait.waitFor();
        await security.waitForFunction(async () =>
          (await navigator.clipboard.readText()).includes(
            "本次是我明确选择连接新助手",
          ),
        );
        const hostedPrompt = await security.evaluate(() =>
          navigator.clipboard.readText(),
        );
        assert.match(hostedPrompt, /本次是我明确选择连接新助手/);
        assert.match(hostedPrompt, /无需使用我的 Mac，无需让我复制密钥/);
        assert.equal(await novice.locator(".pair-key").count(), 0);
        assert.equal(
          noviceGrant,
          undefined,
          "default hosted pairing must not issue a manual grant",
        );
        await hostedWait.getByRole("button", { name: "返回" }).click();
        await novice.getByRole("button", { name: "连接新助手" }).click();
        await novice.getByLabel("给助手起个名字").fill("入门助手");
        await novice.getByText("助手无法自动连接？").click();
        await novice.getByRole("button", { name: "使用连接码" }).click();
        await novice
          .locator(".pairing-guide")
          .getByRole("button", { name: "复制连接文字" })
          .waitFor();
        assert(
          await novice.getByRole("button", { name: "复制连接码" }).isVisible(),
        );
        assert.doesNotMatch(
          await novice.innerText(),
          /synthetic-connection-token|HTTPS|MCP|HTTP API|localhost/,
        );
        await security
          .context()
          .grantPermissions(["clipboard-read", "clipboard-write"]);
        await novice
          .locator(".pairing-guide")
          .getByRole("button", { name: "复制连接文字" })
          .click();
        const firstPrompt = await security.evaluate(() =>
          navigator.clipboard.readText(),
        );
        assert.match(firstPrompt, /连接或更新/);
        assert.match(firstPrompt, /自动对照每日目标/);
        assert.doesNotMatch(firstPrompt, /synthetic-connection-token/);
        await novice.getByText("已完成，收起连接码").click();
        await novice
          .locator(".grant")
          .filter({ hasText: "入门助手" })
          .getByRole("button", { name: "复制连接文字" })
          .click();
        await novice
          .locator(".grant")
          .filter({ hasText: "入门助手" })
          .getByText("已复制", { exact: true })
          .waitFor();
        const activePrompt = await security.evaluate(() =>
          navigator.clipboard.readText(),
        );
        assert.match(activePrompt, /已有有效授权/);
        assert.match(activePrompt, /找不到旧凭据，停止，不发起新请求/);
        assert.doesNotMatch(
          activePrompt,
          /synthetic-connection-token|本次是我明确选择连接新助手/,
        );
        assert.equal(await novice.locator(".pair-key").count(), 0);

        for (const width of [320, 390, 430, 1440]) {
          await security.setViewportSize({ width, height: 844 });
          assert.equal(
            await security.evaluate(() => document.documentElement.scrollWidth),
            width,
          );
        }
        await security.setViewportSize({ width: 320, height: 800 });
        await security.getByRole("link", { name: "返回设置" }).click();
        await security.getByRole("link", { name: /账号与安全/ }).click();
        await security.getByRole("button", { name: "修改邮箱" }).click();
        await security.getByLabel("当前密码").fill(randomUUID());
        await security
          .getByLabel("新邮箱", { exact: true })
          .fill("new@example.org");
        await security.getByRole("button", { name: "发送验证邮件" }).click();
        await security.locator(".verification-steps").waitFor();
        for (const width of [320, 390, 430, 1440]) {
          await security.setViewportSize({ width, height: 844 });
          const boxes = await security
            .locator(".verify-email")
            .evaluateAll((forms) =>
              forms.map((form) => {
                const panel = form.getBoundingClientRect();
                const input = form
                  .querySelector("input")
                  .getBoundingClientRect();
                const button = form
                  .querySelector("button")
                  .getBoundingClientRect();
                return {
                  compact: panel.height < 180,
                  aligned: Math.abs(input.top - button.top) < 2,
                  fits:
                    input.left >= panel.left &&
                    button.right <= panel.right &&
                    panel.right <= document.documentElement.clientWidth,
                };
              }),
            );
          assert.deepEqual(
            boxes,
            [
              { compact: true, aligned: true, fits: true },
              { compact: true, aligned: true, fits: true },
            ],
            "email verification layout at " + width,
          );
        }
        await security.setViewportSize({ width: 320, height: 844 });
        await security.getByLabel(/原邮箱验证码/).fill("11111111");
        await security.getByRole("button", { name: "验证原邮箱" }).click();
        await security.getByText(/原邮箱验证码错误/).waitFor();
        await security.getByLabel(/原邮箱验证码/).fill("01234567");
        await security.getByRole("button", { name: "验证原邮箱" }).click();
        await security.getByText(/原邮箱已验证/).waitFor();
        assert.equal(
          await security.evaluate(() => document.documentElement.scrollWidth),
          320,
        );
        await security.route("**/login?changed=email", (route) =>
          route.fulfill({ contentType: "text/html", body: "signed out" }),
        );
        await security.getByLabel(/新邮箱验证码/).fill("12345678");
        await security.getByRole("button", { name: "验证新邮箱" }).click();
        await security.waitForURL(origin + "/login?changed=email");
        await security.close();
        await page.getByRole("link", { name: "返回设置" }).click();
        await page.getByRole("link", { name: /连接智能体/ }).click();
        await page.locator("#connection").waitFor();
        const issue = page.getByRole("button", { name: "连接新助手" });
        const before = (await get("settings")).tokens.length;
        assert.equal(
          await page.locator(".connection-advanced").getAttribute("open"),
          null,
        );
        await issue.click();
        await page.getByLabel("给助手起个名字").fill("示例助手");
        await page
          .locator("form.pairing-guide")
          .getByRole("button", { name: "复制连接文字", exact: true })
          .click();
        const waitPanel = page.locator(".pairing-waiting");
        await waitPanel.waitFor();
        assert.equal(await page.locator(".connection-example").count(), 0);
        await waitPanel.getByText("助手说无法连接？").click();
        assert.match(await waitPanel.innerText(), /不必生成连接码/);
        for (const width of [320, 390, 1440]) {
          await page.setViewportSize({ width, height: 844 });
          assert.equal(
            await page.evaluate(() => document.documentElement.scrollWidth),
            width,
          );
        }
        await page.setViewportSize({ width: 320, height: 844 });
        await waitPanel.getByRole("button", { name: "返回" }).click();
        await issue.click();
        await page.getByLabel("给助手起个名字").fill("对话助手");
        await page.getByText("助手无法自动连接？").click();
        const receipt = page.waitForResponse(
          (r) =>
            r.url().endsWith("/api/v1/tokens") &&
            r.request().method() === "POST",
        );
        await page.getByRole("button", { name: "使用连接码" }).click();
        const newlyIssued = await (await receipt).json();
        await page
          .locator(".pairing-guide")
          .getByRole("button", { name: "复制连接文字" })
          .waitFor();
        assert(
          !(await page.locator("#connection").innerText()).includes(
            newlyIssued.token,
          ),
        );
        await page.getByRole("button", { name: "显示", exact: true }).click();
        assert(
          (await page.locator(".pair-key code").innerText()) ===
            newlyIssued.token,
        );
        await page.getByRole("button", { name: "隐藏", exact: true }).click();
        assert(
          !(await page.locator("#connection").innerText()).includes(
            newlyIssued.token,
          ),
        );
        for (const width of [320, 390, 430, 1440]) {
          await page.setViewportSize({ width, height: 844 });
          assert.equal(
            await page.evaluate(() => document.documentElement.scrollWidth),
            width,
          );
        }
        await page.setViewportSize({ width: 320, height: 844 });
        await page.getByText("已完成，收起连接码").click();
        await page.locator(".grant").filter({ hasText: "对话助手" }).waitFor();
        assert.equal(await page.locator(".connection-example").count(), 0);
        assert(
          await page.locator(".grant-card .grant-actions").first().isVisible(),
        );
        await page.reload();
        await page.locator("#connection").waitFor();
        assert(await issue.isVisible());
        assert.equal((await get("settings")).tokens.length, before + 1);
        assert.equal(await page.locator(".pair-key").count(), 0);
        await issue.click();
        await page.getByLabel("给助手起个名字").fill("对话助手");
        await page.getByText("助手无法自动连接？").click();
        assert.ok(
          await page.getByRole("button", { name: "使用连接码" }).isDisabled(),
        );
        await page.getByRole("button", { name: "取消", exact: true }).click();
        assert.doesNotMatch(
          await page.locator("#connection").innerText(),
          /HTTPS|HTTP API|MCP|本机 Node/,
        );
        page.once("dialog", (dialog) => dialog.accept());
        await page
          .getByRole("button", {
            name: "断开 对话助手 " + newlyIssued.id.slice(0, 8),
          })
          .click();
        await page.getByRole("region", { name: "撤销授权通知" }).waitFor();
        assert(
          await page.getByRole("button", { name: "复制撤销通知" }).isVisible(),
        );
        assert(
          !(await page.locator("#connection").innerText()).includes(
            newlyIssued.token,
          ),
        );
        const ended = await get(
          "connection",
          { authorization: "Bearer " + newlyIssued.token },
          401,
        );
        assert.equal(ended.error.code, "grant_revoked");
        await page.getByRole("button", { name: "关闭提示" }).click();
        await page.reload();
        await page.locator("#connection").waitFor();
        assert.equal(await page.locator(".grant-history").count(), 0);
        assert.equal(await page.locator(".inactive-grant").count(), 0);
        await page.getByText("连接遇到问题？", { exact: true }).click();
        assert(
          await page.getByText("开发者接入说明", { exact: true }).isVisible(),
        );
        assert.doesNotMatch(
          await page.locator("#connection").innerText(),
          /HTTPS|HTTP API|MCP|自动记录与目标对照/,
        );
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth),
          320,
        );
        await page.getByRole("link", { name: "返回设置" }).click();
        await page.getByRole("link", { name: /健康目标/ }).click();
        await page.locator(".target-sheet").waitFor();
        assert.match(
          await page.locator(".target-actions").innerText(),
          /按动作总次数累计，不按场次计算/,
        );
        assert.equal(
          await page.locator(".target-sheet input[type=date]").count(),
          0,
        );
        assert.deepEqual(
          await page
            .locator(".target-grid .target-value small")
            .allTextContents(),
          ["kg", "mL/天", "小时/天", "分钟/天", "次/天", "分钟/天"],
        );
        await page.setViewportSize({ width: 320, height: 844 });
        await page.getByLabel("冥想目标值").fill("15");
        await page.getByLabel("体重目标值").fill("60");
        await page.getByText("保存目标").click();
        await page.getByText("目标已保存", { exact: true }).waitFor();
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth),
          320,
        );
        const settings = await get("settings");
        assert.equal(settings.currentGoals.weight, 60);
        assert.equal(settings.currentGoals.meditation, 900);
        assert.equal(settings.goals.at(-1).until, undefined);
        assert.equal(settings.goals.at(-1).date, day);
        assert.equal(
          await page.getByText("自动记录与目标对照", { exact: true }).count(),
          0,
        );
        await page.getByRole("link", { name: "返回设置" }).click();
        await page.getByRole("link", { name: /数据与备份/ }).click();
        await page.locator(".download-journal").waitFor();
        const downloadsCard = page.locator(".download-journal");
        assert.equal(await downloadsCard.count(), 1);
        assert(!(await downloadsCard.locator(".journal-export").isVisible()));
        await downloadsCard
          .getByText("只导出指定日期", { exact: true })
          .click();
        for (const width of [320, 390, 1440]) {
          await page.setViewportSize({ width, height: 844 });
          const form = page.locator(".journal-export");
          await form.getByLabel("开始日期").fill(day);
          await form.getByLabel("结束日期").fill(day);
          const layout = await form.evaluate((el) => {
            const panel = el.getBoundingClientRect();
            return [...el.querySelectorAll('input[type="date"]')].map(
              (input) => {
                const label = input.closest("label").getBoundingClientRect();
                const rect = input.getBoundingClientRect();
                return (
                  rect.width > 0 &&
                  rect.left >= label.left - 1 &&
                  rect.right <= label.right + 1 &&
                  rect.right <= panel.right + 1 &&
                  rect.right <= document.documentElement.clientWidth
                );
              },
            );
          });
          assert.deepEqual(
            layout,
            [true, true],
            "export dates must fit at " + width,
          );
        }
        await page.setViewportSize({ width: 320, height: 844 });
        // Download a real browser-generated backup archive and verify every file.
        const backup = page.locator(".full-backup");
        await backup.getByLabel("备份密码").fill(password);
        const downloadWait = page.waitForEvent("download");
        await backup.getByRole("button", { name: "下载完整手账" }).click();
        const download = await downloadWait;
        assert(download.suggestedFilename().endsWith(".zip"));
        const entries = unzipSync(
          new Uint8Array(await readFile(await download.path())),
        );
        const sums = JSON.parse(strFromU8(entries["checksums.json"]));
        const manifest = JSON.parse(strFromU8(entries["book.json"]));
        const current = JSON.parse(
          await readFile(join(dir, "book.json"), "utf8"),
        );
        assert.deepEqual(manifest.history, current.history);
        assert.deepEqual(manifest.periods, current.periods);
        assert(manifest.periods.length > 0);
        assert.deepEqual(manifest.tokens, []);
        assert.deepEqual(manifest.sessions, []);
        assert(manifest.days[day].comics.length);
        assert.deepEqual(
          Object.keys(entries).sort(),
          ["checksums.json", ...Object.keys(sums)].sort(),
        );
        for (const [name, digestExpected] of Object.entries(sums)) {
          assert.equal(digest(entries[name]), digestExpected);
        }
        const target = join(dir, "browser-backup-zip");
        await mkdir(target, { mode: 0o700 });
        for (const [name, bytes] of Object.entries(entries)) {
          assert(
            /^(book\.json|checksums\.json|[a-f0-9-]{36}(-thumb)?)$/.test(name),
          );
          await writeFile(join(target, name), bytes, { mode: 0o600 });
        }
        await verify(target);
        const restored = join(dir, "browser-backup-restored");
        await restore(target, restored);
        for (const m of manifest.media.filter((x) => x.ready)) {
          assert.deepEqual(
            await readFile(join(restored, m.id)),
            await readFile(join(dir, m.id)),
          );
          assert.deepEqual(
            await readFile(join(restored, m.id + "-thumb")),
            await readFile(join(dir, m.id + "-thumb")),
          );
        }
        // Boot the recovered journal in a fresh isolated port and verify it can
        // actually authenticate, browse records, and retrieve original media.
        const restoredPort = String(51000 + Math.floor(Math.random() * 9000));
        const restoredOrigin = "http://127.0.0.1:" + restoredPort;
        const restoredServer = spawn(process.execPath, ["scripts/local.mjs"], {
          env: {
            ...process.env,
            DAYFOLIO_HOME: restored,
            DAYFOLIO_DEMO: "1",
            PORT: restoredPort,
          },
          stdio: "ignore",
        });
        try {
          let healthy = false;
          for (let i = 0; i < 100; i++) {
            if (
              await fetch(restoredOrigin + "/api/v1/health")
                .then((r) => r.ok)
                .catch(() => false)
            ) {
              healthy = true;
              break;
            }
            await wait(100);
          }
          assert(healthy);
          const newPassword = (
            await readFile(join(restored, "password.txt"), "utf8")
          ).trim();
          assert.notEqual(newPassword, password);
          const signedIn = await fetch(restoredOrigin + "/api/v1/login", {
            method: "POST",
            headers: {
              origin: restoredOrigin,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ password: newPassword }),
          });
          assert.equal(signedIn.status, 200);
          const cookie = signedIn.headers.get("set-cookie").split(";")[0];
          const recovered = await (
            await fetch(restoredOrigin + "/api/v1/days/" + day, {
              headers: { cookie },
            })
          ).json();
          assert.deepEqual(recovered.events, manifest.days[day].events);
          assert.deepEqual(recovered.comics, manifest.days[day].comics);
          const ready = manifest.media.find((x) => x.ready);
          const original = await fetch(
            restoredOrigin + "/api/v1/media/" + ready.id + "/access",
            { headers: { cookie } },
          );
          assert.equal(original.status, 200);
          assert.equal(
            digest(Buffer.from(await original.arrayBuffer())),
            ready.sha256,
          );
        } finally {
          restoredServer.kill("SIGTERM");
          await wait(500);
        }
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth),
          320,
        );
        // The local browser backup now stages originals server-side.
        // Inject a real missing original in this isolated synthetic journal;
        // the UI must never start a download or mutate ledger data.
        let downloads = 0;
        const onDownload = () => downloads++;
        page.on("download", onDownload);
        const missing = manifest.media.find((m) => m.ready);
        const originalPath = join(dir, missing.id);
        const originalBytes = await readFile(originalPath);
        const ledgerBefore = await readFile(join(dir, "book.json"));
        await rm(originalPath);
        try {
          await backup.getByLabel("备份密码").fill(password);
          await backup.getByRole("button", { name: "下载完整手账" }).click();
          await backup
            .getByRole("status")
            .filter({ hasText: "附件缺失或校验失败，未生成备份" })
            .waitFor();
          assert.equal(downloads, 0);
          assert.deepEqual(
            await readFile(join(dir, "book.json")),
            ledgerBefore,
          );
        } finally {
          await writeFile(originalPath, originalBytes, { mode: 0o600 });
          page.off("download", onDownload);
        }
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
  await t.test(
    "password rotation verifies current password, persists and invalidates sessions",
    async () => {
      const next = randomUUID();
      const update = { current: password, change: { password: next } };
      await req("account", update, {}, 401);
      await req(
        "account",
        update,
        { ...owner, origin: "https://invalid.example" },
        403,
      );
      await req("account", { ...update, current: randomUUID() }, owner, 401);
      await req(
        "account",
        { current: password, change: { email: "address@example.org" } },
        owner,
        400,
      );
      await req(
        "account",
        { current: password, change: { password: "short" } },
        owner,
        400,
      );
      await req("account", update);
      await get("settings", owner, 401);
      const stored = (await readFile(join(dir, "password.txt"), "utf8")).trim();
      assert(!stored.includes(next));
      await req("login", { password: stored }, {}, 401);
      await req("login", { password }, {}, 401);
      await req("login", { password: next });
      await get("settings");
    },
  );
});
