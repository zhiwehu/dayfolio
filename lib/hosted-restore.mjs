// Bounded restore of a complete ZIP into a truly empty hosted journal.
// The private durable reservation is committed BEFORE conditional object writes.
// Caller holds the owner row lock for each state transition and all storage I/O.
import { createHash, randomUUID } from "node:crypto";

export const hostedImportLimit = 3 * 1024 * 1024;
export const hostedImportFileLimit = 64;
const lifetime = 5 * 60_000;
const cleanupGrace = 2 * 60_000;
const idPattern =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}(-thumb)?$/;
const digest = (value) => createHash("sha256").update(value).digest("hex");
const fail = (status, code) => {
  throw Object.assign(new Error(code), { status, safe: code });
};

export function hostedFresh(b) {
  return (
    Object.keys(b.days).length === 0 &&
    Object.keys(b.requests).length === 0 &&
    [
      "media",
      "media_cleanup",
      "goals",
      "periods",
      "characters",
      "history",
      "audit",
      "tokens",
      "pairings",
      "upload_reservations",
    ].every(
      (k) => b[k] === undefined || (Array.isArray(b[k]) && b[k].length === 0),
    )
  );
}
function fingerprint(b) {
  const { sessions, hosted_restore, ...state } = b;
  return digest(JSON.stringify(state));
}
function details(archive) {
  if (
    archive.summary.bytes > hostedImportLimit ||
    archive.files.length > hostedImportFileLimit
  )
    fail(413, "hosted_restore_size");
  if (archive.summary.sha256?.length !== 64) fail(422, "restore_integrity");
  const media = new Map(archive.book.media.map((m) => [m.id, m]));
  const names = new Set();
  const files = archive.files.map((f) => {
    const name = f.name;
    if (
      !idPattern.test(name) ||
      names.has(name) ||
      !Buffer.isBuffer(f.data) ||
      !f.data.length
    )
      fail(422, "restore_integrity");
    names.add(name);
    const thumb = name.endsWith("-thumb"),
      original = media.get(name.replace(/-thumb$/, ""));
    if (!original?.ready) fail(422, "restore_integrity");
    return {
      name,
      sha256: digest(f.data),
      bytes: f.data.length,
      mime: thumb ? "image/webp" : original.mime_type,
    };
  });
  if (files.reduce((n, f) => n + f.bytes, 0) > hostedImportLimit)
    fail(413, "hosted_restore_size");
  return files;
}
const fileIdentity = (files) =>
  JSON.stringify(files.map((f) => [f.name, f.sha256, f.bytes, f.mime]));
const committed = (job, archiveHash) =>
  job?.phase === "committed" && job.sha256 === archiveHash;
export function hostedRestorePreview(b, archive, now = Date.now(), session) {
  details(archive);
  const job = b.hosted_restore;
  return {
    ...archive.summary,
    can_restore:
      hostedFresh(b) &&
      (!job ||
        (job.session === session &&
          job.sha256 === archive.summary.sha256 &&
          job.expires > now) ||
        (job.phase === "authorized" && job.expires <= now) ||
        job.phase === "committed"),
    // A prior successfully restored archive is not a proof that the journal
    // remains unchanged afterwards, so report historical receipt only.
    ...(committed(job, archive.summary.sha256)
      ? { already_restored: true, restored_at: job.restored_at }
      : {}),
    ...(job?.phase === "reserved"
      ? { restore_pending: true, cancel_after: job.expires + cleanupGrace }
      : {}),
  };
}
// Only after owner cookie + current password are checked by the route.
export function authorizeHostedRestore(
  b,
  { session, ticket, sha256 },
  now = Date.now(),
) {
  const job = b.hosted_restore;
  if (committed(job, sha256))
    return { already_restored: true, restored_at: job.restored_at };
  if (!hostedFresh(b)) fail(409, "restore_not_empty");
  if (job && job.phase !== "committed") {
    if (job.session === session && job.sha256 === sha256 && job.expires > now) {
      // The owner has explicitly re-entered their password for the same archive.
      // Rotate only this restore ticket, never grant credentials or job identity.
      job.key = digest(ticket);
      return { ticket };
    }
    if (job.phase === "reserved" || job.expires > now)
      fail(409, "hosted_restore_pending");
  }
  b.hosted_restore = {
    phase: "authorized",
    id: randomUUID(),
    key: digest(ticket),
    session,
    sha256,
    destination: fingerprint(b),
    expires: now + lifetime,
  };
  return { ticket };
}
function verified(b, { session, ticket, sha256 }, now) {
  const job = b.hosted_restore;
  if (
    !job ||
    job.session !== session ||
    job.key !== digest(ticket) ||
    job.sha256 !== sha256
  )
    fail(403, "restore_ticket");
  if (job.phase === "committed") return job;
  if (job.expires <= now) fail(410, "restore_ticket");
  if (!hostedFresh(b) || job.destination !== fingerprint(b))
    fail(409, "restore_not_empty");
  return job;
}
// Caller commits this reservation in a standalone transaction BEFORE invoking
// stageHostedRestore. Archive is parsed by the existing strict server validator.
export function reserveHostedRestore(
  b,
  credentials,
  archive,
  now = Date.now(),
) {
  const job = verified(b, credentials, now);
  if (job.phase === "committed")
    return { completed: true, receipt: job.receipt };
  const files = details(archive);
  if (archive.summary.sha256 !== job.sha256) fail(422, "restore_integrity");
  if (job.phase === "reserved") {
    if (fileIdentity(job.files) !== fileIdentity(files))
      fail(422, "restore_integrity");
  } else {
    job.phase = "reserved";
    job.files = files;
  }
  return { completed: false };
}
// A DB/response failure after callback is UNKNOWN. Never delete eagerly.
// A later retry sees a committed receipt or resumes this same exact job.
export async function stageHostedRestore(
  b,
  credentials,
  archive,
  storage,
  now = Date.now(),
) {
  const job = verified(b, credentials, now);
  if (job.phase === "committed") return job.receipt;
  if (job.phase !== "reserved") fail(409, "hosted_restore_pending");
  const files = details(archive);
  if (
    archive.summary.sha256 !== job.sha256 ||
    fileIdentity(files) !== fileIdentity(job.files)
  )
    fail(422, "restore_integrity");
  for (let i = 0; i < files.length; i++)
    await storage.putVerified(job.id, files[i], archive.files[i].data);
  const { tokens, pairings, sessions, ...content } = archive.book;
  // Preserve destination sessions, grants, rate budgets, cleanup and all
  // credentials; fresh destination excludes all existing grants/content.
  Object.assign(b, content);
  job.phase = "committed";
  job.restored_at = now;
  job.receipt = { ok: true, ...archive.summary };
  delete job.files;
  return job.receipt;
}
// Explicit owner-password action only, after expiry + grace. No signed upload
// capabilities exist. Hold the row lock, verify no live ID and let storage
// delete only an object marked with this durable operation id. Retain the
// reservation when cleanup fails; retries may safely recheck known objects.
export async function cancelHostedRestore(b, storage, now = Date.now()) {
  const job = b.hosted_restore;
  if (!job || job.phase === "committed") return { ok: true };
  if (job.phase === "reserved") {
    if (job.expires + cleanupGrace > now) fail(409, "hosted_restore_pending");
    const live = new Set(
      b.media.flatMap((m) => [
        m.id,
        m.id + "-thumb",
        m.alias,
        m.alias && m.alias + "-thumb",
      ]),
    );
    if (job.files.some((f) => live.has(f.name)))
      fail(409, "restore_media_conflict");
    for (const file of job.files) await storage.removeOwned(job.id, file);
  }
  delete b.hosted_restore;
  return { ok: true };
}
