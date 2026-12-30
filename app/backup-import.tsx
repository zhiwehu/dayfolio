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
  destination: string;
  current: {
    days: number;
    from: string | null;
    to: string | null;
    events: number;
    images: number;
    comics: number;
    goals: number;
    connections: number;
  };
};
function friendlyError(status: number, code: string) {
  if (status === 401) return "密码不正确或登录已过期，请重新确认。";
  if (code === "restore_not_empty")
    return "这本手账已有记录、目标或连接，暂时不能覆盖。请使用全新的手账。";
  if (code === "restore_stale")
    return "手账在预览后已有变化，请重新查看备份再确认。";
  if (code === "restore_media_conflict")
    return "两份手账包含编号相同但内容不同的图片，无法安全覆盖。原手账未被替换。";
  if (code === "restore_space") return "磁盘可用空间不足，原手账未被替换。";
  if (code === "restore_recovery_failed")
    return "无法创建可恢复的旧手账备份（文件损坏或超过 128 MB），因此没有覆盖。";
  if (code === "restore_ticket") return "确认已过期，请重新输入密码。";
  if (status === 413)
    return "备份太大（超过 128 MB），请选择较小的完整备份或使用电脑端备份工具。";
  if (status === 422)
    return "备份校验失败，文件可能不完整或版本不兼容。没有修改你的手账。";
  return "未能确认操作结果，请先刷新手账核对，不要直接重复覆盖。旧手账恢复备份可在下方查看。";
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
    [done, setDone] = useState(false),
    [overwrite, setOverwrite] = useState(false),
    [recoveries, setRecoveries] = useState<
      { id: string; created_at: string; bytes: number }[]
    >([]),
    [recoveryMessage, setRecoveryMessage] = useState("");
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
            备份。先查看内容；可以恢复空手账，也可明确选择覆盖当前手账。登录密码不变。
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
                setOverwrite(false);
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
              setOverwrite(false);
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
                    : "备份校验通过。当前手账已有资料，默认不覆盖。",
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
                <CheckCircle2 aria-hidden="true" /> 备份中的手账
              </strong>
              <div>
                {preview.from
                  ? preview.from + " 至 " + preview.to
                  : "无日期记录"}
              </div>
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
          {preview && !preview.can_restore && !done && (
            <section className="backup-preview">
              <strong>当前本地手账</strong>
              <div>
                {preview.current.from
                  ? preview.current.from + " 至 " + preview.current.to
                  : "无日期记录"}
              </div>
              <small>
                {preview.current.days} 天 · {preview.current.events} 条记录 ·{" "}
                {preview.current.images} 张图片 · {preview.current.comics}{" "}
                幅漫画 · {preview.current.goals} 项目标
              </small>
              <label>
                <input
                  type="checkbox"
                  checked={overwrite}
                  disabled={busy}
                  onChange={(e) => setOverwrite(e.target.checked)}
                />{" "}
                覆盖导入（不合并）
              </label>
              {overwrite && (
                <small>
                  这会替换整本本地手账，原来的 {preview.current.connections}{" "}
                  个助手连接将被撤销，需重新连接。登录密码和当前登录不变。开始前会在本机私有目录生成一次可下载的旧手账恢复
                  ZIP（最大 128
                  MB），不是定期自动备份。若无法完整备份或有图片冲突，将拒绝覆盖。
                </small>
              )}
            </section>
          )}
          {preview && (preview.can_restore || overwrite) && !done && (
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
                      ...(overwrite
                        ? { overwrite: true, destination: preview.destination }
                        : {}),
                    }),
                    { "Content-Type": "application/json" },
                  );
                  password = "";
                  const result = await request("import-restore", file, {
                    "Content-Type": "application/zip",
                    "X-Dayfolio-Import-Ticket": ticket,
                  });
                  setDone(true);
                  setMessage(
                    overwrite
                      ? "覆盖成功！旧手账恢复备份已保存在本机；请重新连接助手。"
                      : "恢复成功！日记、图片、漫画和目标已保存。请重新连接你的助手。",
                  );
                  if (result.recovery_id) {
                    try {
                      const list = await request("import-recovery-list", "{}", {
                        "Content-Type": "application/json",
                      });
                      setRecoveries(list.recoveries);
                    } catch {}
                  }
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
                {overwrite ? "确认覆盖整本手账" : "确认恢复手账"}
              </button>
            </form>
          )}
          {message && <small role="status">{message}</small>}
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              try {
                const list = await request("import-recovery-list", "{}", {
                  "Content-Type": "application/json",
                });
                setRecoveries(list.recoveries);
                setRecoveryMessage(
                  list.recoveries.length
                    ? "请选择要下载的旧手账。"
                    : "暂无覆盖前的恢复备份。",
                );
              } catch {
                setRecoveryMessage("无法读取本地恢复备份。");
              }
            }}
          >
            查看覆盖前的恢复备份
          </button>
          {recoveries.length > 0 && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const form = e.currentTarget,
                  fields = new FormData(form);
                try {
                  const response = await fetch(
                    "/api/v1/backup/import-recovery",
                    {
                      method: "POST",
                      credentials: "same-origin",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({
                        id: fields.get("recovery"),
                        password: fields.get("recovery-password"),
                        confirm: true,
                      }),
                    },
                  );
                  form.reset();
                  if (!response.ok)
                    throw Error("无法下载恢复备份，请核对密码。");
                  const url = URL.createObjectURL(await response.blob()),
                    a = document.createElement("a");
                  a.href = url;
                  a.download =
                    "Dayfolio-pre-import-" + fields.get("recovery") + ".zip";
                  a.click();
                  setTimeout(() => URL.revokeObjectURL(url), 1000);
                  setRecoveryMessage("已下载旧手账恢复备份。");
                } catch (e) {
                  form.reset();
                  setRecoveryMessage(
                    e instanceof Error ? e.message : "下载失败。",
                  );
                }
              }}
            >
              <label>
                旧手账恢复备份
                <select name="recovery">
                  {recoveries.map((x) => (
                    <option key={x.id} value={x.id}>
                      {new Date(x.created_at).toLocaleString()} ·{" "}
                      {(x.bytes / 1048576).toFixed(1)} MB
                    </option>
                  ))}
                </select>
              </label>
              <label>
                当前登录密码
                <input
                  type="password"
                  name="recovery-password"
                  autoComplete="current-password"
                  required
                />
              </label>
              <button type="submit" disabled={busy}>
                下载恢复备份
              </button>
            </form>
          )}
          {recoveryMessage && <small role="status">{recoveryMessage}</small>}
        </div>
      )}
    </details>
  );
}
