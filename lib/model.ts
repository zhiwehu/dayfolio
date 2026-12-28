import { z } from "zod";
export const zone = "Asia/Shanghai";
export const today = () =>
  new Date(Date.now() + 28800000).toISOString().slice(0, 10);
export const shift = (d: string, n: number) =>
  new Date(Date.parse(d) + 86400000 * n).toISOString().slice(0, 10);
export const clock = (s: string | null) =>
  s
    ? new Date(Date.parse(s) + 28800000).toISOString().slice(11, 16)
    : "时间未知";
export const labels = {
  sleep: "睡眠",
  weight: "体重",
  water: "饮水",
  exercise: "运动",
  meal: "饮食",
  reading: "阅读",
  meditation: "冥想",
  mood: "感受",
  life: "生活",
  note: "随记",
};
export type Kind = keyof typeof labels;
const num = z.number().positive().max(1e7),
  str = z.string().trim().min(1).max(200),
  duration = z.number().int().positive().max(86400);
const payloads = {
  sleep: z.strictObject({
    duration_s: duration,
    stages: z
      .array(
        z.strictObject({
          stage: z.enum(["deep", "light", "rem", "awake"]),
          duration_s: duration,
        }),
      )
      .max(300)
      .optional(),
  }),
  weight: z.strictObject({ kg: num, morning: z.boolean().optional() }),
  water: z.strictObject({ volume_ml: num }),
  exercise: z.strictObject({
    action: str,
    duration_s: duration.optional(),
    distance_m: num.optional(),
    sets: num.int().optional(),
    reps: num.int().optional(),
  }),
  meal: z.strictObject({ meal: z.enum(["早餐", "午餐", "晚餐", "加餐"]) }),
  reading: z.strictObject({ duration_s: duration }),
  meditation: z.strictObject({ duration_s: duration }),
  mood: z.strictObject({}),
  life: z.strictObject({}),
  note: z.strictObject({}),
};
export const date = z.iso.date();
export const event = z
  .strictObject({
    schema_version: z.literal("1.0").default("1.0"),
    timezone: z.literal(zone).default(zone),
    journal_date: date,
    kind: z.enum(Object.keys(labels) as Kind[]),
    occurred_at: z.iso.datetime({ offset: true }).nullable().default(null),
    received_at: z.iso.datetime({ offset: true }).optional(),
    source_system: str,
    source_type: str,
    source_ref: str.optional(),
    external_event_id: str,
    raw_text: z.string().trim().min(1).max(8000),
    precision: z.enum(["reported", "measured", "estimated"]),
    payload: z.record(z.string(), z.any()),
  })
  .superRefine((e, c) => {
    if (
      !payloads[e.kind].safeParse(e.payload).success ||
      (e.occurred_at &&
        new Date(Date.parse(e.occurred_at) + 28800000)
          .toISOString()
          .slice(0, 10) !== e.journal_date)
    )
      c.addIssue({ code: "custom", message: "invalid payload or date" });
  });
export type Entry = z.infer<typeof event> & {
  id: string;
  revision: number;
  media: string[];
};
export const precision = {
  reported: "本人描述",
  measured: "实测",
  estimated: "估算",
};
export const blank = () => ({
  revision: 0,
  events: [] as Entry[],
  comics: [] as any[],
  review: null as any,
});
export type Day = ReturnType<typeof blank>;
export function aggregate(day: Day) {
  const all = (k: Kind) => day.events.filter((e) => e.kind === k),
    sum = (events: Entry[], key: string) => {
      let v = events.map((e) => e.payload[key]).filter(Number.isFinite);
      return v.length ? v.reduce((a, b) => a + b) : null;
    };
  const weight = all("weight").sort(
    (a, b) =>
      ["measured", "reported", "estimated"].indexOf(a.precision) -
        ["measured", "reported", "estimated"].indexOf(b.precision) ||
      Number(!!b.payload.morning) - Number(!!a.payload.morning) ||
      (a.occurred_at || "~").localeCompare(b.occurred_at || "~"),
  )[0];
  const actions: Record<string, number> = {};
  for (const e of all("exercise"))
    if (e.payload.reps)
      actions[e.payload.action] =
        (Object.hasOwn(actions, e.payload.action)
          ? actions[e.payload.action]
          : 0) + e.payload.reps;
  return {
    weight: weight?.payload.kg ?? null,
    water: sum(all("water"), "volume_ml"),
    sleep: sum(all("sleep"), "duration_s"),
    exercise: sum(all("exercise"), "duration_s"),
    walking: sum(
      all("exercise").filter((e) => /步行|散步|walk/i.test(e.payload.action)),
      "duration_s",
    ),
    reading: sum(all("reading"), "duration_s"),
    meditation: sum(all("meditation"), "duration_s"),
    reading_count: all("reading").length || null,
    meditation_count: all("meditation").length || null,
    actions,
  };
}
