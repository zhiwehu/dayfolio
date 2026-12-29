import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile, access } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve, join } from "node:path";
import sharp from "sharp";
import { z } from "zod";
const [mode, folder, target] = process.argv.slice(2);
if (!folder || !["export", "restore"].includes(mode))
  throw Error("backup.mjs export DIR | restore DIR NEW_HOME");
const env = process.env,
  apply = process.argv.includes("--confirm"),
  sha = (b) => createHash("sha256").update(b).digest("hex");
function outside(dir) {
  const p = resolve(dir);
  if (p === process.cwd() || p.startsWith(process.cwd() + "/"))
    throw Error("请选择项目之外的私密目录");
  return p;
}
const root = outside(folder);
const read = async (p) => {
  try {
    return await readFile(p);
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
};
async function save(path, data) {
  const buf = Buffer.from(data),
    prev = await read(path);
  if (prev) {
    if (sha(prev) !== sha(buf)) throw Error("存在同名不同内容，改用新目录");
    return;
  }
  await writeFile(path, buf, { mode: 0o600, flag: "wx" });
}
const file = join(root, "journal.json");
let backup, cookie;
const origin = new URL(env.DAYFOLIO_URL || "http://127.0.0.1:3000").origin;
const local = /^http:\/\/127\.0\.0\.1:\d+$/.test(origin);
if (!local && !origin.startsWith("https://")) throw Error("需要 HTTPS");
async function request(path, opts = {}) {
  const r = await fetch(origin + "/api/v1/" + path, {
    ...opts,
    redirect: "manual",
    headers: {
      origin,
      "Content-Type": "application/json",
      "X-Confirm-Export": "yes",
      ...(cookie ? { cookie } : {}),
    },
  });
  if (r.status === 307 && path.startsWith("media/")) {
    const url = new URL(r.headers.get("location"));
    if (
      url.protocol !== "https:" ||
      !url.hostname.endsWith(".r2.cloudflarestorage.com")
    )
      throw Error("存储域名无效");
    const response = await fetch(url, { redirect: "error" });
    if (!response.ok) throw Error("图片下载失败");
    return response;
  }
  if (!r.ok) throw Error("请求失败 " + r.status);
  return r;
}
async function main() {
  if (mode === "export") {
    if (!apply) throw Error("请确认目的地为私密目录，再指定 --confirm");
    const password =
      env.DAYFOLIO_PASSWORD ||
      (local && origin === "http://127.0.0.1:3000"
        ? (
            await readFile(join(homedir(), ".dayfolio", "password.txt"), "utf8")
          ).trim()
        : null);
    if (
      !password ||
      (!env.DAYFOLIO_PASSWORD && password.startsWith("scrypt-v1$"))
    )
      throw Error("需要 DAYFOLIO_PASSWORD");
    const r = await request("login", {
      method: "POST",
      body: JSON.stringify({ email: env.DAYFOLIO_EMAIL, password }),
    });
    cookie = r.headers.get("set-cookie").split(";")[0];
    const params = new URLSearchParams({
      from: env.FROM || "",
      to: env.TO || "",
    });
    backup = await (await request("export?" + params)).json();
    await mkdir(root, { mode: 0o700, recursive: true });
    await save(file, JSON.stringify(backup, null, 2));
    for (const [d, md] of Object.entries(backup.markdown))
      await save(join(root, z.iso.date().parse(d) + ".md"), md);
    for (const p of backup.periods)
      await save(
        join(
          root,
          z.iso.date().parse(p.from) + "_" + z.iso.date().parse(p.to) + ".md",
        ),
        p.content,
      );
  } else backup = JSON.parse(await readFile(file, "utf8"));
  const { days, manifest, goals, characters, periods } = backup;
  const files = new Map();
  let missing = 0,
    bytes = 0;
  for (const m of manifest) {
    z.uuid().parse(m.id);
    z.iso.date().parse(m.date);
    if (files.has(m.id)) {
      files.get(m.id).dates.push(m.date);
      continue;
    }
    const path = join(root, m.id);
    let buf = await read(path);
    if (!buf && mode === "export") {
      buf = Buffer.from(
        await (await request("media/" + m.id + "/access")).arrayBuffer(),
      );
      if (sha(buf) !== m.sha256) throw Error("下载校验失败");
      await save(path, buf);
    }
    if (!buf) {
      missing++;
      continue;
    }
    if (sha(buf) !== m.sha256 || buf.length !== m.size)
      throw Error("字节或 SHA256 不一致");
    files.set(m.id, { ...m, dates: [m.date], ready: true, actors: ["owner"] });
    bytes += buf.length;
    console.log(m.id, m.size, m.sha256);
  }
  const seen = new Set();
  let duplicates = 0,
    events = 0,
    unlinked = 0;
  for (const [date, a] of Object.entries(days)) {
    z.iso.date().parse(date);
    for (const e of a.events) {
      events++;
      z.uuid().parse(e.id);
      const key = JSON.stringify([e.source_system, e.external_event_id]);
      if (seen.has(key)) duplicates++;
      seen.add(key);
      e.actor = "owner";
      for (const id of e.media) if (!files.has(id)) unlinked++;
    }
    for (const c of a.comics) if (!files.has(c.media_id)) unlinked++;
  }
  console.log({
    days: Object.keys(days).length,
    events,
    files: files.size,
    bytes,
    missing,
    duplicates,
    unlinked,
    manifest_sha256: sha(await readFile(file)),
  });
  if (missing || duplicates || unlinked) throw Error("备份不完整或有重复事件");
  if (mode === "restore" && apply) {
    if (!target || target.startsWith("--"))
      throw Error("需要指定全新的目标目录");
    const out = outside(target);
    await mkdir(out, { mode: 0o700 });
    for (const m of files.values()) {
      const buf = await readFile(join(root, m.id));
      const image = sharp(buf, { limitInputPixels: 50000000 }),
        meta = await image.metadata();
      if (
        !["image/png", "image/jpeg", "image/webp", "image/heic"].includes(
          m.mime_type,
        ) ||
        "image/" + (meta.format === "heif" ? "heic" : meta.format) !==
          m.mime_type
      )
        throw Error("文件类型异常");
      await save(join(out, m.id), buf);
      await save(
        join(out, m.id + "-thumb"),
        await image
          .rotate()
          .resize(480, 480, { fit: "inside" })
          .webp()
          .toBuffer(),
      );
      for (const d of m.dates)
        days[d] ??= { revision: 0, events: [], comics: [], review: null };
    }
    await save(
      join(out, "book.json"),
      JSON.stringify({
        days,
        goals,
        characters,
        periods,
        media: [...files.values()],
        sessions: [],
        tokens: [],
        requests: {},
        history: [],
        audit: [],
      }),
    );
    console.log("已恢复到新目录，需重新授权智能体");
  }
}
try {
  await main();
} finally {
  if (cookie) await request("logout", { method: "POST", body: "{}" });
}
