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
    training_type: z.enum(["aerobic", "strength", "other"]).optional(),
    session_id: str.optional(),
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
  comic_pending: false,
  revision: 0,
  events: [] as Entry[],
  comics: [] as any[],
  review: null as any,
  review_revision: undefined as number | undefined,
});
export type Day = ReturnType<typeof blank>;
// Historical books may have a review but predate independent review versions.
export const reviewVersion = (day: Day) =>
  day.review_revision ?? (day.review ? 1 : 0);
type Timestamp = { occurred_at?: string | null; received_at?: string | null };
export const displayTime = (e: Timestamp) =>
  e.occurred_at ?? e.received_at ?? null;
export function instant(e: Timestamp) {
  const t = displayTime(e);
  return t ? Date.parse(t) : Infinity;
}
export const chronological = (a: Timestamp, b: Timestamp) =>
  instant(a) - instant(b);
export function training(e: Entry) {
  const { action, training_type, reps, sets } = e.payload;
  if (training_type) return training_type;
  if (
    /步行|徒步|散步|走路|快走|健走|跑步|慢跑|快跑|骑行|单车|自行车|游泳|跳绳|有氧|walk|run|jog|cycl|bik|swim/i.test(
      action,
    )
  )
    return "aerobic";
  if (
    reps ||
    sets ||
    /力量|引体|俯卧撑|卷腹|深蹲|举铁|平板支撑|硬拉|卧推|哑铃|strength|squat|push.?up|pull.?up/i.test(
      action,
    )
  )
    return "strength";
  return "other";
}
function session(e: Entry) {
  const key = e.payload.session_id
    ? ["session", e.payload.session_id]
    : displayTime(e)
      ? ["time", instant(e)]
      : e.source_ref
        ? ["message", e.source_ref]
        : ["unconfirmed"];
  return JSON.stringify([e.source_system, ...key]);
}
// Group one reported workout into a single human-facing fragment while retaining
// each action as a separate event for evidence, corrections and summaries.
export function fragmentKey(e: Entry) {
  if (e.kind === "exercise" && e.payload.session_id)
    return JSON.stringify([
      e.source_system,
      e.kind,
      "session",
      e.payload.session_id,
    ]);
  if (displayTime(e))
    return JSON.stringify([
      e.source_system,
      e.kind,
      instant(e),
      !!e.occurred_at,
    ]);
  if (e.source_ref)
    return JSON.stringify([e.source_system, e.kind, "message", e.source_ref]);
  return JSON.stringify(["event", e.id]);
}
export const fragmentCount = (entries: Entry[]) =>
  new Set(entries.map(fragmentKey)).size;
export function actionTotals(entries: Entry[]) {
  const totals: Record<string, number> = Object.create(null);
  for (const { payload } of entries)
    if (payload.reps)
      totals[payload.action] = (totals[payload.action] ?? 0) + payload.reps;
  return totals;
}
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
      chronological(a, b),
  )[0];
  const aerobic = all("exercise").filter((e) => training(e) === "aerobic"),
    strength = all("exercise").filter((e) => training(e) === "strength");
  const actions = actionTotals(all("exercise"));
  return {
    weight: weight?.payload.kg ?? null,
    water: sum(all("water"), "volume_ml"),
    sleep: sum(all("sleep"), "duration_s"),
    exercise: sum(all("exercise"), "duration_s"),
    aerobic: sum(aerobic, "duration_s"),
    aerobic_distance_m: sum(aerobic, "distance_m"),
    strength: sum(strength, "reps"),
    strength_sessions: new Set(strength.map(session)).size || null,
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
