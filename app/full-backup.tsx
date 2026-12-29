"use client";
import { useState } from "react";

import type { BackupFile } from "../lib/full-backup";
const MAX_BROWSER_BYTES = 128 * 1024 * 1024;
async function sha(bytes: Uint8Array) {
  const copy = new Uint8Array(bytes);
  return Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", copy.buffer)),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
}
function safeMediaURL(url: string) {
  const u = new URL(url, location.origin);
  return (
    u.origin === location.origin ||
    (u.protocol === "https:" &&
      u.hostname.endsWith(".r2.cloudflarestorage.com"))
  );
}
export default function FullBackup({ local }: { local: boolean }) {
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [progress, setProgress] = useState(0);
  return (
    <form
      className="paper full-backup"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        const form = e.currentTarget,
          data = new FormData(form);
        setBusy(true);
        setProgress(0);
        setMessage("正在核对所有者身份…");
        let credential = {
          email: String(data.get("email") || ""),
          password: String(data.get("password") || ""),
          confirm: true,
        };
        form.reset();
        try {
          const r = await fetch("/api/v1/backup/full", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(credential),
            cache: "no-store",
            credentials: "same-origin",
          });
          credential.password = "";
          if (!r.ok)
            throw Error(
              r.status === 401
                ? "重新验证失败，请检查登录信息。"
                : r.status === 403
                  ? "仅所有者可以完整备份。"
                  : r.status === 422
                    ? "存在缺失附件，无法生成完整备份。"
                    : "备份暂时不可用，请稍后重试。",
            );
          const manifest = await r.json();
          if (
            manifest.schema_version !== 1 ||
            manifest.book.tokens.length ||
            manifest.book.sessions.length
          )
            throw Error("备份清单无效。");
          const entries: Record<string, Uint8Array> = {},
            sums: Record<string, string> = {};
          const { zipSync, strToU8 } = await import("fflate");
          entries["book.json"] = strToU8(JSON.stringify(manifest.book));
          sums["book.json"] = await sha(entries["book.json"]);
          let total = entries["book.json"].length;
          if (
            total +
              manifest.files.reduce(
                (n: number, f: BackupFile) => n + (f.size || 0),
                0,
              ) >
            MAX_BROWSER_BYTES
          )
            throw Error(
              "备份超过浏览器 128 MiB 上限，请使用 README 中的完整备份命令。",
            );
          const names = new Set<string>();
          let count = 0;
          for (const f of manifest.files as BackupFile[]) {
            if (
              !/^[a-f0-9-]{36}$/.test(f.id) ||
              f.name !== f.id + (f.thumb ? "-thumb" : "") ||
              names.has(f.name)
            )
              throw Error("备份清单无效。");
            names.add(f.name);
            setMessage(
              "正在校验附件 " +
                (count + 1) +
                " / " +
                manifest.files.length +
                "…",
            );
            const response = await fetch(
              "/api/v1/media/" + f.id + "/access" + (f.thumb ? "?thumb=1" : ""),
              {
                credentials: "same-origin",
                cache: "no-store",
                referrerPolicy: "no-referrer",
              },
            );
            if (!response.ok || !safeMediaURL(response.url))
              throw Error("附件下载失败，未保存不完整的备份。");
            const bytes = new Uint8Array(await response.arrayBuffer());
            const hash = await sha(bytes);
            if (
              !bytes.length ||
              (f.size !== null && f.size !== bytes.length) ||
              (f.sha256 !== null && f.sha256 !== hash)
            )
              throw Error("附件校验失败，未保存不完整的备份。");
            total += bytes.length;
            if (total > MAX_BROWSER_BYTES)
              throw Error(
                "备份超过浏览器 128 MiB 上限，请使用 README 中的完整备份命令。",
              );
            entries[f.name] = bytes;
            sums[f.name] = hash;
            count++;
            setProgress(
              manifest.files.length ? count / manifest.files.length : 1,
            );
          }
          entries["checksums.json"] = strToU8(JSON.stringify(sums));
          setMessage("正在生成 ZIP…");
          const zipped = zipSync(entries, { level: 0 });
          const url = URL.createObjectURL(
            new Blob([new Uint8Array(zipped).buffer], {
              type: "application/zip",
            }),
          );
          const a = document.createElement("a");
          a.href = url;
          a.download =
            "dayfolio-full-" +
            manifest.exported_at.replace(/[:.]/g, "-") +
            ".zip";
          document.body.append(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 30000);
          setProgress(1);
          setMessage(
            "已生成完整备份" +
              (manifest.pending_media
                ? "；另有 " +
                  manifest.pending_media +
                  " 个尚未完成的上传未纳入。"
                : "，原图和校验清单均已保存。"),
          );
        } catch (err) {
          setMessage(
            err instanceof Error ? err.message : "备份失败，未生成文件。",
          );
        } finally {
          credential.password = "";
          setBusy(false);
        }
      }}
    >
      <h2>完整备份</h2>
      <small>
        保存整册日记、修订历史、原图、缩略图与 SHA-256
        校验清单。排除登录会话及授权令牌。ZIP
        包含私人资料，请存放在加密目录；不包含尚未完成的上传。
      </small>
      {!local && (
        <label>
          登录邮箱
          <input
            name="email"
            type="email"
            autoComplete="username"
            required
            aria-label="备份邮箱"
          />
        </label>
      )}
      <label>
        重新验证密码
        <input
          name="password"
          type="password"
          autoComplete="current-password"
          required
          aria-label="备份密码"
        />
      </label>
      <button disabled={busy} className="green">
        {busy ? "正在备份…" : "下载完整备份 ZIP"}
      </button>
      {busy && <progress aria-label="完整备份进度" value={progress} max={1} />}
      {message && <p role="status">{message}</p>}
    </form>
  );
}
