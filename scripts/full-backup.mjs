import {
  snapshot,
  verify,
  privateBackupPath,
  metadataBudget,
} from "./snapshot.mjs";
import { validateBackupBook } from "../lib/backup-ledger.mjs";
import fs from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";

process.umask(0o077);
const folder = process.argv[2],
  confirm = process.argv.includes("--confirm");
if (!folder || folder.startsWith("--") || !confirm)
  throw Error("full-backup.mjs BACKUP_ROOT --confirm");
const root = await privateBackupPath(folder);
const origin = new URL(process.env.DAYFOLIO_URL || "http://127.0.0.1:3000")
  .origin;
const local = /^http:\/\/127\.0\.0\.1:\d+$/.test(origin);
if (!local && !origin.startsWith("https://")) throw Error("HTTPS required");
const email = process.env.DAYFOLIO_EMAIL || "";
const password =
  process.env.DAYFOLIO_PASSWORD ||
  (local && origin === "http://127.0.0.1:3000"
    ? (
        await fs.readFile(
          join(
            process.env.DAYFOLIO_HOME || join(homedir(), ".dayfolio"),
            "password.txt",
          ),
          "utf8",
        )
      ).trim()
    : "");
if (
  !password ||
  (!local && !email) ||
  (!process.env.DAYFOLIO_PASSWORD && password.startsWith("scrypt-v1$"))
)
  throw Error("Inject owner credentials using a trusted credential manager");
let cookie = "";
async function req(path, opts = {}) {
  const response = await fetch(origin + "/api/v1/" + path, {
    ...opts,
    redirect: "manual",
    headers: {
      origin,
      "Content-Type": "application/json",
      ...(cookie ? { cookie } : {}),
    },
    signal: AbortSignal.timeout(90000),
  });
  if (response.status === 307 && path.startsWith("media/")) {
    const target = new URL(response.headers.get("location"));
    if (
      target.protocol !== "https:" ||
      !target.hostname.endsWith(".r2.cloudflarestorage.com")
    )
      throw Error("Unexpected private media destination");
    const out = await fetch(target, {
      redirect: "error",
      signal: AbortSignal.timeout(90000),
    });
    if (!out.ok) throw Error("Media download failed");
    return out;
  }
  if (!response.ok) throw Error("Dayfolio HTTP " + response.status);
  return response;
}
async function boundedBody(response, limit) {
  const advertised = Number(response.headers.get("content-length") || 0);
  if (advertised > limit) {
    await response.body?.cancel();
    throw Error("Backup response exceeds safe size");
  }
  const reader = response.body.getReader(),
    chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return Buffer.concat(chunks, size);
      size += value.byteLength;
      if (size > limit) throw Error("Backup response exceeds safe size");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
try {
  const login = await req("login", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
  cookie = login.headers.get("set-cookie")?.split(";")[0] || "";
  if (!cookie) throw Error("Missing owner session");
  const response = await req("backup/full", {
    method: "POST",
    body: JSON.stringify({ email, password, confirm: true }),
  });
  const manifest = JSON.parse(await boundedBody(response, metadataBudget())),
    files = new Map(manifest.files.map((f) => [f.name, f]));
  if (
    manifest.schema_version !== 1 ||
    manifest.book.tokens.length ||
    manifest.book.sessions.length ||
    manifest.book.pairings?.length ||
    files.size !== manifest.files.length
  )
    throw Error("Invalid backup manifest");
  // Verify the complete ledger first. The remote download list must contain
  // exactly its expected original/thumbnail entries, with matching metadata.
  const expected = validateBackupBook(manifest.book).manifest.files;
  if (
    files.size !== expected.length ||
    expected.some((entry) => {
      const f = files.get(entry.name);
      return (
        !f ||
        ["id", "name", "sha256", "size", "thumb"].some(
          (key) => f[key] !== entry[key],
        )
      );
    })
  )
    throw Error("Backup manifest does not match ledger");
  const name = await snapshot(root, async (file) => {
    if (!file) return manifest.book;
    const entry = files.get(file);
    if (
      !entry ||
      file !== entry.id + (entry.thumb ? "-thumb" : "") ||
      !/^[a-f0-9-]{36}$/.test(entry.id)
    )
      throw Error("Invalid media entry");
    const result = await req(
      "media/" + entry.id + "/access" + (entry.thumb ? "?thumb=1" : ""),
    );
    const bytes = await boundedBody(result, entry.size ?? 20 * 1024 * 1024);
    if (entry.size !== null && bytes.length !== entry.size)
      throw Error("Media size mismatch");
    return bytes;
  });
  await verify(join(root, "snapshots", name));
  console.log(
    "Verified full snapshot",
    name,
    "pending uploads excluded",
    manifest.pending_media,
  );
} catch {
  console.error("Full backup failed; no incomplete snapshot was published.");
  process.exitCode = 1;
} finally {
  if (cookie)
    await req("logout", { method: "POST", body: "{}" }).catch(() => {});
}
