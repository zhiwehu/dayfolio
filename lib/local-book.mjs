import fs from "node:fs/promises";
import { constants } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";

// The SQLite file contains no journal data. BEGIN IMMEDIATE gives us an
// operating-system backed lock which is released automatically if a process
// exits, even if it is killed before its finally block can run. Never remove
// the lock file: different processes must always lock the same inode.
const lockName = ".book-lock.sqlite";
const defaultLockTimeoutMs = 30000;

function busy(error) {
  // node:sqlite reports SQLite result codes as errcode (including extended
  // codes). Only retry contention, never corruption, permissions or I/O errors.
  return (
    typeof error?.errcode === "number" && [5, 6].includes(error.errcode & 0xff)
  );
}

/**
 * Serialize local book transactions across processes, not just JavaScript
 * requests. Lock acquisition is bounded and waits asynchronously, so another
 * worker cannot block this process's event loop while the holder finishes.
 * @template T
 * @param {string} root
 * @param {() => Promise<T>} fn
 * @param {number} [timeoutMs]
 * @returns {Promise<T>}
 */
export async function withLocalBookLock(
  root,
  fn,
  timeoutMs = defaultLockTimeoutMs,
) {
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const lockFile = path.join(root, lockName);
  const file = await fs.open(
    lockFile,
    constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    await file.chmod(0o600);
  } finally {
    await file.close();
  }

  // Only self-hosted local mode calls this helper. Remote deployments do not
  // initialize a SQLite file or change their PostgreSQL transaction behavior.
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(lockFile);
  let acquired = false;
  try {
    db.exec("PRAGMA busy_timeout = 0");
    const deadline = performance.now() + timeoutMs;
    for (;;) {
      try {
        db.exec("BEGIN IMMEDIATE");
        acquired = true;
        break;
      } catch (error) {
        if (!busy(error)) throw error;
        if (performance.now() >= deadline)
          throw Object.assign(new Error("local_busy"), {
            status: 503,
            safe: "local_busy",
          });
        await wait(25 + Math.floor(Math.random() * 25));
      }
    }
    return await fn();
  } finally {
    try {
      if (acquired) db.exec("ROLLBACK");
    } finally {
      db.close();
    }
  }
}

/**
 * Replace a file using an exclusive, unique, same-directory temp file.
 * Before rename succeeds, any I/O error leaves the previous file untouched.
 * No partially written file is promoted after a crash.
 * @param {string} destination
 * @param {string | Uint8Array} contents
 */
export async function replacePrivateFile(destination, contents) {
  const dir = path.dirname(destination);
  const temp = path.join(
    dir,
    "." + path.basename(destination) + "." + randomUUID() + ".tmp",
  );
  let created = false;
  try {
    const file = await fs.open(temp, "wx", 0o600);
    created = true;
    try {
      await file.writeFile(contents);
      await file.sync();
    } finally {
      await file.close();
    }
    await fs.rename(temp, destination);
    created = false;

    // A file fsync alone does not make a rename durable on POSIX. Windows
    // does not support opening directory handles with ordinary fs.open; its
    // local Node launcher retains atomic replacement but lacks this guarantee.
    if (process.platform !== "win32") {
      const directory = await fs.open(dir, "r");
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
    }
  } finally {
    if (created) await fs.rm(temp, { force: true }).catch(() => {});
  }
}
