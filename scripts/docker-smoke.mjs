import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";

// A disposable, explicitly named test project only. Never use this on a real diary.
const project = process.argv[2] || "";
const port = Number(process.env.DAYFOLIO_PORT);
assert(
  /^dayfolio-oss-smoke-[a-z0-9-]+$/.test(project),
  "Use a disposable dayfolio-oss-smoke-* Compose project.",
);
assert(
  Number.isInteger(port) && port >= 30000 && port <= 65535,
  "Set a disposable high DAYFOLIO_PORT.",
);
const origin = "http://127.0.0.1:" + port;
const compose = (...args) =>
  execFileSync("docker", ["compose", "-p", project, ...args], {
    encoding: "utf8",
    env: process.env,
  });
const day = new Date(Date.now() + 28800000).toISOString().slice(0, 10);
async function ready() {
  for (let i = 0; i < 100; i++) {
    if (
      await fetch(origin + "/api/v1/health")
        .then((r) => r.ok)
        .catch(() => false)
    )
      return;
    await wait(250);
  }
  throw Error("Local instance not ready");
}
await ready();
const pwd = randomUUID();
assert.equal(compose("exec", "-T", "dayfolio", "id", "-u").trim(), "1000");
const req = async (path, body, headers = {}, status = 200) => {
  const r = await fetch(origin + "/api/v1/" + path, {
    method: body ? "POST" : "GET",
    headers: { origin, "Content-Type": "application/json", ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  assert.equal(r.status, status, path);
  return r;
};
await req("days/" + day, undefined, {}, 401);
// Two simultaneous first-time requests can initialize only once.
const attempt = () =>
  fetch(origin + "/api/v1/setup", {
    method: "POST",
    headers: { origin, "Content-Type": "application/json" },
    body: JSON.stringify({ password: pwd }),
  });
const attempts = await Promise.all([attempt(), attempt()]);
assert.deepEqual(attempts.map((r) => r.status).sort(), [200, 409]);
const login = attempts.find((r) => r.ok);
await req("setup", { password: randomUUID() }, {}, 409);
const owner = { cookie: login.headers.get("set-cookie").split(";")[0] };
const initial = await (await req("days/" + day, undefined, owner)).json();
assert.equal(
  initial.events.length,
  0,
  "Refusing to write to a nonempty test diary",
);
const settings = await (await req("settings", undefined, owner)).json();
assert.equal(settings.local, true);
assert.equal(settings.agentContainer, true);
assert.equal(settings.agentScript, undefined);
const helper = (...args) =>
  JSON.parse(
    compose(
      "exec",
      "-T",
      "dayfolio",
      "node",
      "/app/scripts/connect-agent.mjs",
      ...args,
    ),
  );
const profile = "Docker pairing smoke";
const pending = helper("start", profile);
assert.equal(pending.status, "pending");
assert.equal(pending.approval_url, origin + "/settings#connection");
assert.equal(helper("finish", profile).status, "pending");
const pendingList = await (await req("settings", undefined, owner)).json();
const requestId = pendingList.pairings.find((p) => p.name === profile).id;
assert.equal(requestId.slice(0, 8), pending.pairing_id);
await req("pairing/approve", { id: requestId }, owner);
const paired = helper("finish", profile);
assert.equal(paired.status, "connected");
const pairedGrant = helper("api", profile, "GET", "connection");
assert.equal(pairedGrant.grant_id.slice(0, 8), paired.grant_id);
assert.equal(
  (await (await req("days/" + day, undefined, owner)).json()).events.length,
  0,
);
const grant = await (
  await req(
    "tokens",
    {
      name: "Docker smoke",
      days: 1,
      scopes: ["journal:write", "journal:read-summary"],
    },
    owner,
  )
).json();
const agent = { authorization: "Bearer " + grant.token };
const evt = {
  schema_version: "1.0",
  timezone: "Asia/Shanghai",
  journal_date: day,
  kind: "water",
  received_at: new Date().toISOString(),
  source_system: "smoke",
  source_type: "conversation",
  external_event_id: randomUUID(),
  raw_text: "Synthetic water",
  precision: "reported",
  payload: { volume_ml: 100 },
};
await req("events", evt, {
  ...agent,
  "Idempotency-Key": evt.external_event_id,
});
const saved = await (await req("days/" + day, undefined, owner)).json();
assert.equal(saved.events.length, 1);
compose("restart", "dayfolio");
await ready();
const replacementLogin = await req("login", { password: pwd });
const replacementOwner = {
  cookie: replacementLogin.headers.get("set-cookie").split(";")[0],
};
assert.equal(helper("check", profile).status, "connected");
const revoke = await fetch(origin + "/api/v1/tokens/" + pairedGrant.grant_id, {
  method: "DELETE",
  headers: { origin, ...replacementOwner, "Content-Type": "application/json" },
  body: "{}",
});
assert.equal(revoke.status, 200);
assert.throws(
  () => helper("check", profile),
  (e) => JSON.parse(e.stdout).stop_sync === true,
);
assert.throws(() => helper("check", profile), /No active connection/);
helper("forget", profile);
const restored = await (
  await req("days/" + day, undefined, replacementOwner)
).json();
assert.equal(restored.events.length, 1);
assert.equal(restored.events[0].payload.volume_ml, 100);
assert.equal(
  (await (await req("connection", undefined, agent)).json()).grant_id,
  grant.id,
);
console.log(
  "Docker smoke passed: non-root, local login, isolated agent write, restart persistence and grant preserved.",
);
