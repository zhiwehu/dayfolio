# Limited hosted restore / disaster recovery

The first version restores a complete portable Dayfolio ZIP (including its
original images and thumbnails) to a completely empty hosted destination.
It does **not** overwrite, merge, recover a nonempty hosted journal in place,
or accept a ZIP above 3 MiB or containing more than 64 attachment files
(originals and thumbnails count separately). Larger archives retain the
existing local desktop, Docker or snapshot restore path. Keep the original
ZIP in a private protected location. This is not an automatic backup system.

## Owner workflow

1. Open Settings → Data and backup → Import complete journal. Select your ZIP;
   the existing strict archive, checksums, image decode and reference validator
   checks the entire archive. The UI shows the backup's date range and counts.
2. Only a completely empty journal with no existing grants, pending pairing,
   media, upload reservations or cleanup records is eligible. Sign in as the
   configured owner and confirm the current password. The local browser creates
   a one-operation random restore ticket; only its hash is persisted. A bearer
   from any assistant cannot perform restore, status, confirmation or cleanup.
3. Restore accepts only the original validated ZIP and ticket bound to the same
   owner session. If the result is unclear, do not create a new journal or
   change the backup. Reselect the same ZIP and check the historical receipt.
   Reentering the password in the same valid owner session may resume the exact
   reservation during its five-minute lifetime; it does not change any assistant
   authorization. If the reservation has expired and contains object writes,
   wait until the safe cleanup time and explicitly confirm cleanup with the
   password, then start a new import.
4. A verified success receipt says this archive was restored at that operation.
   Later changes are not undone or overwritten. Re-selecting that archive
   reports historical completion and never restores it again automatically.

## Durability and limits

- Vercel's ordinary request cap is 4.5 MB. The 3 MiB internal cap is enforced
  before parsing the raw ZIP, with a separate 64-file count and the existing
  exact archive-format limits. No public signed upload URL or external ZIP
  staging copy is created by this path.
- The existing owner-scoped Supabase/PostgreSQL transaction uses
  `SELECT ... FOR UPDATE`. The first transaction commits a durable single
  operation reservation containing only the source archive digest, hashed
  ticket/session binding, destination fingerprint, allowed filename/digest/
  length/MIME and operation ID. No password or source archive content is copied
  into that reservation. It persists across process resets. The second
  transaction independently verifies owner session and fresh fingerprint.
  A concurrent new journal record or grant prevents the restore.
- R2 uses owner-prefix-only conditional `PutObject If-None-Match: *`, labelled
  with the reservation operation ID and exact hash; readback checks actual
  bytes, ETag, MIME and length. A foreign object is never silently overwritten.
  Only after every expected attachment verifies does the locked database
  transaction store the restored records and committed receipt together.
  A failure after unknown DB commit does **not** delete bytes. The durable
  reservation or receipt remains available for explicit verification/resume.
- Expired reservations may be cancelled only by the logged-in owner confirming
  the password, after expiry and a two-minute safety grace for operations with
  attachment writes. Cleanup checks for live media references under the same
  row lock, and deletes only actual bytes with the exact operation marker and
  verified hash. Foreign objects are left untouched. Cleanup failure retains
  the reservation for retry, not a false success. Cancellation of a committed
  receipt never erases its images.
- Storage and SQL do not form a cross-service distributed transaction. During
  an interrupted restore, unreachable private objects can remain until a
  safe explicit cleanup or same-operation retry. There is no automatic
  background orphan scan, recurring backup or configured paid storage change.
  No promise is made that a slow or repeatedly failing network can complete
  within a single serverless invocation; the bounded local restore remains
  the recovery fallback.
- No SQL schema migration is necessary: a single optional `hosted_restore`
  JSONB field is backward compatible and excluded from portable backup manifests,
  agent summaries, and owner media projection. Source tokens, passwords,
  sessions, pairing requests and active capabilities are never restored.
  Destination account/session stays intact. Old event authors/IDs and audit
  history are archive content, not authorization. Connect assistants explicitly
  after restoring.

## Validation boundary

Tests use an isolated Next.js hosted-mode server, synthetic owner/password,
test HTTPS browser, mock scoped SQL/auth transactions and a local synthetic R2
HTTP adapter driven by the actual AWS SDK commands. The suite verifies owner
guards, file limits, exact checksums, failure before reservation, partial object
failure, failed and committed-but-lost ledger responses, concurrent writes,
safe cleanup and recovery receipts. Existing real local disk/browser ZIP
restore tests must also continue passing. These tests do not connect to or
restore real Supabase/R2 data and are not a live disaster-recovery drill.

Before any actual recovery drill use a separately provisioned isolated hosted
instance with its own database, owner account and private bucket. Obtain
explicit authorization for any actual infrastructure or storage cost. Never
use the ordinary production journal as a recovery destination unless an
independently reviewed in-place replacement and rollback procedure exists.
