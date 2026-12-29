"use client";
import { useState } from "react";
import { Plus } from "lucide-react";
import { api } from "./journal";

type Grant = {
  id: string;
  name: string;
  expires: number;
  revoked: boolean;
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
  agentScript,
  agentContainer,
  refresh,
}: {
  tokens: Grant[];
  agentScript?: string;
  agentContainer?: boolean;
  refresh: () => Promise<void>;
}) {
  const skill = location.origin + "/skill.md";
  const setupPrompt = `请按 Dayfolio 接入指南 ${skill} 帮我配置连接。服务地址 ${location.origin}。请提供安全的凭据设置方式，不在聊天中索取或回显密钥；配置后只检查连接，不读写日记，确认连接成功后再询问我是否启用自动记录。`;
  const routine = `请按 Dayfolio 规则（MCP 自带，HTTP 见 ${skill}）自动记录本对话中我已做的事，对照目标，收尾时写复盘。`;
  const [issued, setIssued] = useState<{ id: string; token: string }>(),
    [busy, setBusy] = useState(false),
    [name, setName] = useState(""),
    [notice, setNotice] = useState("");
  const active = tokens.filter((t) => !t.revoked && t.expires > Date.now());
  const [creating, setCreating] = useState(false),
    [showSecret, setShowSecret] = useState(false);
  const visibleGrants = active.filter((t) => t.id !== issued?.id);
  const duplicate = active.some((t) => t.name.trim() === name.trim());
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
          "）？使用该授权的助手将停止同步，已有日记会保留。",
      )
    )
      return;
    setBusy(true);
    try {
      await api("tokens/" + t.id, {}, "DELETE");
      if (issued?.id === t.id) setIssued(undefined);
      setNotice("已撤销该授权");
      await refresh();
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="agent-connect">
      <p className="connection-intro">
        连接一次，助手就可以在对话中帮你记录生活。授权有效期内无需重复连接。
      </p>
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
      {issued ? (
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
            if (name.trim() && !duplicate) void authorize(name.trim());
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
              {busy ? "正在生成…" : "生成连接密钥"}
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
      {notice && <small aria-live="polite">{notice}</small>}
      <details className="connection-advanced">
        <summary>高级设置与接入说明</summary>
        <div className="connection-advanced-body">
          <p>每位助手单独授权。仅能聊天的助手需要额外的连接工具。</p>
          <p>
            读取 <a href="/skill.md">接入指南</a> 或{" "}
            <a href="/openapi.yaml">OpenAPI</a>。
          </p>
          <Prompt text={setupPrompt} label="复制首次接入指令" />
          <details>
            <summary>本地 MCP / HTTP API 配置</summary>
            {agentScript && (
              <p>
                本机地址仅限同一台电脑。远程助手需要经授权的本机桥接或私有 HTTPS
                服务。
              </p>
            )}
            {agentContainer ? (
              <p>
                Docker 用户可使用本机 HTTP API，无需额外安装 Node。支持 MCP
                的客户端也可启动{" "}
                <code>
                  docker compose -f &lt;项目路径&gt;/compose.yaml exec -T -e
                  DAYFOLIO_URL -e DAYFOLIO_TOKEN dayfolio node
                  /app/scripts/agent.mjs
                </code>
                。
              </p>
            ) : (
              <p>
                添加本地 stdio MCP，命令 <code>node</code>，参数{" "}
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
            <p>
              HTTP 根地址 <code>{location.origin}/api/v1</code>
              ，使用已授权密钥。
            </p>
            <small>
              轮换密钥时，先验证新授权，再撤销旧授权；新授权不能修正旧授权写入的记录。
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
