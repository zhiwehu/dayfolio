import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID, createHash, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import sharp from "sharp";
import {
  snapshot,
  verify,
  restore,
  metadataBudget,
} from "../scripts/snapshot.mjs";

const exec = promisify(execFile);
const sha = (b) => createHash("sha256").update(b).digest("hex");
const day = "2026-01-12";
const makeFixture = async () => {
  const png = await sharp({
    create: { width: 24, height: 24, channels: 3, background: "#99aa88" },
  })
    .png()
    .toBuffer();
  const thumb = await sharp(png).webp().toBuffer(),
    id = randomUUID();
  const media = {
    id,
    journal_date: day,
    kind: "photo",
    size: png.length,
    mime_type: "image/png",
    filename: "fixture.png",
    source: "synthetic",
    sha256: sha(png),
    received_at: day + "T00:00:00Z",
    dates: [day],
    actors: ["owner"],
    ready: true,
  };
  const raw = {
    schema_version: "1.0",
    timezone: "Asia/Shanghai",
    journal_date: day,
    kind: "note",
    occurred_at: null,
    source_system: "synthetic",
    source_type: "test",
    external_event_id: "test-1",
    raw_text: "test note",
    precision: "reported",
    payload: {},
  };
  const event = {
    ...raw,
    id: randomUUID(),
    actor: "owner",
    digest: sha(JSON.stringify(raw)),
    revision: 2,
    media: [id],
  };
  const book = {
    days: { [day]: { revision: 2, events: [event], comics: [], review: null } },
    media: [media],
    goals: [],
    requests: {},
    history: [],
    audit: [],
    tokens: [],
    sessions: [],
    periods: [],
    characters: [],
    pairings: [],
  };
  return {
    book,
    png,
    thumb,
    media,
    event,
    load: async (file) =>
      file ? (file.endsWith("-thumb") ? thumb : png) : book,
  };
};
const cli = (args, env = {}) =>
  exec(process.execPath, ["scripts/snapshot.mjs", ...args], {
    env: { ...process.env, ...env },
    timeout: 120000,
  });

test("private snapshots verify originals, reuse unchanged media and reject partial backups", async (t) => {
  const dir = await fs.mkdtemp(join(tmpdir(), "df-snapshot-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const { book, load, media, event } = await makeFixture();
  const a = await snapshot(dir, load);
  assert.equal(a, await snapshot(dir, load));
  book.history.push({ ...event, revision: 1 });
  const b = await snapshot(dir, async (file) => {
    assert(!file);
    return book;
  });
  const root = join(dir, "snapshots", b);
  assert.deepEqual(await verify(root), book);
  await fs.writeFile(join(root, media.id), "corrupted");
  await assert.rejects(verify(root));
  await verify(join(dir, "snapshots", a));
  await assert.rejects(
    snapshot(dir, async (file) => (file ? Buffer.from("bad") : book)),
  );
  assert.deepEqual(
    (await fs.readdir(join(dir, "snapshots"))).sort(),
    [a, b].sort(),
  );
});

test("snapshot does not reuse a stale thumbnail when the same original ID changes", async (t) => {
  const dir = await fs.mkdtemp(join(tmpdir(), "df-snapshot-thumbnail-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const { book, load, media } = await makeFixture();
  const first = await snapshot(dir, load);
  const next = await sharp({
    create: { width: 25, height: 25, channels: 3, background: "#112233" },
  })
    .png()
    .toBuffer();
  const thumb = await sharp(next).webp().toBuffer();
  media.sha256 = sha(next);
  media.size = next.length;
  const downloads = [];
  const second = await snapshot(dir, async (file) => {
    if (!file) return book;
    downloads.push(file);
    return file.endsWith("-thumb") ? thumb : next;
  });
  assert.notEqual(first, second);
  assert.deepEqual(downloads, [media.id, media.id + "-thumb"]);
  const root = join(dir, "snapshots", second);
  assert.deepEqual(await fs.readFile(join(root, media.id)), next);
  assert.deepEqual(await fs.readFile(join(root, media.id + "-thumb")), thumb);
  await verify(root);
});

test("CLI restore preserves exact originals and legacy defaults into a new private directory", async (t) => {
  const dir = await fs.mkdtemp(join(tmpdir(), "df-restore-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const { book, png, thumb, media, load } = await makeFixture();
  // Older valid browser archives may omit optional pairing and comic flags.
  delete book.pairings;
  const id = await snapshot(dir, load);
  const source = join(dir, "snapshots", id),
    target = join(dir, "restored");
  // Simulate an extracted legacy archive which predates the optional pairing flag.
  const legacy = JSON.parse(await fs.readFile(join(source, "book.json")));
  delete legacy.pairings;
  const before = Buffer.from(JSON.stringify(legacy));
  await fs.writeFile(join(source, "book.json"), before);
  const sums = JSON.parse(await fs.readFile(join(source, "checksums.json")));
  sums["book.json"] = sha(before);
  await fs.writeFile(join(source, "checksums.json"), JSON.stringify(sums));
  assert.match((await cli(["verify", source])).stdout, /verified/);
  await cli(["restore", source, target]);
  assert.deepEqual(await fs.readFile(join(target, "book.json")), before);
  assert.deepEqual(await fs.readFile(join(target, media.id)), png);
  assert.deepEqual(await fs.readFile(join(target, media.id + "-thumb")), thumb);
  assert.deepEqual(
    (await fs.readdir(target)).sort(),
    ["book.json", media.id, media.id + "-thumb"].sort(),
  );
  if (process.platform !== "win32")
    assert.equal(
      (await fs.stat(join(target, "book.json"))).mode & 0o777,
      0o600,
    );
  await assert.rejects(restore(source, target), { code: "EEXIST" });
  assert.deepEqual(await fs.readFile(join(target, "book.json")), before);
  await assert.rejects(restore(source, join(source, "nested")));
  if (process.platform !== "win32") {
    const existing = join(dir, "existing");
    await fs.mkdir(existing);
    await fs.writeFile(join(existing, "book.json"), "do not overwrite");
    await fs.symlink(existing, join(dir, "linked-target"));
    await assert.rejects(restore(source, join(dir, "linked-target")));
    assert.equal(
      await fs.readFile(join(existing, "book.json"), "utf8"),
      "do not overwrite",
    );
  }
  await fs.writeFile(join(source, media.id), "corrupted");
  await assert.rejects(cli(["restore", source, join(dir, "bad")]));
  await assert.rejects(fs.stat(join(dir, "bad")), { code: "ENOENT" });
});

test("local snapshot CLI omits authentication, upload reservations, pending media and cleanup", async (t) => {
  const dir = await fs.mkdtemp(join(tmpdir(), "df-snapshot-cleanup-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const { book, png, thumb, media } = await makeFixture();
  const privateSource = join(dir, "source"),
    base = join(dir, "backups");
  await fs.mkdir(privateSource);
  book.tokens = [{ hash: "synthetic-credential" }];
  book.pairings = [{ hash: "synthetic-pair" }];
  book.sessions = [{ id: "synthetic-session" }];
  media.upload_id = "synthetic-capability";
  media.expires = 123;
  book.media.push({
    id: randomUUID(),
    upload_id: "synthetic-pending",
    expires: 123,
  });
  book.media_cleanup = [{ key: "staging-synthetic-pending", after: 123 }];
  book.upload_reservations = [{ key: "synthetic-reservation" }];
  book.pairing_budget = { until: 1, count: 1 };
  const raw = JSON.stringify(book);
  await fs.writeFile(join(privateSource, "book.json"), raw);
  await fs.writeFile(join(privateSource, media.id), png);
  await fs.writeFile(join(privateSource, media.id + "-thumb"), thumb);
  await fs.writeFile(join(privateSource, "password.txt"), "synthetic-password");
  await cli(["local", privateSource, base]);
  const [name] = await fs.readdir(join(base, "snapshots"));
  const root = join(base, "snapshots", name),
    backup = await verify(root);
  assert.equal(backup.media.length, 1);
  assert.deepEqual(backup.tokens, []);
  assert.deepEqual(backup.sessions, []);
  assert.deepEqual(backup.pairings, []);
  for (const key of ["media_cleanup", "upload_reservations", "pairing_budget"])
    assert(!(key in backup));
  for (const secret of [
    "synthetic-credential",
    "synthetic-pair",
    "synthetic-session",
    "synthetic-capability",
    "synthetic-pending",
    "synthetic-reservation",
    "synthetic-password",
  ])
    assert(!JSON.stringify(backup).includes(secret));
  assert.equal(
    await fs.readFile(join(privateSource, "book.json"), "utf8"),
    raw,
  );
  assert.deepEqual(
    (await fs.readdir(root)).sort(),
    ["book.json", "checksums.json", media.id, media.id + "-thumb"].sort(),
  );
});

test(
  "snapshot cannot write through a symlink into the project or an unrelated directory",
  { skip: process.platform === "win32" },
  async (t) => {
    const dir = await fs.mkdtemp(join(tmpdir(), "df-snapshot-path-"));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const { load } = await makeFixture();
    const alias = join(dir, "project-link");
    await fs.symlink(process.cwd(), alias);
    await assert.rejects(snapshot(join(alias, "private"), load));
    const base = join(dir, "base"),
      unrelated = join(dir, "unrelated");
    await fs.mkdir(base);
    await fs.mkdir(unrelated);
    await fs.writeFile(join(unrelated, "unrelated.txt"), "do not touch");
    await fs.symlink(unrelated, join(base, "snapshots"));
    await assert.rejects(snapshot(base, load));
    assert.deepEqual(await fs.readdir(unrelated), ["unrelated.txt"]);
    assert.equal(
      await fs.readFile(join(unrelated, "unrelated.txt"), "utf8"),
      "do not touch",
    );
  },
);

test("checksummed but incomplete, malicious or malformed snapshots cannot pass preflight or restore", async (t) => {
  const dir = await fs.mkdtemp(join(tmpdir(), "df-snapshot-invalid-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const { book, png, thumb, media, load } = await makeFixture();
  const id = await snapshot(dir, load),
    source = join(dir, "snapshots", id);
  const original = await fs.readFile(join(source, "book.json")),
    sums = JSON.parse(await fs.readFile(join(source, "checksums.json")));
  const reject = async () => {
    await assert.rejects(verify(source));
    await assert.rejects(restore(source, join(dir, "bad")));
    await assert.rejects(fs.stat(join(dir, "bad")), { code: "ENOENT" });
  };
  const corruptBook = async (modify) => {
    const copy = JSON.parse(original);
    modify(copy);
    const bytes = Buffer.from(JSON.stringify(copy));
    await fs.writeFile(join(source, "book.json"), bytes);
    await fs.writeFile(
      join(source, "checksums.json"),
      JSON.stringify({ ...sums, "book.json": sha(bytes) }),
    );
    await reject();
    await fs.writeFile(join(source, "book.json"), original);
    await fs.writeFile(join(source, "checksums.json"), JSON.stringify(sums));
  };
  await corruptBook((b) => b.tokens.push({ hash: "synthetic-token" }));
  await corruptBook((b) => b.pairings.push({ hash: "synthetic-pair" }));
  await corruptBook((b) => b.sessions.push({ id: "synthetic-session" }));
  await corruptBook((b) => (b.upload_reservations = [{ key: "synthetic" }]));
  await corruptBook((b) => (b.days[day].events[0].media = [randomUUID()]));
  await corruptBook((b) => b.media[0].size++);
  await corruptBook((b) => (b.days[day].events[0].kind = "invalid"));
  await corruptBook((b) =>
    b.days[day].events.push({ ...b.days[day].events[0], id: randomUUID() }),
  );
  await fs.writeFile(join(source, "password.txt"), "synthetic");
  await reject();
  await fs.unlink(join(source, "password.txt"));
  await fs.writeFile(
    join(source, "checksums.json"),
    JSON.stringify({ ...sums, excess: sha("x") }),
  );
  await reject();
  await fs.writeFile(join(source, "checksums.json"), JSON.stringify(sums));
  // Sparse file, not a real large payload: must reject before allocating it.
  await fs.truncate(
    join(source, "checksums.json"),
    metadataBudget() + 1024 * 1024,
  );
  await reject();
  await fs.writeFile(join(source, "checksums.json"), JSON.stringify(sums));
  await fs.unlink(join(source, media.id + "-thumb"));
  await reject();
  await fs.writeFile(join(source, media.id + "-thumb"), png);
  await fs.writeFile(
    join(source, "checksums.json"),
    JSON.stringify({ ...sums, [media.id + "-thumb"]: sha(png) }),
  );
  await reject();
  await fs.writeFile(join(source, media.id + "-thumb"), thumb);
  await fs.writeFile(join(source, "checksums.json"), JSON.stringify(sums));
  if (process.platform !== "win32") {
    await fs.unlink(join(source, media.id));
    await fs.writeFile(join(dir, "outside"), png);
    await fs.symlink(join(dir, "outside"), join(source, media.id));
    await reject();
    await fs.unlink(join(source, media.id));
    await fs.writeFile(join(source, media.id), png);
  }
  assert.equal((await verify(source)).media.length, 1);
});

test("actual restore CLI cancels on source tampering or write failure and keeps the source intact", async (t) => {
  const dir = await fs.mkdtemp(join(tmpdir(), "df-snapshot-failure-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const { load, media } = await makeFixture();
  const id = await snapshot(dir, load),
    source = join(dir, "snapshots", id),
    target = join(dir, "restore"),
    hook = join(dir, "failure.cjs");
  const before = await fs.readFile(join(source, "book.json")),
    manifest = await fs.readFile(join(source, "checksums.json"));
  await fs.writeFile(
    hook,
    `
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const mkdir = fs.mkdir, open = fs.open;
fs.mkdir = async function (p, ...args) {
  const result = await mkdir.call(this, p, ...args);
  if (String(p) === process.env.TEST_TARGET && process.env.TEST_MODE === "tamper") {
    const book = path.join(process.env.TEST_SOURCE, "book.json");
    const sums = path.join(process.env.TEST_SOURCE, "checksums.json");
    const raw = JSON.parse(await fs.readFile(book));
    raw.tokens = [{hash:"synthetic-source-tampered"}];
    const next = JSON.stringify(raw);
    await fs.writeFile(book, next);
    const m = JSON.parse(await fs.readFile(sums));
    m["book.json"] = crypto.createHash("sha256").update(next).digest("hex");
    await fs.writeFile(sums, JSON.stringify(m));
  }
  return result;
};
fs.open = async function (p, flag, ...args) {
  if (String(p) === path.join(process.env.TEST_TARGET, process.env.TEST_FILE + "-thumb") && flag === "wx") {
    if (process.env.TEST_MODE === "failure") throw Error("synthetic write failure");
    if (process.env.TEST_MODE === "external") {
      await fs.writeFile(path.join(process.env.TEST_TARGET, "other-user-file"), "unrelated");
      throw Error("synthetic concurrent owner file");
    }
  }
  return open.call(this, p, flag, ...args);
};
require("node:module").syncBuiltinESMExports();
`,
  );
  const env = {
    NODE_OPTIONS: "--require=" + hook,
    TEST_TARGET: target,
    TEST_SOURCE: source,
    TEST_FILE: media.id,
  };
  await assert.rejects(
    cli(["restore", source, target], { ...env, TEST_MODE: "tamper" }),
  );
  await assert.rejects(fs.stat(target), { code: "ENOENT" });
  // The only intentional source mutation was the hook. Reset the test fixture.
  await fs.writeFile(join(source, "book.json"), before);
  await fs.writeFile(join(source, "checksums.json"), manifest);
  await assert.rejects(
    cli(["restore", source, target], { ...env, TEST_MODE: "failure" }),
  );
  await assert.rejects(fs.stat(target), { code: "ENOENT" });
  assert.deepEqual(await fs.readFile(join(source, "book.json")), before);
  assert.deepEqual(await fs.readFile(join(source, "checksums.json")), manifest);
  await assert.rejects(
    cli(["restore", source, target], { ...env, TEST_MODE: "external" }),
  );
  assert.deepEqual(await fs.readdir(target), ["other-user-file"]);
  assert.equal(
    await fs.readFile(join(target, "other-user-file"), "utf8"),
    "unrelated",
  );
  await fs.unlink(join(target, "other-user-file"));
  await fs.rmdir(target);
  await cli(["restore", source, target]);
  assert.deepEqual(await fs.readFile(join(target, "book.json")), before);
});

// Optional capacity drill: check a directory larger than the browser ZIP cap
// using only generated pixels. No production source or network is involved.
test(
  "large directory restore drill (>128 MiB)",
  { skip: process.env.DAYFOLIO_TEST_LARGE_SNAPSHOT !== "1" },
  async (t) => {
    const dir = await fs.mkdtemp(join(tmpdir(), "df-snapshot-large-"));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const { book, media, event, thumb } = await makeFixture();
    const source = join(dir, "source"),
      backup = join(dir, "backup"),
      dest = join(dir, "dest");
    await fs.mkdir(source);
    book.media = [];
    event.media = [];
    let size = 0;
    for (let i = 0; i < 7; i++) {
      const width = 2600,
        height = 2600;
      const png = await sharp(randomBytes(width * height * 3), {
        raw: { width, height, channels: 3 },
      })
        .png({ compressionLevel: 0 })
        .toBuffer();
      const id = randomUUID();
      const small = await sharp(png).resize(480, 480).webp().toBuffer();
      book.media.push({ ...media, id, size: png.length, sha256: sha(png) });
      event.media.push(id);
      size += png.length;
      await fs.writeFile(join(source, id), png);
      await fs.writeFile(join(source, id + "-thumb"), small);
    }
    assert(size > 128 * 1024 * 1024);
    await fs.writeFile(join(source, "book.json"), JSON.stringify(book));
    await cli(["local", source, backup]);
    const [snap] = await fs.readdir(join(backup, "snapshots"));
    await cli(["restore", join(backup, "snapshots", snap), dest]);
    for (const m of book.media) {
      assert.equal(sha(await fs.readFile(join(dest, m.id))), m.sha256);
      assert.deepEqual(
        await fs.readFile(join(dest, m.id + "-thumb")),
        await fs.readFile(join(source, m.id + "-thumb")),
      );
    }
    assert.deepEqual(
      JSON.parse(await fs.readFile(join(dest, "book.json"))).days,
      book.days,
    );
    console.log("Synthetic media bytes:", size);
  },
);
