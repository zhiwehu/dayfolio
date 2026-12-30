"use client";
import { useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  Download,
  FileArchive,
  FolderOpen,
  FolderUp,
  History,
  X,
} from "lucide-react";

type Counts = {
  days: number;
  from: string | null;
  to: string | null;
  events: number;
  images: number;
  comics: number;
  goals: number;
};
type Preview = Counts & {
  sha256: string;
  bytes: number;
  can_restore: boolean;
  destination: string;
  current: Counts & { connections: number };
};
type Selection = {
  file: File;
  phase: "checking" | "ready" | "error";
  preview?: Preview;
  error?: string;
};
type Recovery = { id: string; created_at: string; bytes: number };
type Action =
  | { kind: "import"; file: File; preview: Preview }
  | { kind: "download"; recovery: Recovery };
const limit = 128 * 1024 * 1024;
function size(bytes: number) {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}
function dates(c: Counts) {
  return !c.from
    ? "无日期记录"
    : c.from === c.to
      ? c.from
      : c.from + " 至 " + c.to;
}
function counts(c: Counts) {
  return c.days + " 天 · " + c.events + " 条记录 · " + c.images + " 个附件";
}
function recoveryDate(r: Recovery) {
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(r.created_at));
}
function friendlyError(status: number, code: string) {
  if (status === 401) return "密码不正确或登录已过期，请重新确认。";
  if (code === "restore_not_empty" || code === "restore_stale")
    return "当前手账已有变化，请重新核对备份再确认。";
  if (code === "restore_media_conflict")
    return "两份手账包含编号相同但内容不同的图片，无法安全替换。原手账未变更。";
  if (code === "restore_space") return "磁盘可用空间不足，原手账未变更。";
  if (code === "restore_recovery_failed")
    return "无法创建可恢复的旧手账备份（文件损坏或超过 128 MB），因此没有替换。";
  if (code === "restore_ticket") return "确认已过期，请重新输入密码。";
  if (status === 413)
    return "备份超过 128 MB，请选择较小的完整备份或使用电脑端备份工具。";
  if (status === 422)
    return "备份校验失败，文件可能不完整或版本不兼容。原手账未变更。";
  return "操作未完成，请稍后再试。";
}
class RequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(friendlyError(status, code));
  }
}
async function request(
  path: string,
  body: BodyInit,
  headers: Record<string, string>,
  signal?: AbortSignal,
) {
  const response = await fetch("/api/v1/backup/" + path, {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    headers,
    body,
    signal,
  });
  const data = await response.json();
  if (!response.ok)
    throw new RequestError(response.status, data.error?.code || "");
  return data;
}
const jsonHeaders = { "Content-Type": "application/json" };
const zipHeaders = { "Content-Type": "application/zip" };
export default function BackupImport({
  local,
  refresh,
}: {
  local: boolean;
  refresh: () => Promise<void>;
}) {
  const [selection, setSelection] = useState<Selection>(),
    [message, setMessage] = useState(""),
    [action, setAction] = useState<Action>(),
    [dialogError, setDialogError] = useState(""),
    [busy, setBusy] = useState(false),
    [recoveries, setRecoveries] = useState<Recovery[]>([]),
    [recoveryError, setRecoveryError] = useState(false);
  const input = useRef<HTMLInputElement>(null),
    dialog = useRef<HTMLDialogElement>(null),
    check = useRef<AbortController | undefined>(undefined),
    listing = useRef<AbortController | undefined>(undefined),
    operating = useRef(false),
    mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      check.current?.abort();
      listing.current?.abort();
    };
  }, []);
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (action && !element.open) element.showModal();
    if (!action && element.open) element.close();
  }, [action]);

  async function listRecoveries() {
    if (!local) return;
    listing.current?.abort();
    const controller = new AbortController();
    listing.current = controller;
    try {
      const list = await request(
        "import-recovery-list",
        "{}",
        jsonHeaders,
        controller.signal,
      );
      if (listing.current === controller && !controller.signal.aborted) {
        setRecoveries(Array.isArray(list.recoveries) ? list.recoveries : []);
        setRecoveryError(false);
      }
    } catch {
      if (listing.current === controller && !controller.signal.aborted)
        setRecoveryError(true);
    }
  }
  function clearSelection() {
    check.current?.abort();
    check.current = undefined;
    if (input.current) input.current.value = "";
    setSelection(undefined);
    setMessage("");
  }
  async function selectFile(file: File) {
    if (operating.current) return;
    check.current?.abort();
    const controller = new AbortController();
    check.current = controller;
    setMessage("");
    setSelection({ file, phase: "checking" });
    try {
      if (file.size > limit) throw new RequestError(413, "size");
      if (!file.size) throw new RequestError(422, "restore_integrity");
      const preview = await request(
        "import-preview",
        file,
        zipHeaders,
        controller.signal,
      );
      // A slow earlier response must never select the wrong archive or enable
      // its confirmation after replacement/cancellation.
      if (check.current !== controller || controller.signal.aborted) return;
      setSelection({ file, phase: "ready", preview });
    } catch (e) {
      if (check.current !== controller || controller.signal.aborted) return;
      setSelection({
        file,
        phase: "error",
        error:
          e instanceof RequestError
            ? e.message
            : "无法核对备份，请重新选择或稍后再试。",
      });
    }
  }
  function openAction(next: Action) {
    if (operating.current) return;
    setDialogError("");
    setAction(next);
  }
  function cancelAction() {
    if (operating.current) return;
    setAction(undefined);
    setDialogError("");
  }
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!action || operating.current) return;
    const form = e.currentTarget,
      current = action;
    let password = String(new FormData(form).get("password") || "");
    form.reset();
    if (!password) return;
    operating.current = true;
    setBusy(true);
    setDialogError("");
    let restoreStarted = false;
    try {
      if (current.kind === "download") {
        const response = await fetch("/api/v1/backup/import-recovery", {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          headers: jsonHeaders,
          body: JSON.stringify({
            id: current.recovery.id,
            password,
            confirm: true,
          }),
        });
        password = "";
        if (!response.ok) {
          const data = await response.json().catch(() => ({}));
          throw new RequestError(response.status, data.error?.code || "");
        }
        const url = URL.createObjectURL(await response.blob());
        const a = document.createElement("a");
        a.href = url;
        a.download = "Dayfolio-pre-import-" + current.recovery.id + ".zip";
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        if (mounted.current) {
          setAction(undefined);
          setMessage("已下载旧手账恢复备份。");
        }
        return;
      }
      const { preview, file } = current,
        overwrite = !preview.can_restore;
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
        jsonHeaders,
      );
      password = "";
      restoreStarted = true;
      await request("import-restore", file, {
        ...zipHeaders,
        "X-Dayfolio-Import-Ticket": ticket,
      });
      if (!mounted.current) return;
      clearSelection();
      setAction(undefined);
      setMessage(
        overwrite
          ? "替换成功！旧手账恢复副本已保存在本机，请重新连接助手。"
          : "恢复成功！手账已保存。",
      );
      // An independent refresh/list failure cannot turn a committed restore
      // into a falsely reported restore failure or trigger an automatic retry.
      void listRecoveries();
      await refresh().catch(() => undefined);
    } catch (e) {
      if (!mounted.current) return;
      if (
        current.kind === "import" &&
        e instanceof RequestError &&
        ["restore_stale", "restore_not_empty"].includes(e.code)
      ) {
        setAction(undefined);
        setMessage(e.message);
        setSelection({ file: current.file, phase: "error", error: e.message });
      } else if (
        current.kind === "import" &&
        restoreStarted &&
        (!(e instanceof RequestError) || e.status >= 500)
      ) {
        // Commit may have succeeded even if the response was lost. The user
        // must inspect current data and recovery copy, not repeat overwrite.
        clearSelection();
        setAction(undefined);
        setMessage("未能确认结果，请先刷新手账核对，不要直接重复替换。");
        void listRecoveries();
      } else {
        setDialogError(
          e instanceof RequestError ? e.message : "操作未完成，请稍后再试。",
        );
      }
    } finally {
      password = "";
      operating.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  const preview = selection?.phase === "ready" ? selection.preview : undefined;
  const replacing = action?.kind === "import" && !action.preview.can_restore;
  const title =
    action?.kind === "download"
      ? "下载旧手账"
      : replacing
        ? "替换当前手账？"
        : "恢复完整手账？";
  return (
    <details
      className="download-options backup-import"
      onToggle={(e) => {
        if (e.currentTarget.open && local) void listRecoveries();
      }}
    >
      <summary>
        <FolderUp aria-hidden="true" /> 导入完整手账
      </summary>
      {!local ? (
        <small>
          线上备份可恢复到本地客户端或 Docker。线上手账不支持直接导入。
        </small>
      ) : (
        <div className="backup-import-body">
          <small>选择完整 ZIP 备份，自动校验后就可以恢复。</small>
          <input
            ref={input}
            type="file"
            accept=".zip,application/zip"
            hidden
            aria-label="选择手账备份 ZIP"
            onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = "";
              if (file) void selectFile(file);
            }}
          />
          {!selection ? (
            <button
              type="button"
              className="backup-select"
              disabled={busy}
              onClick={() => input.current?.click()}
            >
              <FolderOpen aria-hidden="true" /> 选择备份 ZIP
            </button>
          ) : (
            <div className="backup-file">
              <FileArchive aria-hidden="true" />
              <div className="backup-file-name">
                <strong title={selection.file.name}>
                  {selection.file.name}
                </strong>
                <small>
                  {size(selection.file.size)} ·{" "}
                  {selection.phase === "checking"
                    ? "正在核对…"
                    : selection.phase === "ready"
                      ? "校验通过"
                      : "未通过校验"}
                </small>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => input.current?.click()}
              >
                重选
              </button>
              <button
                className="backup-clear"
                type="button"
                aria-label="移除所选备份"
                disabled={busy}
                onClick={clearSelection}
              >
                <X aria-hidden="true" />
              </button>
            </div>
          )}
          {selection?.phase === "checking" && (
            <small role="status">正在检查备份内容…</small>
          )}
          {selection?.phase === "error" && (
            <small role="alert" className="backup-error">
              {selection.error}
            </small>
          )}
          {preview && (
            <>
              <section className="backup-preview" aria-label="备份内容">
                <strong>
                  <CheckCircle2 aria-hidden="true" /> 备份校验通过
                </strong>
                <div>{dates(preview)}</div>
                <small>{counts(preview)}</small>
                {!preview.can_restore && (
                  <small>当前手账已有资料，选择替换前会请你确认。</small>
                )}
              </section>
              <button
                type="button"
                className="green"
                disabled={busy}
                onClick={() =>
                  openAction({ kind: "import", file: selection!.file, preview })
                }
              >
                {preview.can_restore ? "恢复手账" : "替换当前手账"}
              </button>
            </>
          )}
          {message && <small role="status">{message}</small>}
          {recoveries.length > 0 && (
            <details className="backup-recoveries">
              <summary>
                <History aria-hidden="true" /> 旧手账恢复备份{" "}
                <small>{recoveries.length}</small>
              </summary>
              <div className="backup-recovery-list">
                {recoveries.map((r) => (
                  <div className="backup-recovery-row" key={r.id}>
                    <div>
                      <strong>{recoveryDate(r)}</strong>
                      <small>{size(r.bytes)} · 本机恢复副本</small>
                    </div>
                    <button
                      type="button"
                      aria-label={"下载 " + recoveryDate(r) + " 的恢复备份"}
                      title="下载恢复备份"
                      disabled={busy}
                      onClick={() =>
                        openAction({ kind: "download", recovery: r })
                      }
                    >
                      <Download aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </div>
            </details>
          )}
          {recoveryError && (
            <button
              type="button"
              className="backup-retry"
              onClick={() => void listRecoveries()}
            >
              无法读取恢复备份，重试
            </button>
          )}
          <dialog
            ref={dialog}
            className="backup-confirm"
            aria-labelledby="backup-confirm-title"
            onCancel={(e) => {
              e.preventDefault();
              cancelAction();
            }}
          >
            {action && (
              <section>
                <h2 id="backup-confirm-title">{title}</h2>
                {action.kind === "import" ? (
                  <>
                    {replacing && (
                      <div className="backup-compare">
                        <strong>当前手账</strong>
                        <small>
                          {dates(action.preview.current)} ·{" "}
                          {action.preview.current.events} 条记录
                        </small>
                      </div>
                    )}
                    <div className="backup-compare">
                      <strong>备份中的手账</strong>
                      <small>
                        {dates(action.preview)} · {action.preview.events} 条记录
                      </small>
                    </div>
                    <p>
                      {replacing
                        ? "整本手账（记录、附件和目标）将被替换，不会合并。开始前会在本机保留一份可下载的恢复副本；现有助手连接将撤销，需重新授权。登录密码不变。"
                        : "恢复完整手账，不改变当前登录密码。"}
                    </p>
                  </>
                ) : (
                  <p>
                    {recoveryDate(action.recovery)} ·{" "}
                    {size(action.recovery.bytes)}
                    <br />
                    这是保存在本机的私有恢复副本。
                  </p>
                )}
                <form onSubmit={submit}>
                  <label>
                    当前登录密码
                    <input
                      name="password"
                      aria-label="当前登录密码"
                      type="password"
                      autoComplete="current-password"
                      required
                      disabled={busy}
                    />
                  </label>
                  {dialogError && (
                    <small className="backup-error" role="alert">
                      {dialogError}
                    </small>
                  )}
                  <div className="backup-confirm-actions">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={cancelAction}
                    >
                      取消
                    </button>
                    <button
                      className={replacing ? "backup-replace-confirm" : "green"}
                      type="submit"
                      disabled={busy}
                    >
                      {busy
                        ? "正在处理…"
                        : action.kind === "download"
                          ? "确认下载"
                          : replacing
                            ? "确认替换"
                            : "确认恢复"}
                    </button>
                  </div>
                </form>
              </section>
            )}
          </dialog>
        </div>
      )}
    </details>
  );
}
