"use client";
import { useEffect, useState } from "react";
import {
  CheckCircle2,
  Copy,
  MessageCircleHeart,
  Plus,
  X,
  Clock3,
  ArrowLeft,
  RefreshCw,
} from "lucide-react";
import { api } from "./journal";

type Pairing = {
  id: string;
  name: string;
  expires: number;
  replace_grant_id?: string;
};
type Grant = {
  id: string;
  name: string;
  expires: number;
  revoked: boolean;
  revoked_at?: number;
  scopes: string[];
  last_used_at?: number;
};
function CopyButton({
  text,
  label,
  secret = false,
}: {
  text: string;
  label: string;
  secret?: boolean;
}) {
  const [feedback, setFeedback] = useState("");
  const [failed, setFailed] = useState(false);
  return (
    <div className="copy-action">
      <button
        type="button"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            setFailed(false);
            setFeedback(secret ? "已复制，只粘贴到助手的安全输入框" : "已复制");
          } catch {
            setFailed(true);
            setFeedback(
              secret
                ? "复制失败，请显示连接码后手动复制"
                : "复制失败，请手动复制",
            );
          }
        }}
      >
        <Copy aria-hidden="true" /> {label}
      </button>
      {feedback && <small aria-live="polite">{feedback}</small>}
      {failed && !secret && <code>{text}</code>}
    </div>
  );
}
export default function Connection({
  tokens,
  pairings = [],
  local,
  agentScript,
  agentContainer,
  agentConnectTool,
  agentPlatform,
  refresh,
}: {
  tokens: Grant[];
  pairings?: Pairing[];
  local: boolean;
  agentScript?: string;
  agentContainer?: boolean;
  agentConnectTool?: string;
  agentPlatform?: "windows";
  refresh: () => Promise<void>;
}) {
  const service = location.origin;
  const skill = service + "/skill.md";
  const manualPrompt = (label: string) =>
    `请连接或更新我的 Dayfolio 私人健康手账（${service}），助手名称：${label}。读取 ${skill} 获取最新规则。先检查你为这一站点和这个助手已保存的授权，若连接正常，不新增授权、不要求我输入连接码，只更新使用规则。若明确返回 401 或授权到期，立即停止同步与重试，告诉我需要重新授权，不得自动切换凭据。没有连接时，请打开你的安全凭据输入框让我填写 Dayfolio 生成的专用连接码（根地址 ${service}，API 根地址 ${service}/api/v1），不要从聊天索要、回显或记录连接码。若无安全凭据工具或无法访问该站点，明确告诉我。完成后只检查连接，不读写日记；已开启自动记录时保留原设置，未开启时询问我是否开启。自动记录开启后，按指南记录我已发生的生活事实和截图，自动对照每日目标，按我要求的时间或对话结束时复盘；如果我已允许漫画生成且你具备图像生成能力，在当天复盘后按 Skill 自动生成并登记漫画，不能重复生成或虚构事实；不重复写入，不记录计划与假设。若我明确重新授权，才验证新授权并恢复同步。`;
  const hostedPrompt = (label: string) =>
    `请连接或更新我的 Dayfolio 线上私人手账（${service}），助手名称：${label}。阅读同站 ${skill} 的线上配对规则。先检查你为此站和助手已安全保存的授权；有效就保留，只检查 /connection，不读写日记。${tokens.some((t) => t.name.trim() === label.trim() && !t.revoked && t.expires > Date.now()) ? "这个助手已有有效授权。如果本环境找不到旧凭据，停止，不发起新请求；请让我在旧助手卡片选择“重新连接”，发起明确的替换请求。" : `本次是我明确选择连接新助手，如果没有旧授权且能安全生成、持久保存随机凭据并发送 HTTPS 请求，按线上配对协议发起请求，仅告诉我 8 位配对编号及此站的授权页面 ${service}/settings#connection；等待我本人核对名称与编号后批准，再完成连接检查。`}无需使用我的 Mac，无需让我复制密钥。不能安全持久保存或调用工具时请如实说明，不要把凭据写入聊天、日志或普通文件，也不要让我开放电脑端口。连接成功后报告授权编号、权限和到期日；保留原自动记录偏好，未开启时才询问是否开启。已撤销、过期、拒绝、或旧配置丢失时，停止同步与重试，不自动重新配对或换用凭据；只有我明确重新授权才开始新请求。按 Skill 记录生活事实、原始截图、复盘和已授权漫画；不记录计划或重复内容。`;
  const [issued, setIssued] = useState<{
      id: string;
      token: string;
      name: string;
    }>(),
    [busy, setBusy] = useState(false),
    [name, setName] = useState(""),
    [notice, setNotice] = useState(""),
    [justRevoked, setJustRevoked] = useState<Grant>();
  const active = tokens.filter((t) => !t.revoked && t.expires > Date.now());
  const [waiting, setWaiting] = useState("");
  const [waitingUntil, setWaitingUntil] = useState(0);
  const [waitExpired, setWaitExpired] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [showWaitingHelp, setShowWaitingHelp] = useState(false);
  useEffect(() => {
    if (!waiting || waitExpired) return;
    const remaining = waitingUntil - Date.now();
    if (remaining <= 0) {
      setWaitExpired(true);
      return;
    }
    const deadline = setTimeout(() => setWaitExpired(true), remaining);
    const timer = setInterval(() => void refresh(), local ? 3000 : 5000);
    return () => {
      clearInterval(timer);
      clearTimeout(deadline);
    };
  }, [waiting, waitingUntil, waitExpired, refresh, local]);
  const [creating, setCreating] = useState(false),
    [showSecret, setShowSecret] = useState(false);
  const visibleGrants = active.filter((t) => t.id !== issued?.id);
  const duplicate = active.some((t) => t.name.trim() === name.trim());
  const replacementTarget = (p: Pairing) => {
    const selected =
      !local &&
      p.replace_grant_id &&
      active.find(
        (t) =>
          t.id === p.replace_grant_id &&
          t.name.trim() === p.name &&
          t.scopes.includes("journal:write"),
      );
    return selected &&
      !active.some((t) => t.id !== selected.id && t.name.trim() === p.name)
      ? selected
      : undefined;
  };
  const scopeLabels = (t?: Grant) =>
    [
      ["journal:write", "记录日记"],
      ["media:write", "添加图片"],
      ["journal:correct", "修正自己的新记录"],
      ["journal:read-summary", "查看获准的新记录日期摘要"],
    ]
      .filter(([scope]) => !t || t.scopes.includes(scope))
      .map(([, label]) => label)
      .join("、");
  const [waitingReplacement, setWaitingReplacement] = useState<Grant>();
  const reconnectPrompt = (t: Grant) =>
    `我明确选择重新连接 Dayfolio 线上私人手账（${service}）的助手 ${t.name}，原授权编号 ${t.id.slice(0, 8)}。此操作是我主动发起的重新授权，而不是自动换凭据。阅读同站 ${skill}。先核验你当前安全保存的旧凭据（如果存在）；如果有效只报告连接正常，不发起替换。如果旧凭据已丢失或在当前环境无法使用，且你能生成安全随机数、保存私有凭据及发送 HTTPS 请求，创建新的 32 字节随机秘密，按线上配对规则 POST /pairing/start，附加 replace_grant_id: "${t.id}"（这是我选择的旧授权标识，不是密钥）。仅告知我新请求前 8 位编号及授权页面 ${service}/settings#connection，等待我本人核对并明确批准替换。旧连接在我批准前不会被撤销。获批后用新秘密查询配对状态并核验 /connection，报告新授权编号、权限和到期日，不读写日记。新授权不扩大旧权限，也不能继承旧记录、回执、修正权或以前指定日期的摘要权限。不要自动换密钥补录旧消息，不要替我批准。若环境不具备安全凭据存储和访问能力，如实说明，停止；拒绝、过期、冲突或再次丢失凭据后不得自动重新发起。不要输出任何秘密，不需要 Mac 或开放电脑端口。`;
  const revokePrompt = (t: Grant) =>
    `Dayfolio 通知：我已${t.revoked ? "撤销" : "停止使用已到期的"} ${t.name} 的授权（编号 ${t.id.slice(0, 8)}，站点 ${service}）。如果你的当前连接匹配这个编号，请立即停止自动记录、复盘、媒体上传和重试，移除该旧连接的凭据配置，并告知我尚未同步的内容；不要换用其他密钥补写。只有我明确重新授权并验证新连接后才恢复。此通知不包含密钥，也不影响其他有效授权。`;
  const quote = (value: string) => "'" + value.replaceAll("'", "'\"'\"'") + "'";
  const quickPrompt = (label: string) => {
    const psQuote = (value: string) => "'" + value.replaceAll("'", "''") + "'";
    const windows = agentPlatform === "windows" && !!agentConnectTool;
    const command = windows
      ? "& " + psQuote(agentConnectTool!) + " --url " + psQuote(service)
      : agentConnectTool
        ? "DAYFOLIO_URL=" + quote(service) + " " + quote(agentConnectTool)
        : agentContainer
          ? "docker compose exec -T dayfolio node /app/scripts/connect-agent.mjs"
          : "DAYFOLIO_URL=" +
            quote(service) +
            " node " +
            quote(
              agentScript?.replace(/agent\.mjs$/, "connect-agent.mjs") ||
                "scripts/connect-agent.mjs",
            );
    const alias = windows ? psQuote(label) : quote(label);
    return `请连接或更新我的 Dayfolio 本地私人健康手账（${service}），助手名称：${label}。${windows ? "使用本机 PowerShell 执行以下 Windows 专用连接命令；不要把命令转换成其他平台的 shell 写法。" : ""}先确认已有授权的本机执行能力且可访问 /api/v1/health；云端无本机桥接时直接说明不能连接，不开放端口。读取 ${skill} 获取最新规则。如果已经为同一站点和助手配置过安全凭据，先核验现有连接，成功即保留，不重复授权。如果我明确选择了手动连接并生成新的连接码，请用已授权的本机安全凭据输入方式保存它（不要把码发到聊天或云端），并验证该连接；否则使用 Dayfolio 提供的本机连接工具（Docker 版确认正确的 Compose 项目）执行 ${command} connect ${alias}。若返回 pending，打开本机授权页面或告诉我地址，核对配对编号前 8 位，等待我在手账里允许连接，再执行同一条 ${command} connect ${alias}；返回 connected 后即完成。不要索要、读取或回显密钥，不要在连接检查时读写日记。若现有授权已撤销、过期或命令要求重新授权，停止同步与重试并告诉我，不得自动忘记连接、更换凭据或重新配对；只有我明确重新授权后再按指南操作。后续使用 ${command} api ${alias} METHOD PATH（JSON 从标准输入传入，写入时把幂等键作为 PATH 之后的参数；附件按指南使用 upload）或 ${command} mcp ${alias}；已有手动连接则保留原通道。连接正常后只报告授权编号、权限、到期日；已开启自动记录时保留原设置，未开启时询问我是否开启。自动记录开启后，按指南记录我已发生的生活事实和截图，自动对照每日目标，按我要求的时间或对话结束时复盘；如果我已允许漫画生成且你具备图像生成能力，在当天复盘后按 Skill 自动生成并登记漫画，不能重复生成或虚构事实；不重复写入，不记录计划与假设。若你没有本机程序执行能力，且安全凭据通道无法访问本机服务，请直接告诉我本地版不受支持；不要让我生成连接码、开放端口或重复尝试。我可以自行选择线上版。若工具不兼容，请说明，不能绕过批准。`;
  };
  const connectionPrompt = (label: string) =>
    local ? quickPrompt(label) : hostedPrompt(label);
  async function prepareQuick(label: string, replacement?: Grant) {
    const prompt = replacement
      ? reconnectPrompt(replacement)
      : connectionPrompt(label);
    setName(label);
    setNotice("");
    setJustRevoked(undefined);
    setWaitingReplacement(replacement);
    setWaiting(prompt);
    setWaitingUntil(Date.now() + 5 * 60000);
    setWaitExpired(false);
    setCopyFailed(false);
    setShowWaitingHelp(false);
    try {
      await navigator.clipboard.writeText(prompt);
    } catch {
      setCopyFailed(true);
    }
    await refresh();
  }
  async function decidePairing(p: Pairing, approve: boolean) {
    if (busy) return;
    const target = replacementTarget(p);
    if (approve && p.replace_grant_id && !target) return;
    if (
      !local &&
      approve &&
      !confirm(
        "确认助手告诉你的名称和编号是 " +
          p.name +
          " · " +
          p.id.slice(0, 8) +
          "？" +
          (target
            ? "将明确替换旧授权 " +
              target.name +
              " · " +
              target.id.slice(0, 8) +
              "。批准后旧授权立即停止，已有日记保留。"
            : "仅允许你刚刚发起的请求。"),
      )
    )
      return;
    setBusy(true);
    try {
      await api("pairing/" + (approve ? "approve" : "deny"), {
        id: p.id,
        ...(approve && target ? { replace_grant_id: target.id } : {}),
      });
      setNotice(
        approve
          ? target
            ? "已允许重新连接，旧授权已停止。回到助手的聊天窗口，完成连接检查。"
            : "已允许连接。回到助手的聊天窗口，完成连接检查。"
          : "已拒绝连接请求。",
      );
      if (approve) {
        setWaiting("");
        setWaitingReplacement(undefined);
        setCreating(false);
        setName("");
      }
      await refresh();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "授权失败");
    } finally {
      setBusy(false);
    }
  }
  async function authorize(label: string) {
    if (busy || issued) return;
    setBusy(true);
    setNotice("");
    try {
      const result = await api("tokens", {
        name: label,
        unique_name: true,
        days: 30,
        scopes: [
          "journal:write",
          "media:write",
          "journal:correct",
          "journal:read-summary",
        ],
      });
      setIssued({ ...result, name: label });
      setShowSecret(false);
      setName("");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "授权失败");
    } finally {
      try {
        await refresh();
      } finally {
        setBusy(false);
      }
    }
  }
  async function revoke(t: Grant) {
    if (
      busy ||
      !confirm("确定断开 " + t.name + "？它会停止记录，已有日记不会被删除。")
    )
      return;
    setBusy(true);
    try {
      const result = await api("tokens/" + t.id, {}, "DELETE");
      if (issued?.id === t.id) setIssued(undefined);
      setJustRevoked({
        ...t,
        revoked: true,
        revoked_at: result.revoked_at ?? Date.now(),
      });
      setNotice("助手已断开");
      await refresh();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "撤销失败，请重试");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="agent-connect">
      {active.length === 0 && !waiting && !issued && !creating && (
        <div className="connection-welcome">
          <span className="connection-welcome-icon">
            <MessageCircleHeart aria-hidden="true" />
          </span>
          <div>
            <strong>边聊边记，不用填表</strong>
            <p>连接常用的 AI 助手，把你分享的生活点滴记进手账。</p>
          </div>
          <div className="connection-example" aria-label="记录示例">
            <span>你：刚喝了 300 毫升水</span>
            <span>助手：已帮你记下 💧</span>
          </div>
        </div>
      )}
      {justRevoked && (
        <section className="revoked-notice" aria-label="撤销授权通知">
          <strong>
            <CheckCircle2 aria-hidden="true" /> {justRevoked.name} 已断开
          </strong>
          <small>
            这个助手已不能继续记录。你可以复制通知给它，提醒它停止同步。
          </small>
          <CopyButton text={revokePrompt(justRevoked)} label="复制撤销通知" />
          <button type="button" onClick={() => setJustRevoked(undefined)}>
            关闭提示
          </button>
        </section>
      )}
      {pairings.length > 0 && (
        <section className="pairing-guide" aria-label="等待确认的连接请求">
          <h3>有新的连接请求</h3>
          <p>
            确认名称和编号与助手告诉你的相同，再点击允许。请勿批准陌生请求。
          </p>
          {pairings.map((p) => {
            const target = replacementTarget(p);
            return (
              <section key={p.id} className="pair-step">
                <span className="pair-number" aria-hidden="true">
                  ✓
                </span>
                <div>
                  <strong>
                    {p.name} · {p.id.slice(0, 8)}
                  </strong>
                  {p.replace_grant_id ? (
                    <small>
                      {target
                        ? "替换旧授权 " +
                          target.name +
                          " · " +
                          target.id.slice(0, 8) +
                          "。批准后旧授权立即停止，日记保留；新授权：" +
                          scopeLabels(target) +
                          "（30 天）。"
                        : "旧授权 " +
                          p.replace_grant_id.slice(0, 8) +
                          " 已失效、不匹配或有重复同名连接，请拒绝此请求并重新选择。"}
                    </small>
                  ) : (
                    <small>
                      5 分钟内确认 · 允许记录、添加图片和查看有限摘要（30 天）
                    </small>
                  )}
                  <div className="pair-actions">
                    <button
                      type="button"
                      className="green"
                      disabled={busy || (!!p.replace_grant_id && !target)}
                      onClick={() => decidePairing(p, true)}
                    >
                      {p.replace_grant_id ? "允许替换并连接" : "允许连接"}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => decidePairing(p, false)}
                    >
                      拒绝
                    </button>
                  </div>
                </div>
              </section>
            );
          })}
        </section>
      )}
      {visibleGrants.length > 0 && (
        <div className="grant-list">
          <div className="grant-list-heading">
            <strong>
              我的助手 <span>{visibleGrants.length}</span>
            </strong>
            <small>复制连接文字，发给对应助手即可检查或更新。</small>
          </div>
          {visibleGrants.map((t) => (
            <article className="grant grant-card" key={t.id}>
              <div className="grant-identity">
                <span className="grant-avatar">
                  <MessageCircleHeart aria-hidden="true" />
                </span>
                <div className="grant-name">
                  <span className="grant-title">
                    <strong>{t.name}</strong>
                    <span
                      className={
                        "grant-status" + (t.last_used_at ? " used" : "")
                      }
                    >
                      {!t.scopes.includes("journal:write")
                        ? "只读授权"
                        : t.last_used_at
                          ? "已记录"
                          : "已授权 · 待首次记录"}
                    </span>
                  </span>
                  <small>
                    {t.last_used_at
                      ? "最近记录 " +
                        new Date(t.last_used_at).toLocaleString("zh-CN", {
                          timeZone: "Asia/Shanghai",
                          month: "numeric",
                          day: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                        })
                      : t.scopes.includes("journal:write")
                        ? "回到助手的聊天窗口，试着记录一件小事。"
                        : "只允许查看摘要。"}
                  </small>
                </div>
              </div>
              <div className="grant-actions">
                <div className="grant-reconnect">
                  <CopyButton
                    text={connectionPrompt(t.name)}
                    label="复制连接文字"
                  />
                  {!local && t.scopes.includes("journal:write") && (
                    <button
                      className="grant-reconnect-button"
                      type="button"
                      disabled={busy}
                      onClick={() => void prepareQuick(t.name, t)}
                    >
                      重新连接
                    </button>
                  )}
                </div>
                <button
                  className="grant-disconnect"
                  type="button"
                  disabled={busy}
                  aria-label={"断开 " + t.name + " " + t.id.slice(0, 8)}
                  onClick={() => revoke(t)}
                >
                  断开
                </button>
              </div>
              <details className="grant-info">
                <summary>连接详情</summary>
                <small>
                  编号 {t.id.slice(0, 8)} ·{" "}
                  {t.scopes.includes("journal:write") ? "可记录" : "只读或受限"}{" "}
                  ·{" "}
                  {new Date(t.expires).toLocaleDateString("zh-CN", {
                    timeZone: "Asia/Shanghai",
                  })}{" "}
                  到期
                </small>
              </details>
            </article>
          ))}
        </div>
      )}
      {notice && !justRevoked && (
        <div className="connection-notice" role="status">
          <span>{notice}</span>
          <button
            type="button"
            aria-label="关闭连接提示"
            onClick={() => setNotice("")}
          >
            <X aria-hidden="true" />
          </button>
        </div>
      )}
      {waiting ? (
        <section
          className="pairing-guide pairing-waiting"
          aria-label="等待智能体发起请求"
        >
          <div className="pairing-wait-title">
            <span className="grant-avatar">
              <MessageCircleHeart aria-hidden="true" />
            </span>
            <div>
              <h3>连接 {name}</h3>
              <small>完成下面两步，就可以边聊边记。</small>
            </div>
          </div>
          <div className="pairing-wait-step">
            <span className="pair-number">1</span>
            <div>
              <strong>{copyFailed ? "复制连接文字" : "连接文字已复制"}</strong>
              <p>打开 {name} 的聊天窗口，粘贴文字并发送。</p>
              <CopyButton text={waiting} label="再次复制" />
              {copyFailed && (
                <textarea readOnly value={waiting} aria-label="接入指令" />
              )}
            </div>
          </div>
          <div className="pairing-wait-step">
            <span className="pair-number">2</span>
            <div>
              <strong>回到这里，确认连接</strong>
              <p>
                {waitingReplacement
                  ? "核对新请求编号及旧授权 " +
                    waitingReplacement.id.slice(0, 8) +
                    "，确认替换后旧连接才会停止。"
                  : "看到助手的请求后，核对编号并允许连接。"}
              </p>
              <div className="pairing-wait-status" role="status">
                <Clock3 aria-hidden="true" />
                <span>
                  {waitExpired
                    ? "自动检查已暂停，请刷新核对或重新发起。"
                    : "等待 " + name + " 发起请求 · 自动检查"}
                </span>
                <button
                  type="button"
                  aria-label="刷新连接状态"
                  onClick={() => refresh()}
                >
                  <RefreshCw aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
          {
            <div className="pairing-wait-help">
              <button
                type="button"
                aria-expanded={showWaitingHelp}
                onClick={() => setShowWaitingHelp(!showWaitingHelp)}
              >
                助手说无法连接？
              </button>
              {showWaitingHelp && (
                <p>
                  {local
                    ? "本地手账需要助手能在这台电脑上运行连接工具，或者直接安全访问本机服务。如果它两种方式都不支持，请停止尝试。可以选择线上版手账（需重新授权），或改用支持本机连接的助手。不必生成连接码，也不必开放端口。"
                    : "线上连接仍需要助手能安全保存凭据并调用线上手账。如果助手无法做到，先停止尝试，换支持的助手；不要把连接码发到聊天里。重新连接也不保证助手能在下次环境重置后保存凭据。"}
                </p>
              )}
            </div>
          }
          <button
            className="pairing-back"
            type="button"
            onClick={() => {
              setWaiting("");
              setWaitingReplacement(undefined);
              setCreating(false);
              setName("");
            }}
          >
            <ArrowLeft aria-hidden="true" /> 返回
          </button>
        </section>
      ) : issued ? (
        <div className="pairing-guide">
          <h3>连接助手</h3>
          <small>连接有效期 30 天，可随时断开。</small>
          <section className="pair-step">
            <span className="pair-number" aria-hidden="true">
              1
            </span>
            <div>
              <strong>复制文字，发给助手</strong>
              <p>打开你常用的 AI 聊天，把这段文字粘贴给它。</p>
              <CopyButton
                text={
                  local ? quickPrompt(issued.name) : manualPrompt(issued.name)
                }
                label="复制连接文字"
              />
            </div>
          </section>
          <section className="pair-step">
            <span className="pair-number" aria-hidden="true">
              2
            </span>
            <div>
              <strong>在安全输入框填写连接码</strong>
              <p>
                等助手打开安全输入框，再复制下方连接码填入。不要把连接码发到聊天里；只显示这一次。
              </p>
              <div className="pair-key">
                <code>{showSecret ? issued.token : "••••••••••••"}</code>
                <button
                  type="button"
                  onClick={() => setShowSecret(!showSecret)}
                >
                  {showSecret ? "隐藏" : "显示"}
                </button>
              </div>
              <div className="pair-actions">
                <CopyButton text={issued.token} label="复制连接码" secret />
              </div>
            </div>
          </section>
          <small>
            如果助手没有安全输入框，就先停止连接。可查看下方连接帮助。
          </small>
          <button
            className="green"
            type="button"
            onClick={() => {
              setIssued(undefined);
              setShowSecret(false);
              setCreating(false);
              setNotice("已经准备好连接，等助手确认后就能开始记录。");
            }}
          >
            已完成，收起连接码
          </button>
        </div>
      ) : creating ? (
        <form
          className="pairing-guide"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim() && !duplicate) {
              void prepareQuick(name.trim());
            }
          }}
        >
          <label>
            给助手起个名字
            <input
              required
              maxLength={60}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：ChatGPT、Grok Bot"
            />
          </label>
          <small>
            {duplicate
              ? "已有同名授权，请选择不同名称。"
              : "允许助手记录日记、添加图片、修改自己的记录和查看有限的日记摘要（30 天）。它不能删除、导出或查看原图。"}
          </small>
          <div className="pair-actions">
            <button
              className="green"
              disabled={busy || !name.trim() || duplicate}
            >
              {busy ? "准备中…" : "复制连接文字"}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setCreating(false);
                setName("");
              }}
            >
              取消
            </button>
          </div>
          <>
            <small>
              {local
                ? "本地版需要助手能在这台电脑运行连接工具。若助手仅支持在线服务，可选择线上版。"
                : "线上版不需要电脑开机；助手需要能安全保存自己的凭据。"}
            </small>
            <details className="manual-connect">
              <summary>助手无法自动连接？</summary>
              <button
                type="button"
                disabled={busy || !name.trim() || duplicate}
                onClick={() => authorize(name.trim())}
              >
                使用连接码
              </button>
            </details>
          </>
        </form>
      ) : (
        <button
          className={
            "connect-new " +
            (visibleGrants.length ? "connect-add-another" : "green")
          }
          disabled={busy}
          type="button"
          onClick={() => {
            setName(active.length ? "" : "对话助手");
            setCreating(true);
            setNotice("");
          }}
        >
          <Plus aria-hidden="true" /> 连接新助手
        </button>
      )}
      <details className="connection-advanced">
        <summary>连接遇到问题？</summary>
        <div className="connection-advanced-body">
          <p>
            请把上面的连接文字再次发给助手，让它检查连接。不要把连接码发到普通聊天，不需要重新创建连接。
          </p>
          {local && (
            <p>
              请保持安装手账的电脑开机。若助手不能在电脑上运行连接工具，也不能安全访问本机服务，就无法使用本地版。此时请选择支持本地连接的助手，或者使用线上版，不需要开放电脑端口。
            </p>
          )}
          <p>
            如果连接已经失效，可断开旧连接后重新添加助手。已有手账不会丢失。
          </p>
          <a href="/skill.md">开发者接入说明</a>
        </div>
      </details>
    </div>
  );
}
