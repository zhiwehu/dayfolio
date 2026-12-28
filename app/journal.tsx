"use client";
import React, { useState as state, useEffect as effect, useRef } from "react";
import {
  BookOpen,
  ChartNoAxesCombined,
  ChevronLeft,
  ChevronRight,
  CalendarDays,
  Link2,
  Images,
  Expand,
  Clock3,
  Feather,
  HeartPulse,
  Moon,
  Scale,
  Droplets,
  Bike,
  Utensils,
  Flower2,
  Smile,
  Camera,
  X,
  Download,
  ZoomIn,
  ZoomOut,
  ChevronDown,
  LockKeyhole,
  Settings2,
  LogOut,
} from "lucide-react";
import {
  today,
  shift,
  aggregate,
  clock,
  labels,
  precision,
  Kind,
  Entry,
  date,
  blank,
} from "../lib/model";
import Landscape from "./landscape";
import Trends from "./trends";
import Settings from "./settings";
export async function api(
  url: string,
  data?: any,
  method = data ? "POST" : "GET",
  headers: Record<string, string> = {},
) {
  const r = await fetch("/api/v1/" + url, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: data ? JSON.stringify(data) : undefined,
    cache: "no-store",
  });
  const out = await r.json();
  if (!r.ok) {
    if (r.status === 401 && !["login"].includes(url) && method !== "DELETE")
      location.replace("/login");
    throw Error(
      (
        {
          401: "登录信息有误",
          409: "记录已变更，请刷新后重试",
          413: "图片超过大小限制",
          422: "图片格式或校验失败",
          400: "请检查输入格式、时间或图片大小",
          503: "服务未配置或暂不可用",
        } as any
      )[r.status] ||
        out.error?.message ||
        "操作失败",
    );
  }
  return out;
}
export const src = (id: string) => "/api/v1/media/" + id + "/access";
const icons = {
  sleep: Moon,
  weight: Scale,
  water: Droplets,
  exercise: Bike,
  meal: Utensils,
  reading: BookOpen,
  meditation: Flower2,
  mood: Smile,
  life: Camera,
  note: Feather,
};
export function Brand() {
  return (
    <a className="brand" href="/journal">
      <img src="/icon.svg" alt="" />
      Dayfolio
    </a>
  );
}
const names = ["日", "一", "二", "三", "四", "五", "六"];
const fmt = (v: number) => String(v).padStart(2, "0");
const time = (n: number) =>
  Math.floor(n / 3600)
    ? Math.floor(n / 3600) + " 小时 " + Math.floor((n % 3600) / 60) + " 分"
    : Math.floor(n / 60) + " 分" + (n % 60 ? " " + (n % 60) + " 秒" : "");
const categories = Object.keys(labels) as Kind[];
function Icon({ k }: { k: Kind }) {
  const I = icons[k];
  return (
    <i className={k}>
      <I />
    </i>
  );
}
function desc(e: Entry) {
  const v = e.payload;
  return [
    v.volume_ml && v.volume_ml + " mL",
    v.kg && v.kg + " kg",
    v.duration_s && time(v.duration_s),
    v.meal,
    v.action,
    v.distance_m && v.distance_m + " m",
    v.sets && v.sets + " 组",
    v.reps && v.reps + " 次",
  ]
    .filter(Boolean)
    .join(" · ");
}
export function Modal({
  close,
  children,
  wide = false,
}: {
  close: () => void;
  children: React.ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  effect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      className={wide ? "wide" : ""}
      ref={ref}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <section>
        <button className="close" aria-label="关闭" onClick={close}>
          <X />
        </button>
        {children}
      </section>
    </dialog>
  );
}
function Login({ local }: { local: boolean }) {
  return (
    <div className="login">
      <form
        className="paper"
        onSubmit={async (e) => {
          e.preventDefault();
          await api("login", Object.fromEntries(new FormData(e.currentTarget)));
          const next = new URLSearchParams(location.search).get("next");
          location.replace(
            next && /^\/(journal|settings|trends)(\/[\d-]+)?$/.test(next)
              ? next
              : "/journal",
          );
        }}
      >
        <Brand />
        <h2>打开我的手账</h2>
        {!local && (
          <input type="email" name="email" placeholder="邮箱" required />
        )}
        <input
          type="password"
          name="password"
          placeholder={local ? "本地密码" : "密码"}
          required
        />
        <button className="green">
          <LockKeyhole />
          登录
        </button>
        <small>
          {local ? "本地独立存储 · 仅限本人访问" : "私人手账 · 仅限本人访问"}
        </small>
      </form>
    </div>
  );
}
export default function Journal({
  local,
  login,
  route,
  demo,
}: {
  demo: boolean;
  local: boolean;
  login: boolean;
  route: string[];
}) {
  const initial = useRef(!route[1] && route[0] === "journal"),
    [offline, markOffline] = state(false);
  const [page, setPage] = state(
      ["journal", "trends", "settings"].includes(route[0])
        ? route[0]
        : "journal",
    ),
    [d, setD] = state(date.safeParse(route[1]).success ? route[1] : today()),
    [data, set] = state<any>(null),
    [mode, show] = state(""),
    [index, view] = state(0),
    [zoom, scale] = state(1),
    [msg, say] = state(""),
    [month, setMonth] = state(d.slice(0, 7) + "-01"),
    [panel, choose] = state(-1),
    [picked, pick] = state<string>(),
    [version, setVersion] = state(0);
  const close = () => show("");
  effect(() => {
    const err = (e: PromiseRejectionEvent) => {
      e.preventDefault();
      say(e.reason.message || "操作失败");
    };
    window.addEventListener("unhandledrejection", err);
    window.onpopstate = () => location.reload();
    window.onpageshow = (e) => {
      if (e.persisted) location.reload();
    };
    if ("serviceWorker" in navigator && process.env.NODE_ENV === "production")
      navigator.serviceWorker.register("/sw.js");
    return () => window.removeEventListener("unhandledrejection", err);
  }, []);
  effect(() => {
    if (msg) {
      const t = setTimeout(() => say(""), 3500);
      return () => clearTimeout(t);
    }
  }, [msg]);
  effect(() => {
    if (login || page !== "journal") return;
    let alive = true,
      latest = 0;
    const update = async () => {
      if (document.hidden) return;
      const seq = ++latest;
      try {
        const v = await api("days/" + d);
        if (alive && latest === seq) {
          markOffline(false);
          if (initial.current) {
            initial.current = false;
            const last = v.dates.filter((x: string) => x <= d).at(-1);
            if (last && last !== d) {
              setD(last);
              history.replaceState({}, "", "/journal/" + last);
              return;
            }
          }
          set(v);
        }
      } catch {
        if (alive) markOffline(true);
      }
    };
    void update();
    const timer = setInterval(update, 10000);
    window.addEventListener("focus", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      alive = false;
      clearInterval(timer);
      window.removeEventListener("focus", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, [d, page, login]);
  const go = (p: string, day = d) => {
    initial.current = false;
    close();
    setPage(p);
    setD(day);
    if (page !== p || day !== d) set(null);
    choose(-1);
    pick(undefined);
    setVersion(0);
    history.pushState({}, "", "/" + p + (p === "journal" ? "/" + day : ""));
    window.scrollTo(0, 0);
  };
  const day = (s: string) => go("journal", s);
  const a = data || { ...blank(), media: [], dates: [], goals: {} },
    events: Entry[] = [...a.events].sort((a, b) =>
      (a.occurred_at || "~").localeCompare(b.occurred_at || "~"),
    ),
    comic = a.comics[version] || a.comics[0],
    photos = a.media
      .filter((m: any) => m.kind !== "comic")
      .sort(
        (a: any, b: any) =>
          Date.parse(a.captured_at || a.received_at) -
          Date.parse(b.captured_at || b.received_at),
      ),
    gallery = comic
      ? [a.media.find((m: any) => m.id === comic.media_id), ...photos]
      : photos,
    current = gallery[index],
    review = a.review,
    metrics: any = aggregate(a);
  const open = (id: string) => {
    view(gallery.findIndex((m: any) => m.id === id));
    scale(1);
    show("gallery");
  };
  const nav = (n: number) => {
    view((i) => (i + n + gallery.length) % gallery.length);
    scale(1);
  };
  effect(() => {
    const fn = (e: KeyboardEvent) => {
      if (mode === "gallery" && ["ArrowRight", "ArrowLeft"].includes(e.key))
        nav(e.key === "ArrowRight" ? 1 : -1);
    };
    window.addEventListener("keydown", fn);
    return () => window.removeEventListener("keydown", fn);
  }, [mode, gallery.length]);
  const toast = msg && (
    <div className="toast" role="alert">
      {msg}
    </div>
  );
  if (login)
    return (
      <>
        <Login local={local} />
        {toast}
      </>
    );
  const prev = a.dates.filter((s: string) => s < d).at(-1),
    next = a.dates.find((s: string) => s > d);
  const weekday = new Date(d).getUTCDay();
  const week = Array.from({ length: 7 }, (_, i) =>
    shift(d, i - ((weekday + 6) % 7)),
  );
  const volume = a.dates.indexOf(d) + 1;
  const sceneEvents = events.filter((e) => e.occurred_at),
    moments = [...new Set(sceneEvents.map((e) => clock(e.occurred_at)))],
    stops = moments
      .filter(
        (t, i) =>
          moments.length <= 4 ||
          [
            0,
            Math.round((moments.length - 1) / 3),
            Math.round(((moments.length - 1) * 2) / 3),
            moments.length - 1,
          ].includes(i),
      )
      .map((t) => {
        const g = sceneEvents.filter((e) => clock(e.occurred_at) === t);
        return {
          caption: [
            ...new Set(
              g.map(
                (e) => e.payload.action || e.payload.meal || labels[e.kind],
              ),
            ),
          ].join("、"),
          time: t,
          linked_event_ids: g.map((e) => e.id),
        };
      }),
    chapters = comic?.panels || stops,
    focus = picked
      ? {
          time: picked,
          linked_event_ids: sceneEvents
            .filter((e) => clock(e.occurred_at) === picked)
            .map((e) => e.id),
        }
      : chapters[panel];
  const group = (e: Entry) =>
    !e.occurred_at
      ? "时间未知"
      : +clock(e.occurred_at).slice(0, 2) < 6
        ? "凌晨"
        : +clock(e.occurred_at).slice(0, 2) < 9
          ? "晨间"
          : +clock(e.occurred_at).slice(0, 2) < 11
            ? "上午"
            : +clock(e.occurred_at).slice(0, 2) < 14
              ? "午间"
              : +clock(e.occurred_at).slice(0, 2) < 18
                ? "下午"
                : "晚间";
  return (
    <>
      <header>
        <div className="wrap bar">
          <Brand />

          <nav>
            <button
              className={page === "journal" ? "active" : ""}
              onClick={() => day(d)}
            >
              <BookOpen />
              日记
            </button>
            <button
              className={page === "trends" ? "active" : ""}
              onClick={() => go("trends")}
            >
              <ChartNoAxesCombined />
              趋势
            </button>
          </nav>
          <div className="row">
            <button
              aria-label="同步状态"
              className="sync"
              onClick={() => go("settings")}
            >
              <b
                className={
                  !offline && !a.sync?.pending && a.sync?.count ? "on" : ""
                }
              />
              {demo
                ? "虚构演示"
                : offline
                  ? "待重试"
                  : page !== "journal"
                    ? "连接管理"
                    : a.sync?.pending
                      ? "待重试"
                      : a.sync?.count
                        ? "已同步 · " + a.sync.count + " 条"
                        : a.agentActive
                          ? "待接收"
                          : "未连接"}
            </button>
            <button
              aria-label="个人菜单"
              className="avatar"
              onClick={() => show("user")}
            >
              <svg viewBox="0 0 44 44" width="44" height="44">
                <circle cx="22" cy="22" r="22" fill="#f4debc" />
                <circle cx="29" cy="15" r="6" fill="#de9457" />
                <path
                  d="M1 26Q9 13 20 22T43 25A21 21 0 0 1 1 26"
                  fill="#8da78b"
                />
                <path d="M4 33Q24 19 42 29A22 22 0 0 1 4 33" fill="#41644f" />
              </svg>
            </button>
          </div>
        </div>
      </header>
      <main className="wrap">
        {page === "settings" ? (
          <Settings />
        ) : page === "trends" ? (
          <Trends day={day} />
        ) : (
          <>
            <div className="datebar">
              <div className="row controls">
                <div className="row pill">
                  <button aria-label="前一天" onClick={() => day(shift(d, -1))}>
                    <ChevronLeft />
                  </button>
                  <button
                    aria-label="日历"
                    onClick={() => {
                      setMonth(d.slice(0, 7) + "-01");
                      show("calendar");
                    }}
                  >
                    <CalendarDays />
                  </button>
                  <button aria-label="后一天" onClick={() => day(shift(d, 1))}>
                    <ChevronRight />
                  </button>
                </div>
                <button className="pill" onClick={() => day(today())}>
                  今天
                </button>
                <button
                  aria-label="复制私密链接"
                  onClick={async () => {
                    await navigator.clipboard.writeText(
                      location.origin + "/journal/" + d,
                    );
                    say("已复制链接，仅登录后可见");
                  }}
                >
                  <Link2 />
                </button>
              </div>

              <div className="week">
                {week.map((s) => (
                  <button
                    key={s}
                    aria-label={s}
                    aria-current={s === d ? "date" : undefined}
                    className={
                      (s === d ? "chosen " : "") +
                      (a.dates.includes(s) ? "inked" : "")
                    }
                    onClick={() => day(s)}
                  >
                    <small>{names[new Date(s).getUTCDay()]}</small>
                    {s.slice(-2)}
                  </button>
                ))}
              </div>
            </div>
            {!data ? (
              <p>正在翻页…</p>
            ) : (
              <div className="folio" key={d}>
                <section className="spread">
                  <div className="opening">
                    <div className="issue">
                      <span>
                        {demo ? "虚构演示" : "生活手账"}　/　
                        {volume
                          ? "VOL. " + String(volume).padStart(3, "0")
                          : "未收录"}
                      </span>
                      <span>✳</span>
                    </div>
                    <div className="dateprint">
                      <strong>{d.slice(-2)}</strong>
                      <div>
                        {d.slice(0, 4)} . {d.slice(5, 7)}
                        <br />
                        星期{names[weekday]}
                      </div>
                      <svg
                        viewBox="0 0 90 90"
                        className="seal"
                        aria-hidden="true"
                      >
                        <circle cx="45" cy="45" r="42" />
                        <circle cx="45" cy="45" r="38" strokeDasharray="1 3" />
                        <path d="M14 53L33 32L44 45L57 28L77 53ZM24 60Q34 56 45 60T66 60M32 66H58" />
                        <circle cx="44" cy="25" r="6" />
                        <text x="45" y="78" textAnchor="middle">
                          DAYFOLIO
                        </text>
                      </svg>
                    </div>
                    <h1>
                      {review?.title ||
                        (events.length
                          ? d.slice(5).replace("-", " 月 ") + " 日的片段"
                          : "这一页，留给时光。")}
                    </h1>
                    <svg className="underline" viewBox="0 0 230 15">
                      <path
                        d="M2 10Q96 0 226 7Q147 6 39 13"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="3"
                      />
                    </svg>
                    {review?.daily_summary ? (
                      <p>{review.daily_summary}</p>
                    ) : events.length ? (
                      <p>{events[0].raw_text}</p>
                    ) : (
                      <p>
                        {a.agentActive
                          ? "和已连接的智能体聊聊今天。收到记录后，这一页会自动更新。"
                          : "这一天还没有同步记录。连接智能体后，聊天里的生活片段会出现在这里。"}
                      </p>
                    )}
                    {chapters.length > 0 && (
                      <div className="chapters">
                        {chapters.map((x: any, i: number) => (
                          <button
                            key={i}
                            aria-pressed={panel === i}
                            onClick={() => {
                              pick(undefined);
                              choose(panel === i ? -1 : i);
                            }}
                          >
                            <em>{fmt(i + 1)}</em>
                            <span>{x.caption}</span>
                            <small>{x.time}</small>
                          </button>
                        ))}
                      </div>
                    )}
                    {!comic && !a.agentActive && !events.length && (
                      <button className="green" onClick={() => go("settings")}>
                        连接智能体
                        <ChevronRight />
                      </button>
                    )}
                  </div>
                  <div className="plate">
                    <div className="print">
                      {comic ? (
                        <button
                          aria-label="放大漫画"
                          className="art"
                          onClick={() => open(comic.media_id)}
                        >
                          <img alt="今日漫画" src={src(comic.media_id)} />
                          <Expand />
                        </button>
                      ) : (
                        <Landscape
                          events={events}
                          selected={focus?.linked_event_ids}
                          onPick={(e) => {
                            choose(-1);
                            pick(clock(e.occurred_at));
                          }}
                        />
                      )}
                      <div className="printline">
                        <span>
                          {comic
                            ? (comic.character_version
                                ? "AI 插画　/　"
                                : "存档插画　/　") +
                              comic.panels.length +
                              " 格"
                            : moments.length
                              ? "时间印记 · 等待漫画"
                              : "等待漫画"}
                        </span>
                        <span>{d.replaceAll("-", " . ")}</span>
                        <span>{volume ? "Nº " + fmt(volume) : "—"}</span>
                      </div>
                    </div>
                    {focus && (
                      <div className="caption">
                        {focus.time}　
                        {events
                          .filter((e) => focus.linked_event_ids.includes(e.id))
                          .map((e) => e.raw_text)
                          .join(" · ") || focus.caption}
                      </div>
                    )}
                    {comic && comic.source_revision !== a.revision && (
                      <small>记录有更新，漫画待同步</small>
                    )}
                    {a.comics.length > 1 && (
                      <select
                        aria-label="查看漫画版本"
                        value={version}
                        onChange={(e) => {
                          setVersion(+e.target.value);
                          choose(-1);
                          pick(undefined);
                        }}
                      >
                        {a.comics.map((x: any, i: number) => (
                          <option key={i} value={i}>
                            {x.generation_source} · {i + 1}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                </section>
                {events.length > 0 && (
                  <>
                    <article className="health">
                      <div className="between">
                        <h2>
                          <HeartPulse />
                          身体笔记
                        </h2>
                        <button
                          aria-label="查看趋势"
                          onClick={() => go("trends")}
                        >
                          <ChartNoAxesCombined />
                          <ChevronRight />
                        </button>
                      </div>
                      {categories.slice(0, 8).map((k) => {
                        const list = events.filter((e) => e.kind === k),
                          v = metrics[k],
                          goal = a.goals[k],
                          stages = list.flatMap((e) => e.payload.stages || []);
                        return (
                          <details key={k} name="metric">
                            <summary>
                              <Icon k={k} />
                              <span>{labels[k]}</span>
                              <strong>
                                {v != null ? (
                                  k === "weight" ? (
                                    v + " kg"
                                  ) : k === "water" ? (
                                    v.toLocaleString() + " mL"
                                  ) : (
                                    time(v)
                                  )
                                ) : list.length ? (
                                  k === "meal" ? (
                                    list.length + " 餐"
                                  ) : k === "exercise" ? (
                                    list.length + " 次"
                                  ) : (
                                    list[0].raw_text
                                  )
                                ) : (
                                  <small>未记录</small>
                                )}
                              </strong>
                              {k === "sleep" && stages.length > 0 ? (
                                <span className="stages">
                                  {stages.map((s, i) => (
                                    <b
                                      key={i}
                                      className={s.stage}
                                      style={{ flex: s.duration_s }}
                                    />
                                  ))}
                                </span>
                              ) : k === "water" && goal && v ? (
                                <progress max={goal} value={v} />
                              ) : k === "weight" && goal && v ? (
                                <small>
                                  距目标 {Math.abs(goal - v).toFixed(1)} kg
                                </small>
                              ) : k === "exercise" && list.length ? (
                                <small>{list[0].payload.action}</small>
                              ) : null}
                              <ChevronDown size={14} />
                            </summary>
                            {list.map((e) => (
                              <div className="detail" key={e.id}>
                                {clock(e.occurred_at)} · {e.raw_text} {desc(e)}
                                <br />
                                <small>
                                  {precision[e.precision]} · {e.source_system}
                                </small>
                                {e.media.map((id) => (
                                  <button key={id} onClick={() => open(id)}>
                                    {photos.find((m: any) => m.id === id)
                                      ?.kind === "original_screenshot"
                                      ? "查看原始截图"
                                      : "查看原图"}
                                  </button>
                                ))}
                              </div>
                            ))}
                            {goal && (
                              <p>
                                个人目标{" "}
                                {k === "weight"
                                  ? goal + " kg"
                                  : k === "water"
                                    ? goal + " mL"
                                    : time(goal)}
                              </p>
                            )}
                            {stages.length > 0 && (
                              <small>
                                深睡 / 浅睡 / 快速眼动 / 清醒（分钟）
                                <br />
                                {["deep", "light", "rem", "awake"]
                                  .map((stage) =>
                                    Math.round(
                                      stages
                                        .filter((s) => s.stage === stage)
                                        .reduce((n, s) => n + s.duration_s, 0) /
                                        60,
                                    ),
                                  )
                                  .join(" / ")}
                              </small>
                            )}
                          </details>
                        );
                      })}
                    </article>
                  </>
                )}
                {photos.length > 0 && (
                  <section className="album">
                    <h2>
                      <Images />
                      底片集 <small> / {fmt(photos.length)}</small>
                    </h2>
                    <div className="photos">
                      {photos.map((m: any) => (
                        <button key={m.id} onClick={() => open(m.id)}>
                          <img
                            loading="lazy"
                            className={
                              m.kind === "original_screenshot" ? "evidence" : ""
                            }
                            src={src(m.id) + "?thumb"}
                            alt={m.filename}
                          />
                          <strong>
                            {[
                              ...new Set(
                                events
                                  .filter((e) => e.media.includes(m.id))
                                  .map(
                                    (e) => e.payload.action || labels[e.kind],
                                  ),
                              ),
                            ].join(" · ") || m.source}
                          </strong>
                          <small>
                            {clock(m.captured_at || m.received_at)} ·{" "}
                            {m.kind === "photo" ? "照片" : "截图"}
                          </small>
                        </button>
                      ))}
                    </div>
                  </section>
                )}
                <div className="columns">
                  {events.length > 0 && (
                    <article className="moments">
                      <h2>
                        <Clock3 />
                        这一天的片段
                      </h2>
                      {events.map((e, i) => (
                        <React.Fragment key={e.id}>
                          {(!i || group(events[i - 1]) !== group(e)) && (
                            <h4>{group(e)}</h4>
                          )}
                          <div
                            className={
                              focus?.linked_event_ids.includes(e.id)
                                ? "moment lit"
                                : "moment"
                            }
                          >
                            <time>
                              {e.occurred_at ? clock(e.occurred_at) : "—"}
                            </time>
                            <Icon k={e.kind} />
                            <div>
                              {e.raw_text}
                              <small>
                                {desc(e)}　{e.source_system} ·{" "}
                                {precision[e.precision]}
                              </small>
                            </div>
                            {e.media.map((id) => (
                              <button
                                key={id}
                                aria-label="查看原图"
                                onClick={() => open(id)}
                              >
                                <Camera />
                              </button>
                            ))}
                          </div>
                        </React.Fragment>
                      ))}
                    </article>
                  )}
                  {review && (
                    <article className="notepaper">
                      <h2>
                        <Feather />
                        晚间回信
                      </h2>
                      {review.source_revision !== a.revision && (
                        <small>记录已变动，复盘待更新</small>
                      )}
                      <p>{review.daily_summary}</p>
                      {review.reflection && (
                        <>
                          <h4>做得好的事</h4>
                          <p>{review.reflection}</p>
                        </>
                      )}
                      <h4>明日小目标</h4>
                      <p>{review.next_steps}</p>
                    </article>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </main>
      {mode && (
        <Modal close={close} wide={mode === "gallery"}>
          {toast}
          {mode === "user" && (
            <>
              <h2>我的手账</h2>
              <button onClick={() => go("settings")}>
                <Settings2 />
                设置 · 目标与连接
              </button>
              <button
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
          )}
          {mode === "calendar" && (
            <>
              <h2>日历档案</h2>
              <div className="between">
                <button
                  onClick={() => setMonth(shift(month, -1).slice(0, 7) + "-01")}
                >
                  <ChevronLeft />
                </button>
                {month.slice(0, 7)}
                <button
                  onClick={() => setMonth(shift(month, 32).slice(0, 7) + "-01")}
                >
                  <ChevronRight />
                </button>
              </div>
              <div className="calendar">
                {names.map((n) => (
                  <small key={n}>{n}</small>
                ))}
                {Array.from({ length: 42 }, (_, i) =>
                  shift(month, i - new Date(month).getUTCDay()),
                ).map((s) => (
                  <button
                    key={s}
                    className={
                      (s === d ? "green " : "") +
                      (a.dates.includes(s) ? "dot" : "")
                    }
                    disabled={s.slice(0, 7) !== month.slice(0, 7)}
                    onClick={() => day(s)}
                  >
                    {+s.slice(-2)}
                  </button>
                ))}
              </div>
              <div className="between">
                <button disabled={!prev} onClick={() => day(prev)}>
                  上一记录日
                </button>
                <button disabled={!next} onClick={() => day(next)}>
                  下一记录日
                </button>
              </div>
            </>
          )}
          {mode === "gallery" && current && (
            <>
              <h2>
                {current.kind === "comic"
                  ? comic?.character_version
                    ? "AI 插画"
                    : "存档插画"
                  : current.kind === "photo"
                    ? "生活照片"
                    : "原始截图"}{" "}
                · {index + 1}/{gallery.length}
              </h2>
              <div key={current.id} className="viewer">
                <img
                  alt={current.filename}
                  style={{
                    maxWidth: zoom === 1 ? "100%" : "none",
                    maxHeight: zoom === 1 ? "62vh" : "none",
                    width:
                      zoom === 1
                        ? "auto"
                        : zoom === 2
                          ? "100%"
                          : (zoom - 1) * 80 + "%",
                  }}
                  src={src(current.id)}
                />
              </div>
              <div className="between">
                <button aria-label="上一张" onClick={() => nav(-1)}>
                  <ChevronLeft />
                </button>
                <button
                  aria-label="缩小"
                  onClick={() => scale(Math.max(1, zoom - 1))}
                >
                  <ZoomOut />
                </button>
                <button
                  aria-label="放大"
                  onClick={() => scale(Math.min(6, zoom + 1))}
                >
                  <ZoomIn />
                </button>
                <a download href={src(current.id) + "?download"}>
                  <Download />
                  原图
                </a>
                <button aria-label="下一张" onClick={() => nav(1)}>
                  <ChevronRight />
                </button>
              </div>
              <small>
                {current.source} · {current.captured_at ? "拍摄" : "记录"}{" "}
                {clock(current.captured_at || current.received_at)}　
                {events
                  .filter((e) => e.media.includes(current.id))
                  .map((e) => e.raw_text)
                  .join("、")}
              </small>
            </>
          )}
        </Modal>
      )}
      {!mode && toast}
    </>
  );
}
