import test from "node:test";
import assert from "node:assert/strict";
import { startFixtureServer } from "./local-server-fixture.mjs";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { request as httpRequest } from "node:http";
import {
  open,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
  mkdir,
  symlink,
  utimes,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as wait } from "node:timers/promises";
import { Zip, ZipPassThrough } from "fflate";
import sharp from "sharp";
import { chromium } from "playwright";

const hash = (b) => createHash("sha256").update(b).digest("hex");
const day = "2026-01-12";
async function fixture(t, { faults = false } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "df-large-restore-"));
  const marker = join(dir, "fixture-failure");
  let env = { ...process.env };
  // Test-only synthetic runtime injection; no production hook or credential.
  if (faults) {
    const hook = join(dir, "fixture.cjs");
    await writeFile(
      hook,
      `
      const fs=require("node:fs/promises"),fsSync=require("node:fs"),path=require("node:path");
      const root=${JSON.stringify(dir)}, marker=${JSON.stringify(marker)};
      const link=fs.link,rename=fs.rename,statfs=fs.statfs;
      const mode=()=>fs.readFile(marker,"utf8").catch(()=>"");
      const realNow=Date.now.bind(Date);
      Date.now=()=>{try{if(fsSync.readFileSync(marker,"utf8")==="expire")return realNow()+6*60000}catch{}return realNow()};
      fs.link=async(a,b)=>{
        if(path.dirname(b)===root && path.basename(a).startsWith(".large-restore-") && await mode()==="link:"+path.basename(b))
          throw Object.assign(Error("synthetic link failure"),{code:"EIO"});
        if(path.dirname(b)===root && path.basename(a).startsWith(".large-restore-") && await mode()==="pause:"+path.basename(b)){
          await fs.writeFile(path.join(root,"fixture-entered"),"yes");
          while(await mode()==="pause:"+path.basename(b))await new Promise(r=>setTimeout(r,20));
        }
        return link(a,b);
      };
      fs.statfs=async(a,opts)=>{
        if(path.resolve(a).startsWith(root) && await mode()==="space")
          return {bavail:0n,bsize:1n};
        return statfs(a,opts);
      };
      fs.rename=async(a,b)=>{
        const failure=path.resolve(b)===path.join(root,"book.json") && path.basename(a).startsWith(".book.json.") && await mode();
        if(failure==="before") throw Object.assign(Error("synthetic commit failure"),{code:"EIO"});
        const result=await rename(a,b);
        if(failure==="after") throw Object.assign(Error("synthetic lost commit reply"),{code:"EIO"});
        return result;
      };
      require("node:module").syncBuiltinESMExports();
    `,
      { mode: 0o600 },
    );
    env = {
      ...env,
      NODE_OPTIONS: [env.NODE_OPTIONS, "--require=" + hook]
        .filter(Boolean)
        .join(" "),
    };
  }
  let server;
  t.after(async () => {
    await server?.close();
    await rm(dir, { recursive: true, force: true });
  });
  server = await startFixtureServer({ home: dir, env });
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
  const stage = join(dir, ".large-restore-stage", "archive.zip");
  const request = (action, body, headers = {}, signal) =>
    fetch(origin + "/api/local-large-restore/" + action, {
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
      signal,
    });
  const preview = async (bytes) => {
    const r = await request("preview", bytes);
    assert.equal(r.status, 200, await r.clone().text());
    return r.json();
  };
  const confirm = (p, extra = {}) =>
    request("restore", {
      stage_id: p.stage_id,
      sha256: p.sha256,
      destination: p.destination,
      confirm: true,
      password,
      ...extra,
    });
  const cancel = (p) => request("cancel", { stage_id: p.stage_id });
  const clean = async () => {
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      const exists = await stat(stage)
        .then(() => true)
        .catch((e) => (e.code === "ENOENT" ? false : Promise.reject(e)));
      if (!exists) return;
      await wait(50);
    }
    await assert.rejects(stat(stage), { code: "ENOENT" });
  };
  return {
    dir,
    origin,
    base,
    password,
    cookie,
    book,
    stage,
    marker,
    request,
    preview,
    confirm,
    cancel,
    clean,
  };
}
function portableBook(images) {
  const media = images.map(({ id, png }) => ({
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
  }));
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
    id: randomUUID(),
    actor: "owner",
    digest: hash(JSON.stringify(raw)),
    revision: 1,
    media: [media[0].id],
  };
  return {
    days: {
      [day]: {
        comic_pending: false,
        revision: 1,
        events: [event],
        comics: [],
        review: null,
      },
    },
    media,
    requests: {},
    goals: [],
    periods: [],
    characters: [],
    history: [],
    audit: [],
    tokens: [],
    sessions: [],
    pairings: [],
  };
}
async function smallFixture() {
  const png = await sharp({
    create: { width: 32, height: 32, channels: 3, background: "#98abcd" },
  })
    .png()
    .toBuffer();
  const thumb = await sharp(png).webp().toBuffer();
  const images = [{ id: randomUUID(), png, thumb }];
  const book = portableBook(images);
  const entries = {
    "book.json": Buffer.from(JSON.stringify(book)),
    [images[0].id]: png,
    [images[0].id + "-thumb"]: thumb,
  };
  entries["checksums.json"] = Buffer.from(
    JSON.stringify(
      Object.fromEntries(Object.entries(entries).map(([n, b]) => [n, hash(b)])),
    ),
  );
  const chunks = [];
  const zip = new Zip((e, b) => {
    if (e) throw e;
    chunks.push(Buffer.from(b));
  });
  for (const [n, b] of Object.entries(entries)) {
    const f = new ZipPassThrough(n);
    zip.add(f);
    f.push(b, true);
  }
  zip.end();
  return { book, images, bytes: Buffer.concat(chunks) };
}
test("fresh-only native restore rejects owner/preview/archive/destination tampering and safely cleans media/commit failure", async (t) => {
  const f = await fixture(t, { faults: true }),
    payload = await smallFixture(),
    id = payload.images[0].id;
  const initial = await readFile(join(f.dir, "book.json"));
  assert.equal(
    (await f.request("preview", payload.bytes, { cookie: "" })).status,
    401,
  );
  assert.equal(
    (
      await f.request("preview", payload.bytes, {
        authorization: "Bearer synthetic",
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await f.request("preview", payload.bytes, {
        origin: "https://invalid.example",
      })
    ).status,
    403,
  );
  assert.equal(
    (await f.request("preview", payload.bytes.subarray(0, -1))).status,
    422,
  );
  await f.clean();
  let p = await f.preview(payload.bytes);
  assert.equal(p.sha256, hash(payload.bytes));
  assert.equal(p.events, 1);
  assert.deepEqual(await readFile(join(f.dir, "book.json")), initial);
  assert.equal((await f.confirm(p, { password: "incorrect" })).status, 401);
  assert((await stat(f.stage)).isFile());
  await assert.rejects(stat(join(f.dir, id)), { code: "ENOENT" });
  assert.deepEqual(await readFile(join(f.dir, "book.json")), initial);
  // Mismatched expected preview cannot claim.
  assert.equal((await f.confirm(p, { sha256: "0".repeat(64) })).status, 409);
  assert.equal((await f.cancel(p)).status, 200);
  await f.clean();

  p = await f.preview(payload.bytes);
  const changed = await open(f.stage, "r+");
  try {
    const byte = Buffer.alloc(1);
    await changed.read(byte, 0, 1, p.bytes - 1);
    byte[0] ^= 1;
    await changed.write(byte, 0, 1, p.bytes - 1);
  } finally {
    await changed.close();
  }
  assert.equal((await f.confirm(p)).status, 422);
  await f.clean();
  assert.deepEqual(await readFile(join(f.dir, "book.json")), initial);

  // A nonempty journal cannot be overwritten even with a valid earlier preview.
  p = await f.preview(payload.bytes);
  const nonempty = JSON.parse(initial);
  nonempty.goals = [{ date: day, kind: "water", value: 2500 }];
  await writeFile(join(f.dir, "book.json"), JSON.stringify(nonempty));
  assert.equal((await f.confirm(p)).status, 409);
  assert.equal((await f.request("preview", payload.bytes)).status, 409);
  assert.deepEqual(
    JSON.parse(await readFile(join(f.dir, "book.json"))),
    nonempty,
  );
  await f.cancel(p);
  await f.clean();
  await writeFile(join(f.dir, "book.json"), initial);

  // Differing pre-existing file is never overwritten or deleted.
  p = await f.preview(payload.bytes);
  const conflict = Buffer.from("unrelated synthetic bytes");
  await writeFile(join(f.dir, id), conflict);
  assert.equal((await f.confirm(p)).status, 409);
  await f.clean();
  assert.deepEqual(await readFile(join(f.dir, id)), conflict);
  await rm(join(f.dir, id));

  // Fail second immutable file link after first was created; both ledger and
  // original destination contents remain unchanged and owned first file rolls back.
  p = await f.preview(payload.bytes);
  await writeFile(f.marker, "link:" + id + "-thumb");
  assert.equal((await f.confirm(p)).status, 422);
  await f.clean();
  await assert.rejects(stat(join(f.dir, id)), { code: "ENOENT" });
  await assert.rejects(stat(join(f.dir, id + "-thumb")), { code: "ENOENT" });
  assert.deepEqual(await readFile(join(f.dir, "book.json")), initial);

  // Fail the actual ledger rename after verified media publication.
  p = await f.preview(payload.bytes);
  await writeFile(f.marker, "before");
  const failedCommit = await f.confirm(p);
  assert.equal(failedCommit.status, 503);
  assert.equal((await failedCommit.json()).error.code, "restore_uncertain");
  await f.clean();
  await assert.rejects(stat(join(f.dir, id)), { code: "ENOENT" });
  await assert.rejects(stat(join(f.dir, id + "-thumb")), { code: "ENOENT" });
  assert.deepEqual(await readFile(join(f.dir, "book.json")), initial);

  // Simulate a lost reply after atomic rename. Do not delete committed media.
  p = await f.preview(payload.bytes);
  await writeFile(f.marker, "after");
  const lost = await f.confirm(p);
  assert.equal(lost.status, 503);
  assert.equal((await lost.json()).error.code, "restore_uncertain");
  await f.clean();
  const book = JSON.parse(await readFile(join(f.dir, "book.json")));
  assert.deepEqual(book.days, payload.book.days);
  assert.deepEqual(book.media, payload.book.media);
  assert.deepEqual(book.sessions, JSON.parse(initial).sessions);
  assert.deepEqual(await readFile(join(f.dir, id)), payload.images[0].png);
  assert.deepEqual(
    await readFile(join(f.dir, id + "-thumb")),
    payload.images[0].thumb,
  );
  assert.equal((await f.confirm(p)).status, 409);
});
test("actual >135 MiB native local ZIP download restores via browser into a separate empty installation", async (t) => {
  const source = await fixture(t);
  const images = [];
  let originals = 0;
  // Create source entries in a synthetic ledger; render random PNGs, not user data.
  for (let i = 0; i < 7; i++) {
    const png = await sharp(randomBytes(2700 * 2500 * 3), {
      raw: { width: 2700, height: 2500, channels: 3 },
    })
      .png({ compressionLevel: 0 })
      .toBuffer();
    const thumb = await sharp(png)
      .resize(128, 128, { fit: "inside" })
      .webp()
      .toBuffer();
    const id = randomUUID();
    await writeFile(join(source.dir, id), png);
    await writeFile(join(source.dir, id + "-thumb"), thumb);
    images.push({ id, png, thumb });
    originals += png.length;
  }
  assert(originals > 135 * 1024 ** 2);
  // Store only source record metadata in memory after creating a fixture.
  const book = portableBook(images);
  const sourceLedger = {
    ...source.book,
    ...book,
    sessions: source.book.sessions,
    tokens: [
      {
        id: randomUUID(),
        name: "fixture",
        hash: hash(randomUUID()),
        scopes: ["journal:write"],
        expires: Date.now() + 3600000,
        revoked: false,
      },
    ],
  };
  await writeFile(join(source.dir, "book.json"), JSON.stringify(sourceLedger));
  for (const image of images) delete image.png;
  const before = await readFile(join(source.dir, "book.json"));
  const prepared = await fetch(source.base + "backup/download-prepare", {
    method: "POST",
    headers: {
      origin: source.origin,
      cookie: source.cookie,
      "content-type": "application/json",
    },
    body: JSON.stringify({ password: source.password, confirm: true }),
  });
  assert.equal(prepared.status, 200, await prepared.clone().text());
  const meta = await prepared.json(),
    ticket = prepared.headers.get("set-cookie").split(";")[0];
  const download = await fetch(source.origin + "/api/local-backup-download", {
    headers: {
      cookie: source.cookie + "; " + ticket,
      "sec-fetch-site": "same-origin",
    },
  });
  assert.equal(download.status, 200);
  const archive = join(source.dir, "large.zip");
  await pipeline(
    Readable.fromWeb(download.body),
    createWriteStream(archive, { mode: 0o600 }),
  );
  assert.equal((await stat(archive)).size, meta.bytes);
  assert(meta.bytes > 135 * 1024 ** 2);
  const target = await fixture(t);
  const targetBefore = await readFile(join(target.dir, "book.json"));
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
      });
      await page.context().addCookies([
        {
          name: target.cookie.split("=")[0],
          value: target.cookie.slice(target.cookie.indexOf("=") + 1),
          url: target.origin,
        },
      ]);
      await page.goto(target.origin + "/settings#data");
      const panel = page.locator(".backup-import");
      await panel.getByText("导入完整手账").click();
      await panel.locator('input[type="file"]').setInputFiles(archive);
      await panel
        .getByText("备份校验通过", { exact: true })
        .waitFor({ timeout: 120000 });
      assert.match(await panel.innerText(), /仅可恢复到空手账/);
      assert.equal(
        await panel.getByRole("button", { name: "替换当前手账" }).count(),
        0,
      );
      assert.deepEqual(
        await readFile(join(target.dir, "book.json")),
        targetBefore,
      );
      await panel
        .getByRole("button", { name: "恢复手账", exact: true })
        .click();
      await panel
        .getByRole("dialog")
        .getByLabel("当前登录密码")
        .fill(target.password);
      await panel
        .getByRole("dialog")
        .getByRole("button", { name: "确认恢复" })
        .click();
      await panel.getByText(/恢复成功/).waitFor({ timeout: 120000 });
    } finally {
      await browser.close();
    }
  } else {
    // Even the non-browser fallback streams the same actual native ZIP.
    const response = await fetch(
      target.origin + "/api/local-large-restore/preview",
      {
        method: "POST",
        headers: {
          origin: target.origin,
          cookie: target.cookie,
          "content-type": "application/zip",
          "content-length": String(meta.bytes),
        },
        body: createReadStream(archive),
        duplex: "half",
      },
    );
    assert.equal(response.status, 200, await response.clone().text());
    const p = await response.json();
    assert.equal((await target.confirm(p)).status, 200);
  }
  await target.clean();
  const restored = JSON.parse(await readFile(join(target.dir, "book.json")));
  assert.deepEqual(restored.days, book.days);
  assert.deepEqual(restored.media, book.media);
  assert.deepEqual(restored.sessions, JSON.parse(targetBefore).sessions);
  assert.deepEqual(restored.tokens, []);
  assert.deepEqual(restored.pairings, []);
  for (const m of book.media) {
    assert.equal(hash(await readFile(join(target.dir, m.id))), m.sha256);
    assert.deepEqual(
      await readFile(join(target.dir, m.id + "-thumb")),
      await readFile(join(source.dir, m.id + "-thumb")),
    );
  }
  assert.deepEqual(await readFile(join(source.dir, "book.json")), before);
  const dayResponse = await fetch(target.base + "days/" + day, {
    headers: { cookie: target.cookie },
  });
  assert.equal(dayResponse.status, 200);
  t.diagnostic(
    "Actual verified ZIP bytes: " +
      meta.bytes +
      "; original bytes: " +
      originals,
  );
});

test("large preview upload is bounded, owner-session scoped and cancellable before any destination writes", async (t) => {
  const f = await fixture(t, { faults: true }),
    payload = await smallFixture();
  const second = await fetch(f.base + "login", {
    method: "POST",
    headers: { origin: f.origin, "content-type": "application/json" },
    body: JSON.stringify({ password: f.password }),
  });
  assert.equal(second.status, 200);
  const other = second.headers.get("set-cookie").split(";")[0];
  const initial = await readFile(join(f.dir, "book.json"));
  const raw = (headers, body) =>
    new Promise((resolve, reject) => {
      const req = httpRequest(
        f.origin + "/api/local-large-restore/preview",
        { method: "POST", headers },
        (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode));
        },
      );
      req.on("error", reject);
      req.end(body);
    });
  assert.equal(
    await raw(
      {
        host: "invalid.example",
        origin: f.origin,
        cookie: f.cookie,
        "content-type": "application/zip",
        "content-length": payload.bytes.length,
      },
      payload.bytes,
    ),
    403,
  );
  assert.equal(
    (await f.request("preview", payload.bytes, { origin: "null" })).status,
    403,
  );
  if (process.platform !== "win32") {
    const target = join(f.dir, "unrelated");
    await mkdir(target);
    await writeFile(join(target, "keep"), "fixture");
    const stageDir = join(f.dir, ".large-restore-stage");
    await symlink(target, stageDir, "dir");
    assert.equal((await f.request("preview", payload.bytes)).status, 503);
    assert.deepEqual(await readdir(target), ["keep"]);
    await rm(stageDir);
  }
  // Disk capacity is checked before staging, and again before media publication.
  await writeFile(f.marker, "space");
  assert.equal((await f.request("preview", payload.bytes)).status, 409);
  await f.clean();
  await rm(f.marker);
  // A fresh private reservation from another process is never overwritten.
  // Only an expired, regular app-owned stage name can be reclaimed.
  const abandoned = Buffer.from("synthetic abandoned stage");
  await writeFile(f.stage, abandoned, { mode: 0o600 });
  assert.equal((await f.request("preview", payload.bytes)).status, 409);
  assert.deepEqual(await readFile(f.stage), abandoned);
  await utimes(f.stage, new Date(0), new Date(0));
  let p = await f.preview(payload.bytes);
  await writeFile(f.marker, "space");
  assert.equal((await f.confirm(p)).status, 409);
  await f.clean();
  await rm(f.marker);

  // An incomplete real HTTP upload is disconnected after opening a private
  // staging file. No partial archive remains eligible for preview or restore.
  const req = httpRequest(
    f.origin + "/api/local-large-restore/preview",
    {
      method: "POST",
      headers: {
        origin: f.origin,
        cookie: f.cookie,
        "content-type": "application/zip",
        "content-length": payload.bytes.length,
      },
    },
    (res) => res.resume(),
  );
  req.on("error", () => {});
  req.write(payload.bytes.subarray(0, Math.min(32, payload.bytes.length - 1)));
  try {
    let began = false;
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      if (
        await stat(f.stage)
          .then(() => true)
          .catch(() => false)
      ) {
        began = true;
        break;
      }
      await wait(25);
    }
    assert(began, "upload must have reserved its private stage");
  } finally {
    req.destroy();
    await f.clean();
  }
  p = await f.preview(payload.bytes);
  if (process.platform !== "win32") {
    assert.equal((await stat(f.stage)).mode & 0o777, 0o600);
    assert.equal(
      (await stat(join(f.dir, ".large-restore-stage"))).mode & 0o777,
      0o700,
    );
  }
  const confirm = {
    stage_id: p.stage_id,
    sha256: p.sha256,
    destination: p.destination,
    password: f.password,
    confirm: true,
  };
  assert.equal(
    (await f.request("restore", confirm, { cookie: other })).status,
    409,
  );
  assert.equal(
    (await f.request("cancel", { stage_id: p.stage_id }, { cookie: other }))
      .status,
    200,
  );
  assert(
    (await stat(f.stage)).isFile(),
    "another session must not consume/cancel a preview",
  );
  // Send a real but unfinished tiny confirmation. The server closes the
  // socket at its separate 15s body deadline before reaching the ledger lock.
  const started = performance.now();
  const rawConfirm = JSON.stringify(confirm);
  let partial;
  let timer;
  try {
    const closed = await new Promise((resolve, reject) => {
      timer = setTimeout(
        () => reject(Error("unfinished small request not closed")),
        35000,
      );
      partial = httpRequest(
        f.origin + "/api/local-large-restore/restore",
        {
          method: "POST",
          headers: {
            origin: f.origin,
            cookie: f.cookie,
            "content-type": "application/json",
            "content-length": Buffer.byteLength(rawConfirm),
          },
        },
        (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode));
        },
      );
      partial.once("error", () => resolve("closed"));
      partial.write(rawConfirm.slice(0, 1));
    });
    assert.equal(closed, "closed");
    assert(performance.now() - started >= 13000);
  } finally {
    clearTimeout(timer);
    partial?.destroy();
  }
  assert((await stat(f.stage)).isFile());
  await assert.rejects(stat(join(f.dir, payload.images[0].id)), {
    code: "ENOENT",
  });
  assert.deepEqual(await readFile(join(f.dir, "book.json")), initial);
  assert.equal((await f.cancel(p)).status, 200);
  await f.clean();
  assert.deepEqual(await readFile(join(f.dir, "book.json")), initial);
  // Expiry is checked at actual confirmation, independent of timer cleanup.
  p = await f.preview(payload.bytes);
  await writeFile(f.marker, "expire");
  const expired = await f.confirm(p);
  assert.equal(expired.status, 409);
  assert.equal((await expired.json()).error.code, "restore_ticket");
  await rm(f.marker);
  await f.cancel(p);
  await f.clean();
  const id = payload.images[0].id;
  await writeFile(join(f.dir, id), payload.images[0].png);
  p = await f.preview(payload.bytes);
  await writeFile(f.marker, "link:" + id + "-thumb");
  assert.equal((await f.confirm(p)).status, 422);
  await f.clean();
  await rm(f.marker);
  // Reused identical preexisting media is not owned by this restore.
  assert.deepEqual(await readFile(join(f.dir, id)), payload.images[0].png);
  await rm(join(f.dir, id));
  assert.deepEqual(await readFile(join(f.dir, "book.json")), initial);

  // Cancel while the confirmed transaction is paused at the actual hardlink.
  // The cancel path must not delete a claimed stage or committed media.
  p = await f.preview(payload.bytes);
  await writeFile(f.marker, "pause:" + id);
  const restoring = f.confirm(p).then(
    (response) => ({ response }),
    (error) => ({ error }),
  );
  let restoringResult, cancellingResult, cancelling;
  try {
    let entered = false;
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      if (
        await stat(join(f.dir, "fixture-entered"))
          .then(() => true)
          .catch(() => false)
      ) {
        entered = true;
        break;
      }
      await wait(25);
    }
    assert(entered, "confirmed restore must reach media publication");
    cancelling = f.cancel(p).then(
      (response) => ({ response }),
      (error) => ({ error }),
    );
    await wait(100);
    assert((await stat(f.stage)).isFile());
    assert.deepEqual(await readFile(join(f.dir, "book.json")), initial);
  } finally {
    await rm(f.marker, { force: true });
    restoringResult = await restoring;
    if (cancelling) cancellingResult = await cancelling;
  }
  if (restoringResult.error) throw restoringResult.error;
  if (cancellingResult?.error) throw cancellingResult.error;
  assert.equal(restoringResult.response.status, 200);
  assert.equal(cancellingResult.response.status, 200);
  await f.clean();
  const result = JSON.parse(await readFile(join(f.dir, "book.json")));
  assert.deepEqual(result.days, payload.book.days);
  assert.deepEqual(await readFile(join(f.dir, id)), payload.images[0].png);
  assert.deepEqual(
    await readFile(join(f.dir, id + "-thumb")),
    payload.images[0].thumb,
  );
});

test("large native restore routes are unavailable on nonlocal production server", async (t) => {
  const server = await startFixtureServer({ local: false });
  const { origin } = server;
  t.after(server.close);
  for (const action of ["preview", "restore", "cancel"]) {
    const response = await fetch(
      origin + "/api/local-large-restore/" + action,
      {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: "{}",
      },
    );
    assert.equal(response.status, 404);
  }
});
