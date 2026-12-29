import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { snapshot, verify, restore } from "../scripts/snapshot.mjs";
test("private snapshots verify originals, reuse unchanged media and reject partial backups", async (t) => {
  const dir = await fs.mkdtemp(join(tmpdir(), "df-snapshot-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const data = Buffer.from("example");
  const media = {
    id: randomUUID(),
    ready: true,
    sha256: createHash("sha256").update(data).digest("hex"),
  };
  const book = {
    days: {},
    media: [media],
    history: [],
    tokens: [],
    sessions: [],
  };
  const load = async (file) => (file ? data : book);
  const a = await snapshot(dir, load);
  assert.equal(a, await snapshot(dir, load));
  book.history.push("revision");
  const b = await snapshot(dir, async (f) => {
    assert(!f);
    return book;
  });
  const root = join(dir, "snapshots", b);
  assert.deepEqual(await verify(root), book);
  await fs.writeFile(join(root, media.id), "corrupted");
  await assert.rejects(verify(root));
  await verify(join(dir, "snapshots", a));
  await assert.rejects(
    snapshot(dir, async (f) => (f ? Buffer.from("bad") : book)),
  );
  assert.deepEqual((await fs.readdir(join(dir, "snapshots"))).sort(), [a, b]);
});

test("restore exact snapshot into a new private directory without auth secrets", async (t) => {
  const dir = await fs.mkdtemp(join(tmpdir(), "df-restore-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const data = Buffer.from("test image");
  const m = {
    id: randomUUID(),
    ready: true,
    sha256: createHash("sha256").update(data).digest("hex"),
  };
  const book = {
    days: {},
    media: [m],
    history: [{ revision: 1 }],
    tokens: [],
    sessions: [],
  };
  const id = await snapshot(dir, async (file) => (file ? data : book));
  const source = join(dir, "snapshots", id),
    target = join(dir, "restored");
  await restore(source, target);
  assert.deepEqual(
    JSON.parse(await fs.readFile(join(target, "book.json"), "utf8")),
    book,
  );
  assert.deepEqual(await fs.readFile(join(target, m.id)), data);
  assert.deepEqual(await fs.readFile(join(target, m.id + "-thumb")), data);
  assert.equal((await fs.stat(join(target, "book.json"))).mode & 0o777, 0o600);
  await assert.rejects(restore(source, target), { code: "EEXIST" });
  await fs.writeFile(join(source, m.id), "corrupted");
  await assert.rejects(restore(source, join(dir, "bad")));
  await assert.rejects(fs.stat(join(dir, "bad")), { code: "ENOENT" });
});
