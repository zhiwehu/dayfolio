import type { Book } from "./store";

// Only internally generated storage keys may be removed. Never trust client paths.
const finalKey =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:-thumb)?$/;
const stagingKey = /^staging-([A-Za-z0-9_-]{43})$/;
export function enqueueCleanup(
  b: Book,
  key: string,
  after: number,
  deletion?: string,
) {
  const entries = b.media_cleanup;
  const existing = entries.find((x) => x.key === key);
  if (existing) {
    existing.after = Math.max(existing.after, after);
    if (deletion) existing.deletion = deletion;
  } else {
    entries.push({ key, after, ...(deletion ? { deletion } : {}) });
  }
}
export function pendingCleanup(b: Book, id: string) {
  return b.media_cleanup.some((x) => x.deletion === id);
}

// Only call after the transaction which added these entries has committed, under
// another write transaction/owner lock. Removing missing objects is idempotent.
// A process crash or failed second commit leaves the queue available for retry.
export async function drainCleanup(
  b: Book,
  now: number,
  remove: (key: string) => Promise<void>,
  id?: string,
) {
  const batch = b.media_cleanup
    .filter((x) => x.after <= now && (id === undefined || x.deletion === id))
    .slice(0, 10);
  const defer = (entry: Book["media_cleanup"][number]) => {
    // Failed work must not permanently starve later cleanup entries.
    b.media_cleanup = b.media_cleanup.filter((x) => x !== entry).concat(entry);
  };
  for (const entry of batch) {
    const final = finalKey.exec(entry.key),
      staging = stagingKey.exec(entry.key);
    // Never erase a live media object or a still-completable upload. Keep invalid
    // or conflicting work pending (fail closed), rather than removing its receipt.
    if (
      (!final && !staging) ||
      (final &&
        (b.media.some((m) => m.id === final[1] || m.alias === final[1]) ||
          Object.values(b.days).some(
            (d) =>
              d.events.some((e) => e.media.includes(final[1])) ||
              d.comics.some((c) => c.media_id === final[1]),
          ) ||
          b.characters.some((c) =>
            c.reference_media_ids.includes(final[1]),
          ))) ||
      (staging &&
        b.media.some((m) => m.upload_id === staging[1] && !m.ready && !m.alias))
    ) {
      defer(entry);
      continue;
    }
    try {
      await remove(entry.key);
      b.media_cleanup = b.media_cleanup.filter((x) => x !== entry);
    } catch {
      // Retain the durable receipt. Deletion callers can retry and must not claim success.
      defer(entry);
    }
  }
}
