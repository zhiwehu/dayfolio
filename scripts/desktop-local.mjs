// Desktop-only supervisor; no Docker, cloud accounts or machine Node required
// when launched with the runtime packaged in the app bundle.
import { createServer } from "node:net";
import {
  mkdir,
  chmod,
  readFile,
  writeFile,
  open,
  unlink,
} from "node:fs/promises";
import { homedir } from "node:os";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";

const project = fileURLToPath(new URL("../", import.meta.url));
const home = resolve(
  process.env.DAYFOLIO_DESKTOP_HOME ||
    join(homedir(), "Library", "Application Support", "Dayfolio Desktop"),
);
if (home === resolve(project) || home.startsWith(resolve(project) + "/"))
  throw Error("请将手账数据保存在应用程序之外。");
await mkdir(home, { recursive: true, mode: 0o700 });
await chmod(home, 0o700);
const lockPath = join(home, "desktop.lock");
const portPath = join(home, "desktop-port");
let locked = false;
let child;
let stopping = false;
const alive = () =>
  Boolean(child && child.exitCode === null && child.signalCode === null);
const readLock = async () => {
  const raw = await readFile(lockPath, "utf8");
  return { raw, value: JSON.parse(raw) };
};
function pidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === "ESRCH") return false;
    throw error;
  }
}

async function acquire() {
  const recoveryPath = lockPath + ".recover";
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const lock = await open(lockPath, "wx", 0o600);
      try {
        await lock.writeFile(JSON.stringify({ supervisor: process.pid }));
      } finally {
        await lock.close();
      }
      locked = true;
      return;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      // Only one process may reclaim a stale lock. Normal acquisition remains atomic.
      let recovery;
      try {
        recovery = await open(recoveryPath, "wx", 0o600);
      } catch {
        throw Error("另一个 Dayfolio 正在启动，请稍候再试。");
      }
      try {
        const { raw, value } = await readLock().catch(() => {
          throw Error("另一个 Dayfolio 正在启动，请稍候再试。");
        });
        if (!Number.isSafeInteger(value.supervisor) || value.supervisor <= 0)
          throw Error("另一个 Dayfolio 正在启动，请稍候再试。");
        if (pidAlive(value.supervisor) || pidAlive(value.server))
          throw Error("Dayfolio 已经在运行，请从菜单栏重新打开。");
        if ((await readFile(lockPath, "utf8").catch(() => "")) === raw)
          await unlink(lockPath).catch((err) => {
            if (err.code !== "ENOENT") throw err;
          });
      } finally {
        await recovery.close();
        await unlink(recoveryPath).catch(() => {});
      }
    }
  }
  throw Error("Dayfolio 已经在运行，请稍候再试。");
}

async function freePort(preferred = 0) {
  return await new Promise((resolve, reject) => {
    const socket = createServer();
    socket.on("error", reject);
    socket.listen({ host: "127.0.0.1", port: preferred }, () => {
      const port = socket.address().port;
      socket.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

async function stop() {
  if (stopping) return;
  stopping = true;
  if (alive()) {
    child.kill("SIGTERM");
    for (let i = 0; i < 50 && alive(); i++) await wait(100);
    // Do not remove the ownership lock while the server may still be running.
    if (alive()) return;
  }
  if (
    locked &&
    (await readLock()
      .then(({ value }) => value.supervisor)
      .catch(() => 0)) === process.pid
  )
    await unlink(lockPath).catch(() => {});
  process.exitCode = 0;
}
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => void stop());

async function launch(port) {
  const env = { ...process.env };
  // A packaged local app must never inherit a hosted production configuration.
  for (const key of [
    "VERCEL",
    "DATABASE_URL",
    "DAYFOLIO_CONTAINER",
    "DAYFOLIO_PASSWORD",
    "DAYFOLIO_DEMO",
  ])
    delete env[key];
  const base = "http://127.0.0.1:" + port;
  child = spawn(process.execPath, ["scripts/local.mjs"], {
    cwd: project,
    env: {
      ...env,
      DAYFOLIO_HOME: home,
      PORT: String(port),
      NODE_ENV: "production",
      NEXT_TELEMETRY_DISABLED: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  // Don't forward arbitrary service output or private paths to the desktop shell.
  let ready = false,
    tail = "";
  child.stdout.on("data", (bytes) => {
    tail = (tail + bytes.toString()).slice(-512);
    if (tail.includes("Ready in")) ready = true;
  });
  child.stderr.on("data", () => {});
  let spawnError = false;
  child.on("error", () => (spawnError = true));
  // A new supervisor may not reclaim the lock while the previous child is alive.
  if (child.pid)
    await writeFile(
      lockPath,
      JSON.stringify({ supervisor: process.pid, server: child.pid }),
      { mode: 0o600 },
    );
  for (let i = 0; i < 120 && !stopping; i++) {
    if (spawnError || !alive()) throw Error("本地服务未能启动。");
    if (ready) {
      try {
        const response = await fetch(base + "/api/v1/health", {
          redirect: "error",
          signal: AbortSignal.timeout(1000),
        });
        const info = await response.json();
        if (response.ok && info.status === "ok" && info.api_version === "1.0") {
          await writeFile(portPath, String(port), { mode: 0o600 });
          await chmod(portPath, 0o600);
          console.log("DAYFOLIO_READY " + base);
          return;
        }
      } catch {}
    }
    await wait(250);
  }
  throw Error("本地手账启动超时。");
}

try {
  await acquire();
  const saved = Number(await readFile(portPath, "utf8").catch(() => "0"));
  const preferred =
    Number.isSafeInteger(saved) && saved >= 1024 && saved <= 65535 ? saved : 0;
  const port = await freePort(preferred).catch(() => freePort());
  await launch(port);
  if (!stopping) {
    await new Promise((resolve) => {
      if (!alive()) resolve();
      else child.once("exit", resolve);
    });
  }
} catch (error) {
  console.error(
    "DAYFOLIO_ERROR " +
      (error instanceof Error ? error.message : "无法启动手账。"),
  );
  process.exitCode = 1;
} finally {
  const failure = process.exitCode;
  await stop();
  if (failure) process.exitCode = failure;
}
