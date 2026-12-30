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
} from "lucide-react";
import { api } from "./journal";

const kinds = [
  ["weight", "体重", "kg", 1, Scale],
  ["water", "饮水", "mL/天", 1, Droplets],
  ["sleep", "睡眠", "小时/天", 3600, Moon],
  ["aerobic", "有氧运动", "分钟/天", 60, Footprints],
  ["strength", "力量训练", "次/天", 1, Dumbbell],
  ["meditation", "冥想", "分钟/天", 60, Flower2],
] as const;
type Values = Record<string, number>;
export default function Goals({
  values,
  onSave,
}: {
  values: Values;
  onSave: (v: Values) => void;
}) {
  const [draft, edit] = useState<Record<string, string>>({}),
    [busy, wait] = useState(false),
    [notice, say] = useState("");
  const changes = kinds.filter(
    ([k, , , f]) =>
      draft[k] !== undefined &&
      draft[k] !== "" &&
      Number(draft[k]) !== Number((values[k] / f).toFixed(4)),
  );
  return (
    <form
      className="target-sheet"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!changes.length || busy) return;
        wait(true);
        say("");
        try {
          const goals = changes.map(([kind, , , f]) => ({
            kind,
            value:
              f === 1
                ? Number(draft[kind])
                : Math.round(Number(draft[kind]) * f),
          }));
          const result = await api("goals", goals);
          onSave(result.currentGoals);
          edit({});
          say("目标已保存");
        } catch {
          say("保存失败，输入已保留，请重试。");
        } finally {
          wait(false);
        }
      }}
    >
      <div className="target-heading">
        <div>
          <h2>个人目标</h2>
          <small>
            体重作为参考，其余按每天累计。力量训练按动作总次数（不是场次）；没有记录的项目不作比较。
          </small>
        </div>
        <span className="cat face" aria-hidden="true" />
      </div>
      <div className="target-grid">
        {kinds.map(([k, label, unit, f, Icon]) => {
          const current =
            values[k] != null ? String(+(values[k] / f).toFixed(4)) : "";
          const decimal = k === "sleep" || k === "weight";
          return (
            <label key={k}>
              <span>
                <Icon aria-hidden="true" />
                {label}
              </span>
              <span className="target-value">
                <input
                  aria-label={label + "目标值"}
                  disabled={busy}
                  type="number"
                  step={decimal ? "any" : 1}
                  min={decimal ? 0.01 : 1}
                  required={!!current}
                  inputMode={decimal ? "decimal" : "numeric"}
                  placeholder="未设置"
                  value={draft[k] ?? current}
                  onChange={(e) => {
                    edit({ ...draft, [k]: e.target.value });
                    say("");
                  }}
                />
                <small>{unit}</small>
              </span>
            </label>
          );
        })}
      </div>
      <div className="target-actions">
        <small role="status">
          {notice ||
            (changes.length
              ? "有 " + changes.length + " 项修改待保存"
              : "步行、跑步等计入有氧。力量训练按动作总次数累计，不按场次计算。")}
        </small>
        <button className="green" disabled={busy || !changes.length}>
          <Check />
          {busy ? "保存中…" : "保存目标"}
        </button>
      </div>
    </form>
  );
}
