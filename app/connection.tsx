"use client";
import { useState } from "react";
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
  refresh,
}: {
  tokens: Grant[];
  agentScript?: string;
  refresh: () => Promise<void>;
}) {
  const skill = location.origin + "/skill.md";
  const setupPrompt = `请按 Dayfolio 接入指南 ${skill} 帮我配置连接。只检查授权，不写日记，不在聊天中索取密钥。`;
  const routine = `请按 Dayfolio 规则（MCP 自带，HTTP 见 ${skill}）自动记录本对话中我已做的事，对照目标，收尾时写复盘。`;
  const [issued, setIssued] = useState<{ id: string; token: string }>(),
    [busy, setBusy] = useState(false),
    [name, setName] = useState(""),
    [notice, setNotice] = useState("");
  const active = tokens.filter((t) => !t.revoked && t.expires > Date.now());
  const writers = active.filter((t) => t.scopes.includes("journal:write"));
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
    <>
      <small>
        {writers.length
          ? "已有 " +
            writers.length +
            " 个有效写入授权。已连接的助手无需重复授权。"
          : "尚无有效写入授权。首次接入需要先授权，再到智能体端配置。"}
      </small>
      {active.map((t) => (
        <div className="between grant" key={t.id}>
          <div>
            <strong>{t.name}</strong> · {t.id.slice(0, 8)}
            <small>
              {t.scopes.includes("journal:write")
                ? "可写入日记"
                : "无日记写入权限"}{" "}
              ·{" "}
              {new Date(t.expires).toLocaleDateString("zh-CN", {
                timeZone: "Asia/Shanghai",
              })}{" "}
              到期
            </small>
            <small>
              {t.last_used_at
                ? "最近写请求 " +
                  new Date(t.last_used_at).toLocaleString("zh-CN", {
                    timeZone: "Asia/Shanghai",
                  })
                : "暂无写请求"}
            </small>
          </div>
          <button
            disabled={busy}
            aria-label={"撤销 " + t.name + " " + t.id.slice(0, 8)}
            onClick={() => revoke(t)}
          >
            撤销
          </button>
        </div>
      ))}
      {issued ? (
        <div className="guide">
          <strong>新授权 · {issued.id.slice(0, 8)}</strong>
          <p>密钥仅显示一次。请保存到智能体的密钥管理器，切勿粘贴进聊天。</p>
          <code>{issued.token}</code>
          <button onClick={() => setIssued(undefined)}>已保存，隐藏密钥</button>
        </div>
      ) : (
        <>
          {!writers.length &&
          !active.some((t) => t.name.trim() === "对话助手") ? (
            <button
              className="green"
              disabled={busy}
              onClick={() => authorize("对话助手")}
            >
              授权对话助手 · 30 天
            </button>
          ) : (
            <details>
              <summary>连接另一位助手或更换密钥</summary>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (name.trim() && !duplicate) void authorize(name.trim());
                }}
              >
                <label>
                  新的授权名称
                  <input
                    required
                    maxLength={60}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="例如：工作电脑上的助手"
                  />
                </label>
                <small>
                  {duplicate
                    ? "已有同名授权，请先核对授权编号。"
                    : "更换密钥时，先配置并验证新连接，再撤销旧授权。新授权不能修正旧授权写入的记录。"}
                </small>
                <button
                  className="green"
                  disabled={busy || !name.trim() || duplicate}
                >
                  创建新授权 · 30 天
                </button>
              </form>
            </details>
          )}
          <small>
            新授权允许写日记、上传图片、修正自己的记录、查看所写日期的摘要。不能删除、导出或读取原图。
          </small>
        </>
      )}
      {notice && <small aria-live="polite">{notice}</small>}
      <details open={!writers.length}>
        <summary>首次连接怎么配置？</summary>
        <Prompt text={setupPrompt} label="复制首次接入指令" />
        <p>
          每位助手单独授权。支持本地 MCP 的助手会收到记录规则。HTTP 助手可读取{" "}
          <a href="/skill.md">接入指南</a> 和{" "}
          <a href="/openapi.yaml">OpenAPI</a>
          。仅能聊天的助手需要额外的连接工具。
        </p>
        {agentScript && (
          <p>
            本机地址仅限同一台电脑使用。远程助手需要已授权的本机桥接或私有 HTTPS
            服务。
          </p>
        )}
        <p>
          使用支持 MCP 的客户端时，添加本地 stdio 服务。命令填 <code>node</code>
          ，参数填{" "}
          {agentScript ? (
            <code>{agentScript}</code>
          ) : (
            "项目中 scripts/agent.mjs 的绝对路径"
          )}
          。
        </p>
        <p>
          环境变量 DAYFOLIO_URL 填 <code>{location.origin}</code>。把密钥以
          DAYFOLIO_TOKEN
          存在客户端的密钥管理器中。保存并重新加载工具，再发送检查指令。
        </p>
        <p>
          已经使用 HTTP 的助手可继续使用 <code>{location.origin}/api/v1</code>{" "}
          和原有凭据，无需再配置 MCP。
        </p>
      </details>
      <details className="routine">
        <summary>自动记录与目标对照</summary>
        <p>
          连接后，把这段话放进智能体的长期指令。想每天定时复盘，还需要在智能体端设置定时任务。
        </p>
        <Prompt text={routine} label="复制自动记录指令" />
      </details>
      <strong>检查已有连接</strong>
      <small>将助手回复的编号与授权列表比对，无需重复授权。</small>
      <Prompt text={checkPrompt} label="复制检查指令" />
    </>
  );
}
