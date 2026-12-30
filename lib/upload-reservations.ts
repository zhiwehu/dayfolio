import { createHash } from "node:crypto";

// Limits apply only to still-valid hosted staging PUT capabilities, not the
// number of journal images or total stored bytes. Redirects/reads/complete
// never consume a new reservation. One owner book is the atomic lock scope.
const MiB = 1024 * 1024;
export const uploadLifetimeMs = 300000;
const legacyGraceMs = 60000;
const legacyMaxBytes = 20 * MiB;
export const uploadLimits = {
  ownerCount: 32,
  ownerBytes: 256 * MiB,
  agentCount: 8,
  agentBytes: 64 * MiB,
} as const;
const uploadID = /^[A-Za-z0-9_-]{43}$/;
const digest = /^[0-9a-f]{64}$/;
const grantID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ownerActor = "owner";
const unknownActor = "legacy";
const keyOf = (id: string) => createHash("sha256").update(id).digest("hex");
function fail(status: number, code: string): never {
  throw Object.assign(new Error(code), { status, safe: code });
}
function validInt(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n > 0;
}
function validTimestamp(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
}
function validActor(a: unknown): a is string {
  return (
    typeof a === "string" &&
    (a === ownerActor || a === unknownActor || grantID.test(a))
  );
}
export type UploadReservation = {
  // Hash of the generated upload ID; never return this internal ledger to
  // clients or include it in a portable diary backup.
  key: string;
  actor: string;
  bytes: number;
  until: number;
};
type UploadLedger = {
  upload_reservations?: UploadReservation[];
  media: any[];
  media_cleanup: { key: string; after: number }[];
};

/**
 * Compute the next bounded reservation list without mutating the book. Caller
 * must hold the existing write transaction, sign only after this succeeds, and
 * commit the media + reservations together before returning the PUT URL.
 */
export function reserveHostedUpload(
  book: UploadLedger,
  actor: string,
  id: string,
  bytes: number,
  now: number,
): UploadReservation[] {
  if (
    !validActor(actor) ||
    actor === unknownActor ||
    !uploadID.test(id) ||
    !validInt(now)
  )
    fail(503, "upload_reservation_invalid");
  if (!validInt(bytes) || bytes > legacyMaxBytes)
    fail(413, "upload_bytes_limit");
  const previous =
    book.upload_reservations === undefined ? [] : book.upload_reservations;
  if (!Array.isArray(previous)) fail(503, "upload_reservation_invalid");
  const retained = new Map<string, UploadReservation>();
  for (const entry of previous) {
    if (
      !entry ||
      typeof entry.key !== "string" ||
      !digest.test(entry.key) ||
      !validActor(entry.actor) ||
      !validInt(entry.bytes) ||
      !validInt(entry.until)
    )
      fail(503, "upload_reservation_invalid");
    // Keep a short non-active receipt so its old media/cleanup metadata does
    // not create a second legacy reservation during the existing grace period.
    if (entry.until + legacyGraceMs <= now) continue;
    if (retained.has(entry.key)) fail(503, "upload_reservation_invalid");
    retained.set(entry.key, { ...entry });
  }

  // Older books have no explicit staging ledger. Recover their active PUT
  // capabilities, including ready/alias rows; first actor is the issuer, later
  // actors may have been appended by media deduplication. Give old signing-time
  // skew the same one-minute grace already used by cleanup.
  const inferred = new Map<string, UploadReservation>();
  for (const m of book.media) {
    if (m.upload_id === undefined || m.upload_id === null) continue;
    if (!validTimestamp(m.expires)) fail(503, "upload_reservation_invalid");
    const until = m.expires + legacyGraceMs;
    if (until <= now) continue;
    if (typeof m.upload_id !== "string" || !uploadID.test(m.upload_id))
      fail(503, "upload_reservation_invalid");
    const key = keyOf(m.upload_id);
    if (retained.has(key)) continue;
    if (inferred.has(key)) fail(503, "upload_reservation_invalid");
    inferred.set(key, {
      key,
      actor: validActor(m.actors?.[0]) ? m.actors[0] : unknownActor,
      bytes: validInt(m.size) ? m.size : legacyMaxBytes,
      until,
    });
  }
  // An already-deleted legacy row can still have a usable signed URL. Its
  // staging cleanup receipt is the only remaining evidence. Charge a
  // conservative full-file reservation to the owner and every agent until
  // the cleanup grace expires; do not guess its unknown issuer or size.
  for (const item of book.media_cleanup) {
    if (typeof item.key !== "string" || !item.key.startsWith("staging-"))
      continue;
    if (!validTimestamp(item.after)) fail(503, "upload_reservation_invalid");
    if (item.after <= now) continue;
    const legacyID = item.key.slice("staging-".length);
    if (!uploadID.test(legacyID)) fail(503, "upload_reservation_invalid");
    const key = keyOf(legacyID);
    if (retained.has(key)) continue;
    const prior = inferred.get(key);
    if (prior) prior.until = Math.max(prior.until, item.after);
    else
      inferred.set(key, {
        key,
        actor: unknownActor,
        bytes: legacyMaxBytes,
        until: item.after,
      });
  }
  const all = new Map([...retained, ...inferred]);
  const key = keyOf(id);
  if (all.has(key)) fail(503, "upload_reservation_invalid");
  const active = [...all.values()].filter((r) => r.until > now);
  const own =
    actor === ownerActor
      ? []
      : active.filter((r) => r.actor === actor || r.actor === unknownActor);
  if (
    active.length >= uploadLimits.ownerCount ||
    own.length >= uploadLimits.agentCount
  )
    fail(429, "upload_reservation_limit");
  const sum = (rows: UploadReservation[]) =>
    rows.reduce((n, r) => n + r.bytes, 0);
  if (
    sum(active) + bytes > uploadLimits.ownerBytes ||
    (actor !== ownerActor && sum(own) + bytes > uploadLimits.agentBytes)
  )
    fail(413, "upload_bytes_limit");
  return [
    ...all.values(),
    { key, actor, bytes, until: now + uploadLifetimeMs },
  ];
}
