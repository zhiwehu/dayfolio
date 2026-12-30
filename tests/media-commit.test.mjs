import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  mkdtemp,
  rm,
  readFile,
  writeFile,
  mkdir,
  rename,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import sharp from "sharp";

test("media commit failure is retryable; owner delete commits refs before bytes and retains a failed deletion receipt", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "df-media-commit-"));
  const port = String(45000 + Math.floor(Math.random() * 5000));
  const origin = "http://127.0.0.1:" + port,
    base = origin + "/api/v1/";
  const failFile = join(dir, "fail-next-book-rename"),
    hook = join(dir, "failure-hook.cjs");
  // Inject one failure at the actual durable ledger replacement, independently
  // of whether the implementation uses a fixed or uniquely named temp file.
  await writeFile(
    hook,
    `
const fs = require("node:fs"), promise = require("node:fs/promises");
const original = promise.rename;
promise.rename = async function (src, dst) {
  if (String(dst) === process.env.DAYFOLIO_HOME + "/book.json" && fs.existsSync(process.env.DAYFOLIO_HOME + "/fail-next-book-rename")) {
    fs.unlinkSync(process.env.DAYFOLIO_HOME + "/fail-next-book-rename");
    throw new Error("synthetic ledger commit failure");
  }
  return original.call(this, src, dst);
};
require("node:module").syncBuiltinESMExports();
`,
  );
  const child = spawn(process.execPath, ["scripts/local.mjs"], {
    env: {
      ...process.env,
      DAYFOLIO_HOME: dir,
      PORT: port,
      NODE_OPTIONS: "--require=" + hook,
    },
    stdio: "inherit",
  });
  t.after(async () => {
    child.kill("SIGTERM");
    await wait(600);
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
  const req = (route, data, method = "POST", headers = { cookie }) =>
    fetch(base + route, {
      method,
      headers: { origin, "content-type": "application/json", ...headers },
      body: method === "GET" ? undefined : JSON.stringify(data),
    });
  const png = await sharp({
    create: { width: 24, height: 24, channels: 3, background: "#99aa88" },
  })
    .png()
    .toBuffer();
  const upload = await req("media/init", {
    journal_date: "2026-01-12",
    kind: "photo",
    size: png.length,
    mime_type: "image/png",
    filename: "synthetic.png",
    source: "test",
    sha256: createHash("sha256").update(png).digest("hex"),
  });
  assert.equal(upload.status, 200);
  const { media_id: id, upload_id: uid, put_url } = await upload.json();
  const sent = await fetch(put_url, {
    method: "PUT",
    headers: { "content-type": "image/png" },
    body: png,
  });
  assert.equal(sent.status, 200);
  const book = async () =>
    JSON.parse(await readFile(join(dir, "book.json"), "utf8"));
  const complete = () => req("media/" + id + "/complete", { upload_id: uid });
  const erase = () => req("media/" + id, { confirm: true, password }, "DELETE");

  const grantResponse = await req("tokens", {
    name: "synthetic-other",
    days: 1,
    scopes: ["media:write"],
  });
  assert.equal(grantResponse.status, 200);
  const other = {
    authorization: "Bearer " + (await grantResponse.json()).token,
  };
  assert.equal(
    (await req("media/" + id + "/complete", { upload_id: uid }, "POST", other))
      .status,
    403,
  );
  assert.deepEqual(await readFile(join(dir, "staging-" + uid)), png);

  await writeFile(failFile, "");
  const failedComplete = await complete();
  assert.equal(failedComplete.status, 503);
  const error = await failedComplete.json();
  assert.equal(error.error.code, "unavailable");
  assert(!JSON.stringify(error).includes(uid));
  assert(!JSON.stringify(error).includes(dir));
  assert.deepEqual(await readFile(join(dir, "staging-" + uid)), png);
  assert.equal((await book()).media[0].ready, undefined);
  assert.equal((await complete()).status, 200);
  assert.equal((await book()).media[0].ready, true);
  assert.equal((await complete()).status, 200);
  assert.deepEqual(await readFile(join(dir, id)), png);
  await assert.rejects(readFile(join(dir, "staging-" + uid)), {
    code: "ENOENT",
  });

  const event = await req(
    "events",
    {
      journal_date: "2026-01-12",
      source_system: "test",
      source_type: "test",
      external_event_id: randomUUID(),
      precision: "reported",
      raw_text: "synthetic event",
      kind: "water",
      payload: { volume_ml: 200 },
    },
    "POST",
    { cookie, "Idempotency-Key": randomUUID() },
  );
  assert.equal(event.status, 200);
  const eventId = (await event.json()).event_id;
  assert.equal(
    (await req("events/" + eventId + "/media", { media_id: id })).status,
    200,
  );

  await writeFile(failFile, "");
  assert.equal((await erase()).status, 503);
  assert.deepEqual((await book()).days["2026-01-12"].events[0].media, [id]);
  assert.equal((await book()).media[0].ready, true);
  assert.deepEqual(await readFile(join(dir, id)), png);
  assert.equal(
    (await req("media/" + id + "/access", undefined, "GET")).status,
    200,
  );

  // A nonempty directory deliberately prevents one remove; no real media involved.
  await rename(join(dir, id), join(dir, "synthetic-original"));
  await mkdir(join(dir, id));
  await writeFile(join(dir, id, "blocked"), "synthetic");
  const pending = await erase();
  assert.equal(pending.status, 202);
  assert.deepEqual(await pending.json(), { ok: false, pending: true });
  assert.equal((await book()).media.length, 0);
  assert.equal((await book()).media_cleanup[0].deletion, id);
  assert.deepEqual(Object.keys((await book()).media_cleanup[0]).sort(), [
    "after",
    "deletion",
    "key",
  ]);
  assert.deepEqual((await book()).days["2026-01-12"].events[0].media, []);
  assert.equal(
    (await req("events/" + eventId + "/media", { media_id: id })).status,
    404,
  );
  const manifestResponse = await req("backup/full", {
    confirm: true,
    password,
  });
  assert.equal(manifestResponse.status, 200);
  const manifest = await manifestResponse.json();
  assert(!("media_cleanup" in manifest.book));
  assert.equal(manifest.files.length, 0);
  assert(!JSON.stringify(manifest).includes(uid));
  assert.equal(
    (await req("media/" + id + "/access", undefined, "GET")).status,
    404,
  );
  assert.equal(
    (await req("media/" + id, { confirm: true, password }, "DELETE", {}))
      .status,
    401,
  );
  const beforeDenied = (await book()).media_cleanup;
  assert.equal(
    (await req("media/" + id, { confirm: true, password }, "DELETE", other))
      .status,
    403,
  );
  assert.deepEqual((await book()).media_cleanup, beforeDenied);
  await rm(join(dir, id), { recursive: true });
  await rename(join(dir, "synthetic-original"), join(dir, id));
  const deleted = await erase();
  assert.equal(deleted.status, 200);
  assert.deepEqual(await deleted.json(), { ok: true });
  assert.equal((await book()).media_cleanup.length, 0);
  await assert.rejects(readFile(join(dir, id)), { code: "ENOENT" });
  await assert.rejects(readFile(join(dir, id + "-thumb")), { code: "ENOENT" });
});

test("cleanup bounds due work, protects referenced bytes and waits for staged capability expiry", async () => {
  const { enqueueCleanup, drainCleanup, pendingCleanup } =
    await import("../lib/media-cleanup.ts");
  const b = { media_cleanup: [], media: [], days: {}, characters: [] };
  const now = 2000;
  const staging = "staging-" + "a".repeat(43);
  const referenced = randomUUID(),
    deletion = randomUUID();
  b.media.push({ id: referenced, ready: true });
  enqueueCleanup(b, staging, now + 1000, deletion);
  enqueueCleanup(b, referenced, now, deletion);
  enqueueCleanup(b, "../unsafe", now, deletion);
  for (let i = 0; i < 11; i++) enqueueCleanup(b, randomUUID(), now);
  const removed = [];
  const remove = async (key) => {
    removed.push(key);
  };
  await drainCleanup(b, now, remove);
  assert.equal(removed.length, 8); // two invalid/conflicting entries count toward bounded work
  assert(!removed.includes(staging));
  assert(!removed.includes(referenced));
  assert(!removed.includes("../unsafe"));
  assert(pendingCleanup(b, deletion));
  await drainCleanup(b, now + 1000, remove, deletion);
  assert(removed.includes(staging));
  assert(pendingCleanup(b, deletion)); // never report the conflicting entries as physically erased
});
