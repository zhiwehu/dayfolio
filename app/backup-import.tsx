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
  already_restored?: boolean;
  restored_at?: number;
  restore_pending?: boolean;
  stage_id?: string;
  cancel_after?: number;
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
  | { kind: "download"; recovery: Recovery }
  | { kind: "cancel-hosted"; file: File };
const limit = 128 * 1024 * 1024;
const largeLocalLimit = 2 * 1024 ** 3 - 1;
const hostedLimit = 3 * 1024 * 1024;
function newRestoreTicket() {
  return btoa(
    String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))),
  )
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}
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
  if (code === "large_restore_not_empty")
    return "大容量备份只能恢复到全新的空手账。当前手账未变更；请使用空白实例。";
  if (code === "large_restore_ticket")
    return "大容量备份校验已过期，请重新选择 ZIP。";
  if (code === "restore_busy")
    return "上一次大容量备份校验正在进行或清理，请稍后重选。";
  if (code === "restore_size")
    return "本地大容量 ZIP 必须小于 2 GiB；请使用目录快照工具。";
  if (code === "restore_not_empty" || code === "restore_stale")
    return "当前手账已有变化，请重新核对备份再确认。";
  if (code === "restore_media_conflict")
    return "两份手账包含编号相同但内容不同的图片，无法安全替换。原手账未变更。";
  if (code === "restore_space") return "磁盘可用空间不足，原手账未变更。";
  if (code === "restore_recovery_failed")
    return "无法创建可恢复的旧手账备份（文件损坏或超过 128 MB），因此没有替换。";
  if (code === "restore_ticket") return "确认已过期，请重新输入密码。";
  if (code === "hosted_restore_pending")
    return "前一次导入尚未完成或正在等待安全清理。请核对备份或稍后清理。";
  if (code === "hosted_restore_size")
    return "线上单次恢复仅支持 3 MiB 以内、最多 64 个附件文件的完整 ZIP；更大备份请用电脑端或 Docker。";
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
  largeLocal = false,
) {
  const response = await fetch(
    (largeLocal ? "/api/local-large-restore/" : "/api/v1/backup/") + path,
    {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers,
      body,
      signal,
    },
  );
  const data = await response.json();
  if (!response.ok) {
    const code = data.error?.code || "";
    throw new RequestError(
      response.status,
      largeLocal && ["restore_not_empty", "restore_ticket"].includes(code)
        ? "large_" + code
        : code,
    );
  }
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
    staged = useRef<string | undefined>(undefined),
    listing = useRef<AbortController | undefined>(undefined),
    operating = useRef(false),
    mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      check.current?.abort();
      listing.current?.abort();
      void cancelStage();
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
  async function cancelStage() {
    const id = staged.current;
    staged.current = undefined;
    if (id)
      await request(
        "cancel",
        JSON.stringify({ stage_id: id }),
        jsonHeaders,
        undefined,
        true,
      ).catch(() => {});
  }
  function clearSelection() {
    check.current?.abort();
    check.current = undefined;
    void cancelStage();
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
      await cancelStage();
      if (controller.signal.aborted) return;
      if (file.size > (local ? largeLocalLimit : hostedLimit))
        throw new RequestError(
          413,
          local ? "restore_size" : "hosted_restore_size",
        );
      if (!file.size) throw new RequestError(422, "restore_integrity");
      const large = local && file.size > limit;
      const preview = await request(
        large ? "preview" : "import-preview",
        file,
        zipHeaders,
        controller.signal,
        large,
      );
      // A slow earlier response must never select the wrong archive or enable
      // its confirmation after replacement/cancellation.
      if (check.current !== controller || controller.signal.aborted) {
        if (large && preview.stage_id)
          void request(
            "cancel",
            JSON.stringify({ stage_id: preview.stage_id }),
            jsonHeaders,
            undefined,
            true,
          ).catch(() => {});
        return;
      }
      if (large) {
        if (
          !preview.can_restore ||
          !/^[a-f0-9]{64}$/.test(preview.stage_id || "") ||
          preview.bytes !== file.size
        )
          throw Error("large preview unconfirmed");
        staged.current = preview.stage_id;
      }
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
      if (current.kind === "cancel-hosted") {
        await request(
          "import-cancel",
          JSON.stringify({ password, confirm: true }),
          jsonHeaders,
        );
        password = "";
        if (mounted.current) {
          setAction(undefined);
          clearSelection();
          setMessage("未完成导入的专用临时文件已核对清理；可重新选择备份。");
        }
        return;
      }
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
        overwrite = local && !preview.can_restore;
      if (!local && !preview.can_restore)
        throw new RequestError(409, "restore_not_empty");
      if (preview.stage_id) {
        if (!local || !preview.can_restore)
          throw new RequestError(409, "large_restore_not_empty");
        restoreStarted = true;
        const receipt = await request(
          "restore",
          JSON.stringify({
            stage_id: preview.stage_id,
            sha256: preview.sha256,
            destination: preview.destination,
            password,
            confirm: true,
          }),
          jsonHeaders,
          undefined,
          true,
        );
        password = "";
        if (receipt.ok !== true || receipt.sha256 !== preview.sha256)
          throw Error("large restore receipt unconfirmed");
        staged.current = undefined;
        if (!mounted.current) return;
        clearSelection();
        setAction(undefined);
        setMessage("恢复成功！请核对恢复后的手账，并保留原始 ZIP。");
        await refresh().catch(() => undefined);
        return;
      }
      const authorization = await request(
        "import-authorize",
        JSON.stringify({
          sha256: preview.sha256,
          password,
          confirm: true,
          ...(!local ? { ticket: newRestoreTicket() } : {}),
          ...(overwrite
            ? { overwrite: true, destination: preview.destination }
            : {}),
        }),
        jsonHeaders,
      );
      password = "";
      if (authorization.already_restored) {
        clearSelection();
        setAction(undefined);
        setMessage(
          "这份备份已于此前恢复。当前手账可能已有后续记录，不会重复导入。",
        );
        await refresh().catch(() => undefined);
        return;
      }
      const ticket = authorization.ticket;
      if (typeof ticket !== "string" || !ticket)
        throw Error("restore authorization unconfirmed");
      restoreStarted = true;
      const receipt = await request("import-restore", file, {
        ...zipHeaders,
        "X-Dayfolio-Import-Ticket": ticket,
      });
      if (!local && (receipt.ok !== true || receipt.sha256 !== preview.sha256))
        throw Error("restore receipt unconfirmed");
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
        ([
          "restore_stale",
          "restore_not_empty",
          "large_restore_not_empty",
          "large_restore_ticket",
        ].includes(e.code) ||
          (current.preview.stage_id && e.status !== 401 && e.status < 500))
      ) {
        if (current.preview.stage_id) void cancelStage();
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
        setMessage(
          local
            ? "未能确认结果，请先刷新手账核对，不要直接重复恢复或替换。"
            : "未能确认结果。请重新选择同一 ZIP 核对恢复回执；不要更换备份或重复新建记录。",
        );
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
  const replacing =
    local &&
    action?.kind === "import" &&
    !action.preview.stage_id &&
    !action.preview.can_restore;
  const title =
    action?.kind === "download"
      ? "下载旧手账"
      : action?.kind === "cancel-hosted"
        ? "清理未完成的导入？"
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
      {
        <div className="backup-import-body">
          <small>
            {local
              ? "选择完整 ZIP，校验后确认恢复。大容量 ZIP（小于 2 GiB）只支持全新的空手账；128 MiB 以内仍支持替换。"
              : "线上只可恢复到完全空白的手账。不支持覆盖；完整 ZIP 不超过 3 MiB（最多 64 个附件文件，含缩略图）。更大备份请使用本地客户端或 Docker。"}
          </small>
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
            <small role="status">
              {local && selection.file.size > limit
                ? "正在将备份暂存本机并逐个核对附件，可能需要几分钟…"
                : "正在检查备份内容…"}
            </small>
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
                {preview.stage_id && (
                  <small>
                    大容量备份仅可恢复到空手账，校验结果五分钟内有效。
                  </small>
                )}
                {preview.already_restored && (
                  <small>此备份已恢复过，不会重复导入。</small>
                )}
                {!preview.can_restore && !preview.already_restored && (
                  <small>
                    {local
                      ? "当前手账已有资料，选择替换前会请你确认。"
                      : "线上手账并非完全空白，或已有未完成导入。不支持替换。"}
                  </small>
                )}
                {!local && preview.restore_pending && (
                  <small>
                    有未完成的导入。可在有效期内用同一 ZIP
                    及密码继续。过期后等待安全清理时间，再清理。
                  </small>
                )}
              </section>
              {((local && !preview.stage_id) ||
                (preview.can_restore && !preview.already_restored)) && (
                <button
                  type="button"
                  className="green"
                  disabled={busy}
                  onClick={() =>
                    openAction({
                      kind: "import",
                      file: selection!.file,
                      preview,
                    })
                  }
                >
                  {preview.can_restore ? "恢复手账" : "替换当前手账"}
                </button>
              )}
              {!local && preview.restore_pending && (
                <button
                  type="button"
                  className="backup-retry"
                  disabled={busy}
                  onClick={() =>
                    openAction({ kind: "cancel-hosted", file: selection!.file })
                  }
                >
                  清理过期未完成导入
                </button>
              )}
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
                ) : action.kind === "cancel-hosted" ? (
                  <p>
                    仅清理这次过期导入的专用临时文件；不删除已存在的手账或已恢复记录。若尚未到安全清理时间，将不会执行。
                  </p>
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
      }
    </details>
  );
}
