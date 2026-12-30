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
      className="full-backup"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        const form = e.currentTarget,
          data = new FormData(form);
        setBusy(true);
        setProgress(0);
        setMessage(
          local
            ? "正在验证身份并逐个校验附件，大容量手账可能需要几分钟…"
            : "正在核对所有者身份…",
        );
        let credential = {
          email: String(data.get("email") || ""),
          password: String(data.get("password") || ""),
          confirm: true,
        };
        form.reset();
        try {
          const r = await fetch(
            local ? "/api/v1/backup/download-prepare" : "/api/v1/backup/full",
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(credential),
              cache: "no-store",
              credentials: "same-origin",
            },
          );
          credential.password = "";
          if (!r.ok)
            throw Error(
              r.status === 401
                ? "重新验证失败，请检查登录信息。"
                : r.status === 403
                  ? "仅所有者可以完整备份。"
                  : r.status === 422
                    ? local
                      ? "附件缺失或校验失败，未生成备份。"
                      : "存在缺失附件，无法生成完整备份。"
                    : local && r.status === 413
                      ? "手账超出网页备份限制，请使用开发者指南中的大容量备份工具。"
                      : local && r.status === 409
                        ? "有备份正在进行，或磁盘空间不足，请稍后重试。"
                        : "备份暂时不可用，请稍后重试。",
            );
          const manifest = await r.json();
          if (local) {
            if (!Number.isSafeInteger(manifest.bytes) || manifest.bytes <= 0)
              throw Error("备份清单无效。");
            // Native browser download; authorization is an HttpOnly one-use cookie,
            // scoped to the exact same-origin endpoint, not a token in JS or URL.
            const download = document.createElement("a");
            download.href = "/api/local-backup-download";
            download.download = "";
            download.hidden = true;
            document.body.append(download);
            download.click();
            setTimeout(() => download.remove(), 30000);
            setProgress(1);
            setMessage(
              "已核对完整备份并发起浏览器下载，请在下载列表确认完成。" +
                (manifest.pending_media
                  ? " 另有 " + manifest.pending_media + " 个未完成上传未纳入。"
                  : "") +
                (manifest.bytes > MAX_BROWSER_BYTES
                  ? " 此大容量 ZIP 仅可恢复到全新的空手账。"
                  : ""),
            );
            return;
          }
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
              "手账较大，浏览器暂时无法完整下载。此次不会保存不完整的备份，请在电脑上使用大容量备份工具（见开发者指南）。",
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
                "手账较大，浏览器暂时无法完整下载。此次不会保存不完整的备份，请在电脑上使用大容量备份工具（见开发者指南）。",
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
      <small>
        保存整本手账，包括日记、漫画和原始照片，之后可以恢复。需要再次确认登录信息。文件包含私人资料，请妥善保管。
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
        {busy ? "正在备份…" : "下载完整手账"}
      </button>
      {busy && (
        <progress
          aria-label="完整备份进度"
          value={local ? undefined : progress}
          max={1}
        />
      )}
      {message && <p role="status">{message}</p>}
    </form>
  );
}
