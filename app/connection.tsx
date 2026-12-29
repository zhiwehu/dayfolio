"use client";
import { useEffect, useState } from "react";
import { Bell, CheckCircle2, Computer, Globe, Plus } from "lucide-react";
import { api } from "./journal";

type Pairing = { id: string; name: string; expires: number };
type Grant = {
  id: string;
  name: string;
  expires: number;
  revoked: boolean;
  revoked_at?: number;
  scopes: string[];
  last_used_at?: number;
};
const checkPrompt =
  "请用已配置的 Dayfolio 连接调用 check_connection，或用现有凭据请求 GET /api/v1/connection。只告诉我授权编号前 8 位、是否有日记写入权限和到期日。不要发送密钥，不要读写日记。如果没配置，请告诉我缺哪一步。";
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
            setFeedback(secret ? "已复制，请仅粘贴到安全凭据输入框" : "已复制");
          } catch {
            setFailed(true);
            setFeedback(
              secret
                ? "复制失败，请显示密钥后手动复制"
                : "复制失败，请手动复制",
            );
          }
        }}
      >
        {label}
      </button>
      {feedback && <small aria-live="polite">{feedback}</small>}
      {failed && !secret && <code>{text}</code>}
    </div>
  );
}
function Prompt({ text, label }: { text: string; label: string }) {
  const [feedback, setFeedback] = useState("");
  return (
    <div className="guide">
      <p>{text}</p>
      <button
        type="button"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            setFeedback("已复制，不含密钥");
          } catch {
            setFeedback("请手动复制上方指令");
          }
        }}
      >
        {label}
      </button>
      {feedback && <small aria-live="polite">{feedback}</small>}
    </div>
  );
}
export default function Connection({
  tokens,
  pairings = [],
  local,
  agentScript,
  agentContainer,
  refresh,
}: {
  tokens: Grant[];
  pairings?: Pairing[];
  local: boolean;
  agentScript?: string;
  agentContainer?: boolean;
  refresh: () => Promise<void>;
}) {
  const service = location.origin;
  const skill = service + "/skill.md";
  const connectionMode = local
    ? agentContainer
      ? "本机 Docker 版"
      : "本机 Node 版"
    : "远程 HTTPS 版";
  const transport = local
    ? agentContainer
      ? "优先使用同机 HTTP API；支持 stdio MCP 时可在 Dayfolio 容器内运行 MCP，无需宿主机安装 Node。"
      : "优先使用同机 HTTP API 或项目的本地 stdio MCP。"
    : "优先使用已授权的 HTTPS HTTP API；MCP 客户端也可连接此 HTTPS 地址。不要配置为 localhost。";
  const setupPrompt = `请按 Dayfolio 接入指南 ${skill} 帮我配置连接。我使用${connectionMode}，服务根地址 ${service}（API 根地址 ${service}/api/v1）。${transport}${local ? "本机回环地址仅在运行 Dayfolio 的电脑上可访问；如果你在远程云端且没有授权的本机桥接，请明确说明无法连接，不要要求开放端口。" : ""}请提供安全的凭据设置方式，不在聊天中索取或回显密钥；配置后只检查连接，不读写日记，确认成功后再询问我是否启用自动记录。授权撤销或到期（HTTP 401）时停止同步及重试并通知我。`;
  const routine = `请按 Dayfolio 规则（MCP 自带，HTTP 见 ${skill}）自动记录本对话中我已做的事，对照目标，收尾时写复盘。`;
  const [issued, setIssued] = useState<{ id: string; token: string }>(),
    [busy, setBusy] = useState(false),
    [name, setName] = useState(""),
    [notice, setNotice] = useState(""),
    [justRevoked, setJustRevoked] = useState<Grant>();
  const active = tokens.filter((t) => !t.revoked && t.expires > Date.now());
  const [waiting, setWaiting] = useState("");
  const [copyFailed, setCopyFailed] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void refresh(), 3000);
    return () => clearInterval(timer);
  }, [waiting, refresh]);
  const [creating, setCreating] = useState(false),
    [showSecret, setShowSecret] = useState(false);
  const visibleGrants = active.filter((t) => t.id !== issued?.id);
  const duplicate = active.some((t) => t.name.trim() === name.trim());
  const inactive = tokens
    .filter((t) => t.revoked || t.expires <= Date.now())
    .slice()
    .reverse();
  const revokePrompt = (t: Grant) =>
    `Dayfolio 通知：我已${t.revoked ? "撤销" : "停止使用已到期的"} ${t.name} 的授权（编号 ${t.id.slice(0, 8)}，站点 ${service}）。如果你的当前连接匹配这个编号，请立即停止自动记录、复盘、媒体上传和重试，移除该旧连接的凭据配置，并告知我尚未同步的内容；不要换用其他密钥补写。只有我明确重新授权并验证新连接后才恢复。此通知不包含密钥，也不影响其他有效授权。`;
  const quote = (value: string) => "'" + value.replaceAll("'", "'\"'\"'") + "'";
  const quickPrompt = (label: string) => {
    const command = agentContainer
      ? "docker compose exec -T dayfolio node /app/scripts/connect-agent.mjs"
      : "DAYFOLIO_URL=" +
        quote(service) +
        " node " +
        quote(
          agentScript?.replace(/agent\.mjs$/, "connect-agent.mjs") ||
            "scripts/connect-agent.mjs",
        );
    const alias = quote(label);
    return `请连接我的 Dayfolio 本地私人健康手账（${service}）。先确认你具备已授权的本机执行能力、可访问 /api/v1/health；云端无本机桥接时直接说明不能连接，不开放端口。读取 ${skill}。在本机 Dayfolio 项目目录（Docker 版先确认正确的 Compose 项目）执行 ${command} start ${alias}。请打开返回的本机授权页面（无法打开就给我地址），报告配对编号前 8 位，等待我在私人手账里点击允许连接；我确认后执行 ${command} finish ${alias}。不要索要、读取或回显密钥，不要在连接检查时读写日记。成功后仅报告授权编号、权限、到期日并询问是否开启自动记录。后续使用 ${command} api ${alias} METHOD PATH（JSON 从标准输入传入，写入时把幂等键作为 PATH 之后的参数；附件按指南使用 upload）或 ${command} mcp ${alias}；HTTP 401 时立即停止同步与重试并通知我，不得换用其他凭据。若本机执行未获授权或工具不兼容，请说明，不能绕过批准。`;
  };
  async function prepareQuick(label: string) {
    const prompt = quickPrompt(label);
    setWaiting(prompt);
    setCopyFailed(false);
    try {
      await navigator.clipboard.writeText(prompt);
    } catch {
      setCopyFailed(true);
    }
    await refresh();
  }
  async function decidePairing(p: Pairing, approve: boolean) {
    if (busy) return;
    setBusy(true);
    try {
      await api("pairing/" + (approve ? "approve" : "deny"), { id: p.id });
      setNotice(
        approve
          ? "已允许连接。请告诉智能体完成连接检查；尚未开启自动记录。"
          : "已拒绝连接请求。",
      );
      if (approve) {
        setWaiting("");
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
      setIssued(result);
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
      !confirm(
        "确认撤销 " +
          t.name +
          "（" +
          t.id.slice(0, 8) +
          "）？旧密钥立即失效，已有日记会保留。助手下次请求会收到授权失效反馈；也可复制通知主动告知助手。",
      )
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
      setNotice("已撤销该授权");
      await refresh();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "撤销失败，请重试");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="agent-connect">
      <div className="connection-mode">
        <span className="connection-mode-icon">
          {local ? (
            <Computer aria-hidden="true" />
          ) : (
            <Globe aria-hidden="true" />
          )}
        </span>
        <div>
          <strong>{connectionMode}</strong>
          <small>
            {local
              ? "零云服务 · 数据保存在这台电脑"
              : "私有 HTTPS · 手机与远程助手可访问"}
          </small>
        </div>
      </div>
      <p className="connection-intro">
        连接一次，助手就可以在对话中帮你记录生活。{transport}
      </p>
      {local && (
        <small className="connection-local-note">
          远程云端助手无法直接访问本机回环地址。如需跨设备使用，请配置受信任的私有
          HTTPS 服务或已授权的本机桥接，不要直接开放本地端口。
        </small>
      )}
      {justRevoked && (
        <section className="revoked-notice" aria-label="撤销授权通知">
          <strong>
            <CheckCircle2 aria-hidden="true" /> {justRevoked.name} 的授权已撤销
          </strong>
          <small>
            旧授权的后续请求会立即被拒绝。Dayfolio
            无法主动给未连接的聊天助手发消息，可复制以下无密钥通知给它。
          </small>
          <CopyButton text={revokePrompt(justRevoked)} label="复制撤销通知" />
          <button type="button" onClick={() => setJustRevoked(undefined)}>
            关闭提示
          </button>
        </section>
      )}
      {local && pairings.length > 0 && (
        <section className="pairing-guide" aria-label="等待确认的连接请求">
          <h3>有新的连接请求</h3>
          <p>核对智能体名称与它返回的编号。仅批准你刚刚发起的请求。</p>
          {pairings.map((p) => (
            <section key={p.id} className="pair-step">
              <span className="pair-number" aria-hidden="true">
                ✓
              </span>
              <div>
                <strong>
                  {p.name} · {p.id.slice(0, 8)}
                </strong>
                <small>
                  5 分钟内有效 · 30 天授权 ·
                  记录、上传图片、修正自身记录、查看有限摘要
                </small>
                <div className="pair-actions">
                  <button
                    type="button"
                    className="green"
                    disabled={busy}
                    onClick={() => decidePairing(p, true)}
                  >
                    允许连接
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
          ))}
        </section>
      )}
      {visibleGrants.length > 0 && (
        <div className="grant-list">
          <strong>已授权智能体 · {visibleGrants.length}</strong>
          {visibleGrants.map((t) => (
            <div className="between grant" key={t.id}>
              <div>
                <span className="grant-title">
                  <strong>{t.name}</strong>
                  <span
                    className={"grant-status" + (t.last_used_at ? " used" : "")}
                  >
                    {t.last_used_at ? "有写入记录" : "等待首次同步"}
                  </span>
                </span>
                <small>
                  {t.id.slice(0, 8)} ·{" "}
                  {t.scopes.includes("journal:write") ? "可记录" : "只读或受限"}{" "}
                  ·{" "}
                  {new Date(t.expires).toLocaleDateString("zh-CN", {
                    timeZone: "Asia/Shanghai",
                  })}{" "}
                  到期
                </small>
                {t.last_used_at && (
                  <small>
                    最近写请求{" "}
                    {new Date(t.last_used_at).toLocaleString("zh-CN", {
                      timeZone: "Asia/Shanghai",
                    })}
                  </small>
                )}
              </div>
              <button
                type="button"
                disabled={busy}
                aria-label={"撤销 " + t.name + " " + t.id.slice(0, 8)}
                onClick={() => revoke(t)}
              >
                撤销
              </button>
            </div>
          ))}
        </div>
      )}
      {waiting ? (
        <section className="pairing-guide" aria-label="等待智能体发起请求">
          <h3>让 {name} 连接手账</h3>
          <p>
            {copyFailed
              ? "请复制下方指令发给智能体。"
              : "接入指令已复制，发给智能体即可。"}{" "}
            不含密钥。
          </p>
          <div className="pair-actions">
            <CopyButton text={waiting} label="再次复制接入指令" />
            <button type="button" onClick={() => refresh()}>
              刷新连接请求
            </button>
          </div>
          {copyFailed && (
            <textarea readOnly value={waiting} aria-label="接入指令" />
          )}
          <small>
            等待智能体通过本机执行发起请求；上方自动刷新。核对编号后点击「允许连接」。
          </small>
          <button
            type="button"
            onClick={() => {
              setWaiting("");
              setCreating(false);
              setName("");
            }}
          >
            取消等待
          </button>
        </section>
      ) : issued ? (
        <div className="pairing-guide">
          <h3>连接新智能体</h3>
          <small>授权编号 {issued.id.slice(0, 8)} · 有效期 30 天</small>
          <section className="pair-step">
            <span className="pair-number" aria-hidden="true">
              1
            </span>
            <div>
              <strong>让助手开始配置</strong>
              <p>复制接入指令，发给你要连接的智能体。指令不包含密钥。</p>
              <CopyButton text={setupPrompt} label="复制接入指令" />
            </div>
          </section>
          <section className="pair-step">
            <span className="pair-number" aria-hidden="true">
              2
            </span>
            <div>
              <strong>安全填写专用密钥</strong>
              <p>
                将密钥填入智能体提供的安全凭据输入框，而不是聊天。密钥仅显示一次。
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
                <CopyButton text={issued.token} label="复制密钥" secret />
                <CopyButton text={location.origin} label="复制服务地址" />
              </div>
            </div>
          </section>
          <button
            className="green"
            type="button"
            onClick={() => {
              setIssued(undefined);
              setShowSecret(false);
              setCreating(false);
              setNotice("授权已建立，等待助手首次同步。");
            }}
          >
            已保存，隐藏密钥
          </button>
        </div>
      ) : creating ? (
        <form
          className="pairing-guide"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim() && !duplicate) {
              if (local) void prepareQuick(name.trim());
              else void authorize(name.trim());
            }
          }}
        >
          <label>
            智能体名称
            <input
              required
              maxLength={60}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：ChatGPT / Codex"
            />
          </label>
          <small>
            {duplicate
              ? "已有同名授权，请选择不同名称。"
              : "有效期 30 天。允许记录、上传图片、修正自己的记录和查看已记录日期的摘要，不允许删除、导出或读取原图。"}
          </small>
          <div className="pair-actions">
            <button
              className="green"
              disabled={busy || !name.trim() || duplicate}
            >
              {busy ? "正在生成…" : local ? "复制免密接入指令" : "生成连接密钥"}
            </button>
            {local && (
              <button
                type="button"
                disabled={busy || !name.trim() || duplicate}
                onClick={() => authorize(name.trim())}
              >
                生成连接密钥
              </button>
            )}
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
        </form>
      ) : (
        <button
          className="green connect-new"
          disabled={busy}
          type="button"
          onClick={() => {
            setName(active.length ? "" : "对话助手");
            setCreating(true);
            setNotice("");
          }}
        >
          <Plus aria-hidden="true" /> 连接新智能体
        </button>
      )}
      {notice && !justRevoked && <small aria-live="polite">{notice}</small>}
      {inactive.length > 0 && (
        <details className="grant-history">
          <summary>
            <Bell aria-hidden="true" /> 已失效授权 · {inactive.length}
          </summary>
          <p>
            已撤销或到期的助手会在下次调用时收到明确失效反馈；此处可复制通知主动告知，无需重新生成密钥。
          </p>
          {inactive.map((t) => (
            <div className="inactive-grant" key={t.id}>
              <div className="grant-title">
                <strong>{t.name}</strong>
                <span className="grant-status ended">
                  {t.revoked ? "已撤销" : "已到期"}
                </span>
              </div>
              <small>
                {t.id.slice(0, 8)} ·{" "}
                {t.revoked
                  ? t.revoked_at
                    ? new Date(t.revoked_at).toLocaleString("zh-CN", {
                        timeZone: "Asia/Shanghai",
                      })
                    : "撤销时间未记录"
                  : new Date(t.expires).toLocaleDateString("zh-CN", {
                      timeZone: "Asia/Shanghai",
                    })}
              </small>
              <CopyButton text={revokePrompt(t)} label="复制失效通知" />
            </div>
          ))}
        </details>
      )}
      <details className="connection-advanced">
        <summary>高级设置与接入说明</summary>
        <div className="connection-advanced-body">
          <p>
            每位助手单独授权。仅能聊天的助手需要额外的连接工具。
            {local &&
              "本地默认使用免复制密钥的配对工具；手动生成密钥仅用于兼容旧客户端。"}
          </p>
          <p>
            读取 <a href="/skill.md">接入指南</a> 或{" "}
            <a href="/openapi.yaml">OpenAPI</a>。
          </p>
          <Prompt text={setupPrompt} label="复制首次接入指令" />
          <details>
            <summary>本地 MCP / HTTP API 配置</summary>
            <p>
              <strong>HTTP API（优先）</strong>：<code>{service}/api/v1</code>
              。客户端应在安全凭据配置中保存站点根地址及 Bearer
              专用密钥；首次仅验证 GET /connection，不写日记。
            </p>
            {local && (
              <p>
                本机地址仅限同一台电脑。远程助手需要经授权的本机桥接或私有 HTTPS
                服务。
              </p>
            )}
            {agentContainer ? (
              <p>
                <strong>可选 MCP（Docker）</strong>：支持 stdio MCP
                的本地客户端可启动{" "}
                <code>
                  docker compose -f &lt;项目路径&gt;/compose.yaml exec -T -e
                  DAYFOLIO_URL -e DAYFOLIO_TOKEN dayfolio node
                  /app/scripts/agent.mjs
                </code>
                。
              </p>
            ) : (
              <p>
                <strong>可选 MCP（Node）</strong>：仅在运行 MCP
                的电脑上安装了项目及依赖时，添加 stdio MCP，命令{" "}
                <code>node</code>，参数{" "}
                {agentScript ? (
                  <code>{agentScript}</code>
                ) : (
                  "项目中 scripts/agent.mjs 的绝对路径"
                )}
                。
              </p>
            )}
            <p>
              环境变量 DAYFOLIO_URL 填 <code>{location.origin}</code>
              ，DAYFOLIO_TOKEN
              保存到客户端密钥管理器。重新加载工具，再检查连接。
            </p>
            <small>
              轮换密钥时，先验证新授权，再撤销旧授权；新授权不能修正旧授权写入的记录。收到
              401 grant_revoked / grant_expired
              时停止同步，切勿自动重试或改用其他授权。
            </small>
          </details>
          <details className="routine">
            <summary>自动记录与目标对照</summary>
            <Prompt text={routine} label="复制自动记录指令" />
            <small>每天的定时复盘需要在智能体端配置。</small>
          </details>
          <details>
            <summary>检查已有连接</summary>
            <Prompt text={checkPrompt} label="复制检查指令" />
          </details>
        </div>
      </details>
    </div>
  );
}
