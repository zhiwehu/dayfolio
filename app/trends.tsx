"use client";
import { useState, useEffect } from "react";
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
  return (
    <>
      <div className="mast">
        <h1>
          生活趋势
          <span className="cat stroll" aria-hidden="true" />
        </h1>
        <div className="row tabs">
          {["7", "30", "90", "全部", "本周", "本月", "自定义"].map((t) => (
            <button
              key={t}
              aria-pressed={range[0] === t}
              className={range[0] === t ? "green" : ""}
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
          className="tabs row"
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
          <div className="coverage">
            <strong>
              {data.coverage}
              <small> / {rows.length} 天有记录</small>
            </strong>
            <progress
              max={rows.length}
              value={data.coverage}
              aria-label="记录覆盖天数"
            />
            <span>
              {data.from} 至 {data.to}
            </span>
          </div>
          <small>
            体重优先实测、晨重，再取最早记录。空白表示未记录，虚线表示个人目标。
          </small>
          <div className="charts trends">
            {Object.entries(metrics)
              .filter(([k]) => !missing.includes(k) || (showHabits && habit(k)))
              .map(([k, [name, unit, factor]]) => {
                if (missing.includes(k))
                  return (
                    <article className="paper" key={k}>
                      <h2>{name}</h2>
                      <p>本期未记录</p>
                    </article>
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
                    rows.length === 1
                      ? 240
                      : 20 + (i * 440) / (rows.length - 1),
                  y = (v: number) =>
                    max === min ? 80 : 132 - (104 * (v - min)) / (max - min);
                return (
                  <article className="paper" key={k}>
                    <div className="between">
                      <h2>
                        {name} <small>{unit}</small>
                      </h2>
                      <small>
                        {values.length} 天
                        {count !== null && " · " + count + " 次"}
                      </small>
                    </div>

                    <p>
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
                    <svg viewBox="0 0 480 173" width="100%">
                      {[28, 80, 132].map((n) => (
                        <path
                          key={n}
                          d={"M20 " + n + "h440"}
                          stroke="#ebece3"
                        />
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
                                  stroke="var(--green)"
                                  strokeWidth="2"
                                />
                              )}
                              <circle
                                onClick={() => day(r.date)}
                                cx={x(i)}
                                cy={y(r[k])}
                                r="4"
                                fill="var(--green)"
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
                      <g fontSize="13" fill="#64746a">
                        <text x="20" y="162">
                          {data.from.slice(5)}
                        </text>
                        <text x="460" textAnchor="end" y="162">
                          {data.to.slice(5)}
                        </text>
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
                );
              })}
            {Object.keys(actions).length > 0 && (
              <article className="paper">
                <h2>动作次数</h2>
                {Object.entries(actions).map(([k, n]) => (
                  <p key={k}>
                    {k}　{n} 次
                  </p>
                ))}
              </article>
            )}
            {data.periods.length > 0 && (
              <article className="paper">
                <h2>区间回顾</h2>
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
            <p className="missing">本期未记录　{absent.join(" · ")}</p>
          )}
        </>
      )}
    </>
  );
}
