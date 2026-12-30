import assert from "node:assert/strict";
import test from "node:test";
import { aggregate, blank, event, fragmentCount } from "../lib/model.ts";

test("four reports with four strength actions display four fragments and sum repetitions", () => {
  const journal_date = "2026-01-01";
  const make = (id, kind, payload, t, source_ref) => ({
    ...event.parse({
      schema_version: "1.0",
      timezone: "Asia/Shanghai",
      journal_date,
      kind,
      occurred_at: null,
      received_at: journal_date + "T" + t + "+08:00",
      source_system: "test",
      source_type: "conversation",
      source_ref,
      external_event_id: id,
      raw_text: id,
      precision: "reported",
      payload,
    }),
    id,
    revision: 1,
    media: [],
  });
  const rows = [
    make("sleep", "sleep", { duration_s: 25020 }, "06:30:00", "sleep"),
    make("weight", "weight", { kg: 58.4 }, "06:50:00", "weight"),
    ...[8, 12, 15, 25].map((reps, i) =>
      make(
        "strength-" + i,
        "exercise",
        {
          action: ["引体向上", "俯卧撑", "卷腹", "深蹲"][i],
          reps,
          training_type: "strength",
          session_id: "one-workout",
        },
        "07:15:00",
        "workout",
      ),
    ),
    make("water", "water", { volume_ml: 225 }, "07:25:00", "water"),
  ];
  assert.equal(rows.length, 7);
  assert.equal(fragmentCount(rows), 4);
  const stats = aggregate({ ...blank(), events: rows });
  assert.equal(stats.strength, 60);
  assert.equal(stats.strength_sessions, 1);
  const noReps = make(
    "unquantified",
    "exercise",
    { action: "力量训练", sets: 2, training_type: "strength" },
    "09:00:00",
    "later",
  );
  assert.equal(aggregate({ ...blank(), events: [noReps] }).strength, null);
  assert.equal(
    aggregate({ ...blank(), events: [noReps] }).strength_sessions,
    1,
  );
});
