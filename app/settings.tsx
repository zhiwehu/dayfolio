"use client";
import { useState, useEffect } from "react";
import { api } from "./journal";
import Goals from "./goals";
export default function Settings() {
  const [s, set] = useState<any>(),
    [key, show] = useState(""),
    [msg, say] = useState("");
  const refresh = () => api("settings").then(set);
  useEffect(() => {
    void refresh();
  }, []);
  if (!s) return <p>读取设置…</p>;
  return (
    <>
      <h1>个人设置</h1>
      <Goals goals={s.goals} refresh={refresh} />
      <h2>连接与存储</h2>
      <p>
        {s.local ? "本机独立存储" : "云端私有存储"} · 原图{" "}
        {(s.bytes / 1048576).toFixed(2)} MiB{" "}
        {s.bytes >= 8e9 && "已达 8 GB，请检查容量"}
      </p>
      <div className="charts">
        <article className="paper">
          <h2>连接智能体</h2>
          <small>{location.origin}/api/v1</small>
          <p>
            在智能体对话中说出今天的事，授权后由它整理记录和图片。日记页会自动更新。
          </p>
          {s.receipts.length > 0 ? (
            <>
              <strong>最近的同步回执</strong>
              {s.receipts.map((r: any) => (
                <small key={r.date}>
                  {r.date} · 已接收 {r.count} 条{" "}
                  {r.pending ? " · " + r.pending + " 个附件待重试" : ""}
                </small>
              ))}
            </>
          ) : (
            <small>尚未收到智能体写入</small>
          )}
          {!key && (
            <button
              className="green"
              onClick={async () => {
                const auth = await api("tokens", {
                  name: "对话助手",
                  days: 30,
                  scopes: [
                    "journal:write",
                    "media:write",
                    "journal:correct",
                    "journal:read-summary",
                  ],
                });
                show(auth.token);
                await refresh();
              }}
            >
              授权对话助手 · 30 天
            </button>
          )}
          <small>
            可写入、上传、修正自身记录并读回写入日的摘要。不能删除、导出或读取原图。授权后仍需在智能体端完成连接。
          </small>
          {key && (
            <>
              <strong>仅显示一次，请保存在智能体的密钥管理器</strong>
              <code>{key}</code>
              <button onClick={() => show("")}>隐藏</button>
            </>
          )}
          {s.tokens
            .filter((t: any) => !t.revoked && t.expires > Date.now())
            .map((t: any) => (
              <div className="between" key={t.id}>
                <span>
                  {t.name} · {new Date(t.expires).toLocaleDateString()} 到期
                </span>
                <button
                  onClick={async () => {
                    await api("tokens/" + t.id, {}, "DELETE");
                    show("");
                    await refresh();
                  }}
                >
                  撤销
                </button>
              </div>
            ))}
        </article>
        {s.characters.length > 0 && (
          <article className="paper">
            <h2>漫画角色授权</h2>
            {s.characters.map((c: any) => (
              <section key={c.version}>
                <strong>{c.name}</strong>
                <p>{c.description}</p>
                <small>{c.version}</small>
                <button
                  onClick={async () => {
                    await api(
                      "characters/" + c.version + (c.consent ? "" : "/approve"),
                      {},
                      c.consent ? "DELETE" : "POST",
                    );
                    await refresh();
                  }}
                >
                  {c.consent ? "撤销授权" : "确认用于生活漫画"}
                </button>
              </section>
            ))}
          </article>
        )}
        <form
          className="paper"
          onSubmit={async (e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            if (!confirm("导出文件包含私人信息，确定保存到本机？")) return;
            const out = await api(
              "export?from=" + f.get("from") + "&to=" + f.get("to"),
              undefined,
              "GET",
              { "X-Confirm-Export": "yes" },
            );
            const a = document.createElement("a");
            a.href = URL.createObjectURL(
              new Blob([JSON.stringify(out, null, 2)], {
                type: "application/json",
              }),
            );
            a.download = "dayfolio.json";
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 3000);
            say("已生成导出文件");
          }}
        >
          <h2>导出手账</h2>
          <small>
            留空导出全部日期。包含
            JSON、Markdown、附件清单和角色设置。下载图片字节请使用备份工具。
          </small>
          <label>
            开始日期
            <input type="date" name="from" />
          </label>
          <label>
            结束日期
            <input type="date" name="to" />
          </label>
          <button className="green">导出到本机</button>
          {msg}
        </form>
      </div>
    </>
  );
}
