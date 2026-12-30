import { z } from "zod";
import { date, event } from "./model.ts";
import { fullBackupManifest } from "./full-backup.ts";

// Both browser ZIP import and large directory snapshots apply the exact same
// portable ledger schema. No credentials, upload capabilities or internal
// cleanup state are part of a portable backup.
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
    size: z
      .number()
      .int()
      .positive()
      .max(20 * 1024 * 1024),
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

export function validateBackupBook(raw, max = 20 * 1024 * 1024) {
  const book = bookSchema.parse(raw);
  if (book.media.some((m) => m.size > max)) throw Error("media size");
  const manifest = fullBackupManifest(book);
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
  const seen = new Set(),
    external = new Set();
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
  return { book, manifest, allMedia, events: seen.size };
}
