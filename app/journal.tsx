"use client";
import React, { useState as state, useEffect as effect, useRef } from "react";
import {
  BookOpen,
  ChartNoAxesCombined,
  Plus,
  ChevronLeft,
  ChevronRight,
  CalendarDays,
  Link2,
  Images,
  Expand,
  Sun,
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
  PencilLine,
  Trash2,
  Check,
  LockKeyhole,
  ImagePlus,
  BookMarked,
  Settings2,
  LogOut,
  ArrowLeft,
  NotebookPen,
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
export async function upload(file: File, d: string, kind: string) {
  const sha256 = Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", await file.arrayBuffer()),
    ),
    (v) => v.toString(16).padStart(2, "0"),
  ).join("");
  const m = await api("media/init", {
    journal_date: d,
    kind,
    size: file.size,
    filename: file.name,
    mime_type: file.type,
    source: "手动上传",
    sha256,
  });
  const put = await fetch(m.put_url, {
    method: "PUT",
    body: file,
    headers: { "Content-Type": file.type },
    credentials: "omit",
  });
  if (!put.ok) throw Error("上传失败");
  return (
    await api("media/" + m.media_id + "/complete", { upload_id: m.upload_id })
  ).media_id;
}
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
    : Math.floor(n / 60) + " 分";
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
  const [page, setPage] = state(
      ["journal", "trends", "settings"].includes(route[0])
        ? route[0]
        : "journal",
    ),
    [d, setD] = state(date.safeParse(route[1]).success ? route[1] : today()),
    [data, set] = state<any>(null),
    [mode, show] = state(""),
    [edit, select] = state<Entry>(),
    [index, view] = state(0),
    [zoom, scale] = state(1),
    [msg, say] = state(""),
    [month, setMonth] = state(d.slice(0, 7) + "-01"),
    [refresh, tick] = state(0);
  const close = () => show(""),
    reload = () => {
      close();
      tick((v) => v + 1);
    };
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
    let alive = true;
    if (!login && page === "journal")
      api("days/" + d).then((v) => {
        if (alive) set(v);
      });
    return () => {
      alive = false;
    };
  }, [d, page, refresh, login]);
  const go = (p: string, day = d) => {
    close();
    setPage(p);
    setD(day);
    set(null);
    history.pushState({}, "", "/" + p + (p === "journal" ? "/" + day : ""));
    window.scrollTo(0, 0);
  };
  const day = (s: string) => go("journal", s),
    add = (e?: Entry) => {
      select(e);
      show("entry");
    };
  const a = data || { ...blank(), media: [], dates: [], goals: {} },
    events: Entry[] = [...a.events].sort((a, b) =>
      (a.occurred_at || "~").localeCompare(b.occurred_at || "~"),
    ),
    comic = a.comics[0],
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
          {demo && <small className="demo">虚构演示</small>}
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
              className="green"
              onClick={() => {
                if (page !== "journal") day(d);
                add();
              }}
            >
              <Plus />
              记一笔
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
            <div className="mast">
              <div>
                <div className="row">
                  <h1>
                    {d.slice(0, 4)}年{+d.slice(5, 7)}月{+d.slice(-2)}日
                  </h1>
                  <span className="weekday">
                    星期{names[new Date(d).getUTCDay()]}
                  </span>
                  <Sun className="sun" />
                </div>
                {review?.title && <p>{review.title}</p>}
              </div>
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
            </div>
            {!data ? (
              <p>正在翻页…</p>
            ) : (
              <div className="grid" key={d}>
                <div className="left">
                  <article className="paper comic">
                    <div className="between">
                      <h2>
                        <BookMarked />
                        今日漫画
                      </h2>
                      <div className="row">
                        {comic && <small className="tag">AI 插画</small>}
                        <button
                          aria-label="上传漫画"
                          onClick={() => show("comic")}
                        >
                          <ImagePlus />
                        </button>
                        {comic && (
                          <button
                            aria-label="放大漫画"
                            onClick={() => open(comic.media_id)}
                          >
                            <Expand />
                          </button>
                        )}
                      </div>
                    </div>
                    {comic ? (
                      <>
                        <button
                          className="art"
                          onClick={() => open(comic.media_id)}
                        >
                          <img alt="今日漫画" src={src(comic.media_id)} />
                        </button>
                        {comic.source_revision !== a.revision && (
                          <small>记录有变动，漫画待更新</small>
                        )}
                        <details>
                          <summary>
                            分镜故事 · {comic.panels.length} 格 <ChevronDown />
                          </summary>
                          {comic.panels.map((p: any, i: number) => (
                            <p key={i}>
                              {p.time}　{p.caption}
                              <br />
                              <small>
                                {events
                                  .filter((e) =>
                                    p.linked_event_ids.includes(e.id),
                                  )
                                  .map((e) => e.raw_text)
                                  .join("、")}
                              </small>
                            </p>
                          ))}
                          {a.comics.length > 1 && (
                            <select
                              value={comic.media_id}
                              onChange={async (e) => {
                                await api("days/" + d + "/select", {
                                  media_id: e.target.value,
                                  source_revision: a.revision,
                                });
                                reload();
                              }}
                            >
                              {a.comics.map((c: any, i: number) => (
                                <option value={c.media_id} key={i}>
                                  {c.generation_source} ·{" "}
                                  {c.media_id.slice(0, 6)}
                                </option>
                              ))}
                            </select>
                          )}
                        </details>
                      </>
                    ) : (
                      <div className="waiting">
                        <BookOpen size={46} />
                        等待漫画
                        <small>
                          {events.length
                            ? "可以继续记录今天的故事"
                            : "这一天还没有记录"}
                        </small>
                        <button className="pill" onClick={() => add()}>
                          写下这一刻
                        </button>
                      </div>
                    )}
                  </article>
                  <article className="paper gallery">
                    <div className="between">
                      <h2>
                        <Images />
                        原始照片与截图 <small>{photos.length}</small>
                      </h2>
                      <button
                        aria-label="添加图片"
                        onClick={() => show("photo")}
                      >
                        <Plus />
                      </button>
                    </div>
                    <div className="photos">
                      {photos.map((m: any) => (
                        <button key={m.id} onClick={() => open(m.id)}>
                          <img src={src(m.id) + "?thumb"} alt={m.filename} />
                          <small>
                            {clock(m.captured_at || m.received_at)} ·{" "}
                            {m.kind === "photo" ? "照片" : "截图"}
                          </small>
                        </button>
                      ))}
                    </div>
                    {!photos.length && <small>暂无原图</small>}
                  </article>
                </div>
                <div className="right">
                  <article className="paper health">
                    <div className="between">
                      <h2>
                        <HeartPulse />
                        健康快照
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
                        <details key={k}>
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
                              个人目标 {goal} {k === "weight" ? "kg" : "mL"}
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
                          {!list.length && (
                            <button onClick={() => add()}>添加记录</button>
                          )}
                        </details>
                      );
                    })}
                  </article>
                  <article className="paper timeline">
                    <div className="between">
                      <h2>
                        <Clock3 />
                        生活时间线
                      </h2>
                      <button aria-label="新增记录" onClick={() => add()}>
                        <Plus />
                      </button>
                    </div>
                    {!events.length && <small>暂无事件</small>}
                    {events.map((e, i) => (
                      <React.Fragment key={e.id}>
                        {(!i || group(events[i - 1]) !== group(e)) && (
                          <h4>{group(e)}</h4>
                        )}
                        <button onClick={() => add(e)}>
                          <small>{clock(e.occurred_at)}</small>
                          <Icon k={e.kind} />
                          <span>
                            {e.raw_text}
                            <small>{desc(e)}</small>
                          </span>
                          <PencilLine size={15} />
                        </button>
                      </React.Fragment>
                    ))}
                  </article>
                </div>
                <article className="paper review">
                  <div className="between">
                    <h2>
                      <Feather />
                      晚间复盘
                    </h2>
                    <button onClick={() => show("review")}>
                      <PencilLine />
                      编辑
                    </button>
                  </div>
                  {review ? (
                    <>
                      {a.revision !== review.source_revision && (
                        <b>记录已变动，复盘待更新</b>
                      )}
                      <p>{review.daily_summary}</p>
                      <h4>做得好的事</h4>
                      <p>{review.reflection}</p>
                      <h4>明日小目标</h4>
                      <p>{review.next_steps}</p>
                    </>
                  ) : (
                    <small>还没有写下今天的感想</small>
                  )}
                </article>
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
                设置 · 智能体与角色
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
                  ? "AI 插画"
                  : current.kind === "photo"
                    ? "生活照片"
                    : "原始截图"}{" "}
                · {index + 1}/{gallery.length}
              </h2>
              <div className="viewer">
                <img
                  alt={current.filename}
                  style={{
                    maxWidth: zoom === 1 ? "100%" : "none",
                    maxHeight: zoom === 1 ? "62vh" : "none",
                    width:
                      zoom === 1
                        ? "auto"
                        : zoom === 2
                          ? "auto"
                          : zoom * 60 + "%",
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
                <button
                  aria-label="删除图片"
                  onClick={() => show("deleteMedia")}
                >
                  <Trash2 />
                </button>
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
          {mode === "entry" && (
            <EntryForm {...{ d, edit, reload }} remove={() => show("delete")} />
          )}
          {mode.startsWith("delete") && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                await api(
                  mode === "delete"
                    ? "events/" + edit?.id
                    : "media/" + current.id,
                  {
                    ...Object.fromEntries(new FormData(e.currentTarget)),
                    confirm: true,
                  },
                  "DELETE",
                );
                reload();
              }}
            >
              <h2>
                确认永久删除{mode === "delete" ? "事件" : "原图及所有关联"}？
              </h2>
              <small>独立备份不会同时删除。</small>
              {!local && <input name="email" placeholder="邮箱" required />}
              <input
                type="password"
                name="password"
                placeholder="重新输入密码"
                required
              />
              <button className="green">确认删除</button>
            </form>
          )}
          {mode === "review" && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                await api("days/" + d + "/review", {
                  ...Object.fromEntries(new FormData(e.currentTarget)),
                  source_revision: a.revision,
                });
                reload();
              }}
            >
              <h2>晚间复盘</h2>
              {["title", "daily_summary", "reflection", "next_steps"].map(
                (k, i) => (
                  <label key={k}>
                    {["一句话标题", "今日回顾", "做得好的事", "明日小目标"][i]}
                    <textarea name={k} defaultValue={review?.[k]} />
                  </label>
                ),
              )}
              <button className="green">保存复盘</button>
            </form>
          )}
          {["photo", "comic"].includes(mode) && (
            <MediaForm
              {...{ d, events, reload }}
              comic={mode === "comic"}
              revision={a.revision}
            />
          )}
        </Modal>
      )}
      {!mode && toast}
    </>
  );
}
function EntryForm({
  d,
  edit,
  reload,
  remove,
}: {
  d: string;
  edit?: Entry;
  reload: () => void;
  remove: () => void;
}) {
  const [k, kind] = state<Kind>(edit?.kind || "life"),
    key = useRef(crypto.randomUUID()),
    [busy, set] = state(false);
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<
          string,
          string
        >;
        const { raw_text, precision, at, ...values } = f;
        const payload: any = { ...edit?.payload };
        for (const [key, v] of Object.entries(values))
          if (v)
            payload[key] = ["action", "meal"].includes(key) ? v : Number(v);
          else delete payload[key];
        if (payload.duration_s)
          payload.duration_s = Math.round(payload.duration_s * 60);
        const fields = {
          raw_text,
          precision,
          payload,
          occurred_at: at ? d + "T" + at + ":00+08:00" : null,
        };
        set(true);
        try {
          if (edit)
            await api(
              "events/" + edit.id,
              { ...fields, expected_revision: edit.revision },
              "PATCH",
            );
          else
            await api(
              "events",
              {
                ...fields,
                journal_date: d,
                external_event_id: key.current,
                kind: k,
                source_system: "web",
                source_type: "manual",
              },
              "POST",
              { "Idempotency-Key": key.current },
            );
          reload();
        } finally {
          set(false);
        }
      }}
    >
      <h2>
        {edit ? "修正记录" : "记一笔"} · {d.slice(5)}
      </h2>
      <select
        aria-label="类型"
        disabled={!!edit}
        value={k}
        onChange={(e) => kind(e.target.value as Kind)}
      >
        {categories.map((k) => (
          <option key={k} value={k}>
            {labels[k]}
          </option>
        ))}
      </select>
      <label>
        发生时间（未知可留空）
        <input
          type="time"
          name="at"
          defaultValue={edit?.occurred_at ? clock(edit.occurred_at) : ""}
        />
      </label>
      <textarea
        placeholder="发生了什么？"
        name="raw_text"
        required
        defaultValue={edit?.raw_text}
      />
      {k === "meal" && (
        <select name="meal" defaultValue={edit?.payload.meal}>
          {["早餐", "午餐", "晚餐", "加餐"].map((m) => (
            <option key={m}>{m}</option>
          ))}
        </select>
      )}
      {k === "exercise" && (
        <input
          name="action"
          required
          placeholder="动作或运动名称"
          defaultValue={edit?.payload.action}
        />
      )}
      {Object.entries({
        kg: "体重 kg",
        volume_ml: "本次饮水 mL",
        duration_s: "时长（分钟）",
        sets: "组数",
        reps: "总次数",
        distance_m: "距离 m",
      })
        .filter(([f]) =>
          k === "exercise"
            ? !["kg", "volume_ml"].includes(f)
            : f ===
              (
                {
                  water: "volume_ml",
                  weight: "kg",
                  reading: "duration_s",
                  sleep: "duration_s",
                  meditation: "duration_s",
                } as any
              )[k],
        )
        .map(([f, t]) => (
          <label key={f}>
            {t}
            <input
              name={f}
              type="number"
              min="0.01"
              step="any"
              required={k !== "exercise"}
              defaultValue={
                edit?.payload[f]
                  ? edit.payload[f] / (f === "duration_s" ? 60 : 1)
                  : ""
              }
            />
          </label>
        ))}
      <select name="precision" defaultValue={edit?.precision}>
        {Object.entries(precision).map(([v, t]) => (
          <option key={v} value={v}>
            {t}
          </option>
        ))}
      </select>
      <button disabled={busy} className="green">
        保存记录
      </button>
      {edit && (
        <button type="button" onClick={remove}>
          删除事件
        </button>
      )}
    </form>
  );
}
function MediaForm({
  d,
  comic,
  events,
  reload,
  revision,
}: {
  d: string;
  comic: boolean;
  events: Entry[];
  reload: () => void;
  revision: number;
}) {
  const [chars, set] = state<any[]>([]),
    [busy, wait] = state(false);
  effect(() => {
    if (comic)
      api("settings").then((x) =>
        set(x.characters.filter((c: any) => c.consent)),
      );
  }, []);
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget),
          links = f.getAll("event") as string[];
        if (comic && (!links.length || links.length > 6))
          throw Error("请选择 1 至 6 条记录");
        wait(true);
        try {
          const media_id = await upload(
            f.get("file") as File,
            d,
            comic ? "comic" : String(f.get("kind")),
          );
          if (comic)
            await api("days/" + d + "/comics", {
              media_id,
              character_version: f.get("character"),
              generation_source: f.get("source"),
              style: "手动上传",
              source_revision: revision,
              panels: links.map((id) => {
                const e = events.find((x) => x.id === id)!;
                return {
                  caption: e.raw_text,
                  time: clock(e.occurred_at),
                  linked_event_ids: [id],
                };
              }),
            });
          else
            for (const id of links)
              await api("events/" + id + "/media", { media_id });
          reload();
        } finally {
          wait(false);
        }
      }}
    >
      <h2>{comic ? "上传漫画" : "添加照片与截图"}</h2>
      <input
        type="file"
        name="file"
        required
        accept="image/png,image/jpeg,image/webp,image/heic"
      />
      <small>每张最多 20 MiB · 仅私密保存</small>
      {comic ? (
        <>
          {!chars.length && <small>请先在设置中确认角色授权</small>}
          <select required name="character">
            {chars.map((c) => (
              <option value={c.version} key={c.version}>
                {c.name}
              </option>
            ))}
          </select>
          <input name="source" required placeholder="插画来源 / 生成工具" />
        </>
      ) : (
        <select name="kind">
          <option value="photo">生活照片</option>
          <option value="original_screenshot">原始截图</option>
        </select>
      )}
      <small>{comic ? "按时间顺序选择分镜对应事件" : "关联事件（可选）"}</small>
      {events.map((e) => (
        <label key={e.id}>
          <input type="checkbox" value={e.id} name="event" />
          {e.raw_text}
        </label>
      ))}
      <button className="green" disabled={busy || (comic && !chars.length)}>
        {busy ? "上传中…" : "保存"}
      </button>
    </form>
  );
}
