import assert from "node:assert/strict";
import test from "node:test";
import { createHash, randomUUID } from "node:crypto";
import {
  authorizeHostedRestore,
  reserveHostedRestore,
  stageHostedRestore,
  cancelHostedRestore,
  hostedRestorePreview,
  hostedImportLimit,
  hostedFresh,
} from "../lib/hosted-restore.mjs";

const hash = (v) => createHash("sha256").update(v).digest("hex");
const now = 1234567890000;
function fixture() {
  const id = randomUUID();
  const files = [
    { name: id, data: Buffer.from("synthetic original") },
    { name: id + "-thumb", data: Buffer.from("synthetic thumb") },
  ];
  const content = {
    days: { "2026-01-01": { events: [{ media: [id] }] } },
    requests: {},
    media: [{ id, ready: true, mime_type: "image/png" }],
    goals: [],
    periods: [],
    characters: [],
    history: [],
    audit: [],
    tokens: [],
    sessions: [],
    pairings: [],
  };
  const archive = {
    summary: { sha256: hash(id), bytes: 100, days: 1 },
    files,
    book: content,
  };
  const b = {
    days: {},
    requests: {},
    media: [],
    media_cleanup: [],
    goals: [],
    periods: [],
    characters: [],
    history: [],
    audit: [],
    tokens: [],
    pairings: [],
    sessions: [{ id: "destination" }],
  };
  const credentials = {
    session: "hashed-owner-session",
    ticket: randomUUID(),
    sha256: archive.summary.sha256,
  };
  const objects = new Map();
  const storage = {
    async putVerified(job, file, data) {
      const old = objects.get(file.name);
      if (old && (old.job !== job || old.hash !== file.sha256))
        throw Error("collision");
      objects.set(file.name, { job, hash: hash(data) });
    },
    async removeOwned(job, file) {
      const old = objects.get(file.name);
      if (old && old.job === job && old.hash === file.sha256)
        objects.delete(file.name);
    },
  };
  // A transaction uses a clone, and can fail before or after durable commit.
  let state = structuredClone(b);
  const transact = async (fn, failure) => {
    const copy = structuredClone(state);
    const result = await fn(copy);
    if (failure === "before") throw Error("before DB commit");
    state = copy;
    if (failure === "after") throw Error("committed response lost");
    return result;
  };
  return {
    archive,
    b,
    credentials,
    storage,
    objects,
    transact,
    state: () => state,
  };
}
test("reserve before writes; committed lost response retries receipt and never deletes media", async () => {
  const f = fixture();
  assert(hostedFresh(f.state()));
  assert(hostedRestorePreview(f.state(), f.archive, now).can_restore);
  await f.transact((b) => authorizeHostedRestore(b, f.credentials, now));
  await assert.rejects(
    f.transact((b) =>
      reserveHostedRestore(
        b,
        { ...f.credentials, session: "other" },
        f.archive,
        now,
      ),
    ),
    /restore_ticket/,
  );
  await f.transact((b) =>
    reserveHostedRestore(b, f.credentials, f.archive, now),
  );
  assert.equal(f.state().hosted_restore.phase, "reserved");
  assert.equal(f.objects.size, 0);
  // Simulate JSONB's key reordering.
  f.state().hosted_restore.files = f.state().hosted_restore.files.map((x) => ({
    bytes: x.bytes,
    mime: x.mime,
    name: x.name,
    sha256: x.sha256,
  }));
  await assert.rejects(
    f.transact(
      (b) => stageHostedRestore(b, f.credentials, f.archive, f.storage, now),
      "after",
    ),
    /response lost/,
  );
  assert.equal(f.state().hosted_restore.phase, "committed");
  assert.equal(f.objects.size, 2);
  assert.deepEqual(f.state().sessions, [{ id: "destination" }]);
  assert.deepEqual(f.state().tokens, []);
  const receipt = await f.transact((b) =>
    reserveHostedRestore(b, f.credentials, f.archive, now + 999999),
  );
  assert(receipt.completed);
  assert.equal(receipt.receipt.ok, true);
  assert(hostedRestorePreview(f.state(), f.archive, now).already_restored);
  await f.transact((b) => cancelHostedRestore(b, f.storage, now + 999999));
  assert.equal(f.objects.size, 2);
  assert(!hostedFresh(f.state()));
});
test("partial object failure, DB commit failure, exact retry and fresh condition", async () => {
  const f = fixture();
  await f.transact((b) => authorizeHostedRestore(b, f.credentials, now));
  await assert.rejects(
    f.transact(
      (b) => reserveHostedRestore(b, f.credentials, f.archive, now),
      "before",
    ),
    /before DB commit/,
  );
  assert.equal(f.objects.size, 0);
  await f.transact((b) =>
    reserveHostedRestore(b, f.credentials, f.archive, now),
  );
  let n = 0;
  const partial = {
    ...f.storage,
    async putVerified(...args) {
      if (++n === 2) throw Error("upload failure");
      return f.storage.putVerified(...args);
    },
  };
  await assert.rejects(
    f.transact((b) =>
      stageHostedRestore(b, f.credentials, f.archive, partial, now),
    ),
    /upload failure/,
  );
  assert.equal(f.state().hosted_restore.phase, "reserved");
  assert(hostedFresh(f.state()));
  assert.equal(f.objects.size, 1);
  await assert.rejects(
    f.transact(
      (b) => stageHostedRestore(b, f.credentials, f.archive, f.storage, now),
      "before",
    ),
    /before DB commit/,
  );
  assert.equal(f.objects.size, 2);
  assert.equal(f.state().hosted_restore.phase, "reserved");
  const receipt = await f.transact((b) =>
    stageHostedRestore(b, f.credentials, f.archive, f.storage, now),
  );
  assert(receipt.ok);
  assert.deepEqual(f.state().days, f.archive.book.days);
  const other = fixture();
  await other.transact((b) =>
    authorizeHostedRestore(b, other.credentials, now),
  );
  await other.transact((b) =>
    reserveHostedRestore(b, other.credentials, other.archive, now),
  );
  other.state().days["2026-01-02"] = { events: [] };
  await assert.rejects(
    other.transact((b) =>
      stageHostedRestore(
        b,
        other.credentials,
        other.archive,
        other.storage,
        now,
      ),
    ),
    /restore_not_empty/,
  );
  assert.equal(other.objects.size, 0);
});
test("expired cleanup only removes marked reservation bytes, refuses live reference, and retains state on failure", async () => {
  const f = fixture();
  await f.transact((b) => authorizeHostedRestore(b, f.credentials, now));
  await f.transact((b) =>
    reserveHostedRestore(b, f.credentials, f.archive, now),
  );
  const job = f.state().hosted_restore;
  f.objects.set(job.files[0].name, { job: job.id, hash: job.files[0].sha256 });
  f.objects.set(job.files[1].name, {
    job: "foreign",
    hash: job.files[1].sha256,
  });
  await assert.rejects(
    f.transact((b) => cancelHostedRestore(b, f.storage, now)),
    /hosted_restore_pending/,
  );
  f.state().media.push({ id: job.files[0].name, ready: true });
  await assert.rejects(
    f.transact((b) => cancelHostedRestore(b, f.storage, now + 999999)),
    /restore_media_conflict/,
  );
  f.state().media = [];
  await assert.rejects(
    f.transact((b) =>
      cancelHostedRestore(
        b,
        {
          ...f.storage,
          removeOwned: async () => {
            throw Error("delete unavailable");
          },
        },
        now + 999999,
      ),
    ),
    /delete unavailable/,
  );
  assert.equal(f.state().hosted_restore.phase, "reserved");
  await f.transact((b) => cancelHostedRestore(b, f.storage, now + 999999));
  assert.equal(f.objects.size, 1);
  assert.equal(f.objects.get(job.files[1].name).job, "foreign");
  assert.equal(f.state().hosted_restore, undefined);
});
test("oversized archive, nonempty grants, pending media, stale or mismatched receipt fail closed", () => {
  const f = fixture();
  assert.throws(
    () =>
      hostedRestorePreview(
        f.b,
        {
          ...f.archive,
          summary: { ...f.archive.summary, bytes: hostedImportLimit + 1 },
        },
        now,
      ),
    /hosted_restore_size/,
  );
  assert.throws(
    () =>
      hostedRestorePreview(
        f.b,
        {
          ...f.archive,
          files: Array.from({ length: 65 }, () => f.archive.files[0]),
        },
        now,
      ),
    /hosted_restore_size/,
  );
  for (const name of [
    "tokens",
    "pairings",
    "media",
    "media_cleanup",
    "upload_reservations",
  ]) {
    const b = { ...f.b, [name]: [{}] };
    assert.throws(
      () => authorizeHostedRestore(b, f.credentials, now),
      /restore_not_empty/,
    );
  }
  authorizeHostedRestore(f.b, f.credentials, now);
  assert.throws(
    () =>
      reserveHostedRestore(
        f.b,
        { ...f.credentials, sha256: hash("different") },
        f.archive,
        now,
      ),
    /restore_ticket/,
  );
  assert.throws(
    () => reserveHostedRestore(f.b, f.credentials, f.archive, now + 999999),
    /restore_ticket/,
  );
});
