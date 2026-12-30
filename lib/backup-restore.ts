import { unzipSync, zipSync, strToU8 } from "fflate";
import sharp from "sharp";
import { z } from "zod";
import { fullBackupManifest } from "./full-backup";
import { validateBackupBook } from "./backup-ledger.mjs";
import { type Book, hash, max, readRecoveryMedia, fail } from "./store";

export const importLimit = 128 * 1024 * 1024;
const digest = z.string().regex(/^[a-f0-9]{64}$/);

export function canRestore(b: Book) {
  return (
    !Object.keys(b.days).length &&
    !Object.keys(b.requests).length &&
    ![
      b.media,
      b.media_cleanup || [],
      b.goals,
      b.periods,
      b.characters,
      b.history,
      b.audit,
      b.tokens,
      b.pairings,
    ].some((x) => x.length)
  );
}

export async function parseBackup(raw: Buffer) {
  if (!raw.length || raw.length > importLimit) throw Error("archive size");
  const names = new Set<string>();
  let bytes = 0;
  const entries = unzipSync(raw, {
    filter(f) {
      if (
        names.has(f.name) ||
        names.size >= 10000 ||
        f.compression !== 0 ||
        f.size !== f.originalSize ||
        f.originalSize <= 0 ||
        !/^(book\.json|checksums\.json|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(-thumb)?)$/.test(
          f.name,
        )
      )
        throw Error("archive entry");
      names.add(f.name);
      bytes += f.originalSize;
      if (
        bytes > importLimit ||
        f.originalSize >
          (f.name === "book.json"
            ? 25 * 1024 * 1024
            : f.name === "checksums.json"
              ? 3 * 1024 * 1024
              : max)
      )
        throw Error("archive size");
      return true;
    },
  });
  if (!entries["book.json"] || !entries["checksums.json"])
    throw Error("archive missing");
  const sums = z
    .record(z.string(), digest)
    .parse(JSON.parse(Buffer.from(entries["checksums.json"]).toString("utf8")));
  if (
    Object.keys(sums).length !== names.size - 1 ||
    [...names].some(
      (n) =>
        n !== "checksums.json" &&
        (!Object.hasOwn(sums, n) || hash(Buffer.from(entries[n])) !== sums[n]),
    )
  )
    throw Error("checksum");
  const validated = validateBackupBook(
    JSON.parse(Buffer.from(entries["book.json"]).toString("utf8")),
    max,
  );
  const book = validated.book as unknown as Book,
    { manifest, allMedia } = validated;
  const expected = new Set([
    "book.json",
    "checksums.json",
    ...manifest.files.map((f) => f.name),
  ]);
  if (expected.size !== names.size || [...names].some((n) => !expected.has(n)))
    throw Error("archive files");
  const files: { name: string; data: Buffer }[] = [];
  for (const f of manifest.files) {
    const data = Buffer.from(entries[f.name]);
    if (
      (f.size !== null && data.length !== f.size) ||
      (f.sha256 !== null && hash(data) !== f.sha256)
    )
      throw Error("media integrity");
    const image = sharp(data, { limitInputPixels: 50000000 });
    const meta = await image.metadata();
    const mime =
      "image/" +
      (meta.format === "heif" && meta.compression === "hevc"
        ? "heic"
        : meta.format);
    if (mime !== (f.thumb ? "image/webp" : allMedia.get(f.id)?.mime_type))
      throw Error("mime");
    await image.resize(16, 16, { fit: "inside" }).toBuffer();
    files.push({ name: f.name, data });
  }
  const dates = Object.keys(book.days).sort();
  return {
    book,
    files,
    summary: {
      sha256: hash(raw),
      days: dates.length,
      from: dates[0] ?? null,
      to: dates.at(-1) ?? null,
      events: validated.events,
      images: book.media.filter((m) => m.ready).length,
      comics: Object.values(book.days).reduce((n, d) => n + d.comics.length, 0),
      goals: book.goals.length,
      bytes: raw.length,
    },
  };
}

// The preview authorization fingerprint binds every persistent journal and grant
// field, but not login-session churn. It reveals no stored records.
export function restoreFingerprint(book: Book) {
  const { sessions, ...state } = book;
  return hash(JSON.stringify(state));
}
export function restoreCounts(book: Book) {
  const dates = Object.keys(book.days).sort();
  return {
    days: dates.length,
    from: dates[0] ?? null,
    to: dates.at(-1) ?? null,
    events: Object.values(book.days).reduce((n, d) => n + d.events.length, 0),
    images: book.media.filter((m) => m.ready).length,
    comics: Object.values(book.days).reduce((n, d) => n + d.comics.length, 0),
    goals: book.goals.length,
    connections: book.tokens.filter((t) => !t.revoked && t.expires > Date.now())
      .length,
  };
}
export async function recoveryArchive(book: Book) {
  try {
    const manifest = fullBackupManifest(book);
    const entries: Record<string, Uint8Array> = {
      "book.json": strToU8(JSON.stringify(manifest.book)),
    };
    let size = entries["book.json"].length;
    if (size > 25 * 1024 * 1024) throw Error("snapshot size");
    for (const f of manifest.files) {
      const data = await readRecoveryMedia(
        f.name,
        Math.min(max, importLimit - size),
      );
      size += data.length;
      if (size > importLimit) throw Error("snapshot size");
      if (
        (f.size !== null && data.length !== f.size) ||
        (f.sha256 !== null && hash(data) !== f.sha256)
      )
        throw Error("snapshot integrity");
      entries[f.name] = data;
    }
    const checksums = Object.fromEntries(
      Object.entries(entries).map(([name, data]) => [
        name,
        hash(Buffer.from(data)),
      ]),
    );
    const bytes = Buffer.from(
      zipSync(
        { ...entries, "checksums.json": strToU8(JSON.stringify(checksums)) },
        { level: 0 },
      ),
    );
    // The recovery snapshot must itself pass the same exact compatibility and image
    // checks as a user-imported ZIP before a destination overwrite can begin.
    await parseBackup(bytes);
    return bytes;
  } catch {
    return fail(409, "restore_recovery_failed");
  }
}
