"use client";
import { useState, useEffect } from "react";
import { api } from "./journal";
import { today, shift } from "../lib/model";
const metrics: Record<string, [string, string, number]> = {
  weight: ["体重", "kg", 1],
  water: ["饮水", "mL", 1],
  sleep: ["睡眠", "小时", 3600],
  walking: ["步行", "分钟", 60],
  exercise: ["运动", "分钟", 60],
  reading: ["阅读", "分钟", 60],
  meditation: ["冥想", "分钟", 60],
  reading_count: ["阅读", "次", 1],
  meditation_count: ["冥想", "次", 1],
};
export default function Trends({ day }: { day: (d: string) => void }) {
  const [range, set] = useState(["30", shift(today(), -29), today()]),
    [data, load] = useState<any>(),
    [refresh, tick] = useState(0);
  useEffect(() => {
    const saved = sessionStorage.getItem("trend");
    if (saved) set(JSON.parse(saved));
  }, []);
  function choose(t: string, f: string, end: string) {
    const v = [t, f, end];
    set(v);
    sessionStorage.setItem("trend", JSON.stringify(v));
  }
  useEffect(() => {
    let ok = true;
    load(null);
    api("trends?from=" + range[1] + "&to=" + range[2]).then((x) => {
      if (ok) load(x);
    });
    return () => {
      ok = false;
    };
  }, [range, refresh]);
  const rows: any[] = data?.rows || [],
    actions: Record<string, number> = {};
  for (const r of rows)
    for (const k of Object.keys(r.actions))
      actions[k] = (actions[k] || 0) + r.actions[k];
  return (
    <>
      <div className="mast">
        <h1>生活趋势</h1>
        <div className="row tabs">
          {["7", "30", "90", "全部", "本周", "本月", "自定义"].map((t) => (
            <button
              key={t}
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
          <input required name="from" type="date" defaultValue={range[1]} />
          <input required name="to" type="date" defaultValue={range[2]} />
          <button className="green">应用</button>
        </form>
      )}
      {data && (
        <>
          <p>
            {data.from} 至 {data.to}　覆盖 {data.coverage} / {rows.length} 天
          </p>
          <small>
            体重优先实测、晨重，再取最早记录。空白表示未记录，虚线表示个人目标。
          </small>
          <div className="charts">
            {Object.entries(metrics).map(([k, [name, unit, factor]]) => {
              const values = rows.filter((r) => r[k] != null),
                measurements = values.map((r) => r[k]),
                low = Math.min(...measurements),
                high = Math.max(...measurements),
                all = rows
                  .flatMap((r) => [r[k], r.goals[k]])
                  .filter((v) => v != null),
                min = Math.min(...all),
                max = Math.max(...all),
                x = (i: number) =>
                  rows.length === 1 ? 240 : 20 + (i * 440) / (rows.length - 1),
                y = (v: number) =>
                  max === min ? 80 : 132 - (104 * (v - min)) / (max - min);
              return (
                <article className="paper" key={k}>
                  <div className="between">
                    <h2>
                      {name} <small>{unit}</small>
                    </h2>
                    <small>{values.length} 天</small>
                  </div>
                  {values.length ? (
                    <>
                      <p>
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
                                  stroke="#c38740"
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
                                    stroke="#48765f"
                                    strokeWidth="2"
                                  />
                                )}
                                <circle
                                  onClick={() => day(r.date)}
                                  cx={x(i)}
                                  cy={y(r[k])}
                                  r="4"
                                  fill="#48765f"
                                  cursor="pointer"
                                >
                                  <title>
                                    {r.date} · {+(r[k] / factor).toFixed(2)}{" "}
                                    {unit}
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
                          </button>
                        ))}
                      </details>
                    </>
                  ) : (
                    <p>未记录</p>
                  )}
                </article>
              );
            })}
            <article className="paper">
              <h2>力量训练</h2>
              {Object.keys(actions).length ? (
                Object.entries(actions).map(([k, n]) => (
                  <p key={k}>
                    {k}　{n} 次
                  </p>
                ))
              ) : (
                <p>未记录</p>
              )}
            </article>
            <form
              key={data.from + data.to}
              className="paper"
              onSubmit={async (e) => {
                e.preventDefault();
                await api("periods", {
                  from: data.from,
                  to: data.to,
                  content: new FormData(e.currentTarget).get("content"),
                });
                tick(refresh + 1);
              }}
            >
              <h2>区间回顾</h2>
              <textarea
                required
                name="content"
                placeholder="写下这一周或这个月的感想"
                defaultValue={
                  data.periods.find(
                    (x: any) => x.from === data.from && x.to === data.to,
                  )?.content
                }
              />
              <button className="green">保存回顾</button>
              {data.periods.map((x: any) => (
                <p key={x.from + x.to}>
                  {x.from} — {x.to}
                  <br />
                  {x.content}
                </p>
              ))}
            </form>
          </div>
        </>
      )}
    </>
  );
}
