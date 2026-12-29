"use client";
import { useState } from "react";
import { CheckCircle2, FolderUp } from "lucide-react";

type Preview = {
  sha256: string;
  days: number;
  from: string | null;
  to: string | null;
  events: number;
  images: number;
  comics: number;
  goals: number;
  bytes: number;
  can_restore: boolean;
};
function friendlyError(status: number, code: string) {
  if (status === 401) return "密码不正确或登录已过期，请重新确认。";
  if (code === "restore_not_empty")
    return "这本手账已有记录、目标或连接，暂时不能覆盖。请使用全新的手账。";
  if (code === "restore_ticket") return "确认已过期，请重新输入密码。";
  if (status === 413)
    return "备份太大（超过 128 MB），请选择较小的完整备份或使用电脑端备份工具。";
  if (status === 422)
    return "备份校验失败，文件可能不完整或版本不兼容。没有修改你的手账。";
  return "操作未完成，请稍后再试。";
}
async function request(
  path: string,
  body: BodyInit,
  headers: Record<string, string>,
) {
  const response = await fetch("/api/v1/backup/" + path, {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    headers,
    body,
  });
  const data = await response.json();
  if (!response.ok)
    throw Error(friendlyError(response.status, data.error?.code));
  return data;
}
export default function BackupImport({
  local,
  refresh,
}: {
  local: boolean;
  refresh: () => Promise<void>;
}) {
  const [file, setFile] = useState<File>(),
    [preview, setPreview] = useState<Preview>(),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [done, setDone] = useState(false);
  return (
    <details className="download-options backup-import">
      <summary>
        <FolderUp aria-hidden="true" /> 导入完整手账
      </summary>
      {!local ? (
        <small>
          目前可将线上备份恢复到全新的本地手账。线上直接导入仍在完善中；已有记录不会被覆盖。
        </small>
      ) : (
        <div className="backup-import-body">
          <small>
            选择之前下载的完整 ZIP
            备份。先查看内容，再恢复到空手账；原有登录密码不变，助手需要重新连接。
          </small>
          <label>
            选择手账备份
            <input
              type="file"
              accept=".zip,application/zip"
              disabled={busy || done}
              onChange={(e) => {
                setFile(e.target.files?.[0]);
                setPreview(undefined);
                setMessage("");
              }}
            />
          </label>
          <button
            type="button"
            disabled={!file || busy || done}
            onClick={async () => {
              if (!file) return;
              setBusy(true);
              setPreview(undefined);
              setMessage("正在核对备份…");
              try {
                if (file.size > 128 * 1024 * 1024)
                  throw Error(friendlyError(413, ""));
                const result = await request("import-preview", file, {
                  "Content-Type": "application/zip",
                });
                setPreview(result);
                setMessage(
                  result.can_restore
                    ? "备份校验通过，请确认下面的内容。"
                    : "备份校验通过，但当前手账不是空手账；不会覆盖已有资料。",
                );
              } catch (e) {
                setMessage(e instanceof Error ? e.message : "无法核对备份。");
              } finally {
                setBusy(false);
              }
            }}
          >
            查看备份内容
          </button>
          {preview && (
            <section className="backup-preview">
              <strong>
                <CheckCircle2 aria-hidden="true" />{" "}
                {preview.from
                  ? preview.from + " 至 " + preview.to
                  : "无日期记录"}
              </strong>
              <div>
                {preview.days} 天 · {preview.events} 条记录 · {preview.images}{" "}
                张图片 · {preview.comics} 幅漫画
              </div>
              <small>
                健康目标 {preview.goals} 项 ·{" "}
                {(preview.bytes / 1024 / 1024).toFixed(1)} MB
              </small>
            </section>
          )}
          {preview?.can_restore && !done && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!file || busy) return;
                const form = e.currentTarget;
                let password = String(new FormData(form).get("password") || "");
                form.reset();
                setBusy(true);
                setMessage("正在确认并恢复手账…");
                try {
                  const { ticket } = await request(
                    "import-authorize",
                    JSON.stringify({
                      sha256: preview.sha256,
                      password,
                      confirm: true,
                    }),
                    { "Content-Type": "application/json" },
                  );
                  password = "";
                  await request("import-restore", file, {
                    "Content-Type": "application/zip",
                    "X-Dayfolio-Import-Ticket": ticket,
                  });
                  setDone(true);
                  setMessage(
                    "恢复成功！日记、图片、漫画和目标已保存。请重新连接你的助手。",
                  );
                  await refresh();
                } catch (e) {
                  setMessage(e instanceof Error ? e.message : "恢复未完成。");
                } finally {
                  password = "";
                  setBusy(false);
                }
              }}
            >
              <label>
                当前登录密码
                <input
                  name="password"
                  required
                  type="password"
                  autoComplete="current-password"
                  aria-label="导入确认密码"
                />
              </label>
              <button className="green" disabled={busy}>
                确认恢复手账
              </button>
            </form>
          )}
          {message && <small role="status">{message}</small>}
        </div>
      )}
    </details>
  );
}
