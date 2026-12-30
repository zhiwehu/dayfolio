import type { Book } from "./store";
import { z } from "zod";
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const id = z.uuid();
export type BackupFile = {
  id: string;
  name: string;
  sha256: string | null;
  size: number | null;
  thumb: boolean;
};
export function fullBackupManifest(source: Book) {
  const ready = source.media.filter((m) => m.ready === true);
  const ids = new Set<string>();
  const files: BackupFile[] = [];
  for (const m of ready) {
    if (
      !id.safeParse(m.id).success ||
      ids.has(m.id) ||
      !digest.safeParse(m.sha256).success ||
      !Number.isSafeInteger(m.size) ||
      m.size <= 0
    )
      throw Error("backup media metadata");
    ids.add(m.id);
    files.push(
      { id: m.id, name: m.id, sha256: m.sha256, size: m.size, thumb: false },
      {
        id: m.id,
        name: m.id + "-thumb",
        sha256: null,
        size: null,
        thumb: true,
      },
    );
  }
  // A complete archive must include all currently referenced originals. Deleted
  // historical references may remain in revisions/audit, but must not resurrect data.
  const references = Object.values(source.days)
    .flatMap((d) => [
      ...d.events.flatMap((e) => e.media),
      ...d.comics.map((c) => c.media_id),
    ])
    .concat(source.characters.flatMap((c) => c.reference_media_ids || []));
  if (references.some((x) => !ids.has(x)))
    throw Error("missing referenced media");
  const media = source.media
    .filter((m) => m.ready || (m.alias && ids.has(m.alias)))
    .map(({ upload_id, expires, ...m }) => m);
  const { days, requests, goals, periods, characters, history, audit } = source;
  const book: Omit<Book, "media_cleanup"> = {
    days,
    media,
    requests,
    goals,
    periods,
    characters,
    history,
    audit,
    tokens: [],
    pairings: [],
    sessions: [],
  };
  return {
    schema_version: 1,
    exported_at: new Date().toISOString(),
    pending_media: source.media.filter((m) => !m.ready && !m.alias).length,
    book,
    files,
  };
}
