import test from "node:test";
import assert from "node:assert/strict";
import { possibleDuplicateIds } from "../lib/possible-duplicates.ts";
import { aggregate } from "../lib/model.ts";
const actorA = "c152435b-08c1-4ec5-81ce-4648f95f81de",
  actorB = "17dc288a-c2ea-4464-a71a-9d2302c57c9a";
const date = "2026-01-03";
const base = {
  journal_date: date,
  kind: "water",
  payload: { volume_ml: 300 },
  precision: "reported",
  actor: actorA,
  source_system: "Synthetic A",
  occurred_at: date + "T10:00:00+08:00",
  received_at: date + "T10:01:00+08:00",
  raw_text: "never use this private text",
};
function entry(id, patch = {}) {
  return { ...base, id, ...patch };
}
const b = { actor: actorB, source_system: "Synthetic B" };
const at = (time) => ({ occurred_at: date + "T" + time + "+08:00" });
function ids(...events) {
  return [...possibleDuplicateIds(events)].sort();
}
test("hint matches two actual same-volume events from distinct grants and sources, and leaves totals unchanged", () => {
  const a = entry("a"),
    other = entry("b", { ...b, ...at("10:01:00"), raw_text: "different text" }),
    events = [a, other];
  const copy = structuredClone(events);
  assert.deepEqual(ids(...events), ["a", "b"]);
  assert.deepEqual(events, copy);
  assert.equal(aggregate({ events }).water, 600);
  // Equivalent actual instant with different offset.
  assert.deepEqual(
    ids(a, entry("utc", { ...b, occurred_at: date + "T02:00:00Z" })),
    ["a", "utc"],
  );
});
test("legitimate repetition, unknown occurrence time, owner/legacy/estimated and weak measurements don't flag", () => {
  const a = entry("a");
  for (const patch of [
    { ...at("10:00:30") }, // same assistant
    { ...b, source_system: " Synthetic A " }, // distinct grant but same reported system
    { source_system: "Different label" }, // same grant; caller renamed source
    { ...b, ...at("10:01:01") }, // beyond 60 seconds
    { ...b, occurred_at: null },
    { ...b, occurred_at: date },
    { ...b, occurred_at: date + "T10:00:00" },
    { ...b, actor: "owner" },
    { ...b, actor: undefined },
    { ...b, precision: "estimated" },
    { ...b, journal_date: "2026-01-04" },
    { ...b, payload: { volume_ml: 301 } },
    { ...b, payload: { volume_ml: NaN } },
    { ...b, payload: { volume_ml: "300" } },
  ])
    assert.deepEqual(ids(a, entry("other", patch)), []);
  for (const [kind, payload] of [
    ["meal", { meal: "早餐" }],
    ["note", {}],
    ["life", {}],
    ["exercise", { action: "walk" }],
  ]) {
    assert.deepEqual(
      ids(entry("a", { kind, payload }), entry("b", { ...b, kind, payload })),
      [],
    );
  }
});
test("strict measurement types and action fields, with source-specific workout sessions ignored", () => {
  for (const [kind, payload, other] of [
    ["weight", { kg: 65, morning: true }, { kg: 65, morning: false }],
    ["sleep", { duration_s: 3600 }, { duration_s: 3601 }],
    ["reading", { duration_s: 60 }, { duration_s: 61 }],
    ["meditation", { duration_s: 900 }, { duration_s: 901 }],
    [
      "exercise",
      { action: "Walk", duration_s: 1800, distance_m: 2000 },
      { action: "Walk", duration_s: 1800, distance_m: 2001 },
    ],
  ]) {
    assert.deepEqual(
      ids(
        entry("a", { kind, payload }),
        entry("b", { ...b, kind, payload: other }),
      ),
      [],
    );
    assert.deepEqual(
      ids(
        entry("a", { kind, payload }),
        entry("b", { ...b, kind, payload: structuredClone(payload) }),
      ),
      ["a", "b"],
    );
  }
  // Malformed legacy rows must not crash or manufacture a match.
  assert.deepEqual(
    ids(
      entry("a", {
        kind: "sleep",
        payload: { duration_s: 3600, stages: "unknown" },
      }),
      entry("b", {
        ...b,
        kind: "sleep",
        payload: { duration_s: 3600, stages: "unknown" },
      }),
    ),
    [],
  );
  assert.deepEqual(
    ids(
      entry("a", {
        kind: "sleep",
        payload: { duration_s: 3600, stages: [null] },
      }),
      entry("b", {
        ...b,
        kind: "sleep",
        payload: { duration_s: 3600, stages: [null] },
      }),
    ),
    [],
  );
  assert.deepEqual(
    ids(
      entry("a", {
        kind: "exercise",
        payload: { action: " WAlk ", duration_s: 30, session_id: "one" },
      }),
      entry("b", {
        ...b,
        kind: "exercise",
        payload: { action: "walk", duration_s: 30, session_id: "two" },
      }),
    ),
    ["a", "b"],
  );
});
test("large same-kind burst stays bounded; neither same actor nor same source alone qualifies", () => {
  const entries = Array.from({ length: 25000 }, (_, i) =>
    entry("r" + i, {
      source_system: i % 2 ? "Synthetic A" : "Synthetic alternate",
    }),
  );
  assert.equal(possibleDuplicateIds(entries).size, 0);
  const other = entry("other", { ...b });
  assert.equal(possibleDuplicateIds([...entries, other]).size, 25001);
  // Inclusion/exclusion must not combine two separate partial matches.
  assert.deepEqual(
    ids(
      entry("x"),
      entry("y", { source_system: "Alternate" }),
      entry("z", { actor: actorB }),
    ),
    ["y", "z"],
  );
});
