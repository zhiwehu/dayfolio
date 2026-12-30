import type { Entry } from "./model";

// A cautious local owner-view hint, NOT event identity or deduplication.
// Match only explicit occurrence times, never reception/inferred timestamps.
// Neither fingerprints nor hints are stored or sent to other assistants.
type Candidate = Entry & { actor?: unknown };
const windowMs = 60_000;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const positive = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && v > 0;
const normalize = (v: string) => v.trim().toLowerCase();

function measure(e: Candidate): unknown[] | null {
  const p = e.payload;
  if (!p || typeof p !== "object") return null;
  switch (e.kind) {
    case "water":
      return positive(p.volume_ml) ? [p.volume_ml] : null;
    case "weight":
      return positive(p.kg) &&
        (p.morning === undefined || typeof p.morning === "boolean")
        ? [p.kg, p.morning ?? null]
        : null;
    case "sleep": {
      if (
        !positive(p.duration_s) ||
        (p.stages !== undefined &&
          (!Array.isArray(p.stages) ||
            p.stages.some(
              (s: any) =>
                !s ||
                !["deep", "light", "rem", "awake"].includes(s.stage) ||
                !positive(s.duration_s),
            )))
      )
        return null;
      return [
        p.duration_s,
        p.stages?.map((s: any) => [s.stage, s.duration_s]) ?? null,
      ];
    }
    case "reading":
    case "meditation":
      return positive(p.duration_s) ? [p.duration_s] : null;
    case "exercise": {
      // Session IDs are source-specific; compare the exact reported action
      // and all measured fields instead. Action-only records are excluded.
      const values = [p.duration_s, p.distance_m, p.sets, p.reps];
      if (
        typeof p.action !== "string" ||
        !normalize(p.action) ||
        !values.some(positive) ||
        values.some((v) => v !== undefined && !positive(v))
      )
        return null;
      return [normalize(p.action), p.training_type ?? null, ...values];
    }
    default:
      return null;
  }
}

type Row = {
  id: string;
  time: number;
  actor: string;
  source: string;
  pair: string;
};
const increment = (map: Map<string, number>, key: string, n: number) => {
  const value = (map.get(key) ?? 0) + n;
  if (value) map.set(key, value);
  else map.delete(key);
};

export function possibleDuplicateIds(
  events: readonly Candidate[],
): Set<string> {
  const groups = new Map<string, Row[]>();
  for (const e of events) {
    if (
      typeof e.actor !== "string" ||
      !uuid.test(e.actor) ||
      !["measured", "reported"].includes(e.precision) ||
      typeof e.occurred_at !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.test(
        e.occurred_at,
      ) ||
      typeof e.source_system !== "string" ||
      !normalize(e.source_system)
    )
      continue;
    const time = Date.parse(e.occurred_at);
    if (
      !Number.isFinite(time) ||
      new Date(time + 28_800_000).toISOString().slice(0, 10) !== e.journal_date
    )
      continue;
    const fields = measure(e);
    if (!fields) continue;
    const group = JSON.stringify([e.journal_date, e.kind, ...fields]);
    const actor = e.actor.toLowerCase(),
      source = normalize(e.source_system);
    const row = {
      id: e.id,
      time,
      actor,
      source,
      pair: JSON.stringify([actor, source]),
    };
    const bucket = groups.get(group);
    if (bucket) bucket.push(row);
    else groups.set(group, [row]);
  }
  const ids = new Set<string>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => a.time - b.time);
    // A sliding time window with inclusion/exclusion counts avoids quadratic
    // pair generation even if many identical measurements arrive together.
    const actors = new Map<string, number>(),
      sources = new Map<string, number>(),
      pairs = new Map<string, number>();
    let low = 0,
      high = 0;
    const change = (row: Row, n: number) => {
      increment(actors, row.actor, n);
      increment(sources, row.source, n);
      increment(pairs, row.pair, n);
    };
    for (const row of group) {
      while (high < group.length && group[high].time <= row.time + windowMs)
        change(group[high++], 1);
      while (low < high && group[low].time < row.time - windowMs)
        change(group[low++], -1);
      // At least one candidate has both a different actor and source.
      if (
        high -
          low -
          (actors.get(row.actor) ?? 0) -
          (sources.get(row.source) ?? 0) +
          (pairs.get(row.pair) ?? 0) >
        0
      )
        ids.add(row.id);
    }
  }
  return ids;
}
