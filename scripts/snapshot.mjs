import { createHash, randomUUID } from "node:crypto";
import { join, resolve, dirname, basename, sep } from "node:path";
import { homedir } from "node:os";
import fs from "node:fs/promises";
import { constants } from "node:fs";
import { pathToFileURL } from "node:url";
import { getHeapStatistics } from "node:v8";
import sharp from "sharp";
import { fullBackupManifest } from "../lib/full-backup.ts";
import { validateBackupBook } from "../lib/backup-ledger.mjs";

const hash = (b) => createHash("sha256").update(b).digest("hex");
const mediaMax = 20 * 1024 * 1024;
const digest = /^[a-f0-9]{64}$/;

// Metadata must be parsed as JSON and cloned by the validator. Reserve ample
// heap for that working set, rather than reading an arbitrarily large malformed
// file. This is a runtime memory budget, not a cap on total media or snapshot
// size; machines with more available Node heap can verify larger ledgers.
export const metadataBudget = () =>
  Math.max(
    0,
    Math.floor(
      (getHeapStatistics().heap_size_limit - process.memoryUsage().heapUsed) /
        16,
    ),
  );
const inside = (path, root) => path === root || path.startsWith(root + sep);

async function canonicalPath(path) {
  try {
    return await fs.realpath(path);
  } catch (error) {
    if (error.code !== "ENOENT" || dirname(path) === path) throw error;
    return join(await canonicalPath(dirname(path)), basename(path));
  }
}

// The user controls the output folder. Resolve existing ancestors before
// creating it so an outside-project symlink cannot publish private data in
// the code checkout.
export async function privateBackupPath(folder) {
  const target = await canonicalPath(resolve(folder));
  if (inside(target, await fs.realpath(process.cwd())))
    throw Error("backup destination must be outside the project");
  return target;
}

// Refuse symlinks and read the same file handle we inspected. Individual media
// are bounded, but the complete directory is not capped at the ZIP limit.
async function regularFile(root, name, max = Infinity) {
  const p = join(root, name);
  const before = await fs.lstat(p);
  if (!before.isFile() || before.size <= 0 || before.size > max)
    throw Error("snapshot file type or size");
  const handle = await fs.open(
    p,
    constants.O_RDONLY | (constants.O_NOFOLLOW || 0),
  );
  try {
    const actual = await handle.stat();
    if (
      !actual.isFile() ||
      actual.dev !== before.dev ||
      actual.ino !== before.ino ||
      actual.size !== before.size
    )
      throw Error("snapshot file changed");
    // Bound memory to the verified size even if a file grows during the read.
    const data = Buffer.alloc(actual.size);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await handle.read(
        data,
        offset,
        data.length - offset,
        offset,
      );
      if (!bytesRead) throw Error("snapshot file changed");
      offset += bytesRead;
    }
    const { bytesRead: extra } = await handle.read(
      Buffer.alloc(1),
      0,
      1,
      offset,
    );
    const final = await handle.stat();
    if (extra || final.size !== actual.size || final.mtimeMs !== actual.mtimeMs)
      throw Error("snapshot file changed");
    return data;
  } finally {
    await handle.close();
  }
}

async function verifyMedia(root, f, sums, media) {
  const bytes = await regularFile(root, f.name, mediaMax);
  if (
    hash(bytes) !== sums[f.name] ||
    (f.sha256 !== null && hash(bytes) !== f.sha256) ||
    (f.size !== null && bytes.length !== f.size)
  )
    throw Error("media integrity");
  const image = sharp(bytes, { limitInputPixels: 50000000 });
  const meta = await image.metadata();
  const mime =
    "image/" +
    (meta.format === "heif" && meta.compression === "hevc"
      ? "heic"
      : meta.format);
  if (mime !== (f.thumb ? "image/webp" : media.get(f.id).mime_type))
    throw Error("media type");
  // Metadata alone cannot prove a truncated image is decodable.
  await image.resize(16, 16, { fit: "inside" }).toBuffer();
  return bytes;
}

async function verifiedSnapshot(root, verifyFiles = true) {
  if (!(await fs.lstat(root)).isDirectory()) throw Error("snapshot folder");
  const budget = metadataBudget();
  const checksumBytes = await regularFile(root, "checksums.json", budget),
    sums = JSON.parse(checksumBytes),
    bookBytes = await regularFile(
      root,
      "book.json",
      Math.min(metadataBudget(), budget - checksumBytes.length),
    );
  if (
    !sums ||
    typeof sums !== "object" ||
    Array.isArray(sums) ||
    sums["book.json"] !== hash(bookBytes)
  )
    throw Error("book integrity");
  const book = JSON.parse(bookBytes),
    validated = validateBackupBook(book),
    names = ["book.json", ...validated.manifest.files.map((f) => f.name)];
  const keys = Object.keys(sums);
  if (
    keys.length !== names.length ||
    names.some(
      (name) =>
        !Object.hasOwn(sums, name) ||
        typeof sums[name] !== "string" ||
        !digest.test(sums[name]),
    )
  )
    throw Error("checksum manifest");
  const entries = await fs.readdir(root);
  const expected = new Set([...names, "checksums.json"]);
  if (entries.length !== expected.size || entries.some((n) => !expected.has(n)))
    throw Error("snapshot files");
  if (verifyFiles) {
    for (const f of validated.manifest.files)
      await verifyMedia(root, f, sums, validated.allMedia);
  }
  return { ...validated, bookBytes, checksumBytes, sums };
}

export async function verify(root) {
  const validated = await verifiedSnapshot(root);
  // Preserve exact raw ledger bytes on disk; schema defaults only validate
  // compatibility with older formats. Do not normalize away history.
  return JSON.parse(validated.bookBytes);
}

function sameInode(a, b) {
  return a.dev === b.dev && a.ino === b.ino;
}

async function writePrivate(path, data, created) {
  const handle = await fs.open(path, "wx", 0o600);
  let receipt;
  try {
    if (created) {
      receipt = { path, stat: await handle.stat() };
      created.push(receipt);
    }
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    if (receipt) receipt.stat = await handle.stat().catch(() => receipt.stat);
    await handle.close();
  }
}

// Clean up only files exclusively created by this operation, and only while
// their original private directory and identities remain intact.
async function cleanOwned(root, owned, created) {
  async function ownsDirectory() {
    const current = await fs.lstat(root).catch(() => null);
    return current?.isDirectory() && sameInode(current, owned);
  }
  for (const { path, stat } of created.reverse()) {
    if (!(await ownsDirectory())) break;
    const current = await fs.lstat(path).catch(() => null);
    if (
      current?.isFile() &&
      sameInode(current, stat) &&
      current.size === stat.size &&
      current.mtimeMs === stat.mtimeMs
    )
      await fs.unlink(path).catch(() => {});
  }
  if (await ownsDirectory()) await fs.rmdir(root).catch(() => {});
}

async function syncDirectory(root) {
  if (process.platform === "win32") return;
  const handle = await fs.open(root, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

// Restore only verified application data, never credentials, into a fresh
// private directory. Pin the manifest from preflight; do not re-read a mutable
// checksums file as authority for a changed ledger or attachment.
export async function restore(root, destination) {
  const verified = await verifiedSnapshot(root);
  const source = await fs.realpath(root),
    dest = join(
      await fs.realpath(dirname(resolve(destination))),
      basename(resolve(destination)),
    ),
    cwd = await fs.realpath(process.cwd());
  if (inside(dest, cwd) || inside(dest, source))
    throw Error("restore destination must be outside the project and snapshot");
  // Exclusive directory reservation prevents replacing an existing journal.
  await fs.mkdir(dest, { mode: 0o700 });
  const created = [];
  const owned = await fs.lstat(dest);
  async function ownsDestination() {
    const current = await fs.lstat(dest).catch(() => null);
    return current?.isDirectory() && sameInode(current, owned);
  }
  async function requireDestination() {
    if (!(await ownsDestination())) throw Error("restore destination changed");
  }
  try {
    await requireDestination();
    if ((await fs.readdir(dest)).length)
      throw Error("restore destination not empty");
    for (const f of verified.manifest.files) {
      await requireDestination();
      const bytes = await verifyMedia(
          root,
          f,
          verified.sums,
          verified.allMedia,
        ),
        target = join(dest, f.name);
      await requireDestination();
      await writePrivate(target, bytes, created);
      await requireDestination();
      if (
        hash(await regularFile(dest, f.name, mediaMax)) !==
        verified.sums[f.name]
      )
        throw Error("restored file integrity");
    }
    if (
      hash(await regularFile(root, "book.json", verified.bookBytes.length)) !==
        verified.sums["book.json"] ||
      hash(
        await regularFile(
          root,
          "checksums.json",
          verified.checksumBytes.length,
        ),
      ) !== hash(verified.checksumBytes)
    )
      throw Error("snapshot changed after verification");
    // Recheck all files before committing the ledger, including a previously
    // copied attachment that a concurrent local writer may have changed.
    const sourceEntries = new Set([
      "book.json",
      "checksums.json",
      ...verified.manifest.files.map((f) => f.name),
    ]);
    const currentSource = await fs.readdir(root);
    if (
      currentSource.length !== sourceEntries.size ||
      currentSource.some((n) => !sourceEntries.has(n))
    )
      throw Error("snapshot files changed");
    const destEntries = new Set(verified.manifest.files.map((f) => f.name));
    const currentDest = await fs.readdir(dest);
    if (
      currentDest.length !== destEntries.size ||
      currentDest.some((n) => !destEntries.has(n))
    )
      throw Error("restore destination changed");
    for (const f of verified.manifest.files) {
      await requireDestination();
      if (
        hash(await regularFile(dest, f.name, mediaMax)) !==
        verified.sums[f.name]
      )
        throw Error("restored file changed");
    }
    // Commit ledger last. A failed media copy cannot expose a ledger pointing at
    // incomplete attachments. Never copy passwords, grants, or checksums into
    // the destination application directory.
    await requireDestination();
    const staged = join(dest, ".book-" + randomUUID() + ".tmp"),
      ledger = join(dest, "book.json");
    await writePrivate(staged, verified.bookBytes, created);
    await requireDestination();
    // Exclusive link publishes the fully written ledger atomically, even on
    // Windows. It cannot replace a concurrently created target ledger.
    const stagedStat = await fs.lstat(staged);
    if (!sameInode(stagedStat, created.at(-1).stat))
      throw Error("staged ledger changed");
    await fs.link(staged, ledger);
    created.push({ path: ledger, stat: stagedStat });
    await fs.unlink(staged);
    await requireDestination();
    if (
      hash(await regularFile(dest, "book.json", verified.bookBytes.length)) !==
      verified.sums["book.json"]
    )
      throw Error("restored ledger integrity");
    await syncDirectory(dest);
    await syncDirectory(dirname(dest));
  } catch (error) {
    await cleanOwned(dest, owned, created);
    throw error;
  }
  return dest;
}

const stamp = () => new Date().toISOString().replace(/:/g, "-");
export async function snapshot(base, load) {
  const destination = await privateBackupPath(base);
  await fs.mkdir(destination, { recursive: true, mode: 0o700 });
  if ((await fs.realpath(destination)) !== destination)
    throw Error("backup destination changed");
  const root = join(destination, "snapshots");
  try {
    await fs.mkdir(root, { mode: 0o700 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  if (
    !(await fs.lstat(root)).isDirectory() ||
    (await fs.realpath(root)) !== root
  )
    throw Error("snapshot directory changed");
  const last = (await fs.readdir(root))
    .filter((x) => /^\d{4}-.*Z$/.test(x))
    .sort()
    .pop();
  const source = await load();
  if (
    !Array.isArray(source.tokens) ||
    source.tokens.length ||
    !Array.isArray(source.sessions) ||
    source.sessions.length ||
    (source.pairings !== undefined &&
      (!Array.isArray(source.pairings) || source.pairings.length))
  )
    throw Error("snapshot contains credentials");
  // The same manifest as the browser exporter strips pending uploads,
  // reservation/cleanup ledgers and all temporary authentication state.
  const { book } = fullBackupManifest(source);
  const validated = validateBackupBook(book);
  const json = JSON.stringify(book),
    sums = { "book.json": hash(json) };
  const prev = last && join(root, last);
  const prior = prev && (await verifiedSnapshot(prev, false).catch(() => null));
  if (
    prior &&
    prior.sums["book.json"] === sums["book.json"] &&
    (await verify(prev).then(
      () => true,
      () => false,
    ))
  )
    return last;
  const originals = new Map(
    validated.manifest.files
      .filter((f) => !f.thumb)
      .map((f) => [f.id, f.sha256]),
  );
  const priorOriginals = new Map(
    (prior?.manifest.files || [])
      .filter((f) => !f.thumb)
      .map((f) => [f.id, f.sha256]),
  );
  const name = stamp().replace(/Z$/, "-" + randomUUID().slice(0, 8) + "Z"),
    tmp = await fs.mkdtemp(join(root, ".pending-"));
  const staged = await fs.lstat(tmp),
    created = [];
  try {
    await writePrivate(join(tmp, "book.json"), json, created);
    for (const f of validated.manifest.files) {
      const reused =
        prior &&
        prior.sums[f.name] &&
        (f.thumb
          ? originals.get(f.id) === priorOriginals.get(f.id)
          : prior.sums[f.name] === f.sha256)
          ? await verifyMedia(prev, f, prior.sums, validated.allMedia).catch(
              () => null,
            )
          : null;
      // Write exactly the verified bytes, rather than copying a source file
      // that could change after its hash was checked.
      const b = reused || (await load(f.name));
      if (
        !b.length ||
        b.length > mediaMax ||
        (f.size !== null && b.length !== f.size) ||
        (f.sha256 !== null && hash(b) !== f.sha256)
      )
        throw Error("download integrity");
      await writePrivate(join(tmp, f.name), b, created);
      sums[f.name] = hash(b);
    }
    await writePrivate(
      join(tmp, "checksums.json"),
      JSON.stringify(sums),
      created,
    );
    await verify(tmp);
    await syncDirectory(tmp);
    await fs.rename(tmp, join(root, name));
    await syncDirectory(root);
  } catch (error) {
    await cleanOwned(tmp, staged, created);
    throw error;
  }
  return name;
}

async function main() {
  process.umask(0o077);
  if (process.argv[2] === "restore") {
    if (!process.argv[3] || !process.argv[4])
      throw Error("restore SOURCE NEW_HOME");
    await restore(process.argv[3], process.argv[4]);
    console.log(
      "verified and restored; use a new local password and agent grants",
    );
    return;
  }
  if (process.argv[2] === "verify") {
    await verify(process.argv[3]);
    console.log("verified");
    return;
  }
  if (process.argv[2] === "local") {
    const source = await fs.realpath(
      resolve(process.argv[3] || join(homedir(), ".dayfolio")),
    );
    const base = await privateBackupPath(
      process.argv[4] || join(homedir(), ".dayfolio-backups", "local"),
    );
    const cwd = await fs.realpath(process.cwd());
    if (inside(source, cwd) || inside(base, cwd) || inside(base, source))
      throw Error("source and backup must be separate and outside the project");
    const book = JSON.parse(
      await regularFile(source, "book.json", metadataBudget()),
    );
    book.tokens = [];
    book.pairings = [];
    book.sessions = [];
    const name = await snapshot(base, async (file) =>
      file ? regularFile(source, file, mediaMax) : book,
    );
    await verify(join(base, "snapshots", name));
    console.log("verified local snapshot", name);
    return;
  }
  throw Error(
    "snapshot.mjs local [SOURCE_HOME] [BACKUP_ROOT] | verify SNAPSHOT | restore SNAPSHOT NEW_HOME",
  );
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(() => {
    console.error(stamp(), "snapshot failed");
    process.exitCode = 1;
  });
