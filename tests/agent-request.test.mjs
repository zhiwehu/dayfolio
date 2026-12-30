import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import {
  agentRequest,
  RequestUnconfirmed,
  unconfirmedResult,
  terminalGrant,
} from "../scripts/agent-request.mjs";

test("response contract, cooldown and terminal failures are bounded", async (t) => {
  let mode = "wrong-shape",
    count = 0;
  const event_id = randomUUID();
  const valid = {
    event_id,
    revision: 1,
    source_revision: 1,
    deduplicated: true,
  };
  const server = createServer(async (req, res) => {
    for await (const _ of req) {
    }
    count++;
    const json = (status, body, extra = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...extra });
      res.end(JSON.stringify(body));
    };
    if (mode === "wrong-shape") {
      mode = "valid";
      return json(200, valid);
    }
    if (mode === "valid") return json(200, { results: [valid] });
    if (mode === "cooldown")
      return json(429, { error: { code: "limit" } }, { "Retry-After": "120" });
    if (mode === "gone") return json(410, { error: { code: "expired" } });
    if (mode === "read") {
      mode = "read-success";
      return json(503, {});
    }
    return json(200, { ok: true });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const origin = "http://127.0.0.1:" + server.address().port;
  const event = {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": "stable",
    },
    body: "[{}]",
    eventKey: "stable",
    eventCount: 1,
    eventBatch: true,
  };
  const call = () => agentRequest(origin + "/api/v1/events", event);
  assert.equal((await call()).result.results[0].event_id, event_id);
  assert.equal(count, 2);
  mode = "cooldown";
  count = 0;
  await assert.rejects(
    call,
    (e) => e instanceof RequestUnconfirmed && e.replaySafe,
  );
  assert.equal(count, 1);
  assert.equal(unconfirmedResult(true).code, "receipt_unconfirmed");
  mode = "gone";
  count = 0;
  assert.equal((await call()).response.status, 410);
  assert.equal(count, 1);
  mode = "read";
  count = 0;
  assert.equal(
    (await agentRequest(origin + "/api/v1/connection", { method: "GET" }))
      .result.ok,
    true,
  );
  assert.equal(count, 2);
});

test("media expiry is not grant revocation", () => {
  assert.equal(terminalGrant(410, "expired"), false);
  assert.equal(terminalGrant(410, "pairing_ended"), true);
  assert.equal(terminalGrant(401, "grant_revoked"), true);
  assert.equal(terminalGrant(403, "scope"), false);
});
