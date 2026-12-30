// Optional exact SQL/RLS check and benchmark, no project dependency or live DB.
// Install PGlite into a disposable directory, not the Dayfolio project:
// npm install --prefix /tmp/dayfolio-sql-check --ignore-scripts --save-exact @electric-sql/pglite@0.6.4
// node tests/media-projection-sql.mjs /tmp/dayfolio-sql-check/node_modules/@electric-sql/pglite/dist/index.js
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
if (!process.argv[2]) throw Error("Pass the disposable PGlite module path.");
const { PGlite } = await import(pathToFileURL(resolve(process.argv[2])));
const source = await readFile(
  new URL("../lib/store.ts", import.meta.url),
  "utf8",
);
// Execute the actual tagged SQL, substituting only its three bound parameters.
const query = source
  .match(
    /await t\x60(select \/\* hosted_media_projection \*\/[\s\S]*?)\x60;/,
  )[1]
  .replace(/\$\{hash\(cookie\)\}/, "$1")
  .replace(/\$\{id\}/, "$2")
  .replace(/\$\{owner!\}/, "$3");
assert(!query.includes("${"));
const db = new PGlite();
try {
  await db.exec(
    "create role dayfolio_app login noinherit nobypassrls; create schema journal; grant usage on schema journal to dayfolio_app; create table journal.books(owner_id uuid primary key, body jsonb not null default '{}'); alter table journal.books enable row level security; alter table journal.books force row level security; grant select,update(body) on journal.books to dayfolio_app; create policy own on journal.books for all to dayfolio_app using(owner_id=current_setting('app.owner',true)::uuid) with check(owner_id=current_setting('app.owner',true)::uuid);",
  );
  const owner = "11111111-1111-4111-8111-111111111111",
    other = "22222222-2222-4222-8222-222222222222",
    id = "33333333-3333-4333-8333-333333333333",
    digest = "hash",
    future = Date.now() + 10000;
  await db.query(
    "insert into journal.books(owner_id,body) values($1,$2::jsonb),($3,$4::jsonb)",
    [
      owner,
      JSON.stringify({}),
      other,
      JSON.stringify({
        sessions: [{ id: digest, until: future }],
        media: [{ id, ready: true }],
      }),
    ],
  );
  const test = async (body, expected) => {
    await db.exec("reset role");
    await db.query(
      "update journal.books set body=$1::jsonb where owner_id=$2",
      [JSON.stringify(body), owner],
    );
    return db.transaction(async (tx) => {
      await tx.exec("set local role dayfolio_app");
      await tx.query("select set_config('app.owner',$1,true)", [owner]);
      const result = await tx.query(query, [digest, id, owner]);
      assert.deepEqual(result.rows[0], expected);
      const denied = await tx.query(query, [digest, id, other]);
      assert.equal(denied.rows.length, 0);
      return result.rows[0];
    });
  };
  const cases = [
    [{}, { supported: true, sessions: [], media: null }],
    [
      {
        sessions: [{ id: digest, until: future, secret: "do not include" }],
        media: [{ id, ready: true, secret: "do not include" }],
      },
      {
        supported: true,
        sessions: [{ id: digest, until: future }],
        media: { ready: true },
      },
    ],
    [
      {
        sessions: [
          { id: digest, until: 1 },
          { id: digest, until: future },
        ],
        media: [
          { id, ready: false },
          { id, ready: true },
        ],
      },
      {
        supported: true,
        sessions: [
          { id: digest, until: 1 },
          { id: digest, until: future },
        ],
        media: { ready: false },
      },
    ],
    [
      {
        sessions: [null, { id: digest, until: future }],
        media: [{ id, ready: true }],
      },
      {
        supported: false,
        sessions: [{ id: digest, until: future }],
        media: { ready: true },
      },
    ],
    [
      { sessions: [], media: null },
      { supported: false, sessions: [], media: null },
    ],
    [
      {
        sessions: [{ id: digest, until: "old-string" }],
        media: [{ id, ready: "legacy" }],
      },
      {
        supported: true,
        sessions: [{ id: digest, until: "old-string" }],
        media: { ready: "legacy" },
      },
    ],
  ];
  for (const [body, expected] of cases) await test(body, expected);
  const measurements = [];
  for (const [days, images] of [
    [1, 1],
    [30, 20],
    [365, 2000],
  ]) {
    const body = {
      sessions: [{ id: digest, until: future }],
      media: [
        { id, ready: true },
        ...Array.from({ length: images - 1 }, (_, i) => ({
          id: "synthetic-" + i,
          ready: true,
          filename: "fixture.png",
          source: "dummy",
        })),
      ],
      days: {},
    };
    for (let i = 0; i < days; i++)
      body.days[i] = {
        events: Array.from({ length: 10 }, (_, j) => ({
          id: i + "-" + j,
          raw_text: "synthetic ".repeat(20),
          payload: { value: j },
        })),
      };
    const row = await test(body, {
      supported: true,
      sessions: [{ id: digest, until: future }],
      media: { ready: true },
    });
    await db.transaction(async (tx) => {
      await tx.exec("set local role dayfolio_app");
      await tx.query("select set_config('app.owner',$1,true)", [owner]);
      const full = await tx.query(
        "select body from journal.books where owner_id=$1",
        [owner],
      );
      const times = { full: [], projection: [] };
      for (let i = 0; i < 12; i++)
        for (const mode of ["full", "projection"]) {
          const start = performance.now();
          if (mode === "full")
            await tx.query("select body from journal.books where owner_id=$1", [
              owner,
            ]);
          else await tx.query(query, [digest, id, owner]);
          if (i >= 2) times[mode].push(performance.now() - start);
        }
      const stats = (mode, bytes) => {
        const a = times[mode].sort((x, y) => x - y);
        return { bytes, p50: +a[5].toFixed(2), p95: +a[9].toFixed(2) };
      };
      measurements.push({
        days,
        images,
        full: stats("full", Buffer.byteLength(JSON.stringify(full.rows[0]))),
        projection: stats("projection", Buffer.byteLength(JSON.stringify(row))),
      });
    });
  }
  console.log(
    "ACTUAL synthetic SQL and RLS 6/6; different owner hidden; PGlite adapter JSON bytes and SQL ms (not production latency):",
    JSON.stringify(measurements),
  );
} finally {
  await db.close();
}
