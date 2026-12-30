// Private WinForms-owned Windows runtime. The launcher puts this process in a
// kill-on-close Job Object before releasing the START gate. Never bind publicly.
import { createServer } from "node:net";
import { createServer as createHTTP } from "node:http";
import { createInterface } from "node:readline";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, relative, isAbsolute, sep } from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "win32") throw Error("Windows desktop runtime only");
const commands = createInterface({ input: process.stdin, terminal: false });
let stopping = false,
  http,
  app;
const stop = async () => {
  if (stopping) return;
  stopping = true;
  commands.close();
  process.stdin.pause();
  const deadline = setTimeout(() => process.exit(1), 6500);
  try {
    if (http?.listening)
      await new Promise((done) => {
        http.close(done);
        http.closeIdleConnections();
      });
    await app?.close();
  } finally {
    clearTimeout(deadline);
    process.exit();
  }
};
await new Promise((ok, reject) => {
  commands.once("line", (line) =>
    line === "START" ? ok() : reject(Error("No launcher gate")),
  );
  commands.once("close", () => reject(Error("No launcher gate")));
});
commands.on("line", (line) => {
  if (line === "STOP") void stop();
});
commands.once("close", () => void stop());

const project = dirname(dirname(fileURLToPath(import.meta.url)));
const home = resolve(process.env.DAYFOLIO_HOME || ".");
const inside = relative(resolve(project), home);
if (
  !inside ||
  (inside !== ".." && !inside.startsWith(".." + sep) && !isAbsolute(inside))
)
  throw Error("Private data must be outside the application");
if (!process.env.DAYFOLIO_DESKTOP_HELPER)
  throw Error("Windows connection helper missing");
mkdirSync(home, { recursive: true, mode: 0o700 });
// Match the ordinary local launcher, including legacy book-only recovery.
const password = join(home, "password.txt");
if (!existsSync(password) && existsSync(join(home, "book.json")))
  try {
    writeFileSync(password, randomBytes(20).toString("base64url"), {
      mode: 0o600,
      flag: "wx",
    });
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
  }
if (existsSync(password) && readFileSync(password, "utf8").trim().length < 12)
  throw Error("Invalid local password configuration");

const freePort = (preferred) =>
  new Promise((ok, reject) => {
    const socket = createServer();
    socket.once("error", reject);
    socket.listen({ host: "127.0.0.1", port: preferred }, () => {
      const port = socket.address().port;
      socket.close((e) => (e ? reject(e) : ok(port)));
    });
  });
let saved = 0;
try {
  saved = Number(readFileSync(join(home, "desktop-port"), "utf8"));
} catch {}
const port = await freePort(
  Number.isSafeInteger(saved) && saved >= 1024 && saved <= 65535 ? saved : 0,
).catch(() => freePort(0));
const origin = "http://127.0.0.1:" + port;
Object.assign(process.env, {
  DAYFOLIO_LOCAL: "1",
  DAYFOLIO_HOME: home,
  APP_ORIGIN: origin,
  PORT: String(port),
  NODE_ENV: "production",
  DATABASE_URL: "",
  DAYFOLIO_PASSWORD: "",
  NEXT_TELEMETRY_DISABLED: "1",
});
const { default: next } = await import("next");
app = next({ dir: project, dev: false, hostname: "127.0.0.1", port });
await app.prepare();
if (stopping) process.exit(1);
const handler = app.getRequestHandler();
http = createHTTP((req, res) => {
  Promise.resolve(handler(req, res)).catch(() => {
    if (!res.headersSent) res.writeHead(500, { "Content-Type": "text/plain" });
    res.end("Dayfolio request failed");
  });
});
await new Promise((ok, reject) => {
  http.once("error", reject);
  http.listen(port, "127.0.0.1", ok);
});
const response = await fetch(origin + "/api/v1/health", {
  redirect: "error",
  signal: AbortSignal.timeout(2000),
});
const health = await response.json();
if (!response.ok || health.status !== "ok" || health.api_version !== "1.0")
  throw Error("Local service startup failed");
writeFileSync(join(home, "desktop-port"), String(port), { mode: 0o600 });
console.log("DAYFOLIO_READY " + origin);
