"use client";
import { useState, useEffect, useRef, type MouseEvent } from "react";
import { api } from "./journal";
import Account from "./account";
import Connection from "./connection";
import PageLoad from "./pageload";
import {
  ArrowUpRight,
  Code,
  LogOut,
  ChevronRight,
  ChevronLeft,
  HeartPulse,
  Bot,
  Palette,
  ShieldCheck,
  Archive,
} from "lucide-react";
import Goals from "./goals";
import FullBackup from "./full-backup";
import BackupImport from "./backup-import";
const sections = [
  {
    id: "goals",
    title: "健康目标",
    description: "体重、饮水、睡眠与每日运动",
    icon: HeartPulse,
  },
  {
    id: "connection",
    title: "连接智能体",
    description: "授权助手、查看同步记录",
    icon: Bot,
  },
  {
    id: "appearance",
    title: "外观与漫画",
    description: "手账配色与角色授权",
    icon: Palette,
  },
  {
    id: "account",
    title: "账号与安全",
    description: "登录方式与密码",
    icon: ShieldCheck,
  },
  {
    id: "data",
    title: "数据与备份",
    description: "下载、迁移与恢复手账",
    icon: Archive,
  },
] as const;
type Section = (typeof sections)[number]["id"];
function readSection(): Section | null {
  return sections.find((item) => "#" + item.id === location.hash)?.id ?? null;
}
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
  const [section, setSection] = useState<Section | null>(null);
  const [desktop, setDesktop] = useState(false);
  const navigationFocus = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const media = matchMedia("(min-width: 880px)");
    const resize = () => setDesktop(media.matches);
    const route = () => {
      const target = readSection();
      navigationFocus.current = true;
      setSection(target);
      if (target === "connection") void refresh(false);
    };
    resize();
    setSection(readSection());
    media.addEventListener("change", resize);
    window.addEventListener("popstate", route);
    window.addEventListener("hashchange", route);
    return () => {
      media.removeEventListener("change", resize);
      window.removeEventListener("popstate", route);
      window.removeEventListener("hashchange", route);
    };
  }, []);
  const active = section ?? (desktop ? "goals" : null);
  useEffect(() => {
    if (navigationFocus.current && s) {
      heading.current?.focus({ preventScroll: true });
      window.scrollTo(0, 0);
      navigationFocus.current = false;
    }
  }, [section, s]);
  function navigate(
    event: MouseEvent<HTMLAnchorElement>,
    target: Section | null,
  ) {
    if (
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.shiftKey ||
      event.button !== 0
    )
      return;
    event.preventDefault();
    if (target === section) return;
    history.pushState({}, "", "/settings" + (target ? "#" + target : ""));
    navigationFocus.current = true;
    setSection(target);
    if (target === "connection") void refresh(false);
  }
  if (!s)
    return failed ? (
      <button onClick={() => refresh()}>读取设置失败，重试</button>
    ) : (
      <PageLoad label="整理设置" />
    );
  return (
    <div className={"settings-page" + (section ? " settings-detail" : "")}>
      <div className="mast settings-mast">
        <div>
          {section && (
            <a
              className="settings-back"
              href="/settings"
              onClick={(event) => navigate(event, null)}
            >
              <ChevronLeft aria-hidden="true" /> 返回设置
            </a>
          )}
          <h1
            ref={!active ? heading : undefined}
            tabIndex={!active ? -1 : undefined}
          >
            个人设置
            <span className="cat nap" aria-hidden="true" />
          </h1>
          <p>让手账更懂你，也始终由你掌控。</p>
        </div>
      </div>
      {failed && <button onClick={() => refresh()}>更新设置失败，重试</button>}
      <div className="settings-layout">
        <aside className="settings-menu">
          <nav aria-label="设置分类">
            {sections.map(({ id, title, description, icon: Icon }) => (
              <a
                key={id}
                className="settings-category"
                href={"/settings#" + id}
                aria-current={active === id ? "page" : undefined}
                onClick={(event) => navigate(event, id)}
              >
                <span className="settings-category-icon">
                  <Icon aria-hidden="true" />
                </span>
                <span>
                  <strong>{title}</strong>
                  <small>{description}</small>
                </span>
                <ChevronRight aria-hidden="true" className="settings-chevron" />
              </a>
            ))}
          </nav>
          <div className="settings-about">
            <span>关于 Dayfolio</span>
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
          </div>
          <button
            type="button"
            className="signout"
            onClick={async () => {
              await api("logout", {});
              sessionStorage.removeItem("trend");
              location.replace("/login");
            }}
          >
            <LogOut aria-hidden="true" />
            退出登录
          </button>
        </aside>
        {active && (
          <section
            className="settings-panel"
            aria-labelledby="settings-panel-title"
          >
            <h2
              className="settings-panel-title"
              id="settings-panel-title"
              ref={heading}
              tabIndex={-1}
            >
              {sections.find((item) => item.id === active)?.title}
            </h2>
            {active === "goals" && (
              <Goals
                values={s.currentGoals}
                onSave={(currentGoals) => {
                  invalidate();
                  set({ ...s, currentGoals });
                }}
              />
            )}
            {active === "connection" && (
              <article id="connection" className="paper connection">
                <Connection
                  tokens={s.tokens}
                  pairings={s.pairings}
                  local={s.local}
                  agentScript={s.agentScript}
                  agentContainer={s.agentContainer}
                  agentConnectTool={s.agentConnectTool}
                  agentPlatform={s.agentPlatform}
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
            )}
            {active === "appearance" && (
              <>
                <article className="paper settings-appearance">
                  {appearance}
                </article>
                {s.characters.length > 0 ? (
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
                              "characters/" +
                                c.version +
                                (c.consent ? "" : "/approve"),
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
                ) : (
                  <article className="paper settings-character-empty">
                    <h2>漫画角色授权</h2>
                    <p>
                      暂时没有待确认的漫画角色。以后助手提供角色时，可以在这里确认是否用于生活漫画。
                    </p>
                  </article>
                )}
              </>
            )}
            {active === "account" && (
              <>
                <Account
                  local={s.local}
                  email={s.email}
                  pending={s.pendingEmail}
                  recoveryEnabled={s.localRecoveryEnabled}
                />
              </>
            )}
            {active === "data" && (
              <>
                <p className="settings-storage">
                  {s.local ? "资料保存在这台电脑" : "资料仅本人可访问"} ·
                  图片已用 {(s.bytes / 1_000_000).toFixed(1)} MB{" "}
                  {s.bytes >= 8e9 && "图片较多，建议下载一份手账备份"}
                </p>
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
                        if (!confirm("导出文件包含私人信息，确定保存到本机？"))
                          return;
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
              </>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
