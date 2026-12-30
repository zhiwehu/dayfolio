import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";
import sharp from "sharp";
import { validateBackupBook } from "./backup-ledger.mjs";

// Exact subset emitted by Dayfolio's stored ZIP32 exporters. An ordinary
// streaming unzip decoder does not validate the footer and can accept truncation.
export const largeZipLimit = 2 * 1024 ** 3 - 1;
const ledgerLimit = 25 * 1024 ** 2;
const sumsLimit = 3 * 1024 ** 2;
const entryLimit = 10000;
const blockLimit = 256 * 1024;
const namePattern =
  /^(book\.json|checksums\.json|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(-thumb)?)$/;
const hex = /^[a-f0-9]{64}$/;
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const assert = (condition) => {
  if (!condition) throw Error("invalid ZIP");
};
const abort = (signal) => {
  if (signal?.aborted) throw Error("aborted");
};
const u16 = (bytes, offset) => bytes.readUInt16LE(offset);
const u32 = (bytes, offset) => bytes.readUInt32LE(offset);

/** Read only an explicitly bounded positional range. */
export async function readZipRange(file, offset, length, size, signal) {
  assert(
    Number.isSafeInteger(offset) &&
      Number.isSafeInteger(length) &&
      offset >= 0 &&
      length > 0 &&
      offset + length <= size &&
      length <= ledgerLimit,
  );
  const bytes = Buffer.alloc(length);
  for (let n = 0; n < length;) {
    abort(signal);
    const { bytesRead } = await file.read(
      bytes,
      n,
      Math.min(blockLimit, length - n),
      offset + n,
    );
    assert(bytesRead > 0);
    n += bytesRead;
  }
  return bytes;
}
function maxEntry(name, mediaLimit) {
  return name === "book.json"
    ? ledgerLimit
    : name === "checksums.json"
      ? sumsLimit
      : mediaLimit;
}

/**
 * Read the exact EOCD, central directory and matching local records using
 * positional I/O. Entries must cover all bytes before the central directory.
 * Stored entries from fflate.ZipPassThrough use a signed 16-byte descriptor;
 * fflate 0.8.4 sets bit 3 in the local header but clears it centrally.
 */
export async function inspectStoredZip(file, size, mediaLimit, signal) {
  assert(
    Number.isSafeInteger(size) &&
      size > 22 &&
      size <= largeZipLimit &&
      Number.isSafeInteger(mediaLimit) &&
      mediaLimit > 0 &&
      mediaLimit <= 20 * 1024 ** 2,
  );
  const footer = await readZipRange(file, size - 22, 22, size, signal);
  assert(
    u32(footer, 0) === 0x06054b50 &&
      u16(footer, 4) === 0 &&
      u16(footer, 6) === 0 &&
      u16(footer, 8) === u16(footer, 10) &&
      u16(footer, 20) === 0,
  );
  const count = u16(footer, 10),
    centralSize = u32(footer, 12),
    centralOffset = u32(footer, 16);
  assert(
    count >= 2 &&
      count <= entryLimit &&
      centralSize >= 46 * count &&
      centralSize <= (46 + 42) * count &&
      centralOffset > 0 &&
      centralOffset + centralSize === size - 22,
  );
  const central = await readZipRange(
    file,
    centralOffset,
    centralSize,
    size,
    signal,
  );
  const entries = new Map();
  let cursor = 0;
  for (let index = 0; index < count; index++) {
    abort(signal);
    assert(
      cursor + 46 <= central.length && u32(central, cursor) === 0x02014b50,
    );
    const flags = u16(central, cursor + 8),
      compression = u16(central, cursor + 10),
      crc = u32(central, cursor + 16),
      stored = u32(central, cursor + 20),
      bytes = u32(central, cursor + 24),
      nameLength = u16(central, cursor + 28),
      extra = u16(central, cursor + 30),
      comment = u16(central, cursor + 32),
      disk = u16(central, cursor + 34),
      attrs = u32(central, cursor + 38),
      localOffset = u32(central, cursor + 42);
    const fileType = (attrs >>> 16) & 0xf000;
    assert(
      (flags & ~0x0808) === 0 &&
        compression === 0 &&
        stored === bytes &&
        bytes > 0 &&
        nameLength > 0 &&
        nameLength <= 42 &&
        !extra &&
        !comment &&
        disk === 0 &&
        !(attrs & 0x10) &&
        (fileType === 0 || fileType === 0x8000) &&
        localOffset < centralOffset &&
        cursor + 46 + nameLength <= central.length,
    );
    const rawName = central.subarray(cursor + 46, cursor + 46 + nameLength);
    assert(rawName.every((b) => b < 128));
    const name = rawName.toString("ascii");
    assert(
      namePattern.test(name) &&
        !entries.has(name) &&
        bytes <= maxEntry(name, mediaLimit),
    );
    entries.set(name, { name, flags, crc, bytes, localOffset, dataOffset: 0 });
    cursor += 46 + nameLength;
  }
  assert(
    cursor === central.length &&
      entries.has("book.json") &&
      entries.has("checksums.json"),
  );
  let end = 0;
  for (const e of [...entries.values()].sort(
    (a, b) => a.localOffset - b.localOffset,
  )) {
    abort(signal);
    assert(e.localOffset === end && end + 30 <= centralOffset);
    const header = await readZipRange(file, end, 30, size, signal);
    const flags = u16(header, 6),
      nameLength = u16(header, 26),
      extra = u16(header, 28);
    const descriptor = Boolean(flags & 8);
    assert(
      u32(header, 0) === 0x04034b50 &&
        u16(header, 8) === 0 &&
        (flags & ~0x0808) === 0 &&
        (flags & 0x0800) === (e.flags & 0x0800) &&
        (!(e.flags & 8) || descriptor) &&
        nameLength === e.name.length &&
        !extra &&
        end + 30 + nameLength + e.bytes + (descriptor ? 16 : 0) <=
          centralOffset,
    );
    const rawName = await readZipRange(
      file,
      end + 30,
      nameLength,
      size,
      signal,
    );
    assert(rawName.equals(Buffer.from(e.name, "ascii")));
    const localCrc = u32(header, 14),
      localStored = u32(header, 18),
      localSize = u32(header, 22);
    const exact =
      localCrc === e.crc && localStored === e.bytes && localSize === e.bytes;
    assert(
      exact ||
        (descriptor && localCrc === 0 && localStored === 0 && localSize === 0),
    );
    e.dataOffset = end + 30 + nameLength;
    end = e.dataOffset + e.bytes;
    if (descriptor) {
      const d = await readZipRange(file, end, 16, size, signal);
      assert(
        u32(d, 0) === 0x08074b50 &&
          u32(d, 4) === e.crc &&
          u32(d, 8) === e.bytes &&
          u32(d, 12) === e.bytes,
      );
      end += 16;
    }
  }
  assert(end === centralOffset);
  return entries;
}

export async function readVerifiedZipEntry(
  file,
  size,
  entry,
  signal,
  expectedSha,
) {
  const bytes = await readZipRange(
    file,
    entry.dataOffset,
    entry.bytes,
    size,
    signal,
  );
  assert(crc32(bytes) === entry.crc);
  if (expectedSha !== undefined) assert(digest(bytes) === expectedSha);
  return bytes;
}
function json(bytes) {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}

/** Portable exact ledger, checksum list, originals and thumbnails. Individual
 * images are bounded and decoded one by one; no whole ZIP is held in memory. */
export async function validateStoredBackup(
  file,
  size,
  mediaLimit,
  signal,
  sha256,
) {
  const entries = await inspectStoredZip(file, size, mediaLimit, signal);
  const sumBytes = await readVerifiedZipEntry(
    file,
    size,
    entries.get("checksums.json"),
    signal,
  );
  const sums = json(sumBytes);
  assert(
    sums &&
      typeof sums === "object" &&
      !Array.isArray(sums) &&
      Object.keys(sums).length === entries.size - 1 &&
      [...entries.keys()].every(
        (n) =>
          n === "checksums.json" ||
          (Object.hasOwn(sums, n) &&
            typeof sums[n] === "string" &&
            hex.test(sums[n])),
      ),
  );
  const bookBytes = await readVerifiedZipEntry(
    file,
    size,
    entries.get("book.json"),
    signal,
    sums["book.json"],
  );
  const { book, manifest, allMedia, events } = validateBackupBook(
    json(bookBytes),
    mediaLimit,
  );
  const expected = new Set([
    "book.json",
    "checksums.json",
    ...manifest.files.map((f) => f.name),
  ]);
  assert(
    expected.size === entries.size &&
      [...entries.keys()].every((n) => expected.has(n)),
  );
  const files = [];
  for (const f of manifest.files) {
    abort(signal);
    const entry = entries.get(f.name);
    assert(
      entry &&
        (f.size === null || entry.bytes === f.size) &&
        (f.sha256 === null || f.sha256 === sums[f.name]),
    );
    const bytes = await readVerifiedZipEntry(
      file,
      size,
      entry,
      signal,
      sums[f.name],
    );
    const image = sharp(bytes, { limitInputPixels: 50000000 });
    const meta = await image.metadata();
    const mime =
      "image/" +
      (meta.format === "heif" && meta.compression === "hevc"
        ? "heic"
        : meta.format);
    assert(mime === (f.thumb ? "image/webp" : allMedia.get(f.id)?.mime_type));
    await image.resize(16, 16, { fit: "inside" }).toBuffer();
    files.push({ ...entry, sha256: sums[f.name] });
  }
  abort(signal);
  const dates = Object.keys(book.days).sort();
  return {
    book,
    files,
    summary: {
      sha256,
      days: dates.length,
      from: dates[0] ?? null,
      to: dates.at(-1) ?? null,
      events,
      images: book.media.filter((m) => m.ready).length,
      comics: Object.values(book.days).reduce((n, d) => n + d.comics.length, 0),
      goals: book.goals.length,
      bytes: size,
    },
  };
}

export async function hashZipFile(file, size, signal) {
  assert(Number.isSafeInteger(size) && size > 0 && size <= largeZipLimit);
  const h = createHash("sha256");
  const buffer = Buffer.alloc(blockLimit);
  for (let offset = 0; offset < size;) {
    abort(signal);
    const { bytesRead } = await file.read(
      buffer,
      0,
      Math.min(blockLimit, size - offset),
      offset,
    );
    assert(bytesRead > 0);
    h.update(buffer.subarray(0, bytesRead));
    offset += bytesRead;
  }
  return h.digest("hex");
}
