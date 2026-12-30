import { createHash, randomUUID, randomBytes } from "node:crypto";
import { constants, writeSync, type Stats } from "node:fs";
import fs, { type FileHandle } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { Zip, ZipPassThrough } from "fflate";
import sharp from "sharp";
import { validateBackupBook } from "./backup-ledger.mjs";
import { fullBackupManifest } from "./full-backup";
import { type Book, fail, hash, local, max, origin } from "./store";

// Stored ZIP32, compatible with existing directory snapshots and ZIP imports.
// A bounded on-disk staging slot, not an in-memory archive or persistent grant.
const zipLimit = 2 * 1024 ** 3 - 1;
const ledgerLimit = 25 * 1024 ** 2;
const sumsLimit = 3 * 1024 ** 2;
const entryLimit = 10000;
const readyLifetime = 2 * 60000;
export const downloadCookieName = local
  ? "df_backup_" + new URL(origin).port
  : "df_backup";
export const downloadCookiePath = "/api/local-backup-download";
export const downloadCookieMaxAge = readyLifetime / 1000;
const transferLifetime = 30 * 60000;
const staleLifetime = readyLifetime + transferLifetime;
const blockSize = 256 * 1024;
const root = path.resolve(
  process.env.DAYFOLIO_HOME || path.join(os.homedir(), ".dayfolio"),
);
const safeName =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}(-thumb)?$/;
const stageName =
  /^stage-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.zip$/;
type Stage = {
  file: FileHandle;
  filename: string;
  directory: string;
  directoryStat: Stats;
  stat: Stats;
  size: number;
  digest: string;
  operation: string;
  session: string;
  exportedAt: string;
  pendingMedia: number;
  expires: number;
  timer?: ReturnType<typeof setTimeout>;
  claimed: boolean;
  closing?: Promise<void>;
};
// The App Router preparation and native Pages API download share one process.
const state = globalThis as typeof globalThis & {
  dayfolioBackupDownloadSlot?: Stage;
};
const sameFile = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino;
const sameBytes = (a: Stats, b: Stats) =>
  sameFile(a, b) &&
  a.size === b.size &&
  a.mtimeMs === b.mtimeMs &&
  a.ctimeMs === b.ctimeMs;
const checkAbort = (signal: AbortSignal) => {
  if (signal.aborted) throw Error("aborted");
};
async function directoryMatches(directory: string, expected: Stats) {
  const info = await fs.lstat(directory);
  return (
    info.isDirectory() &&
    !info.isSymbolicLink() &&
    sameFile(info, expected) &&
    (await fs.realpath(directory)) === directory
  );
}
async function removeOwned(
  filename: string,
  directory: string,
  dir: Stats,
  file: Stats,
) {
  // Never recursively delete or follow a substituted staging directory/file.
  try {
    if (!(await directoryMatches(directory, dir))) return;
    const actual = await fs.lstat(filename);
    if (actual.isFile() && !actual.isSymbolicLink() && sameFile(file, actual))
      await fs.unlink(filename);
  } catch (e: any) {
    if (e.code !== "ENOENT") throw e;
  }
}
async function release(stage: Stage) {
  return (stage.closing ??= (async () => {
    clearTimeout(stage.timer);
    try {
      await stage.file.close();
    } finally {
      try {
        await removeOwned(
          stage.filename,
          stage.directory,
          stage.directoryStat,
          stage.stat,
        );
      } finally {
        if (state.dayfolioBackupDownloadSlot === stage)
          state.dayfolioBackupDownloadSlot = undefined;
      }
    }
  })());
}
async function stageDirectory() {
  const base = await fs.realpath(root);
  // A symlinked DAYFOLIO_HOME must not place a private backup in a source
  // checkout. Symlinks to ordinary external data directories still work.
  const relative = path.relative(await fs.realpath(process.cwd()), base);
  if (
    relative === "" ||
    (!path.isAbsolute(relative) &&
      relative !== ".." &&
      !relative.startsWith(".." + path.sep))
  )
    fail(503, "backup_unavailable");
  const directory = path.join(base, ".backup-download");
  try {
    await fs.mkdir(directory, { mode: 0o700 });
  } catch (e: any) {
    if (e.code !== "EEXIST") throw e;
  }
  const dir = await fs.lstat(directory);
  if (
    !dir.isDirectory() ||
    dir.isSymbolicLink() ||
    (await fs.realpath(directory)) !== directory
  )
    fail(503, "backup_unavailable");
  if (process.platform !== "win32") {
    const handle = await fs.open(
      directory,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_DIRECTORY,
    );
    try {
      if (!sameFile(dir, await handle.stat())) fail(503, "backup_unavailable");
      await handle.chmod(0o700);
    } finally {
      await handle.close();
    }
  }
  // A single staging slot across local workers. A process crash leaves no
  // valid download ticket; remove only expired, regular app-created names.
  // The ledger lock serializes preparations; active downloads are time-bounded.
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    if (!stageName.test(entry.name) || !entry.isFile())
      fail(503, "backup_unavailable");
    const name = path.join(directory, entry.name);
    const stat = await fs.lstat(name);
    if (!stat.isFile() || stat.isSymbolicLink())
      fail(503, "backup_unavailable");
    if (Date.now() - stat.mtimeMs <= staleLifetime) fail(409, "backup_busy");
    await removeOwned(name, directory, dir, stat);
  }
  return { base, directory, dir };
}
async function readMedia(base: string, name: string, signal: AbortSignal) {
  if (!safeName.test(name)) throw Error("media name");
  checkAbort(signal);
  const filename = path.join(base, name);
  const prior = await fs.lstat(filename);
  if (
    !prior.isFile() ||
    prior.isSymbolicLink() ||
    prior.size <= 0 ||
    prior.size > max ||
    (await fs.realpath(filename)) !== filename
  )
    throw Error("media path");
  const handle = await fs.open(
    filename,
    constants.O_RDONLY | constants.O_NOFOLLOW,
  );
  try {
    const start = await handle.stat();
    if (!start.isFile() || !sameBytes(prior, start))
      throw Error("media changed");
    const data = Buffer.alloc(start.size);
    for (let offset = 0; offset < data.length;) {
      checkAbort(signal);
      const { bytesRead } = await handle.read(
        data,
        offset,
        Math.min(blockSize, data.length - offset),
        offset,
      );
      if (!bytesRead) throw Error("media truncated");
      offset += bytesRead;
    }
    if (!sameBytes(start, await handle.stat())) throw Error("media changed");
    return data;
  } finally {
    await handle.close();
  }
}
async function digestFile(file: FileHandle, size: number, signal: AbortSignal) {
  const h = createHash("sha256");
  const buffer = Buffer.alloc(blockSize);
  for (let offset = 0; offset < size;) {
    checkAbort(signal);
    const { bytesRead } = await file.read(
      buffer,
      0,
      Math.min(buffer.length, size - offset),
      offset,
    );
    if (!bytesRead) throw Error("backup truncated");
    h.update(buffer.subarray(0, bytesRead));
    offset += bytesRead;
  }
  return h.digest("hex");
}
export async function prepareLocalBackup(
  source: Book,
  session: string,
  signal: AbortSignal,
) {
  if (!local || !session) fail(404, "route");
  if (state.dayfolioBackupDownloadSlot) fail(409, "backup_busy");
  const { base, directory, dir } = await stageDirectory();
  let filename: string | undefined,
    file: FileHandle | undefined,
    stat: Stats | undefined;
  let keep = false;
  try {
    checkAbort(signal);
    const snapshot = fullBackupManifest(source);
    const ledger = Buffer.from(JSON.stringify(snapshot.book));
    if (ledger.length > ledgerLimit || snapshot.files.length + 2 > entryLimit)
      fail(413, "backup_size");
    // Check against exactly the same portable ledger and linkage rules as restore.
    const validated = validateBackupBook(
      JSON.parse(ledger.toString("utf8")),
      max,
    );
    const minimum =
      ledger.length + snapshot.files.reduce((n, f) => n + (f.size ?? 0), 0);
    if (minimum > zipLimit) fail(413, "backup_size");
    const free = await fs.statfs(directory, { bigint: true });
    if (BigInt(minimum) > free.bavail * free.bsize) fail(409, "backup_space");
    if (!(await directoryMatches(directory, dir)))
      fail(503, "backup_unavailable");
    filename = path.join(directory, "stage-" + randomUUID() + ".zip");
    file = await fs.open(filename, "wx+", 0o600);
    stat = await file.stat();
    if (
      !stat.isFile() ||
      !(await directoryMatches(directory, dir)) ||
      (await fs.realpath(filename)) !== filename ||
      !sameFile(stat, await fs.lstat(filename))
    )
      throw Error("backup path");
    let size = 0,
      closed = false;
    const archiveDigest = createHash("sha256");
    const sums: Record<string, string> = {};
    const fd = file.fd;
    const zip = new Zip((error, bytes, final) => {
      if (error) throw error;
      checkAbort(signal);
      if (size + bytes.length > zipLimit) fail(413, "backup_size");
      for (let offset = 0; offset < bytes.length;) {
        const count = writeSync(fd, bytes, offset, bytes.length - offset);
        if (!count) throw Error("backup write");
        offset += count;
      }
      archiveDigest.update(bytes);
      size += bytes.length;
      closed = final;
    });
    const entry = (name: string, bytes: Uint8Array) => {
      const item = new ZipPassThrough(name);
      zip.add(item);
      item.push(bytes, true);
    };
    try {
      sums["book.json"] = hash(ledger);
      entry("book.json", ledger);
      for (const f of validated.manifest.files) {
        checkAbort(signal);
        const data = await readMedia(base, f.name, signal);
        const digest = hash(data);
        if (
          (f.sha256 !== null && f.sha256 !== digest) ||
          (f.size !== null && f.size !== data.length)
        )
          throw Error("media integrity");
        const image = sharp(data, { limitInputPixels: 50000000 });
        const meta = await image.metadata();
        const mime =
          "image/" +
          (meta.format === "heif" && meta.compression === "hevc"
            ? "heic"
            : meta.format);
        if (
          mime !==
          (f.thumb ? "image/webp" : validated.allMedia.get(f.id)?.mime_type)
        )
          throw Error("media mime");
        await image.resize(16, 16, { fit: "inside" }).toBuffer();
        sums[f.name] = digest;
        entry(f.name, data);
      }
      const checksums = Buffer.from(JSON.stringify(sums));
      if (checksums.length > sumsLimit) fail(413, "backup_size");
      entry("checksums.json", checksums);
      zip.end();
      if (!closed) throw Error("backup incomplete");
    } catch (error) {
      zip.terminate();
      throw error;
    }
    await file.sync();
    const written = await file.stat();
    if (!sameFile(stat, written) || written.size !== size)
      throw Error("backup size");
    const digest = archiveDigest.digest("hex");
    if (
      (await digestFile(file, size, signal)) !== digest ||
      !sameBytes(written, await file.stat())
    )
      throw Error("backup integrity");
    checkAbort(signal);
    await file.utimes(new Date(), new Date());
    const readyStat = await file.stat();
    if (!sameFile(written, readyStat) || readyStat.size !== size)
      throw Error("backup changed");
    const stage: Stage = {
      file,
      filename,
      directory,
      directoryStat: dir,
      stat: readyStat,
      size,
      digest,
      operation: randomBytes(32).toString("hex"),
      session,
      exportedAt: snapshot.exported_at,
      pendingMedia: snapshot.pending_media,
      expires: Date.now() + readyLifetime,
      claimed: false,
    };
    state.dayfolioBackupDownloadSlot = stage;
    stage.timer = setTimeout(() => {
      void release(stage).catch(() => {});
    }, readyLifetime);
    stage.timer.unref();
    keep = true;
    return {
      operation: stage.operation,
      bytes: stage.size,
      pending_media: stage.pendingMedia,
    };
  } catch (error: any) {
    if (error.safe) throw error;
    if (error.code === "ENOSPC" || error.code === "EDQUOT")
      fail(409, "backup_space");
    return fail(422, "backup_integrity");
  } finally {
    if (!keep && file) {
      try {
        await file.close();
      } finally {
        if (filename && stat) await removeOwned(filename, directory, dir, stat);
      }
    }
  }
}
export async function downloadLocalBackup(
  operation: string,
  session: string,
  signal: AbortSignal,
) {
  if (!local) fail(404, "route");
  const stage = state.dayfolioBackupDownloadSlot;
  if (
    !stage ||
    stage.claimed ||
    stage.operation !== operation ||
    stage.session !== session ||
    stage.expires <= Date.now()
  )
    return fail(410, "backup_expired");
  stage.claimed = true;
  clearTimeout(stage.timer);
  try {
    // Verify the completed bytes before handing any to the browser.
    if (
      !(await directoryMatches(stage.directory, stage.directoryStat)) ||
      !sameBytes(stage.stat, await fs.lstat(stage.filename)) ||
      !sameBytes(stage.stat, await stage.file.stat()) ||
      (await digestFile(stage.file, stage.size, signal)) !== stage.digest ||
      !sameBytes(stage.stat, await stage.file.stat())
    )
      throw Error("backup changed");
    checkAbort(signal);
    await stage.file.utimes(new Date(), new Date());
    const activeStat = await stage.file.stat();
    if (!sameFile(stage.stat, activeStat) || activeStat.size !== stage.size)
      throw Error("backup changed");
    stage.stat = activeStat;
  } catch {
    await release(stage);
    return fail(422, "backup_integrity");
  }
  let offset = 0,
    ended = false;
  const digest = createHash("sha256");
  let controller: ReadableStreamDefaultController<Uint8Array>;
  const finish = async () => {
    signal.removeEventListener("abort", abort);
    await release(stage);
  };
  const abort = () => {
    if (ended) return;
    ended = true;
    controller.error(Error("backup interrupted"));
    void finish().catch(() => {});
  };
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
      signal.addEventListener("abort", abort, { once: true });
      stage.timer = setTimeout(abort, transferLifetime);
      stage.timer.unref();
      if (signal.aborted) abort();
    },
    async pull(c) {
      if (ended) return;
      try {
        const bytes = new Uint8Array(Math.min(blockSize, stage.size - offset));
        const { bytesRead } = await stage.file.read(
          bytes,
          0,
          bytes.length,
          offset,
        );
        if (ended) return;
        if (!bytesRead) throw Error("backup truncated");
        offset += bytesRead;
        const part = bytes.subarray(0, bytesRead);
        digest.update(part);
        if (offset === stage.size) {
          // Never emit the final bytes if content changed after preflight.
          if (
            digest.digest("hex") !== stage.digest ||
            !sameBytes(stage.stat, await stage.file.stat())
          )
            throw Error("backup changed");
          if (ended) return;
          c.enqueue(part);
          ended = true;
          c.close();
          await finish();
        } else c.enqueue(part);
      } catch {
        abort();
      }
    },
    async cancel() {
      ended = true;
      await finish();
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition":
        'attachment; filename="dayfolio-full-' +
        stage.exportedAt.replace(/[:.]/g, "-") +
        '.zip"',
      "Content-Length": String(stage.size),
      "Cache-Control": "private, no-store, no-transform",
      "Accept-Ranges": "none",
    },
  });
}
