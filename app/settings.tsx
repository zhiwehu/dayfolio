"use client";
import { useState, useEffect } from "react";
import { api } from "./journal";
import Account from "./account";
import Connection from "./connection";
import PageLoad from "./pageload";
import { ArrowUpRight, Code, LogOut } from "lucide-react";
import Goals from "./goals";
import FullBackup from "./full-backup";
import BackupImport from "./backup-import";
export default function Settings({
  appearance,
  invalidate,
}: {
  appearance: React.ReactNode;
  invalidate: () => void;
}) {
  const [s, set] = useState<any>(),
    [msg, say] = useState("");
  const [failed, fail] = useState(false);
  const refresh = async (changed = true) => {
    fail(false);
    try {
      set(await api("settings"));
      if (changed) invalidate();
    } catch {
      fail(true);
    }
  };
  useEffect(() => {
    void refresh(false);
  }, []);
  const ready = !!s;
  useEffect(() => {
    if (ready && location.hash === "#connection")
      document.getElementById("connection")?.scrollIntoView();
  }, [ready]);
  if (!s)
    return failed ? (
      <button onClick={() => refresh()}>读取设置失败，重试</button>
    ) : (
      <PageLoad label="整理设置" />
    );
  return (
    <>
      <div className="mast settings-mast">
        <h1>
          个人设置
          <span className="cat nap" aria-hidden="true" />
        </h1>
        {appearance}
      </div>
      <Goals
        values={s.currentGoals}
        onSave={(currentGoals) => {
          invalidate();
          set({ ...s, currentGoals });
        }}
      />
      {failed && <button onClick={() => refresh()}>更新设置失败，重试</button>}
      <Account local={s.local} email={s.email} pending={s.pendingEmail} />
      <h2>手账与助手</h2>
      <p>
        {s.local ? "资料保存在这台电脑" : "资料仅本人可访问"} · 图片已用{" "}
        {(s.bytes / 1_000_000).toFixed(1)} MB{" "}
        {s.bytes >= 8e9 && "图片较多，建议下载一份手账备份"}
      </p>
      <div className="charts">
        <article id="connection" className="paper connection">
          <h2>连接智能体</h2>
          <Connection
            tokens={s.tokens}
            pairings={s.pairings}
            local={s.local}
            agentScript={s.agentScript}
            agentContainer={s.agentContainer}
            agentConnectTool={s.agentConnectTool}
            refresh={refresh}
          />
          {s.receipts.length > 0 && (
            <details className="connection-receipts">
              <summary>最近记录 · {s.receipts.length} 天</summary>
              {s.receipts.map((r: any) => (
                <small key={r.date}>
                  {r.date} · 收到 {r.count} 条记录{" "}
                  {r.pending ? " · " + r.pending + " 张图片尚待同步" : ""}
                </small>
              ))}
            </details>
          )}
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
        <article
          className="paper download-journal"
          aria-labelledby="download-journal-title"
        >
          <h2 id="download-journal-title">下载手账</h2>
          <FullBackup local={s.local} />
          <BackupImport local={s.local} refresh={refresh} />
          <details className="download-options">
            <summary>只导出指定日期</summary>
            <form
              className="journal-export"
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
              <small>
                选择想带走的日期，下载文字与记录数据。不包含原始照片；如需完整手账，请使用上方下载。
              </small>
              <label>
                开始日期
                <input type="date" name="from" />
              </label>
              <label>
                结束日期
                <input type="date" name="to" />
              </label>
              <button className="green">下载所选日期</button>
              {msg && <small role="status">{msg}</small>}
            </form>
          </details>
        </article>
      </div>
      <section
        className="paper dayfolio-about"
        aria-labelledby="dayfolio-about-title"
      >
        <div>
          <h2 id="dayfolio-about-title">关于 Dayfolio</h2>
          <p>
            把生活点滴留成一本自己的手账。Dayfolio 是开源项目，欢迎了解和参与。
          </p>
        </div>
        <a
          className="github-link"
          href="https://github.com/zhiwehu/dayfolio"
          target="_blank"
          rel="noopener noreferrer"
        >
          <Code aria-hidden="true" />
          <span>GitHub · 开源项目</span>
          <ArrowUpRight aria-hidden="true" />
        </a>
      </section>
      <button
        className="signout"
        onClick={async () => {
          await api("logout", {});
          sessionStorage.removeItem("trend");
          location.replace("/login");
        }}
      >
        <LogOut />
        退出登录
      </button>
    </>
  );
}
