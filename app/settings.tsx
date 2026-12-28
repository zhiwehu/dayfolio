"use client";
import { useState, useEffect } from "react";
import { api, upload } from "./journal";
import { today } from "../lib/model";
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
      <p>
        {s.local ? "本机独立存储" : "云端私有存储"} · 原图{" "}
        {(s.bytes / 1048576).toFixed(2)} MiB{" "}
        {s.bytes >= 8e9 && "已达 8 GB，请检查容量"}
      </p>
      <div className="charts">
        <article className="paper">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              show(
                (
                  await api("tokens", {
                    name: f.get("name"),
                    days: Number(f.get("days")),
                    scopes: f.getAll("scope"),
                    summary_dates: f.get("summary") ? [f.get("summary")] : [],
                  })
                ).token,
              );
              await refresh();
            }}
          >
            <h2>连接智能体</h2>
            <small>API 地址　{location.origin}/api/v1</small>
            <input name="name" required placeholder="智能体名称" />
            <label>
              有效天数（最多 90）
              <input
                name="days"
                type="number"
                min="1"
                max="90"
                defaultValue="7"
              />
            </label>
            {[
              "journal:write",
              "media:write",
              "journal:read-summary",
              "journal:correct",
            ].map((v, i) => (
              <label key={v}>
                <input
                  type="checkbox"
                  name="scope"
                  value={v}
                  defaultChecked={!i}
                />
                {
                  [
                    "写入日记与复盘",
                    "上传附件",
                    "读回写入日的汇总",
                    "修正自身记录",
                  ][i]
                }
              </label>
            ))}
            <label>
              额外授权的摘要日期（只读令牌需要）
              <input name="summary" type="date" />
            </label>
            <button className="green">生成令牌</button>
          </form>
          {key && (
            <div>
              <p>只显示一次，请立即存入密钥管理器</p>
              <code>{key}</code>
              <button onClick={() => show("")}>已保存，隐藏</button>
            </div>
          )}
          {s.tokens.map((t: any) => (
            <div className="between" key={t.id}>
              {t.name}
              <button
                disabled={t.revoked}
                onClick={async () => {
                  await api("tokens/" + t.id, {}, "DELETE");
                  show("");
                  await refresh();
                }}
              >
                {t.revoked ? "已撤销" : "撤销"}
              </button>
            </div>
          ))}
        </article>
        <article className="paper">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget),
                file = f.get("file") as File;
              await api("characters", {
                name: f.get("name"),
                description: f.get("description"),
                consent: f.has("consent"),
                reference_media_ids: file.size
                  ? [await upload(file, today(), "avatar_reference")]
                  : [],
              });
              await refresh();
            }}
          >
            <h2>漫画角色</h2>
            <input required name="name" placeholder="角色名称" />
            <textarea name="description" placeholder="外貌、衣着与画风" />
            <label>
              私密参考图（可选）
              <input
                name="file"
                type="file"
                accept="image/png,image/jpeg,image/webp"
              />
            </label>
            <label>
              <input type="checkbox" name="consent" />
              同意此版本用于生活漫画
            </label>
            <small>本站不会自动发送参考图给生成服务。</small>
            <button className="green">保存新版本</button>
          </form>
          {s.characters.map((c: any) => (
            <div key={c.version}>
              <p>
                {c.name} · {c.consent ? "已授权" : "未授权"}
              </p>
              <code>{c.version}</code>
              {c.consent && (
                <button
                  onClick={async () => {
                    await api("characters/" + c.version, {}, "DELETE");
                    await refresh();
                  }}
                >
                  撤销授权
                </button>
              )}
            </div>
          ))}
        </article>
        <form
          className="paper"
          onSubmit={async (e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            await api("goals", {
              date: f.get("date"),
              kind: f.get("kind"),
              value: Number(f.get("value")),
            });
            await refresh();
          }}
        >
          <h2>个人目标</h2>
          <select name="kind">
            <option value="water">饮水 mL</option>
            <option value="weight">体重 kg</option>
          </select>
          <input required type="number" name="value" min="0.1" step="any" />
          <label>
            生效日期
            <input type="date" required name="date" defaultValue={today()} />
          </label>
          <button className="green">保存目标</button>
          {s.goals.map((g: any, i: number) => (
            <small key={i}>
              {g.date}　{g.value} {g.kind === "weight" ? "kg" : "mL"}
            </small>
          ))}
        </form>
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
