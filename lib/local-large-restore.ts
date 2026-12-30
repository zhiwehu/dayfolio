import { createHash, randomBytes, randomUUID } from "node:crypto";
import { constants, type Stats } from "node:fs";
import fs, { type FileHandle } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {
  largeZipLimit,
  validateStoredBackup,
  hashZipFile,
  readVerifiedZipEntry,
} from "./local-large-zip.mjs";
import { canRestore, restoreFingerprint } from "./backup-restore";
import { withLocalBookLock } from "./local-book.mjs";
import { type Book, local, max, fail, hash } from "./store";

const root = path.resolve(
  process.env.DAYFOLIO_HOME || path.join(os.homedir(), ".dayfolio"),
);
const readyLifetime = 5 * 60000;
const staleLifetime = 40 * 60000;
const chunkLimit = 256 * 1024;
const namePattern =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}(-thumb)?$/;
type Archive = Awaited<ReturnType<typeof validateStoredBackup>>;
type Reservation = {
  base: string;
  baseStat: Stats;
  directory: string;
  dirStat: Stats;
  filename: string;
  file: FileHandle;
  initialStat: Stats;
};
type Stage = Reservation & {
  stat: Stats;
  archive: Archive;
  size: number;
  sha256: string;
  session: string;
  destination: string;
  operation: string;
  expires: number;
  claimed: boolean;
  timer?: ReturnType<typeof setTimeout>;
  closing?: Promise<void>;
};
type Created = { name: string; stat: Stats; sha256: string };
const state = globalThis as typeof globalThis & {
  dayfolioLargeRestoreStage?: Stage;
};
const sameFile = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino;
const sameBytes = (a: Stats, b: Stats) =>
  sameFile(a, b) &&
  a.size === b.size &&
  a.mtimeMs === b.mtimeMs &&
  a.ctimeMs === b.ctimeMs;
const abort = (signal: AbortSignal) => {
  if (signal.aborted) throw Error("aborted");
};
export function canRestoreLargeFresh(b: Book) {
  return (
    canRestore(b) &&
    !b.upload_reservations?.length &&
    !b.pairing_budget &&
    !b.hosted_restore
  );
}
async function safeDirectory(directory: string, info: Stats) {
  const found = await fs.lstat(directory);
  return (
    found.isDirectory() &&
    !found.isSymbolicLink() &&
    sameFile(info, found) &&
    (await fs.realpath(directory)) === directory
  );
}
async function unlinkOwned(
  filename: string,
  info: Stats,
  directory: string,
  dir: Stats,
) {
  try {
    if (!(await safeDirectory(directory, dir))) return;
    const found = await fs.lstat(filename);
    if (found.isFile() && !found.isSymbolicLink() && sameFile(found, info))
      await fs.unlink(filename);
  } catch (e: any) {
    if (e.code !== "ENOENT") throw e;
  }
}
async function reserve(size: number): Promise<Reservation> {
  if (!local) fail(404, "route");
  if (!Number.isSafeInteger(size) || size <= 0 || size > largeZipLimit)
    fail(413, "restore_size");
  const base = await fs.realpath(root),
    baseStat = await fs.lstat(base);
  const relative = path.relative(await fs.realpath(process.cwd()), base);
  if (
    !baseStat.isDirectory() ||
    baseStat.isSymbolicLink() ||
    relative === "" ||
    (!path.isAbsolute(relative) &&
      relative !== ".." &&
      !relative.startsWith(".." + path.sep))
  )
    fail(503, "restore_unavailable");
  const directory = path.join(base, ".large-restore-stage");
  try {
    await fs.mkdir(directory, { mode: 0o700 });
  } catch (e: any) {
    if (e.code !== "EEXIST") throw e;
  }
  const dirStat = await fs.lstat(directory);
  if (!(await safeDirectory(directory, dirStat)))
    fail(503, "restore_unavailable");
  if (process.platform !== "win32") {
    const handle = await fs.open(
      directory,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_DIRECTORY,
    );
    try {
      if (!sameFile(await handle.stat(), dirStat))
        fail(503, "restore_unavailable");
      await handle.chmod(0o700);
    } finally {
      await handle.close();
    }
  }
  // A separate OS-backed lock serializes stage reservation/cleanup across local
  // processes without holding the journal lock during an upload or preview.
  return withLocalBookLock(directory, async () => {
    if (
      !(await safeDirectory(directory, dirStat)) ||
      !(await safeDirectory(base, baseStat))
    )
      fail(503, "restore_unavailable");
    const filename = path.join(directory, "archive.zip");
    const old = await fs.lstat(filename).catch((e) => {
      if (e.code === "ENOENT") return undefined;
      throw e;
    });
    if (old) {
      if (!old.isFile() || old.isSymbolicLink())
        fail(503, "restore_unavailable");
      if (Date.now() - old.mtimeMs < staleLifetime) fail(409, "restore_busy");
      await unlinkOwned(filename, old, directory, dirStat);
    }
    const space = await fs.statfs(directory, { bigint: true });
    if (BigInt(size) > space.bavail * space.bsize) fail(409, "restore_space");
    const file = await fs.open(filename, "wx+", 0o600);
    const initialStat = await file.stat();
    try {
      if (
        !initialStat.isFile() ||
        !(await safeDirectory(directory, dirStat)) ||
        (await fs.realpath(filename)) !== filename ||
        !sameFile(initialStat, await fs.lstat(filename))
      )
        throw Error("stage path");
      return {
        base,
        baseStat,
        directory,
        dirStat,
        filename,
        file,
        initialStat,
      };
    } catch (error) {
      await file.close();
      await unlinkOwned(filename, initialStat, directory, dirStat).catch(
        () => {},
      );
      throw error;
    }
  });
}
async function removeReservation(r: Reservation) {
  try {
    await r.file.close();
  } finally {
    // Never follow or remove a substituted staging directory.
    if (await safeDirectory(r.directory, r.dirStat).catch(() => false))
      await withLocalBookLock(r.directory, async () =>
        unlinkOwned(r.filename, r.initialStat, r.directory, r.dirStat),
      );
  }
}
export async function releaseLargeRestore(stage: Stage) {
  return (stage.closing ??= (async () => {
    clearTimeout(stage.timer);
    try {
      await removeReservation(stage);
    } finally {
      if (state.dayfolioLargeRestoreStage === stage)
        state.dayfolioLargeRestoreStage = undefined;
    }
  })());
}
export async function stageLargeRestore(
  source: AsyncIterable<Buffer>,
  size: number,
  session: string,
  destination: string,
  signal: AbortSignal,
) {
  if (!local) fail(404, "route");
  const previous = state.dayfolioLargeRestoreStage;
  if (previous) {
    if (previous.claimed || previous.session !== session)
      fail(409, "restore_busy");
    await releaseLargeRestore(previous);
  }
  const r = await reserve(size);
  let keep = false;
  try {
    const digest = createHash("sha256");
    let offset = 0;
    for await (const chunk of source) {
      abort(signal);
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (offset + bytes.length > size) fail(413, "restore_size");
      for (let n = 0; n < bytes.length;) {
        abort(signal);
        const { bytesWritten } = await r.file.write(
          bytes,
          n,
          Math.min(chunkLimit, bytes.length - n),
          offset + n,
        );
        if (!bytesWritten) throw Error("stage write");
        n += bytesWritten;
      }
      digest.update(bytes);
      offset += bytes.length;
    }
    abort(signal);
    if (offset !== size) throw Error("short archive");
    await r.file.sync();
    const written = await r.file.stat(),
      sha256 = digest.digest("hex");
    if (
      !sameFile(r.initialStat, written) ||
      written.size !== size ||
      (await hashZipFile(r.file, size, signal)) !== sha256 ||
      !sameBytes(written, await r.file.stat())
    )
      throw Error("stage changed");
    const archive = await validateStoredBackup(
      r.file,
      size,
      max,
      signal,
      sha256,
    );
    if (!sameBytes(written, await r.file.stat())) throw Error("stage changed");
    abort(signal);
    await r.file.utimes(new Date(), new Date());
    const info = await r.file.stat();
    if (!sameFile(written, info) || info.size !== size)
      throw Error("stage changed");
    const stage: Stage = {
      ...r,
      stat: info,
      archive,
      size,
      sha256,
      session,
      destination,
      operation: randomBytes(32).toString("hex"),
      expires: Date.now() + readyLifetime,
      claimed: false,
    };
    state.dayfolioLargeRestoreStage = stage;
    stage.timer = setTimeout(() => {
      void releaseLargeRestore(stage).catch(() => {});
    }, readyLifetime);
    stage.timer.unref();
    keep = true;
    return stage;
  } catch (e: any) {
    if (e.safe) throw e;
    if (e.code === "ENOSPC" || e.code === "EDQUOT")
      return fail(409, "restore_space");
    return fail(422, "restore_integrity");
  } finally {
    if (!keep) await removeReservation(r);
  }
}
export async function cancelLargeRestore(operation: string, session: string) {
  const stage = state.dayfolioLargeRestoreStage;
  if (
    stage &&
    !stage.claimed &&
    stage.operation === operation &&
    stage.session === session
  )
    await releaseLargeRestore(stage);
}
export function claimLargeRestore(
  operation: string,
  session: string,
  sha256: string,
  destination: string,
  b: Book,
) {
  const stage = state.dayfolioLargeRestoreStage;
  if (!canRestoreLargeFresh(b)) fail(409, "restore_not_empty");
  if (restoreFingerprint(b) !== destination) fail(409, "restore_stale");
  if (
    !stage ||
    stage.claimed ||
    stage.closing ||
    stage.expires <= Date.now() ||
    stage.operation !== operation ||
    stage.session !== session ||
    stage.sha256 !== sha256 ||
    stage.destination !== destination
  )
    return fail(409, "restore_ticket");
  stage.claimed = true;
  clearTimeout(stage.timer);
  return stage;
}
async function verifyStage(stage: Stage, signal: AbortSignal) {
  if (
    !(await safeDirectory(stage.directory, stage.dirStat)) ||
    !(await safeDirectory(stage.base, stage.baseStat)) ||
    !sameBytes(stage.stat, await fs.lstat(stage.filename)) ||
    !sameBytes(stage.stat, await stage.file.stat()) ||
    (await hashZipFile(stage.file, stage.size, signal)) !== stage.sha256 ||
    !sameBytes(stage.stat, await stage.file.stat())
  )
    fail(422, "restore_integrity");
  abort(signal);
  await stage.file.utimes(new Date(), new Date());
  const info = await stage.file.stat();
  if (!sameFile(stage.stat, info) || info.size !== stage.size)
    fail(422, "restore_integrity");
  stage.stat = info;
}
async function existing(
  stage: Stage,
  name: string,
  size: number,
  sha256: string,
  signal: AbortSignal,
) {
  if (
    !namePattern.test(name) ||
    !(await safeDirectory(stage.base, stage.baseStat))
  )
    fail(409, "restore_media_conflict");
  const filename = path.join(stage.base, name);
  const before = await fs.lstat(filename).catch((e) => {
    if (e.code === "ENOENT") return undefined;
    throw e;
  });
  if (!before) return undefined;
  if (
    !before.isFile() ||
    before.isSymbolicLink() ||
    before.size !== size ||
    (await fs.realpath(filename)) !== filename
  )
    fail(409, "restore_media_conflict");
  const file = await fs.open(
    filename,
    constants.O_RDONLY | constants.O_NOFOLLOW,
  );
  try {
    if (
      !sameBytes(before, await file.stat()) ||
      (await hashZipFile(file, size, signal)) !== sha256 ||
      !sameBytes(before, await file.stat())
    )
      fail(409, "restore_media_conflict");
    return before;
  } finally {
    await file.close();
  }
}
async function publishMedia(
  stage: Stage,
  f: Archive["files"][number],
  created: Created[],
  signal: AbortSignal,
) {
  if (await existing(stage, f.name, f.bytes, f.sha256, signal)) return;
  const data = await readVerifiedZipEntry(
    stage.file,
    stage.size,
    f,
    signal,
    f.sha256,
  );
  const destination = path.join(stage.base, f.name),
    temp = path.join(stage.base, ".large-restore-" + randomUUID());
  const file = await fs.open(temp, "wx+", 0o600);
  const info = await file.stat();
  try {
    if (
      !(await safeDirectory(stage.base, stage.baseStat)) ||
      (await fs.realpath(temp)) !== temp ||
      !sameFile(info, await fs.lstat(temp))
    )
      fail(503, "restore_unavailable");
    await file.writeFile(data);
    await file.sync();
    const written = await file.stat();
    if (
      !sameFile(info, written) ||
      written.size !== data.length ||
      (await hashZipFile(file, data.length, signal)) !== f.sha256 ||
      !sameBytes(written, await file.stat())
    )
      throw Error("media write");
    abort(signal);
    try {
      await fs.link(temp, destination);
      // Track the owned inode before any subsequent sync may fail.
      created.push({ name: f.name, stat: written, sha256: f.sha256 });
    } catch (e: any) {
      if (
        e.code !== "EEXIST" ||
        !(await existing(stage, f.name, f.bytes, f.sha256, signal))
      )
        throw e;
    }
    if (process.platform !== "win32") {
      const directory = await fs.open(
        stage.base,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_DIRECTORY,
      );
      try {
        if (!sameFile(stage.baseStat, await directory.stat()))
          throw Error("media root");
        await directory.sync();
      } finally {
        await directory.close();
      }
    }
  } finally {
    try {
      await file.close();
    } finally {
      await unlinkOwned(temp, info, stage.base, stage.baseStat);
    }
  }
}
export async function cleanupLargeRestore(stage: Stage, created: Created[]) {
  // Caller holds the journal lock and has checked the destination is still
  // empty. Never delete a conflicting/replaced/unverifiable object.
  for (const item of created) {
    try {
      const found = await existing(
        stage,
        item.name,
        item.stat.size,
        item.sha256,
        new AbortController().signal,
      );
      if (found && sameFile(item.stat, found))
        await unlinkOwned(
          path.join(stage.base, item.name),
          item.stat,
          stage.base,
          stage.baseStat,
        );
    } catch {
      /* Fail closed: leave an unreferenced orphan rather than delete uncertain bytes. */
    }
  }
}
export async function applyLargeFreshRestore(
  stage: Stage,
  b: Book,
  created: Created[],
  signal: AbortSignal,
) {
  try {
    await verifyStage(stage, signal);
  } catch (e: any) {
    if (e.safe) throw e;
    fail(422, "restore_integrity");
  }
  let additional = 0;
  for (const f of stage.archive.files) {
    abort(signal);
    if (!(await existing(stage, f.name, f.bytes, f.sha256, signal)))
      additional += f.bytes;
  }
  const space = await fs.statfs(stage.base, { bigint: true });
  const required =
    additional +
    Buffer.byteLength(JSON.stringify(stage.archive.book)) +
    Buffer.byteLength(JSON.stringify(b)) +
    1024 * 1024;
  if (BigInt(required) > space.bavail * space.bsize) fail(409, "restore_space");
  try {
    for (const f of stage.archive.files) {
      abort(signal);
      await publishMedia(stage, f, created, signal);
    }
    // Verify the immutable published bytes again before committing any ledger
    // references (includes safe reuse of an identical existing orphan).
    for (const f of stage.archive.files) {
      abort(signal);
      if (!(await existing(stage, f.name, f.bytes, f.sha256, signal)))
        fail(422, "restore_integrity");
    }
    // A changed staged archive or interrupted client cannot reach ledger commit.
    if (!sameBytes(stage.stat, await stage.file.stat()))
      fail(422, "restore_integrity");
    abort(signal);
    const { tokens, pairings, sessions, ...content } = stage.archive.book;
    Object.assign(b, content);
  } catch (e: any) {
    await cleanupLargeRestore(stage, created);
    if (e.safe) throw e;
    if (e.code === "ENOSPC" || e.code === "EDQUOT") fail(409, "restore_space");
    fail(422, "restore_integrity");
  }
  return stage.archive.summary;
}
