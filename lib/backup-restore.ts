import { unzipSync, zipSync, strToU8 } from "fflate";
import sharp from "sharp";
import { z } from "zod";
import { date, event } from "./model";
import { fullBackupManifest } from "./full-backup";
import { type Book, hash, max, readRecoveryMedia, fail } from "./store";

export const importLimit = 128 * 1024 * 1024;
const id = z.uuid();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const revision = z.number().int().nonnegative();
const text = z.string().max(6000);
const actor = z.union([z.literal("owner"), id]);
const timestamp = z.iso.datetime({ offset: true });
const stored = z
  .object({
    id,
    media: z.array(id),
    revision: revision.min(1),
    actor,
    digest,
  })
  .passthrough()
  .superRefine((entry, ctx) => {
    const { id, media, revision, actor, digest, ...raw } = entry;
    if (!event.safeParse(raw).success)
      ctx.addIssue({ code: "custom", message: "event" });
  });
const review = z.strictObject({
  title: text,
  daily_summary: text,
  reflection: text,
  next_steps: text,
  source_revision: revision,
});
const comic = z.strictObject({
  media_id: id,
  character_version: id.nullable(),
  source_revision: revision,
  generation_source: text.min(1),
  style: text,
  panels: z
    .array(
      z.strictObject({
        caption: text.min(1),
        time: text,
        linked_event_ids: z.array(id).min(1),
      }),
    )
    .min(1)
    .max(6),
});
const day = z.strictObject({
  // Backups from older journals may predate the comic pending indicator.
  comic_pending: z.boolean().default(false),
  revision,
  events: z.array(stored),
  comics: z.array(comic),
  review: review.nullable(),
  review_revision: revision.min(1).optional(),
});
const media = z
  .strictObject({
    id,
    journal_date: date,
    kind: z.enum(["photo", "original_screenshot", "comic", "avatar_reference"]),
    size: z.number().int().positive().max(max),
    mime_type: z.enum(["image/png", "image/jpeg", "image/webp", "image/heic"]),
    filename: z.string().min(1).max(255),
    source: text.min(1),
    sha256: digest,
    captured_at: timestamp.optional(),
    received_at: timestamp,
    dates: z.array(date).min(1),
    actors: z.array(actor).min(1),
    ready: z.literal(true).optional(),
    alias: id.optional(),
  })
  .refine((m) => Boolean(m.ready) !== Boolean(m.alias));
const receipt = z.strictObject({
  event_id: id,
  revision: revision.min(1),
  deduplicated: z.boolean(),
  source_revision: revision,
});
const bookSchema = z.strictObject({
  days: z.record(date, day),
  media: z.array(media),
  requests: z.record(
    digest,
    z.strictObject({
      digest,
      result: z.union([receipt, z.strictObject({ results: z.array(receipt) })]),
    }),
  ),
  goals: z.array(
    z.strictObject({
      date,
      until: date.optional(),
      kind: z.enum([
        "water",
        "weight",
        "sleep",
        "aerobic",
        "strength",
        "meditation",
        "walking",
        "reading",
      ]),
      value: z.number().positive(),
    }),
  ),
  periods: z.array(
    z.strictObject({ from: date, to: date, content: text, actor }),
  ),
  characters: z.array(
    z.strictObject({
      name: z.string().min(1).max(60),
      description: text,
      consent: z.boolean(),
      reference_media_ids: z.array(id),
      version: id,
      approved_at: revision.nullable(),
    }),
  ),
  history: z.array(stored),
  audit: z.array(
    z.strictObject({ id, now: revision, event_key: digest.optional() }),
  ),
  tokens: z.array(z.never()).length(0),
  sessions: z.array(z.never()).length(0),
  pairings: z.array(z.never()).length(0).default([]),
});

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
  const parsed = bookSchema.parse(
    JSON.parse(Buffer.from(entries["book.json"]).toString("utf8")),
  );
  const book = parsed as unknown as Book;
  const manifest = fullBackupManifest(book);
  const expected = new Set([
    "book.json",
    "checksums.json",
    ...manifest.files.map((f) => f.name),
  ]);
  if (expected.size !== names.size || [...names].some((n) => !expected.has(n)))
    throw Error("archive files");
  const allMedia = new Map(book.media.map((m) => [m.id, m]));
  if (
    allMedia.size !== book.media.length ||
    book.media.some(
      (m) =>
        m.alias &&
        (!allMedia.get(m.alias)?.ready ||
          allMedia.get(m.alias)?.sha256 !== m.sha256),
    )
  )
    throw Error("media aliases");
  const seen = new Set<string>(),
    external = new Set<string>();
  for (const [d, entry] of Object.entries(book.days)) {
    for (const e of entry.events) {
      const key = JSON.stringify([e.source_system, e.external_event_id]);
      if (
        e.journal_date !== d ||
        seen.has(e.id) ||
        external.has(key) ||
        e.media.some((mid) => !allMedia.get(mid)?.dates.includes(d))
      )
        throw Error("event linkage");
      seen.add(e.id);
      external.add(key);
    }
    for (const c of entry.comics)
      if (
        allMedia.get(c.media_id)?.kind !== "comic" ||
        !allMedia.get(c.media_id)?.dates.includes(d)
      )
        throw Error("comic linkage");
  }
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
    if (mime !== (f.thumb ? "image/webp" : allMedia.get(f.id).mime_type))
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
      events: seen.size,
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
