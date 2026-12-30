import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zipSync, Zip, ZipPassThrough } from "fflate";
import sharp from "sharp";
import {
  inspectStoredZip,
  validateStoredBackup,
  hashZipFile,
} from "../lib/local-large-zip.mjs";
const hash = (x) => createHash("sha256").update(x).digest("hex");
const max = 20 * 1024 ** 2;
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "df-zip-parser-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const image = await sharp({
    create: { width: 16, height: 16, channels: 3, background: "#98abcd" },
  })
    .png()
    .toBuffer();
  const thumb = await sharp(image).webp().toBuffer();
  const id = randomUUID();
  const book = {
    days: {},
    media: [
      {
        id,
        journal_date: "2026-01-12",
        kind: "photo",
        size: image.length,
        mime_type: "image/png",
        filename: "fixture.png",
        source: "synthetic",
        sha256: hash(image),
        received_at: "2026-01-12T00:00:00Z",
        dates: ["2026-01-12"],
        actors: ["owner"],
        ready: true,
      },
    ],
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
  const entries = {
    "book.json": Buffer.from(JSON.stringify(book)),
    [id]: image,
    [id + "-thumb"]: thumb,
  };
  const sums = Object.fromEntries(
    Object.entries(entries).map(([n, b]) => [n, hash(b)]),
  );
  entries["checksums.json"] = Buffer.from(JSON.stringify(sums));
  const parse = async (bytes, onlyInspect = false) => {
    const filename = join(dir, randomUUID() + ".zip");
    await writeFile(filename, bytes, { mode: 0o600 });
    const file = await open(filename, "r");
    try {
      return onlyInspect
        ? await inspectStoredZip(file, bytes.length, max)
        : await validateStoredBackup(
            file,
            bytes.length,
            max,
            undefined,
            await hashZipFile(file, bytes.length),
          );
    } finally {
      await file.close();
    }
  };
  return { book, entries, id, parse };
}
function streamed(entries) {
  const chunks = [];
  const zip = new Zip((err, bytes) => {
    if (err) throw err;
    chunks.push(Buffer.from(bytes));
  });
  for (const [name, bytes] of Object.entries(entries)) {
    const f = new ZipPassThrough(name);
    zip.add(f);
    f.push(bytes, true);
  }
  zip.end();
  return Buffer.concat(chunks);
}
test("stored ZIP parser accepts real legacy and streaming fflate layouts", async (t) => {
  const f = await fixture(t);
  for (const bytes of [
    Buffer.from(zipSync(f.entries, { level: 0 })),
    streamed(f.entries),
  ]) {
    const result = await f.parse(bytes);
    assert.deepEqual(result.book, f.book);
    assert.equal(result.files.length, 2);
    assert.equal(result.summary.sha256, hash(bytes));
  }
});
test("stored ZIP parser rejects unsafe central/local/footer layouts and checked-media corruption", async (t) => {
  const f = await fixture(t);
  const real = streamed(f.entries);
  const central = real.readUInt32LE(real.length - 22 + 16);
  const mutations = [];
  mutations.push(real.subarray(0, real.length - 1));
  mutations.push(Buffer.concat([real, Buffer.from([0])]));
  const bad = (edit) => {
    const b = Buffer.from(real);
    edit(b);
    mutations.push(b);
  };
  bad((b) => b.writeUInt32LE(central - 1, b.length - 22 + 16));
  bad((b) => b.writeUInt16LE(1, b.length - 22 + 4));
  bad((b) => b.writeUInt16LE(8, 8)); // compression
  bad((b) => b.writeUInt16LE(1, 6)); // encryption
  bad((b) => b.writeUInt32LE(0xa0000000, central + 38)); // symlink
  bad((b) => b.writeUInt32LE(1, central + 42)); // noncontiguous local record
  bad((b) => b.writeUInt32LE(0xffffffff, central + 20)); // unsupported ZIP64 size
  const locations = await f.parse(real, true);
  const original = locations.get(f.id);
  bad((b) => (b[original.dataOffset] ^= 1));
  bad((b) => b.writeUInt32LE(0, original.dataOffset + original.bytes)); // missing descriptor
  bad((b) =>
    b.writeUInt32LE(
      original.bytes + 1,
      original.dataOffset + original.bytes + 8,
    ),
  );
  for (const bytes of mutations) await assert.rejects(f.parse(bytes));
  const extra = { ...f.entries, "../private": Buffer.from("hidden") };
  await assert.rejects(f.parse(streamed(extra)));
  const missing = { ...f.entries };
  delete missing[f.id + "-thumb"];
  await assert.rejects(f.parse(streamed(missing)));
  const altered = { ...f.entries, [f.id]: Buffer.from(f.entries[f.id]) };
  altered[f.id][0] ^= 1; // fflate recomputes CRC but SHA and ledger do not match
  await assert.rejects(f.parse(streamed(altered)));
  const wrongThumb = { ...f.entries, [f.id + "-thumb"]: f.entries[f.id] };
  const sums = JSON.parse(Buffer.from(f.entries["checksums.json"]));
  sums[f.id + "-thumb"] = hash(wrongThumb[f.id + "-thumb"]);
  wrongThumb["checksums.json"] = Buffer.from(JSON.stringify(sums));
  await assert.rejects(f.parse(streamed(wrongThumb)));
});
