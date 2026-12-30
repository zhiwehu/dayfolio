import { createHash, randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import fs from "node:fs/promises";
import { pathToFileURL } from "node:url";

const hash = (b) => createHash("sha256").update(b).digest("hex");
const opt = { mode: 0o600, flag: "wx" };
const files = (book) =>
  book.media
    .filter((m) => m.ready)
    .flatMap((m) => {
      if (!/^[0-9a-f-]{36}$/.test(m.id) || !/^[a-f0-9]{64}$/.test(m.sha256))
        throw Error("metadata");
      return [
        [m.id, m.sha256],
        [m.id + "-thumb", null],
      ];
    });
export async function verify(root) {
  const sums = JSON.parse(
    await fs.readFile(join(root, "checksums.json"), "utf8"),
  );
  const buf = await fs.readFile(join(root, "book.json"));
  if (sums["book.json"] !== hash(buf)) throw Error("book integrity");
  const book = JSON.parse(buf);
  for (const [name, expected] of files(book)) {
    const digest = hash(await fs.readFile(join(root, name)));
    if (digest !== sums[name] || (expected && expected !== digest))
      throw Error("media integrity");
  }
  return book;
}
// Restore only verified application data, never credentials, into a fresh private directory.
export async function restore(root, destination) {
  const verified = await verify(root);
  if (
    !Array.isArray(verified.tokens) ||
    verified.tokens.length ||
    !Array.isArray(verified.sessions) ||
    verified.sessions.length ||
    verified.pairings?.length
  )
    throw Error("snapshot contains credentials");
  const dest = resolve(destination);
  const cwd = process.cwd();
  if (dest === cwd || dest.startsWith(cwd + "/"))
    throw Error("restore destination must be outside the project");
  // Reserve a fresh directory. Failure never alters a pre-existing directory.
  await fs.mkdir(dest, { mode: 0o700 });
  try {
    const sums = JSON.parse(
      await fs.readFile(join(root, "checksums.json"), "utf8"),
    );
    for (const file of [
      "book.json",
      ...files(verified).map(([file]) => file),
    ]) {
      const contents = await fs.readFile(join(root, file));
      if (hash(contents) !== sums[file]) throw Error("restore integrity");
      await fs.writeFile(join(dest, file), contents, opt);
      if (hash(await fs.readFile(join(dest, file))) !== sums[file])
        throw Error("restored file integrity");
    }
  } catch (e) {
    await fs.rm(dest, { recursive: true, force: true });
    throw e;
  }
  return dest;
}
const stamp = () => new Date().toISOString().replace(/:/g, "-");
export async function snapshot(base, load) {
  const root = join(base, "snapshots");
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const last = (await fs.readdir(root))
    .filter((x) => /^\d{4}-.*Z$/.test(x))
    .sort()
    .pop();
  const prev = last && join(root, last);
  const source = await load();
  // A snapshot moves finished journal data, never pending storage jobs or
  // temporary upload capabilities from the source installation.
  const { media_cleanup: _cleanup, ...book } = source;
  if (
    !book.days ||
    !Array.isArray(book.media) ||
    book.tokens?.length ||
    book.sessions?.length ||
    book.pairings?.length
  )
    throw Error("schema");
  const readyIds = new Set(book.media.filter((m) => m.ready).map((m) => m.id));
  book.media = book.media
    .filter((m) => m.ready || (m.alias && readyIds.has(m.alias)))
    .map(({ upload_id: _upload, expires: _expires, ...m }) => m);
  const json = JSON.stringify(book);
  const sums = { "book.json": hash(json) };
  let prior = {};
  if (prev)
    prior = await fs
      .readFile(join(prev, "checksums.json"), "utf8")
      .then(JSON.parse)
      .catch(() => ({}));
  const entries = files(book);
  const same = prior["book.json"] === sums["book.json"];
  if (
    same &&
    (await verify(prev).then(
      () => true,
      () => false,
    ))
  )
    return last;
  const name = stamp(),
    tmp = await fs.mkdtemp(join(root, ".pending-"));
  try {
    await fs.writeFile(join(tmp, "book.json"), json, opt);
    for (const [file, expected] of entries) {
      const out = join(tmp, file);
      if (
        prev &&
        prior[file] &&
        (!expected || expected === prior[file]) &&
        (await fs.readFile(join(prev, file)).then(
          (b) => hash(b) === prior[file],
          () => false,
        ))
      ) {
        await fs.copyFile(join(prev, file), out, fs.constants.COPYFILE_FICLONE);
        sums[file] = prior[file];
        continue;
      }
      const b = await load(file);
      if (!b.length || (expected && hash(b) !== expected))
        throw Error("download integrity");
      await fs.writeFile(out, b, opt);
      sums[file] = hash(b);
    }
    await fs.writeFile(join(tmp, "checksums.json"), JSON.stringify(sums), opt);
    await verify(tmp);
    await fs.rename(tmp, join(root, name));
  } catch (e) {
    await fs.rm(tmp, { recursive: true, force: true });
    throw e;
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
    const source = resolve(process.argv[3] || join(homedir(), ".dayfolio"));
    const base = resolve(
      process.argv[4] || join(homedir(), ".dayfolio-backups", "local"),
    );
    const cwd = process.cwd();
    if (
      source === cwd ||
      source.startsWith(cwd + "/") ||
      base === cwd ||
      base.startsWith(cwd + "/")
    )
      throw Error("source and backup must be outside the project");
    const book = JSON.parse(
      await fs.readFile(join(source, "book.json"), "utf8"),
    );
    book.tokens = [];
    book.pairings = [];
    book.sessions = [];
    const name = await snapshot(base, async (file) =>
      file ? fs.readFile(join(source, file)) : book,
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
