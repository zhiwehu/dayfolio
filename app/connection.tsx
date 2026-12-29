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
const routine =
  "请把以下规则保存为 Dayfolio 的长期指令。收到我明确说已发生的生活、运动、饮食或感受时，按上海日期自动记录，用稳定消息 ID 去重，计划、假设和重复回顾不写入。通过 record_message 或 POST /api/v1/events 保存，核对成功回执再说已记。结合 goal_progress 简短反馈与本次相关的实际值和目标，未记录不算零，体重仅作参考。当天收尾或我要求复盘时，调用 check_day 或 GET /api/v1/days/{日期}/summary 读取最新版本和目标，结合已知事实，用 write_review 或 POST /api/v1/days/{日期}/review 写一段回顾和一个可行建议。没有摘要权限时说明限制，不猜测。无法保存长期指令或定时执行时请直接告诉我。";
const checkPrompt =
  "请用已配置的 Dayfolio 连接调用 check_connection，或用现有凭据请求 GET /api/v1/connection。只告诉我授权编号前 8 位、是否有日记写入权限和到期日。不要发送密钥，不要读写日记。如果没配置，请告诉我缺哪一步。";
const setupPrompt =
  "我想让你连接 Dayfolio 私人手账。请先确认你能否在我的 Mac 上运行本地 MCP 服务，或通过已授权的私有连接访问 HTTP API。告诉我应该在哪里安全配置地址和专属密钥，不要让我把密钥发到聊天里。配置后只检查连接，不要读写日记。";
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
          每位助手使用独立授权。先确认它支持哪种连接方式，再把密钥存入对应客户端。发消息本身不会完成授权。
        </p>
        {agentScript && (
          <p>
            本机地址仅限同一台 Mac 使用。远程助手需要已授权的本机桥接或私有
            HTTPS 服务。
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
