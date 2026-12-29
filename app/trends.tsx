"use client";
import { Fragment, useState, useEffect } from "react";
import {
  Bike,
  BookOpen,
  Droplets,
  Dumbbell,
  Flower2,
  HeartPulse,
  Moon,
  PawPrint,
  Scale,
  Sparkles,
} from "lucide-react";
import PageLoad from "./pageload";
import { api } from "./journal";
import { today, shift } from "../lib/model";
const metrics: Record<string, [string, string, number]> = {
  weight: ["体重", "kg", 1],
  water: ["饮水", "mL", 1],
  sleep: ["睡眠", "小时", 3600],
  aerobic: ["有氧运动", "分钟", 60],
  strength: ["力量训练", "次", 1],

  reading: ["阅读", "分钟", 60],
  meditation: ["冥想", "分钟", 60],
};
const metricIcons = {
  weight: Scale,
  water: Droplets,
  sleep: Moon,
  aerobic: Bike,
  strength: Dumbbell,
  reading: BookOpen,
  meditation: Flower2,
} as const;
export default function Trends({ day }: { day: (d: string) => void }) {
  const [range, set] = useState(["30", shift(today(), -29), today()]),
    [result, load] = useState<any>();
  const [failed, fail] = useState(false);
  const data = result?.range === range ? result.data : null;
  const [ready, init] = useState(false);
  useEffect(() => {
    try {
      const saved = sessionStorage.getItem("trend");
      if (saved) set(JSON.parse(saved));
    } catch {
      // Keep the default range when storage is unavailable.
    } finally {
      init(true);
    }
  }, []);
  function choose(t: string, f: string, end: string) {
    const v = [t, f, end];
    set(v);
    try {
      sessionStorage.setItem("trend", JSON.stringify(v));
    } catch {
      /* Session-only selection. */
    }
  }
  useEffect(() => {
    if (!ready) return;
    let ok = true;
    fail(false);
    api("trends?from=" + range[1] + "&to=" + range[2])
      .then((x) => {
        if (ok) load({ range, data: x });
      })
      .catch(() => {
        if (ok) fail(true);
      });
    return () => {
      ok = false;
    };
  }, [range, ready]);
  const rows: any[] = data?.rows || [],
    actions: Record<string, number> = Object.create(null);
  const missing = Object.keys(metrics).filter(
    (k) => !rows.some((r) => r[k] != null),
  );
  const habit = (k: string) => k === "reading" || k === "meditation";
  const showHabits =
    !missing.includes("reading") || !missing.includes("meditation");
  const absent = missing
    .filter((k) => !showHabits || !habit(k))
    .map((k) => metrics[k][0]);
  for (const r of rows)
    for (const k of Object.keys(r.actions))
      actions[k] = (actions[k] || 0) + r.actions[k];
  const visibleMetrics = Object.entries(metrics).filter(
    ([k]) => !missing.includes(k) || (showHabits && habit(k)),
  );
  return (
    <section className="trend-page" aria-label="生活趋势">
      <div className="mast trend-mast">
        <div className="trend-title">
          <small className="trend-kicker">
            <PawPrint aria-hidden="true" /> 成长手账
          </small>
          <h1>生活趋势</h1>
          <p>日积月累，看见自己的每一点变化。</p>
        </div>
        <span className="cat stroll" aria-hidden="true" />
      </div>
      <div className="trend-range">
        <div className="row tabs" role="group" aria-label="趋势时间范围">
          {["7", "30", "90", "全部", "本周", "本月", "自定义"].map((t) => (
            <button
              key={t}
              aria-pressed={range[0] === t}
              onClick={() =>
                choose(
                  t,
                  t === "全部"
                    ? ""
                    : t === "本周"
                      ? shift(
                          today(),
                          -((new Date(today()).getUTCDay() + 6) % 7),
                        )
                      : t === "本月"
                        ? today().slice(0, 8) + "01"
                        : shift(today(), 1 - (+t || 30)),
                  t === "全部" ? "" : today(),
                )
              }
            >
              {t}
              {+t ? " 天" : ""}
            </button>
          ))}
        </div>
      </div>
      {range[0] === "自定义" && (
        <form
          className="trend-custom tabs row"
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            choose("自定义", String(f.get("from")), String(f.get("to")));
          }}
        >
          <input
            aria-label="开始日期"
            required
            name="from"
            type="date"
            defaultValue={range[1]}
          />
          <input
            aria-label="结束日期"
            required
            name="to"
            type="date"
            defaultValue={range[2]}
          />
          <button className="green">应用</button>
        </form>
      )}
      {!data &&
        (failed ? (
          <button onClick={() => set([...range])}>读取趋势失败，重试</button>
        ) : (
          <PageLoad label="整理趋势" />
        ))}
      {data && (
        <>
          <div className="coverage trend-coverage">
            <div className="coverage-copy">
              <small>
                <PawPrint aria-hidden="true" /> 记录足迹
              </small>
              <strong>
                {data.coverage}
                <small> / {rows.length} 天有记录</small>
              </strong>
              <span>
                {data.from} 至 {data.to}
              </span>
            </div>
            <span className="cat nap" aria-hidden="true" />
            <div className="coverage-meter">
              <progress
                max={Math.max(1, rows.length)}
                value={data.coverage}
                aria-label="记录覆盖天数"
              />
              <small>
                {rows.length
                  ? +((data.coverage / rows.length) * 100).toFixed(1)
                  : 0}
                % 记录覆盖
              </small>
            </div>
          </div>
          <div className="trend-legend">
            <span>
              <span className="legend-point" aria-hidden="true" /> 实际记录
            </span>
            <span>
              <span className="legend-goal" aria-hidden="true" /> 个人目标
            </span>
            <small>空白表示未记录；体重优先实测、晨重，再取最早记录。</small>
          </div>
          <div className="charts trends">
            {visibleMetrics.map(([k, [name, unit, factor]], idx) => {
              const Icon = metricIcons[k as keyof typeof metricIcons];
              const heading =
                idx === 0 || (habit(k) && !habit(visibleMetrics[idx - 1]?.[0]));
              const section = heading && (
                <div className="trend-section-heading">
                  {habit(k) ? (
                    <Sparkles aria-hidden="true" />
                  ) : (
                    <HeartPulse aria-hidden="true" />
                  )}
                  <h2>{habit(k) ? "生活习惯" : "身体趋势"}</h2>
                </div>
              );
              if (missing.includes(k))
                return (
                  <Fragment key={k}>
                    {section}
                    <article className="paper trend-card" data-metric={k}>
                      <h2>
                        <span className="trend-sticker">
                          <Icon aria-hidden="true" />
                        </span>
                        {name}
                      </h2>
                      <p>本期未记录</p>
                    </article>
                  </Fragment>
                );
              const countKey = habit(k) ? k + "_count" : null;
              const values = rows.filter((r) => r[k] != null),
                count = countKey
                  ? values.reduce((total, r) => total + r[countKey], 0)
                  : null,
                measurements = values.map((r) => r[k]),
                low = Math.min(...measurements),
                high = Math.max(...measurements),
                all = rows
                  .flatMap((r) => [r[k], r.goals[k]])
                  .filter((v) => v != null),
                min = Math.min(...all),
                max = Math.max(...all),
                x = (i: number) =>
                  rows.length === 1 ? 240 : 54 + (i * 403) / (rows.length - 1),
                y = (v: number) =>
                  max === min ? 80 : 132 - (104 * (v - min)) / (max - min);
              return (
                <Fragment key={k}>
                  {section}
                  <article className="paper trend-card" data-metric={k}>
                    <div className="between trend-card-head">
                      <h2>
                        <span className="trend-sticker">
                          <Icon aria-hidden="true" />
                        </span>
                        {name} <small>{unit}</small>
                      </h2>
                      <small className="trend-day-count">
                        {values.length} 天
                        {count !== null && " · " + count + " 次"}
                      </small>
                    </div>

                    <p className="trend-value">
                      {habit(k) ? (
                        <>
                          累计{" "}
                          {
                            +(
                              measurements.reduce((a, b) => a + b, 0) / factor
                            ).toFixed(2)
                          }{" "}
                          分钟
                        </>
                      ) : (
                        <>
                          {["本周", "本月"].includes(range[0])
                            ? (k === "weight" || k === "sleep"
                                ? "平均 "
                                : "合计 ") +
                              +(
                                measurements.reduce((a, b) => a + b, 0) /
                                factor /
                                (["weight", "sleep"].includes(k)
                                  ? measurements.length
                                  : 1)
                              ).toFixed(2) +
                              " " +
                              unit +
                              " · "
                            : ""}
                          {values.length === 1 ? "当前只有一个测量点 · " : ""}
                          {+(low / factor).toFixed(2)}
                          {high !== low
                            ? " – " + +(high / factor).toFixed(2)
                            : ""}{" "}
                          {unit}
                        </>
                      )}
                    </p>
                    <svg
                      className="trend-plot"
                      viewBox="0 0 480 173"
                      width="100%"
                      role="group"
                      aria-label={name + "趋势图"}
                    >
                      {[28, 80, 132].map((n, i) => (
                        <g key={n}>
                          <path
                            d={"M54 " + n + "h403"}
                            stroke="var(--line)"
                            strokeDasharray="3 5"
                          />
                          {(max !== min || i === 1) && (
                            <text
                              x="45"
                              y={n + 4}
                              textAnchor="end"
                              fontSize="14"
                              fill="var(--dim)"
                            >
                              {
                                +(
                                  (max - (i * (max - min)) / 2) /
                                  factor
                                ).toFixed(2)
                              }
                            </text>
                          )}
                        </g>
                      ))}
                      {rows.map((r, i) => (
                        <g key={i}>
                          {i > 0 &&
                            r.goals[k] != null &&
                            rows[i - 1].goals[k] != null && (
                              <line
                                x1={x(i - 1)}
                                x2={x(i)}
                                y1={y(rows[i - 1].goals[k])}
                                y2={y(r.goals[k])}
                                stroke="var(--red)"
                                strokeDasharray="4 3"
                              />
                            )}
                          {r[k] != null && (
                            <>
                              {i > 0 && rows[i - 1][k] != null && (
                                <line
                                  x1={x(i - 1)}
                                  x2={x(i)}
                                  y1={y(rows[i - 1][k])}
                                  y2={y(r[k])}
                                  stroke="var(--trend-line)"
                                  strokeWidth="3"
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                />
                              )}
                              <circle
                                onClick={() => day(r.date)}
                                cx={x(i)}
                                cy={y(r[k])}
                                r="5"
                                fill="var(--trend-line)"
                                stroke="var(--paper)"
                                strokeWidth="1.5"
                                cursor="pointer"
                              >
                                <title>
                                  {r.date} · {+(r[k] / factor).toFixed(2)}{" "}
                                  {unit}
                                  {countKey && " · " + r[countKey] + " 次"}
                                </title>
                              </circle>
                            </>
                          )}
                        </g>
                      ))}
                      <g fontSize="15" fill="var(--dim)">
                        {rows.length === 1 ? (
                          <text x="240" y="162" textAnchor="middle">
                            {data.from.slice(5)}
                          </text>
                        ) : (
                          <>
                            <text x="54" y="162">
                              {data.from.slice(5)}
                            </text>
                            <text x="457" textAnchor="end" y="162">
                              {data.to.slice(5)}
                            </text>
                          </>
                        )}
                        {rows.length > 3 && (
                          <text x="240" y="162" textAnchor="middle">
                            {rows[Math.floor(rows.length / 2)].date.slice(5)}
                          </text>
                        )}
                      </g>
                    </svg>
                    <details>
                      <summary>查看每日数值</summary>
                      {values.map((r) => (
                        <button key={r.date} onClick={() => day(r.date)}>
                          {r.date}　{+(r[k] / factor).toFixed(2)} {unit}
                          {countKey && " · " + r[countKey] + " 次"}
                        </button>
                      ))}
                    </details>
                  </article>
                </Fragment>
              );
            })}
            {(Object.keys(actions).length > 0 || data.periods.length > 0) && (
              <div className="trend-section-heading">
                <BookOpen aria-hidden="true" />
                <h2>更多记录</h2>
              </div>
            )}
            {Object.keys(actions).length > 0 && (
              <article
                className="paper trend-card trend-actions"
                data-metric="strength"
              >
                <h2>
                  <span className="trend-sticker">
                    <Dumbbell aria-hidden="true" />
                  </span>
                  动作次数
                </h2>
                <div className="trend-action-list">
                  {Object.entries(actions).map(([k, n]) => (
                    <p key={k}>
                      {k}
                      <strong>
                        {n} <small>次</small>
                      </strong>
                    </p>
                  ))}
                </div>
              </article>
            )}
            {data.periods.length > 0 && (
              <article
                className="paper trend-card trend-actions"
                data-metric="reading"
              >
                <h2>
                  <span className="trend-sticker">
                    <BookOpen aria-hidden="true" />
                  </span>
                  区间回顾
                </h2>
                {data.periods.map((x: any) => (
                  <p key={x.from + x.to}>
                    {x.from} — {x.to}
                    <br />
                    {x.content}
                  </p>
                ))}
              </article>
            )}
          </div>
          {absent.length > 0 && (
            <p className="missing trend-missing">
              <PawPrint aria-hidden="true" /> 本期未记录：{absent.join(" · ")}
            </p>
          )}
        </>
      )}
    </section>
  );
}
