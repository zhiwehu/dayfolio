"use client";
import React, { useState as state, useEffect as effect, useRef } from "react";
import dynamic from "next/dynamic";
import {
  BookOpen,
  ArrowUp,
  ArrowUpRight,
  Check,
  Sunrise,
  Sun,
  Sunset,
  MoonStar,
  ChartNoAxesCombined,
  ChevronLeft,
  ChevronRight,
  CalendarDays,
  FileDown,
  LoaderCircle,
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
  LockKeyhole,
  Settings2,
  PawPrint,
} from "lucide-react";
import {
  today,
  shift,
  aggregate,
  fragmentKey,
  actionTotals,
  displayTime,
  chronological,
  training,
  clock,
  labels,
  precision,
  Kind,
  Entry,
  date,
  blank,
} from "../lib/model";
import { possibleDuplicateIds } from "../lib/possible-duplicates";
import Landscape from "./landscape";
import PageLoad from "./pageload";
import Recovery from "./recovery";
import { LocalPasswordRecovery, RecoveryCodePanel } from "./local-recovery";
const Trends = dynamic(() => import("./trends"), {
  ssr: false,
  loading: () => <PageLoad label="打开趋势" />,
});
const Settings = dynamic(() => import("./settings"), {
  ssr: false,
  loading: () => <PageLoad label="打开设置" />,
});
export async function api(
  url: string,
  data?: any,
  method = data ? "POST" : "GET",
  headers: Record<string, string> = {},
  signal?: AbortSignal,
) {
  const r = await fetch("/api/v1/" + url, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: data ? JSON.stringify(data) : undefined,
    cache: "no-store",
    signal,
  });
  const out = await r.json();
  // A canceled day read must not redirect from a stale response.
  signal?.throwIfAborted();
  if (!r.ok) {
    if (r.status === 401 && !["login"].includes(url) && method !== "DELETE")
      location.replace("/login");
    if (out.error?.code === "active_grant")
      throw Error("已有同名有效授权，请核对下方列表。");
    if (out.error?.code === "already_initialized")
      throw Error("already_initialized");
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

const inks = { ocean: "靛海", pine: "松烟", clay: "赤陶" };
type Ink = keyof typeof inks;
const preference = "dayfolio-ink";
function InkPicker({ ink, onPick }: { ink: Ink; onPick: (v: Ink) => void }) {
  return (
    <fieldset className="inks">
      <legend>手账配色</legend>
      <div>
        {(Object.keys(inks) as Ink[]).map((k) => (
          <button
            type="button"
            key={k}
            data-ink={k}
            aria-pressed={ink === k}
            onClick={() => onPick(k)}
          >
            <span>{ink === k && <Check />}</span>
            {inks[k]}
          </button>
        ))}
      </div>
    </fieldset>
  );
}
function DayPart({ name }: { name: string }) {
  const Glyph =
    (
      { 晨间: Sunrise, 午间: Sun, 下午: Sunset, 晚间: MoonStar } as Record<
        string,
        typeof Sun
      >
    )[name] || Clock3;
  return (
    <h3>
      <Glyph aria-hidden="true" />
      {name}
    </h3>
  );
}
export function Brand() {
  return (
    <a className="brand" href="/journal">
      <span className="cat face" aria-hidden="true" />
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

type Photo = {
  id: string;
  filename: string;
  kind: string;
  captured_at?: string;
  source: string;
};
function ComicArtwork({
  mediaId,
  onOpen,
}: {
  mediaId: string;
  onOpen: () => void;
}) {
  const [preview, setPreview] = state<"loading" | "ready" | "error">("loading");
  const [original, setOriginal] = state<"idle" | "loading" | "ready" | "error">(
    "idle",
  );
  const previewImage = useRef<HTMLImageElement>(null);
  const imageUrl = src(mediaId);
  // The existing 480px thumbnail is an authenticated, same-origin preview of
  // the exact artwork. Show it first, then load the original only if the
  // contained image needs more physical pixels. Never crop or change panels.
  effect(() => {
    if (preview === "error") {
      setOriginal((old) => (old === "idle" ? "loading" : old));
      return;
    }
    if (preview !== "ready" || original !== "idle") return;
    const image = previewImage.current;
    if (!image) return;
    const update = () => {
      const { width, height } = image.getBoundingClientRect();
      if (!width || !height || !image.naturalWidth || !image.naturalHeight)
        return;
      const scale =
        Math.min(width / image.naturalWidth, height / image.naturalHeight) *
        (window.devicePixelRatio || 1);
      if (scale > 1) setOriginal((old) => (old === "idle" ? "loading" : old));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(image);
    window.addEventListener("resize", update);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [preview, original]);
  const visible = preview === "ready" || original === "ready";
  const failed = preview === "error" && original === "error";
  return (
    <button aria-label="放大漫画" className="art comic-art" onClick={onOpen}>
      {!visible && (
        <span className="comic-loading" role="status">
          <PawPrint aria-hidden="true" />
          {failed ? "漫画暂时无法加载" : "漫画正在加载…"}
        </span>
      )}
      {original !== "ready" && (
        <img
          fetchPriority="high"
          alt="今日漫画"
          src={imageUrl + "?thumb"}
          ref={(element) => {
            previewImage.current = element;
            if (element?.complete && element.naturalWidth) setPreview("ready");
          }}
          onLoad={() => setPreview("ready")}
          onError={() => setPreview("error")}
          className={preview === "ready" ? "loaded" : ""}
        />
      )}
      {(original === "loading" || original === "ready") && (
        <img
          alt={original === "ready" ? "今日漫画" : ""}
          aria-hidden={original !== "ready"}
          src={imageUrl}
          ref={(element) => {
            if (element?.complete && element.naturalWidth) setOriginal("ready");
          }}
          onLoad={() => setOriginal("ready")}
          onError={() => setOriginal("error")}
          className={original === "ready" ? "loaded" : ""}
        />
      )}
      <Expand />
    </button>
  );
}
function stamp(e: Entry) {
  return (
    clock(displayTime(e)) + (!e.occurred_at && e.received_at ? " 记录时间" : "")
  );
}
function group(t: string | null) {
  if (!t) return "时间未知";
  const h = Number(clock(t).slice(0, 2));
  return h < 11 ? "晨间" : h < 14 ? "午间" : h < 18 ? "下午" : "晚间";
}
function SleepStages({ entry }: { entry: Entry }) {
  const names = { deep: "深睡", light: "浅睡", rem: "快速眼动", awake: "清醒" };
  const stages: { stage: keyof typeof names; duration_s: number }[] =
    entry.payload.stages ?? [];
  if (!stages.length) return null;
  return (
    <details>
      <summary>
        睡眠阶段 <ChevronRight />
      </summary>
      {Object.entries(names).map(([key, label]) => {
        const duration = stages
          .filter((x) => x.stage === key)
          .reduce((total, x) => total + x.duration_s, 0);
        return duration ? (
          <small key={key}>
            {label} · {time(duration)}
          </small>
        ) : null;
      })}
    </details>
  );
}
function timeline(events: Entry[], photos: Photo[]) {
  type Row = {
    id: string;
    occurred_at: string | null;
    items: Entry[];
    images: Photo[];
  };
  const rows: Row[] = [],
    grouped = new Map<string, Row>(),
    linked = new Map<string, Row>();
  for (const e of events) {
    const key = fragmentKey(e);
    let row = grouped.get(key);
    if (!row) {
      row = { id: e.id, occurred_at: displayTime(e), items: [], images: [] };
      grouped.set(key, row);
      rows.push(row);
    }
    row.items.push(e);
    for (const id of e.media) if (!linked.has(id)) linked.set(id, row);
  }
  for (const m of photos) {
    const row = linked.get(m.id);
    if (row) row.images.push(m);
    else
      rows.push({
        id: m.id,
        occurred_at: m.captured_at ?? null,
        items: [],
        images: [m],
      });
  }
  return rows.sort(chronological);
}
function BodyNotes({
  events,
  metrics,
  goals,
  onTrends,
}: {
  events: Entry[];
  metrics: ReturnType<typeof aggregate>;
  goals: Record<string, number>;
  onTrends: () => void;
}) {
  const fields = [
    "sleep",
    "weight",
    "water",
    "meal",
    "aerobic",
    "strength",
  ] as const;
  const notes = fields.map((k) => {
    const workout = k === "aerobic" || k === "strength";
    const list = events.filter((e) =>
      workout ? e.kind === "exercise" && training(e) === k : e.kind === k,
    );
    if (!list.length) return null;
    const value =
      k === "meal"
        ? [...new Set(list.map((e) => e.payload.meal))].join("、")
        : metrics[k];
    const format = (v: number) =>
      k === "weight"
        ? v + " kg"
        : k === "water"
          ? v + " mL"
          : k === "strength"
            ? v + " 次"
            : time(v);
    const distance = metrics.aerobic_distance_m;
    const detail =
      k === "strength"
        ? Object.entries(actionTotals(list))
            .map(([name, n]) => name + " × " + n)
            .concat(list.filter((e) => !e.payload.reps).map(desc))
        : k === "aerobic"
          ? [...new Set(list.map((e) => e.payload.action))].join("、")
          : k === "weight" || k === "sleep"
            ? list
                .filter((e) => k === "sleep" || e.payload.kg === value)
                .slice(0, 1)
                .map(stamp)
                .join("")
            : "";
    return (
      <section key={k}>
        <div>
          <Icon k={workout ? "exercise" : k} />
          {k === "aerobic"
            ? "有氧运动"
            : k === "strength"
              ? "力量训练"
              : labels[k]}
        </div>
        <strong className={k === "meal" ? "meals" : undefined}>
          {[
            typeof value === "string" ? value : value ? format(value) : null,
            k === "aerobic" && distance
              ? +(distance / 1000).toFixed(3) + " km"
              : null,
          ]
            .filter(Boolean)
            .join(" · ") || "已记录"}
        </strong>
        {Array.isArray(detail) ? (
          <small className="repetitions">
            {detail.map((item, i) => (
              <span key={i}>{item}</span>
            ))}
          </small>
        ) : (
          detail && <small>{detail}</small>
        )}
        {goals[k] && (
          <small>
            目标 {format(goals[k])}
            {typeof value === "number" &&
              k !== "weight" &&
              (value >= goals[k]
                ? " · 已达成"
                : " · 还差 " + format(goals[k] - value))}
          </small>
        )}
      </section>
    );
  });
  return notes.some(Boolean) ? (
    <article className="health">
      <div className="between">
        <h2>
          <HeartPulse />
          身体笔记
        </h2>
        <button aria-label="查看趋势" onClick={onTrends}>
          <ChartNoAxesCombined />
          <ChevronRight />
        </button>
      </div>
      {notes}
    </article>
  ) : null;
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
function Login({
  local,
  needsSetup,
  localRecoveryAvailable,
}: {
  local: boolean;
  needsSetup: boolean;
  localRecoveryAvailable: boolean;
}) {
  const [busy, setBusy] = state(false);
  const [changed, notify] = state(false);
  const [recover, setRecover] = state(false);
  const [setupError, setSetupError] = state("");
  const [recoveryCode, setRecoveryCode] = state("");
  const finish = () => {
    const next = new URLSearchParams(location.search).get("next");
    location.replace(
      next && /^\/(journal|settings|trends)(\/[\d-]+)?$/.test(next)
        ? next
        : "/journal",
    );
  };
  effect(() => {
    if (new URLSearchParams(location.search).has("changed")) notify(true);
  }, []);
  if (recoveryCode)
    return (
      <div className="login">
        <div className="paper">
          <Brand />
          <RecoveryCodePanel
            code={recoveryCode}
            onDone={() => {
              setRecoveryCode("");
              finish();
            }}
          />
        </div>
      </div>
    );
  if (recover && localRecoveryAvailable && !needsSetup)
    return (
      <div className="login">
        <LocalPasswordRecovery
          onBack={() => setRecover(false)}
          brand={<Brand />}
        />
      </div>
    );
  if (recover && !local)
    return (
      <div className="login">
        <Recovery onBack={() => setRecover(false)} brand={<Brand />} />
      </div>
    );
  return (
    <div className="login">
      <form
        className="paper"
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
          setBusy(true);
          setSetupError("");
          try {
            const fields = Object.fromEntries(new FormData(e.currentTarget));
            if (needsSetup && fields.password !== fields.confirm_password) {
              setSetupError("两次输入的密码不一致");
              setBusy(false);
              return;
            }
            const out = await api(
              needsSetup ? "setup" : "login",
              needsSetup
                ? {
                    password: fields.password,
                    create_recovery: fields.create_recovery === "on",
                  }
                : fields,
            );
            if (needsSetup && typeof out.recovery_code === "string") {
              setRecoveryCode(out.recovery_code);
              setBusy(false);
              return;
            }
          } catch (error) {
            setBusy(false);
            if (needsSetup) {
              setSetupError(
                error instanceof Error &&
                  error.message === "already_initialized"
                  ? "此手账已经设置过密码，请刷新登录。"
                  : "未能设置密码，请检查密码长度或刷新重试。",
              );
              return;
            }
            throw error;
          }
          finish();
        }}
      >
        <Brand />
        <div className="frontispiece" aria-hidden="true" />
        <h2>{needsSetup ? "创建我的私人手账" : "打开我的手账"}</h2>
        {needsSetup && (
          <small>
            第一次使用，请设置自己的登录密码（至少 12
            位），建议保存到密码管理器。数据仅保存在本机。
          </small>
        )}
        {changed && <small role="status">登录信息已更新，请重新登录。</small>}
        {!local && (
          <input
            type="email"
            aria-label="邮箱"
            autoComplete="username"
            name="email"
            placeholder="邮箱"
            required
          />
        )}
        <input
          aria-label={needsSetup ? "设置密码" : "密码"}
          autoComplete={needsSetup ? "new-password" : "current-password"}
          type="password"
          name="password"
          placeholder={
            needsSetup ? "至少 12 位密码" : local ? "本地密码" : "密码"
          }
          minLength={needsSetup ? 12 : undefined}
          maxLength={needsSetup ? 128 : undefined}
          required
        />
        {needsSetup && (
          <input
            type="password"
            aria-label="确认密码"
            name="confirm_password"
            autoComplete="new-password"
            placeholder="再次输入密码"
            required
            minLength={12}
            maxLength={128}
          />
        )}
        {setupError && (
          <small role="alert" className="recovery-notice">
            {setupError}
          </small>
        )}
        {needsSetup && localRecoveryAvailable && (
          <label className="recovery-opt-in">
            <input type="checkbox" name="create_recovery" />{" "}
            同时生成找回密码的恢复码（推荐）
          </label>
        )}
        <button className="green" disabled={busy}>
          <LockKeyhole />
          {busy ? "正在打开…" : needsSetup ? "设置密码并打开手账" : "登录"}
        </button>
        {!needsSetup && (!local || localRecoveryAvailable) && (
          <button
            type="button"
            className="recovery-link"
            onClick={() => setRecover(true)}
          >
            忘记密码？
          </button>
        )}
        <small>
          {local ? "本地独立存储 · 仅限本人访问" : "私人手账 · 仅限本人访问"}
        </small>
      </form>
    </div>
  );
}
export default function Journal({
  local,
  localRecoveryAvailable,
  login,
  needsSetup,
  route,
  firstDay,
  demo,
}: {
  demo: boolean;
  local: boolean;
  localRecoveryAvailable: boolean;
  login: boolean;
  needsSetup: boolean;
  route: string[];
  firstDay?: ReturnType<
    ReturnType<typeof import("../lib/journal-view").journalView>["dayView"]
  >;
}) {
  const recent = useRef(new Map<string, { time: number; value: any }>()),
    resolved = useRef(firstDay);
  const [offline, markOffline] = state(false);
  const [retrying, markRetrying] = state(false);
  const dayRead = useRef<{ cancel: () => void; retry: () => void } | null>(
    null,
  );
  const [page, setPage] = state(
      ["journal", "trends", "settings"].includes(route[0])
        ? route[0]
        : "journal",
    ),
    [d, setD] = state(
      firstDay?.journal_date ??
        (date.safeParse(route[1]).success ? route[1] : today()),
    ),
    [data, set] = state<any>(firstDay ?? null),
    [mode, show] = state(""),
    [index, view] = state(0),
    [zoom, scale] = state(1),
    [msg, say] = state(""),
    [month, setMonth] = state(d.slice(0, 7) + "-01"),
    [picked, pick] = state<string>();
  const selection = useRef({ page, d });
  selection.current = { page, d };
  const [printing, setPrinting] = state(false);
  const [ink, setInk] = state<Ink>("ocean");
  effect(() => {
    try {
      const selected = localStorage.getItem(preference);
      if (selected && Object.hasOwn(inks, selected)) setInk(selected as Ink);
    } catch {
      /* Private browsing may disable storage. */
    }
  }, []);
  effect(() => {
    document.body.dataset.ink = ink;
  }, [ink]);
  function changeInk(value: Ink) {
    setInk(value);
    try {
      localStorage.setItem(preference, value);
    } catch {
      say("当前浏览器仅本次使用此配色");
    }
  }
  const picker = <InkPicker ink={ink} onPick={changeInk} />;
  const close = () => show("");
  effect(() => {
    const err = (e: PromiseRejectionEvent) => {
      e.preventDefault();
      say(e.reason.message || "操作失败");
    };
    window.addEventListener("unhandledrejection", err);
    window.onpopstate = () => {
      const [, section, day] = location.pathname.split("/");
      if (login || !["journal", "settings", "trends"].includes(section))
        return location.reload();
      const target = date.safeParse(day).success ? day : today();
      if (
        section !== selection.current.page ||
        (section === "journal" && target !== selection.current.d)
      ) {
        dayRead.current?.cancel();
        markOffline(false);
        markRetrying(false);
      }
      resolved.current = undefined;
      close();
      pick(undefined);
      setPage(section);
      if (section === "journal") {
        setD(target);
        set((old: any) =>
          old?.journal_date === target ? old : cached(target),
        );
      }
    };
    window.onpageshow = (e) => {
      if (e.persisted) location.reload();
    };
    if ("serviceWorker" in navigator && process.env.NODE_ENV === "production")
      navigator.serviceWorker.register("/sw.js");
    return () => {
      window.onpopstate = null;
      window.onpageshow = null;
      window.removeEventListener("unhandledrejection", err);
    };
  }, []);
  effect(() => {
    if (msg) {
      const t = setTimeout(() => say(""), 3500);
      return () => clearTimeout(t);
    }
  }, [msg]);
  function cached(key: string) {
    const entry = recent.current.get(key);
    return entry && Date.now() - entry.time < 30000 ? entry.value : null;
  }
  effect(() => {
    if (login || page !== "journal") return;
    let alive = true;
    let active: AbortController | null = null;
    const cancel = () => {
      const request = active;
      active = null;
      request?.abort();
    };
    const update = async () => {
      if (!alive || document.hidden || active) return;
      const request = new AbortController();
      active = request;
      // Only this read-only poll may time out and be retried. Mutations
      // retain their existing request/receipt handling.
      const deadline = window.setTimeout(() => request.abort(), 15000);
      try {
        const v = await api("days/" + d, undefined, "GET", {}, request.signal);
        if (!alive || active !== request) return;
        if (v.journal_date !== d) throw Error("unexpected journal date");
        markOffline(false);
        const target = d;
        recent.current.delete(target);
        if (recent.current.size >= 6)
          recent.current.delete(recent.current.keys().next().value!);
        recent.current.set(target, { time: Date.now(), value: v });
        set((old: any) =>
          JSON.stringify(old) === JSON.stringify(v) ? old : v,
        );
      } catch {
        if (alive && active === request) markOffline(true);
      } finally {
        clearTimeout(deadline);
        if (active === request) {
          active = null;
          if (alive) markRetrying(false);
        }
      }
    };
    const retry = () => {
      if (!alive || document.hidden) return;
      markRetrying(true);
      void update();
    };
    const read = { cancel, retry };
    dayRead.current = read;
    const disconnected = () => {
      if (!alive) return;
      cancel();
      markOffline(true);
      markRetrying(false);
    };
    if (resolved.current?.journal_date === d) {
      recent.current.set(d, { time: Date.now(), value: resolved.current });
      resolved.current = undefined;
      if (!route[1]) history.replaceState({}, "", "/journal/" + d);
    } else void update();
    const timer = setInterval(update, d === today() ? 10000 : 60000);
    window.addEventListener("focus", update);
    window.addEventListener("online", update);
    window.addEventListener("offline", disconnected);
    document.addEventListener("visibilitychange", update);
    return () => {
      alive = false;
      cancel();
      if (dayRead.current === read) dayRead.current = null;
      clearInterval(timer);
      window.removeEventListener("focus", update);
      window.removeEventListener("online", update);
      window.removeEventListener("offline", disconnected);
      document.removeEventListener("visibilitychange", update);
    };
  }, [d, page, login]);
  const go = (p: string, day = d) => {
    resolved.current = undefined;
    close();
    setPage(p);
    setD(day);
    if (page !== p || day !== d) {
      dayRead.current?.cancel();
      set(p === "journal" ? cached(day) : null);
      markOffline(false);
      markRetrying(false);
    }
    pick(undefined);
    history.pushState({}, "", "/" + p + (p === "journal" ? "/" + day : ""));
    window.scrollTo(0, 0);
  };
  const day = (s: string) => go("journal", s);
  const connections = () => {
    go("settings");
    history.replaceState({}, "", "/settings#connection");
  };
  const a = data || { ...blank(), media: [], dates: [], goals: {} },
    events: Entry[] = [...a.events].sort(chronological),
    comic = a.comics[0],
    photos: Photo[] = a.media
      .filter((m: Photo) => m.kind !== "comic")
      .sort((a: Photo, b: Photo) =>
        chronological(
          { occurred_at: a.captured_at },
          { occurred_at: b.captured_at },
        ),
      ),
    rows = timeline(events, photos),
    gallery = comic
      ? [a.media.find((m: any) => m.id === comic.media_id), ...photos]
      : photos,
    current = gallery[index],
    review = a.review,
    metrics = aggregate(a);
  const syncState =
    offline || a.sync?.pending
      ? "pending"
      : a.sync?.count
        ? "on"
        : a.agentActive
          ? "pending"
          : "off";
  const syncLabel = { on: "已同步", pending: "待同步", off: "未连接" }[
    syncState
  ];
  const syncInfo = offline
    ? "刷新失败，请检查网络"
    : a.sync?.pending
      ? a.sync.pending + " 个附件待重试"
      : a.sync?.count
        ? "已收到 " + a.sync.count + " 条记录"
        : a.agentActive
          ? "当日尚未收到记录"
          : "没有有效写入授权";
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
  effect(() => {
    if (picked)
      document
        .querySelector(".moment.lit")
        ?.scrollIntoView({ block: "center" });
  }, [picked]);
  const toast = msg && (
    <div className="toast" role="alert">
      {msg}
    </div>
  );
  if (login)
    return (
      <>
        <Login
          local={local}
          needsSetup={needsSetup}
          localRecoveryAvailable={localRecoveryAvailable}
        />
        {toast}
      </>
    );
  const duplicateHints =
    page === "journal" ? possibleDuplicateIds(events) : new Set<string>();
  const prev = a.dates.filter((s: string) => s < d).at(-1),
    next = a.dates.find((s: string) => s > d);
  const weekday = new Date(d).getUTCDay();
  const week = Array.from({ length: 7 }, (_, i) =>
    shift(d, i - ((weekday + 6) % 7)),
  );
  const volume = a.dates.indexOf(d) + 1;
  const sceneEvents = events.filter((e) => displayTime(e)),
    moments = [...new Set(sceneEvents.map((e) => stamp(e)))],
    focus = picked
      ? {
          time: picked,
          linked_event_ids: sceneEvents
            .filter((e) => stamp(e) === picked)
            .map((e) => e.id),
        }
      : undefined;
  async function exportDay() {
    if (printing) return;
    setPrinting(true);
    say("正在排版 " + d + " 的手账…");
    try {
      const { downloadDay } = await import("./day-pdf");
      const namesByKey = {
        sleep: "睡眠",
        water: "饮水",
        weight: "体重",
        aerobic: "有氧运动",
        strength: "力量训练",
        meditation: "冥想",
      };
      const stats = (
        Object.keys(namesByKey) as (keyof typeof namesByKey)[]
      ).flatMap((k) => {
        const value = metrics[k],
          goal = a.goals[k];
        if (value == null && !goal) return [];
        const format = (n: number) =>
          k === "water"
            ? n + " mL"
            : k === "weight"
              ? n + " kg"
              : k === "strength"
                ? n + " 次"
                : time(n);
        return [
          {
            name: namesByKey[k],
            value: value == null ? "未记录" : format(value),
            goal: goal ? format(goal) : undefined,
          },
        ];
      });
      const url = (id: string) => src(id) + "?pdf";
      await downloadDay({
        date: d,
        weekday: names[weekday],
        title: review?.title || "今日小记",
        summary: review?.daily_summary,
        comic: comic ? url(comic.media_id) : undefined,
        stats,
        rows: rows.map(({ items, images, occurred_at: t }) => ({
          time: t ? clock(t) : "—",
          recorded: !!items[0]?.received_at && !items[0]?.occurred_at,
          text:
            [...new Set(items.map((e) => e.raw_text))].join(" · ") ||
            (images[0]?.kind === "photo" ? "生活照片" : "原始截图"),
          detail: items.map(desc).filter(Boolean).join("　"),
          images: images.map((m) => url(m.id)),
        })),
        reflection: review?.reflection,
        next: review?.next_steps,
        stale: review?.source_revision !== a.revision,
      });
      say("已生成 " + d + " 的 PDF");
    } catch {
      say("未能生成完整 PDF，请检查网络和图片后重试。");
    } finally {
      setPrinting(false);
    }
  }
  return (
    <>
      <a className="skip" href="#content">
        跳至正文
      </a>
      <header>
        <div className="wrap bar">
          <Brand />

          <nav aria-label="主要页面">
            <button
              aria-current={page === "journal" ? "page" : undefined}
              className={page === "journal" ? "active" : ""}
              onClick={() => day(d)}
            >
              <BookOpen />
              日记
            </button>
            <button
              aria-current={page === "trends" ? "page" : undefined}
              className={page === "trends" ? "active" : ""}
              onClick={() => go("trends")}
            >
              <ChartNoAxesCombined />
              趋势
            </button>
          </nav>
          <div className="row">
            {page === "journal" && (data || offline) && (
              <button
                className="sync"
                onClick={connections}
                title={d + " · " + syncInfo}
              >
                <b aria-hidden="true" className={syncState} />
                {syncLabel}
              </button>
            )}
            <button
              aria-label="个人设置"
              aria-current={page === "settings" ? "page" : undefined}
              className="avatar"
              title="个人设置"
              onClick={() =>
                page === "settings" ? window.scrollTo(0, 0) : go("settings")
              }
            >
              <Settings2 aria-hidden="true" />
            </button>
          </div>
        </div>
      </header>
      <main id="content" tabIndex={-1} className="wrap">
        {page === "settings" ? (
          <Settings
            appearance={picker}
            invalidate={() => recent.current.clear()}
          />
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
                    title="打开日历"
                    onClick={() => {
                      setMonth(d.slice(0, 7) + "-01");
                      show("calendar");
                    }}
                  >
                    <CalendarDays />
                    <span>
                      {d.slice(0, 4)} / {d.slice(5, 7)}
                    </span>
                  </button>
                  <button aria-label="后一天" onClick={() => day(shift(d, 1))}>
                    <ChevronRight />
                  </button>
                </div>
                <button className="pill" onClick={() => day(today())}>
                  今天
                </button>
                <button
                  className="pdf-download"
                  aria-label="导出当天 PDF"
                  title="导出当天 PDF"
                  aria-busy={printing}
                  disabled={
                    printing ||
                    a.journal_date !== d ||
                    !(rows.length || review || comic)
                  }
                  onClick={exportDay}
                >
                  <span className="pdf-sticker" aria-hidden="true">
                    {printing ? (
                      <LoaderCircle className="pdf-spin" />
                    ) : (
                      <FileDown />
                    )}
                  </span>
                  <span>{printing ? "生成中" : "PDF"}</span>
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
              offline ? (
                <div className="day-read-notice">
                  <p role="alert">暂时无法翻开这一天，请检查网络。</p>
                  <button
                    disabled={retrying}
                    onClick={() => dayRead.current?.retry()}
                  >
                    {retrying ? "重试中…" : "重试"}
                  </button>
                </div>
              ) : (
                <PageLoad />
              )
            ) : (
              <div className="folio" key={d}>
                {offline && (
                  <div className="day-read-notice">
                    <p role="status">
                      暂时无法同步，正在显示上次成功加载的内容。
                    </p>
                    <button
                      disabled={retrying}
                      onClick={() => dayRead.current?.retry()}
                    >
                      {retrying ? "重试中…" : "重试"}
                    </button>
                  </div>
                )}
                <section className="spread">
                  <div className="opening">
                    <div className="issue">
                      <span>
                        {demo ? "虚构演示" : "生活手账"}　/　
                        {volume
                          ? "VOL. " + String(volume).padStart(3, "0")
                          : "未收录"}
                      </span>
                      <span className="season">
                        {
                          [
                            "冬",
                            "冬",
                            "春",
                            "春",
                            "春",
                            "夏",
                            "夏",
                            "夏",
                            "秋",
                            "秋",
                            "秋",
                            "冬",
                          ][+d.slice(5, 7) - 1]
                        }{" "}
                        · {d.slice(0, 4)}
                      </span>
                    </div>
                    <div className="dateprint">
                      <strong aria-label={d}>{d.slice(-2)}</strong>
                      <div>
                        {+d.slice(5, 7)} 月
                        <br />
                        星期{names[weekday]}
                      </div>
                      <span className="cat stroll" aria-hidden="true" />
                    </div>
                    <h1>
                      {review?.title ||
                        (events.length ? "今日小记" : "这一页，留给时光。")}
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
                      <p className="opening-record-count">
                        已记录 {rows.length} 个生活片段，今日小记待整理。
                      </p>
                    ) : (
                      <p>
                        {a.agentActive
                          ? "和已连接的智能体聊聊今天。收到记录后，这一页会自动更新。"
                          : "这一天还没有同步记录。连接智能体后，聊天里的生活片段会出现在这里。"}
                      </p>
                    )}
                    {review && review.source_revision !== a.revision && (
                      <small className="opening-pending">
                        已有新记录，小记待更新
                      </small>
                    )}
                    {!comic && !a.agentActive && !events.length && (
                      <button className="green" onClick={connections}>
                        连接智能体
                        <ChevronRight />
                      </button>
                    )}
                    {review && (review.reflection || review.next_steps) && (
                      <article className="notepaper cover-note" id="letter">
                        <span className="cat mail" aria-hidden="true" />
                        <div className="letter-date">
                          {d.replaceAll("-", " . ")}　 /　夜
                        </div>
                        <h2>
                          <Feather />
                          晚间回信
                        </h2>
                        {review.source_revision !== a.revision && (
                          <small>记录已变动，复盘待更新</small>
                        )}

                        {review.reflection && (
                          <>
                            <h4>做得好的事</h4>
                            <p>{review.reflection}</p>
                          </>
                        )}
                        {review.next_steps && (
                          <>
                            <h4>明日小目标</h4>
                            <p>{review.next_steps}</p>
                          </>
                        )}
                      </article>
                    )}
                  </div>
                  <div className="plate">
                    <div className="print">
                      {comic ? (
                        <ComicArtwork
                          key={comic.media_id}
                          mediaId={comic.media_id}
                          onOpen={() => open(comic.media_id)}
                        />
                      ) : (
                        <Landscape
                          events={events}
                          selected={focus?.linked_event_ids}
                          onPick={(e) => {
                            pick(stamp(e));
                          }}
                        />
                      )}
                      <div className="printline">
                        <span>
                          {comic
                            ? "今日漫画"
                            : moments.length
                              ? "时段分布 · 漫画待绘"
                              : "扉页 · 等待漫画"}
                        </span>
                        <span>{d.replaceAll("-", " . ")}</span>
                        <span>{volume ? "Nº " + fmt(volume) : "—"}</span>
                      </div>
                    </div>
                    {(a.comic_pending ||
                      (comic && comic.source_revision !== a.revision)) && (
                      <small>漫画待更新</small>
                    )}
                  </div>
                </section>

                <BodyNotes
                  events={events}
                  metrics={metrics}
                  goals={a.goals}
                  onTrends={() => go("trends")}
                />
                <div className="columns">
                  {rows.length > 0 && (
                    <article className="moments">
                      <h2>
                        <Clock3 />
                        这一天{" "}
                        <small className="index-count">
                          {rows.length} 个片段
                        </small>
                      </h2>
                      {duplicateHints.size > 0 && (
                        <div
                          className="duplicate-note"
                          aria-label="相近记录提醒"
                        >
                          <Feather aria-hidden="true" />
                          <p>
                            <strong>有 {duplicateHints.size} 条相近记录</strong>
                            <span>
                              不同助手记录的时间和数值相近，可能是重复记录，也可能分别发生。全部保留，仍按原记录统计。
                            </span>
                          </p>
                        </div>
                      )}
                      {rows.map(({ id, items, images, occurred_at: t }, i) => {
                        const e = items[0];
                        const selected = items.some((x) =>
                          focus?.linked_event_ids.includes(x.id),
                        );
                        const texts = [
                          ...new Set(items.map((x) => x.raw_text)),
                        ];
                        return (
                          <React.Fragment key={id}>
                            {(!i ||
                              group(rows[i - 1].occurred_at) !== group(t)) && (
                              <DayPart name={group(t)} />
                            )}
                            <div className={selected ? "moment lit" : "moment"}>
                              <time>
                                {t ? clock(t) : "—"}
                                {e && !e.occurred_at && e.received_at && (
                                  <small>记录时间</small>
                                )}
                                {selected && (
                                  <PawPrint
                                    className="moment-paw"
                                    role="img"
                                    aria-label="选中的记录"
                                    fill="currentColor"
                                    strokeWidth={1.3}
                                  />
                                )}
                              </time>
                              <Icon k={e?.kind ?? "life"} />
                              <div>
                                {e
                                  ? texts.join(" · ")
                                  : images[0].kind === "photo"
                                    ? "生活照片"
                                    : "原始截图"}
                                {e && (
                                  <small>
                                    {[
                                      ...items
                                        .map(desc)
                                        .filter((x) => x && !texts.includes(x)),
                                      ...new Set(
                                        items.map(
                                          (x) =>
                                            x.source_system +
                                            " · " +
                                            precision[x.precision],
                                        ),
                                      ),
                                    ].join("　")}
                                  </small>
                                )}
                                {items.some((x) =>
                                  duplicateHints.has(x.id),
                                ) && (
                                  <span className="duplicate-tag">
                                    可能重复
                                  </span>
                                )}
                                {items
                                  .filter((x) => x.kind === "sleep")
                                  .map((x) => (
                                    <SleepStages key={x.id} entry={x} />
                                  ))}
                                {images.length > 0 && (
                                  <div className="evidence">
                                    {images.map((m) => (
                                      <button
                                        key={m.id}
                                        aria-label={"查看原图 " + m.filename}
                                        onClick={() => open(m.id)}
                                      >
                                        <img
                                          loading="lazy"
                                          src={src(m.id) + "?thumb"}
                                          alt={m.filename}
                                        />
                                        <small>
                                          {m.kind === "photo" ? "照片" : "截图"}{" "}
                                          {m.captured_at &&
                                            clock(m.captured_at)}
                                        </small>
                                      </button>
                                    ))}
                                  </div>
                                )}
                              </div>
                            </div>
                          </React.Fragment>
                        );
                      })}
                    </article>
                  )}
                </div>
                <footer className="page-turn">
                  <button disabled={!prev} onClick={() => day(prev)}>
                    <ChevronLeft />
                    <span>上一篇{prev && <small>{prev}</small>}</span>
                  </button>
                  <button
                    onClick={() => {
                      document
                        .getElementById("content")
                        ?.focus({ preventScroll: true });
                      window.scrollTo(0, 0);
                    }}
                  >
                    <ArrowUp />
                    页首
                  </button>
                  <button disabled={!next} onClick={() => day(next)}>
                    <span>下一篇{next && <small>{next}</small>}</span>
                    <ChevronRight />
                  </button>
                </footer>
              </div>
            )}
          </>
        )}
      </main>
      {mode && (
        <Modal close={close} wide={mode === "gallery"}>
          {toast}
          {mode === "calendar" && (
            <>
              <h2>日历档案</h2>
              <div className="between">
                <button
                  aria-label="上个月"
                  onClick={() => setMonth(shift(month, -1).slice(0, 7) + "-01")}
                >
                  <ChevronLeft />
                </button>
                {month.slice(0, 7)}
                <button
                  aria-label="下个月"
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
                  ? "漫画"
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
                {current.source}{" "}
                {current.captured_at && " · 拍摄 " + clock(current.captured_at)}
                　
                {[
                  ...new Set(
                    events
                      .filter((e) => e.media.includes(current.id))
                      .map(stamp),
                  ),
                ].join("、")}
              </small>
            </>
          )}
        </Modal>
      )}
      {!mode && toast}
    </>
  );
}
