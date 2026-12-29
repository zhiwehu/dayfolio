import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve, join } from "node:path";
import { spawn } from "node:child_process";
const demo = process.argv.includes("--demo");
if (demo) {
  process.env.DAYFOLIO_HOME = join(homedir(), ".dayfolio-demo");
  process.env.DAYFOLIO_DEMO = "1";
  process.env.PORT ||= "3430";
}
const root = resolve(process.env.DAYFOLIO_HOME || join(homedir(), ".dayfolio"));
if (root === process.cwd() || root.startsWith(process.cwd() + "/"))
  throw Error("请选择仓库之外的目录");
mkdirSync(root, { mode: 0o700, recursive: true });
const file = join(root, "password.txt");
// Existing/restored books without an owner credential use the previous
// terminal-only bootstrap; a completely fresh volume uses web first setup.
if (!existsSync(file) && existsSync(join(root, "book.json"))) {
  try {
    writeFileSync(file, randomBytes(20).toString("base64url"), {
      mode: 0o600,
      flag: "wx",
    });
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
  }
}
const password = existsSync(file) ? readFileSync(file, "utf8").trim() : null;
if (password !== null && password.length < 12)
  throw Error("本地密码至少 12 位");
const port = process.env.PORT || "3000",
  origin = "http://127.0.0.1:" + port;
const container = process.env.DAYFOLIO_CONTAINER === "1";
// Only the Docker container explicitly widens its internal listener. Compose publishes
// it on the host loopback; the ordinary local launcher remains loopback-only.
if (container && (process.platform !== "linux" || !existsSync("/.dockerenv")))
  throw Error("DAYFOLIO_CONTAINER 只允许在 Docker 容器中使用");
if (!/^\d+$/.test(port) || Number(port) < 1024 || Number(port) > 65535)
  throw Error("PORT 需要在 1024–65535 范围内");
console.log(
  "本机访问",
  origin,
  password === null
    ? "请打开网页设置首次登录密码"
    : password.startsWith("scrypt-v1$")
      ? "请使用自设密码登录"
      : "\n登录密码文件 " + file,
);
const child = spawn(
  process.execPath,
  [
    "node_modules/next/dist/bin/next",
    process.argv.includes("--dev") ? "dev" : "start",
    ...(process.argv.includes("--dev") ? ["--webpack"] : []),
    "-H",
    container ? "0.0.0.0" : "127.0.0.1",
    "-p",
    port,
  ],
  {
    env: {
      ...process.env,
      DAYFOLIO_LOCAL: "1",
      DAYFOLIO_HOME: root,
      APP_ORIGIN: origin,
      DATABASE_URL: "",
      DAYFOLIO_PASSWORD: "",
      NEXT_TELEMETRY_DISABLED: "1",
    },
    stdio: "inherit",
  },
);
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => child.kill(signal));
child.on("exit", (code) => (process.exitCode = code || 0));
