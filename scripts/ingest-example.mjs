import { readFile } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";
import { createHash } from "node:crypto";
const { DAYFOLIO_URL = "http://127.0.0.1:3000", DAYFOLIO_TOKEN } = process.env;
const origin = new URL(DAYFOLIO_URL).origin;
if (
  !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) &&
  !origin.startsWith("https://")
)
  throw Error("远程地址需要 HTTPS");
const file = process.argv[2];
if (!file) throw Error("指定仓库外待同步文件路径");
const payload = JSON.parse(await readFile(file, "utf8"));
const items = Array.isArray(payload) ? payload : [payload];
const ids = items.map((e) =>
  JSON.stringify([e.source_system, e.external_event_id]),
);
const key = createHash("sha256").update(JSON.stringify(ids)).digest("hex");
if (
  !items.length ||
  items.length > 100 ||
  new Set(ids).size !== ids.length ||
  items.some((e) => !e.external_event_id || !e.source_system)
)
  throw Error("批次或消息标识无效");
console.log({
  events: items.length,
  dates: new Set(items.map((e) => e.journal_date)).size,
  request: key,
});
if (process.argv.includes("--send")) {
  if (!DAYFOLIO_TOKEN) throw Error("需要 DAYFOLIO_TOKEN");
  for (let i = 0; i < 5; i++) {
    const r = await fetch(origin + "/api/v1/events", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: {
        Authorization: "Bearer " + DAYFOLIO_TOKEN,
        "Idempotency-Key": key,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    }).catch(() => null);
    if (r?.ok) {
      const x = await r.json();
      console.log(
        (x.results || [x]).map(({ event_id, revision, deduplicated }) => ({
          event_id,
          revision,
          deduplicated,
        })),
      );
      break;
    }
    if (r && r.status < 500 && r.status !== 429)
      throw Error("写入被拒 " + r.status + " " + (await r.json()).error?.code);
    if (i === 4) throw Error("重试耗尽，保留文件并稍后重试");
    await wait(1000 * 2 ** i + Math.random() * 500);
  }
}
