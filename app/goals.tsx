"use client";
import { useState } from "react";
import {
  Scale,
  Droplets,
  Moon,
  Footprints,
  Dumbbell,
  Flower2,
  Check,
  ArrowUpRight,
} from "lucide-react";
import { today, shift, date } from "../lib/model";
import { api } from "./journal";
const kinds = {
  weight: ["体重", "kg", 1, Scale],
  water: ["饮水", "mL", 1, Droplets],
  sleep: ["睡眠", "小时", 3600, Moon],
  aerobic: ["有氧运动", "分钟/日", 60, Footprints],
  strength: ["力量训练", "次/日", 1, Dumbbell],
  meditation: ["冥想", "分钟", 60, Flower2],
} as const;
type Category = keyof typeof kinds;
type Goal = { kind: Category; date: string; until?: string; value: number };
const options = Object.keys(kinds) as Category[];
const format = (g: Goal) =>
  +(g.value / kinds[g.kind][2]).toFixed(2) + " " + kinds[g.kind][1];
export default function Goals({
  goals,
  refresh,
}: {
  goals: Goal[];
  refresh: () => Promise<void>;
}) {
  const [kind, select] = useState<Category>("weight"),
    [value, change] = useState(""),
    [start, setStart] = useState(today()),
    [period, choose] = useState(0),
    [custom, duration] = useState(""),
    [busy, wait] = useState(false),
    [message, notify] = useState("");
  const days = period === -1 ? Number(custom) : period;
  const valid =
    date.safeParse(start).success &&
    start < "9990-01-01" &&
    (period === 0 || (Number.isInteger(days) && days > 0 && days <= 3650));
  const end = valid && days ? shift(start, days - 1) : null;
  const [title, unit, factor] = kinds[kind];
  const history = goals
    .filter((g) => g.kind === kind)
    .slice()
    .reverse()
    .sort((a, b) => b.date.localeCompare(a.date));
  const active = (k: Category) =>
    goals
      .filter(
        (g) =>
          g.kind === k && g.date <= today() && (!g.until || g.until >= today()),
      )
      .sort((a, b) => a.date.localeCompare(b.date))
      .at(-1);
  return (
    <section className="goalbook">
      <div className="goalindex">
        <div className="issue">
          MY GOALS　/　个人目标 <span>✳</span>
        </div>
        {options.map((k) => {
          const [label, , , Icon] = kinds[k],
            current = active(k);
          return (
            <button
              key={k}
              aria-pressed={k === kind}
              onClick={() => {
                select(k);
                change("");
                notify("");
                choose(0);
                setStart(today());
              }}
            >
              <Icon />
              <strong>{label}</strong>
              <small>{current ? format(current) : "未设置"}</small>
              <ArrowUpRight />
            </button>
          );
        })}
      </div>
      <form
        className="plan"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!valid || busy) return;
          wait(true);
          try {
            await api("goals", {
              kind,
              value:
                factor === 1
                  ? Number(value)
                  : Math.round(Number(value) * factor),
              date: start,
              ...(end ? { until: end } : {}),
            });
            await refresh();
            notify(
              title +
                "目标已保存 · " +
                (end ? start + " 至 " + end : "自 " + start + " 起长期生效"),
            );
          } finally {
            wait(false);
          }
        }}
      >
        <h2>{kind === "weight" ? "目标体重" : "每日" + title}</h2>
        <label className="amount">
          <input
            aria-label={title + "目标值"}
            required
            type="number"
            min={
              factor === 60 || kind === "water" || kind === "strength" ? 1 : 0.1
            }
            step={
              factor === 60 || kind === "water" || kind === "strength" ? 1 : 0.1
            }
            value={value}
            placeholder={
              active(kind)
                ? String(+(active(kind)!.value / factor).toFixed(2))
                : "—"
            }
            onChange={(e) => {
              notify("");
              change(e.target.value);
            }}
          />
          {unit}
        </label>
        {kind === "strength" && <small>同一场训练中的多个动作合计一次。</small>}
        {kind === "aerobic" && <small>累计步行、跑步、骑行等有氧时长。</small>}
        <div className="durations">
          {[0, 7, 30, 90, -1].map((n) => (
            <button
              key={n}
              type="button"
              aria-pressed={n === period}
              onClick={() => {
                choose(n);
                notify("");
              }}
            >
              {n === 0 ? "长期" : n === -1 ? "自定义" : n + " 天"}
            </button>
          ))}
        </div>
        <div className="dates">
          <label>
            开始日期
            <input
              required
              type="date"
              max="9989-12-31"
              value={start}
              onChange={(e) => {
                setStart(e.target.value);
                notify("");
              }}
            />
          </label>
          {period === -1 && (
            <label>
              持续天数
              <input
                required
                type="number"
                min="1"
                max="3650"
                value={custom}
                onChange={(e) => {
                  duration(e.target.value);
                  notify("");
                }}
              />
            </label>
          )}
        </div>
        <small>
          {valid
            ? end
              ? start +
                " 至 " +
                end +
                "，共 " +
                days +
                " 天（含首尾）。到期恢复之前仍有效的目标。"
              : "从 " + start + " 起持续生效，直到设置新目标。"
            : "请填写有效日期和天数"}
        </small>
        <small>
          {kind === "meditation"
            ? "冥想目标仅在趋势中对照。"
            : "生效期内有对应记录时，身体笔记会显示目标，趋势图会标出目标线。"}
          设置目标不会新增记录或改写回信。
        </small>
        <button className="green" disabled={busy || !valid || !value}>
          <Check />
          {busy ? "保存中" : "保存目标"}
        </button>
        {message && <strong role="status">{message}</strong>}
        {history.length > 0 && (
          <details>
            <summary>
              {title}目标记录 · {history.length}
            </summary>
            {history.map((g, i) => (
              <div className="between" key={i}>
                <small>
                  {g.date} {g.until ? "至 " + g.until : "起 · 长期"}
                </small>
                {format(g)}
              </div>
            ))}
          </details>
        )}
      </form>
    </section>
  );
}
