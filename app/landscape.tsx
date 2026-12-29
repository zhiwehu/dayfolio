import { Entry, clock, displayTime } from "../lib/model";

// The illustration is decorative. Only the distribution below it is derived from the day.
export default function Landscape({
  events,
  selected,
  onPick,
}: {
  events: Entry[];
  selected?: string[];
  onPick: (e: Entry) => void;
}) {
  const slots = Array.from({ length: 24 }, () => [] as Entry[]);
  for (const e of events) {
    const t = displayTime(e);
    if (t) slots[Number(clock(t).slice(0, 2))].push(e);
  }
  const peak = Math.max(...slots.map((bucket) => bucket.length));
  return (
    <div className="landscape">
      <img
        src="/seaside.webp"
        width="1440"
        height="960"
        alt="扉页插画，橘白猫望向海边的小火车和远山"
      />
      {peak > 0 && (
        <div className="day-scale" role="group" aria-label="按时段跳到当天记录">
          {["晨间", "午间", "下午", "晚间"].map((name, i) => {
            const hours = slots.slice([0, 11, 14, 18][i], [11, 14, 18, 24][i]);
            const entries = hours.flat();
            return (
              <button
                key={name}
                disabled={!entries.length}
                onClick={() => onPick(entries[0])}
                aria-pressed={entries.some((e) => selected?.includes(e.id))}
              >
                <span className="ticks" aria-hidden="true">
                  {hours.map((bucket, h) => (
                    <b
                      key={h}
                      style={{
                        height: 2 + Math.round((18 * bucket.length) / peak),
                      }}
                    />
                  ))}
                </span>
                <span>
                  {name} <em>{entries.length || "—"}</em>
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
