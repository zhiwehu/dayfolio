import test from "node:test";
import assert from "node:assert/strict";
import { startFixtureServer, fixturePort } from "./local-server-fixture.mjs";
import { createServer } from "node:http";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { request as httpRequest } from "node:http";
import {
  mkdtemp,
  mkdir,
  open,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as wait } from "node:timers/promises";
import { unzipSync } from "fflate";
import sharp from "sharp";
import { chromium } from "playwright";
import { verify, restore } from "../scripts/snapshot.mjs";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const day = "2026-01-12";

async function fixture(t, options = {}) {
  const dir = await mkdtemp(
    join(
      options.insideProject ? process.cwd() : tmpdir(),
      options.insideProject ? ".synthetic-backup-root-" : "df-stream-backup-",
    ),
  );
  let home = dir,
    aliasParent;
  if (options.aliasRoot) {
    aliasParent = await mkdtemp(join(tmpdir(), "df-stream-alias-"));
    home = join(aliasParent, "data");
    await symlink(dir, home, "dir");
  }
  let server;
  t.after(async () => {
    await server?.close();
    if (aliasParent) await rm(aliasParent, { recursive: true, force: true });
    await rm(dir, { recursive: true, force: true });
  });
  server = await startFixtureServer({ home });
  const { origin } = server,
    base = origin + "/api/v1/";
  const password = randomUUID();
  const setup = await fetch(base + "setup", {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ password }),
  });
  assert.equal(setup.status, 200);
  const cookie = setup.headers.get("set-cookie").split(";")[0];
  const book = JSON.parse(await readFile(join(dir, "book.json")));
  assert(
    book.sessions.some(
      (s) => s.id === hash(cookie.slice(cookie.indexOf("=") + 1)),
    ),
  );
  const stage = join(dir, ".backup-download");
  const body = { password, confirm: true };
  const prepare = (headers = {}, input = body, signal) =>
    fetch(base + "backup/download-prepare", {
      method: "POST",
      headers: {
        origin,
        cookie,
        "content-type": "application/json",
        ...headers,
      },
      body: JSON.stringify(input),
      signal,
    });
  const download = (ticket, headers = {}, signal) => {
    const { cookie: ownerCookie = cookie, ...other } = headers;
    return fetch(origin + "/api/local-backup-download", {
      headers: {
        cookie: [ownerCookie, ticket].filter(Boolean).join("; "),
        "sec-fetch-site": "same-origin",
        ...other,
      },
      signal,
    });
  };
  const noStage = async () => {
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      const items = await readdir(stage).catch((e) =>
        e.code === "ENOENT" ? [] : Promise.reject(e),
      );
      if (!items.length) return;
      await wait(50);
    }
    assert.deepEqual(await readdir(stage), []);
  };
  const add = async (png, thumb) => {
    const id = randomUUID();
    await writeFile(join(dir, id), png, { mode: 0o600 });
    await writeFile(join(dir, id + "-thumb"), thumb, { mode: 0o600 });
    book.media.push({
      id,
      journal_date: day,
      kind: "photo",
      size: png.length,
      mime_type: "image/png",
      filename: "fixture.png",
      source: "synthetic",
      sha256: hash(png),
      received_at: day + "T00:00:00Z",
      dates: [day],
      actors: ["owner"],
      ready: true,
    });
    return id;
  };
  const seed = async () =>
    writeFile(join(dir, "book.json"), JSON.stringify(book));
  const prepared = async () => {
    const r = await prepare();
    assert.equal(r.status, 200, await r.clone().text());
    const result = await r.json();
    assert(!Object.hasOwn(result, "operation"));
    assert(result.bytes > 0);
    const issued = r.headers.get("set-cookie");
    assert.match(issued, /^df_backup_\d+=[a-f0-9]{64};/);
    assert.match(issued, /Path=\/api\/local-backup-download/i);
    assert.match(issued, /HttpOnly/i);
    assert.match(issued, /SameSite=Strict/i);
    assert.match(issued, /Max-Age=120/i);
    return { ...result, ticket: issued.split(";")[0] };
  };
  return {
    dir,
    origin,
    base,
    password,
    cookie,
    book,
    stage,
    prepare,
    download,
    noStage,
    add,
    seed,
    prepared,
  };
}

async function assertArchive(filename, f, target) {
  const entries = unzipSync(new Uint8Array(await readFile(filename)));
  const sums = JSON.parse(Buffer.from(entries["checksums.json"]));
  const book = JSON.parse(Buffer.from(entries["book.json"]));
  assert.deepEqual(book.tokens, []);
  assert.deepEqual(book.pairings, []);
  assert.deepEqual(book.sessions, []);
  assert(!Object.hasOwn(book, "upload_reservations"));
  assert(!Object.hasOwn(book, "media_cleanup"));
  assert.deepEqual(book.media, f.book.media);
  assert.deepEqual(
    Object.keys(entries).sort(),
    ["checksums.json", ...Object.keys(sums)].sort(),
  );
  await mkdir(target, { mode: 0o700 });
  for (const [name, data] of Object.entries(entries)) {
    if (name !== "checksums.json") assert.equal(hash(data), sums[name]);
    await writeFile(join(target, name), data, { mode: 0o600 });
    delete entries[name];
  }
  const verified = await verify(target);
  assert.deepEqual(verified.media, f.book.media);
  return verified;
}

test("local staged backup uses owner confirmation, session-bound one-use cookie and fails closed", async (t) => {
  const f = await fixture(t);
  const png = await sharp({
    create: { width: 32, height: 32, channels: 3, background: "#4689ac" },
  })
    .png()
    .toBuffer();
  const thumb = await sharp(png).webp().toBuffer();
  const id = await f.add(png, thumb);
  const grant = randomUUID();
  f.book.tokens.push({
    id: randomUUID(),
    name: "synthetic",
    hash: hash(grant),
    scopes: ["journal:read-summary"],
    expires: Date.now() + 3600000,
    revoked: false,
  });
  await f.seed();
  assert.equal((await f.prepare({ cookie: "" })).status, 401);
  assert.equal(
    (await f.prepare({ authorization: "Bearer " + grant, cookie: "" })).status,
    403,
  );
  assert.equal(
    (await f.prepare({ origin: "https://invalid.example" })).status,
    403,
  );
  assert.equal(
    (await f.prepare({}, { password: "incorrect", confirm: true })).status,
    401,
  );
  assert.equal((await f.prepare({}, { password: f.password })).status, 400);
  await rm(join(f.dir, id + "-thumb"));
  assert.equal((await f.prepare()).status, 422);
  await f.noStage();
  await writeFile(join(f.dir, id + "-thumb"), png);
  assert.equal((await f.prepare()).status, 422);
  await f.noStage();
  await writeFile(join(f.dir, id + "-thumb"), thumb);
  const original = Buffer.from(png);
  original[original.length - 1] ^= 1;
  await writeFile(join(f.dir, id), original);
  assert.equal((await f.prepare()).status, 422);
  await f.noStage();
  await writeFile(join(f.dir, id), png);
  if (process.platform !== "win32") {
    // Symlinked staging directory must neither create nor delete in its target.
    await rm(f.stage, { recursive: true });
    const outside = join(f.dir, "unrelated");
    await mkdir(outside);
    await writeFile(join(outside, "untouched"), "fixture");
    await symlink(outside, f.stage, "dir");
    assert.equal((await f.prepare()).status, 503);
    assert.deepEqual(await readdir(outside), ["untouched"]);
    await rm(f.stage);
  }
  await mkdir(f.stage, { recursive: true, mode: 0o700 });
  const stale = join(f.stage, "stage-" + randomUUID() + ".zip");
  await writeFile(stale, "abandoned synthetic stage", { mode: 0o600 });
  await utimes(stale, new Date(0), new Date(0));
  const first = await f.prepared();
  await assert.rejects(stat(stale), { code: "ENOENT" });
  assert.equal((await f.prepare()).status, 409);
  const stageFiles = await readdir(f.stage);
  assert.equal(stageFiles.length, 1);
  const path = join(f.stage, stageFiles[0]);
  if (process.platform !== "win32") {
    assert.equal((await stat(f.stage)).mode & 0o777, 0o700);
    assert.equal((await stat(path)).mode & 0o777, 0o600);
  }
  // Another authenticated owner session cannot reuse a ticket.
  const other = await fetch(f.base + "login", {
    method: "POST",
    headers: { origin: f.origin, "content-type": "application/json" },
    body: JSON.stringify({ password: f.password }),
  });
  assert.equal(other.status, 200);
  const otherCookie = other.headers.get("set-cookie").split(";")[0];
  assert.equal(
    (await f.download(first.ticket, { cookie: otherCookie })).status,
    410,
  );
  assert.equal((await f.download(first.ticket, { cookie: "" })).status, 401);
  // Undici may replace a caller-supplied Host; use a real HTTP request.
  const rawGet = (headers) =>
    new Promise((resolve, reject) => {
      const req = httpRequest(
        f.origin + "/api/local-backup-download",
        { headers },
        (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode));
        },
      );
      req.on("error", reject);
      req.end();
    });
  const both = f.cookie + "; " + first.ticket;
  assert.equal(
    await rawGet({
      host: "invalid.example",
      cookie: both,
      "sec-fetch-site": "same-origin",
    }),
    403,
  );
  assert.equal(await rawGet({ cookie: both }), 403);
  assert.equal(
    (await f.download(first.ticket, { origin: "https://invalid.example" }))
      .status,
    403,
  );
  assert.equal(
    (await f.download(first.ticket, { origin: "null" })).status,
    403,
  );
  assert.equal(
    (await f.download(first.ticket, { "sec-fetch-site": "cross-site" })).status,
    403,
  );
  assert.equal(
    (await f.download(first.ticket, { "sec-fetch-site": "same-site" })).status,
    403,
  );
  assert.equal((await f.download("", {})).status, 410);
  assert.equal(
    (
      await fetch(f.origin + "/api/local-backup-download?operation=synthetic", {
        headers: { cookie: both, "sec-fetch-site": "same-origin" },
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await fetch(f.origin + "/api/local-backup-download", {
        method: "POST",
        headers: {
          cookie: both,
          "sec-fetch-site": "same-origin",
          origin: f.origin,
        },
      })
    ).status,
    404,
  );
  const handle = await open(path, "r+");
  try {
    await handle.write(Buffer.from([0]), 0, 1, 0);
  } finally {
    await handle.close();
  }
  const tampered = await f.download(first.ticket);
  assert.equal(tampered.status, 422);
  assert.notEqual(tampered.headers.get("content-type"), "application/zip");
  await f.noStage();
  assert.equal((await f.download(first.ticket)).status, 410);
  const before = await readFile(join(f.dir, "book.json"));
  const second = await f.prepared();
  const response = await f.download(second.ticket);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("set-cookie"), /Max-Age=0/i);
  assert.equal(response.headers.get("content-type"), "application/zip");
  assert.equal(Number(response.headers.get("content-length")), second.bytes);
  assert.match(
    response.headers.get("content-disposition"),
    /^attachment; filename="dayfolio-full-.*\.zip"$/,
  );
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(bytes.length, second.bytes);
  await f.noStage();
  assert.equal((await f.download(second.ticket)).status, 410);
  const preview = await fetch(f.base + "backup/import-preview", {
    method: "POST",
    headers: {
      origin: f.origin,
      cookie: f.cookie,
      "content-type": "application/zip",
    },
    body: bytes,
  });
  assert.equal(preview.status, 200, await preview.text());
  assert.deepEqual(await readFile(join(f.dir, "book.json")), before);
  const archive = join(f.dir, "download.zip");
  await writeFile(archive, bytes);
  await assertArchive(archive, f, join(f.dir, "verified"));
});

test("large local browser backup streams >135 MiB, detects partial transfer, and restores exact archive through CLI", async (t) => {
  const f = await fixture(t);
  let total = 0;
  for (let i = 0; i < 7; i++) {
    const raw = randomBytes(2700 * 2500 * 3);
    const png = await sharp(raw, {
      raw: { width: 2700, height: 2500, channels: 3 },
    })
      .png({ compressionLevel: 0 })
      .toBuffer();
    assert(png.length < 20 * 1024 ** 2);
    const thumb = await sharp(png)
      .resize(128, 128, { fit: "inside" })
      .webp()
      .toBuffer();
    await f.add(png, thumb);
    total += png.length;
  }
  assert(total > 135 * 1024 ** 2);
  await f.seed();
  const before = await readFile(join(f.dir, "book.json"));
  const cancelPrepare = new AbortController();
  // Observe the expected rejection immediately, even if a readiness assertion
  // fails. Always abort the actual request and await cleanup in that case.
  const interrupted = assert
    .rejects(f.prepare({}, undefined, cancelPrepare.signal))
    .then(
      () => ({ ok: true }),
      (error) => ({ ok: false, error }),
    );
  try {
    let started = false;
    const stageDeadline = Date.now() + 20000;
    while (Date.now() < stageDeadline) {
      if ((await readdir(f.stage).catch(() => [])).length) {
        started = true;
        break;
      }
      await wait(10);
    }
    assert(started, "preparation must have opened a real staging file");
  } finally {
    cancelPrepare.abort();
    const outcome = await interrupted;
    await f.noStage();
    if (!outcome.ok) throw outcome.error;
  }
  const stage = await f.prepared();
  assert(stage.bytes > total);
  const aborter = new AbortController();
  const response = await f.download(stage.ticket, {}, aborter.signal);
  assert.equal(response.status, 200);
  assert.equal(Number(response.headers.get("content-length")), stage.bytes);
  const reader = response.body.getReader();
  assert((await reader.read()).value.length > 0);
  aborter.abort();
  await reader.cancel().catch(() => {});
  await f.noStage();

  // An on-disk byte change after transfer begins must NOT finish a
  // successful fixed-length HTTP response. The digest gates the final chunk.
  const changed = await f.prepared();
  const broken = await f.download(changed.ticket);
  assert.equal(broken.status, 200);
  assert.equal(Number(broken.headers.get("content-length")), changed.bytes);
  const brokenReader = broken.body.getReader();
  const initial = await brokenReader.read();
  assert(initial.value.length > 0);
  let received = initial.value.length;
  const [pendingFile] = await readdir(f.stage);
  const changedFile = await open(join(f.stage, pendingFile), "r+");
  try {
    const last = Buffer.alloc(1);
    await changedFile.read(last, 0, 1, changed.bytes - 1);
    last[0] ^= 1;
    await changedFile.write(last, 0, 1, changed.bytes - 1);
  } finally {
    await changedFile.close();
  }
  await assert.rejects(async () => {
    for (;;) {
      const { done, value } = await brokenReader.read();
      if (done) break;
      received += value.length;
    }
  });
  assert(received < changed.bytes);
  await f.noStage();

  const archive = join(f.dir, "large.zip");
  if (!process.env.DAYFOLIO_TEST_SKIP_BROWSER) {
    const browser = await chromium.launch(
      process.env.DAYFOLIO_TEST_CHROMIUM
        ? { executablePath: process.env.DAYFOLIO_TEST_CHROMIUM }
        : {},
    );
    try {
      const page = await browser.newPage({
        viewport: { width: 390, height: 844 },
        serviceWorkers: "block",
        acceptDownloads: true,
      });
      await page.context().addCookies([
        {
          name: f.cookie.split("=")[0],
          value: f.cookie.slice(f.cookie.indexOf("=") + 1),
          url: f.origin,
        },
      ]);
      await page.goto(f.origin + "/settings#data");
      const backup = page.locator(".full-backup");
      await backup.getByLabel("备份密码").fill(f.password);
      const downloading = page.waitForEvent("download", { timeout: 120000 });
      await backup.getByRole("button", { name: "下载完整手账" }).click();
      const download = await downloading;
      assert(download.suggestedFilename().endsWith(".zip"));
      await download.saveAs(archive);
      assert.equal(await download.failure(), null);
      assert(
        !(
          await page.context().cookies(f.origin + "/api/local-backup-download")
        ).some((c) => c.name.startsWith("df_backup_")),
      );
      await backup.getByText(/请在下载列表确认完成/).waitFor();
      assert.match(await backup.innerText(), /大容量 ZIP/);
    } finally {
      await browser.close();
    }
  } else {
    const prepared = await f.prepared();
    const response = await f.download(prepared.ticket);
    assert.equal(response.status, 200);
    await pipeline(
      Readable.fromWeb(response.body),
      createWriteStream(archive, { mode: 0o600 }),
    );
    assert.equal((await stat(archive)).size, prepared.bytes);
  }
  await f.noStage();
  assert.deepEqual(await readFile(join(f.dir, "book.json")), before);
  assert((await stat(archive)).size > 135 * 1024 ** 2);
  const unpacked = join(f.dir, "verified-large");
  await assertArchive(archive, f, unpacked);
  const restored = join(f.dir, "restored-large");
  await restore(unpacked, restored);
  for (const media of f.book.media) {
    assert.equal(hash(await readFile(join(restored, media.id))), media.sha256);
    assert.deepEqual(
      await readFile(join(restored, media.id + "-thumb")),
      await readFile(join(f.dir, media.id + "-thumb")),
    );
  }
  t.diagnostic(
    "Verified original media bytes: " +
      total +
      "; archive bytes: " +
      (await stat(archive)).size,
  );
});

test("native browser backup routes stay unavailable in nonlocal production mode", async (t) => {
  const server = await startFixtureServer({ local: false });
  const { origin } = server;
  t.after(server.close);
  assert.equal(
    (
      await fetch(origin + "/api/v1/backup/download-prepare", {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ password: "synthetic", confirm: true }),
      })
    ).status,
    404,
  );
  assert.equal(
    (
      await fetch(origin + "/api/local-backup-download", {
        headers: { "sec-fetch-site": "same-origin" },
      })
    ).status,
    404,
  );
});

test(
  "canonical local backup root rejects checkout aliases but permits external data symlinks",
  { skip: process.platform === "win32" },
  async (t) => {
    await t.test("checkout alias", async (t) => {
      const f = await fixture(t, { insideProject: true, aliasRoot: true });
      const before = await readFile(join(f.dir, "book.json"));
      const response = await f.prepare();
      assert.equal(response.status, 503);
      await assert.rejects(stat(f.stage), { code: "ENOENT" });
      assert.deepEqual(await readFile(join(f.dir, "book.json")), before);
    });
    await t.test("external data alias", async (t) => {
      const f = await fixture(t, { aliasRoot: true });
      const backup = await f.prepared();
      const response = await f.download(backup.ticket);
      assert.equal(response.status, 200);
      const data = Buffer.from(await response.arrayBuffer());
      assert.equal(data.length, backup.bytes);
      const entries = unzipSync(data);
      assert.deepEqual(
        JSON.parse(Buffer.from(entries["book.json"])).sessions,
        [],
      );
      await f.noStage();
    });
  },
);

test("synthetic server retries actual occupied bind without contacting the unrelated listener", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "df-fixture-port-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let unrelatedRequests = 0;
  const occupied = createServer((_req, res) => {
    unrelatedRequests++;
    res.end("unrelated");
  });
  await new Promise((resolve, reject) => {
    occupied.once("error", reject);
    occupied.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise((resolve) => occupied.close(resolve)));
  const port = occupied.address().port;
  const attempts = [];
  const server = await startFixtureServer({
    home: dir,
    portForAttempt: async (n) => {
      attempts.push(n);
      return n === 0 ? port : fixturePort();
    },
  });
  t.after(server.close);
  assert(attempts.length >= 2);
  assert.notEqual(Number(server.port), port);
  assert.equal(unrelatedRequests, 0);
  const password = randomUUID();
  const setup = await fetch(server.origin + "/api/v1/setup", {
    method: "POST",
    headers: { origin: server.origin, "content-type": "application/json" },
    body: JSON.stringify({ password }),
  });
  assert.equal(setup.status, 200);
  const cookie = setup.headers.get("set-cookie").split(";")[0];
  const book = JSON.parse(await readFile(join(dir, "book.json")));
  assert(
    book.sessions.some(
      (s) => s.id === hash(cookie.slice(cookie.indexOf("=") + 1)),
    ),
  );
  assert.equal(unrelatedRequests, 0);
});
