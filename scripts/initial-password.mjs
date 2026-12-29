import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
const root = resolve(process.env.DAYFOLIO_HOME || join(homedir(), ".dayfolio"));
const file = join(root, "password.txt");
const password = existsSync(file) ? readFileSync(file, "utf8").trim() : null;
if (password === null) {
  console.error("全新安装请在本机网页设置自己的登录密码。");
  process.exitCode = 1;
} else if (password.startsWith("scrypt-v1$")) {
  console.error("初始密码已替换，请使用自行设置并保存的登录密码。");
  process.exitCode = 1;
} else {
  // Intended for the owner at their local terminal only, never app/CI logs.
  console.log(password);
}
