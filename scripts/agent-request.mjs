// An event receipt may be lost after the server has committed. Retry only
// read-only calls and the server's documented idempotent event endpoint.
// Keep one serialized body and one credential throughout this invocation.
import { setTimeout as wait } from "node:timers/promises";

export class RequestUnconfirmed extends Error {
  constructor(replaySafe) {
    super("Dayfolio request unconfirmed");
    this.replaySafe = replaySafe;
  }
}
export async function agentRequest(
  target,
  {
    method,
    headers,
    body,
    eventKey,
    eventCount,
    eventBatch,
    timeout = 30000,
    maxAttempts,
    transport = fetch,
  },
) {
  const url = new URL(target);
  const event =
    method === "POST" &&
    url.pathname === "/api/v1/events" &&
    !url.search &&
    typeof eventKey === "string" &&
    eventKey.length >= 1 &&
    eventKey.length <= 200 &&
    Number.isInteger(eventCount) &&
    eventCount > 0 &&
    eventCount <= 100 &&
    typeof eventBatch === "boolean";
  const replaySafe = method === "GET" || event;
  const limit = replaySafe && maxAttempts !== 1 ? 4 : 1;
  for (let i = 0; i < limit; i++) {
    let response,
      result,
      valid = false;
    try {
      response = await transport(url, {
        method,
        headers,
        body,
        redirect: "error",
        signal: AbortSignal.timeout(timeout),
      });
      try {
        result = await response.json();
        valid = result !== null && typeof result === "object";
      } catch {}
    } catch {}
    if (response?.ok) {
      const rows = Array.isArray(result?.results) ? result.results : [result];
      if (
        valid &&
        (!event ||
          (Array.isArray(result?.results) === eventBatch &&
            rows.length === eventCount &&
            rows.every(
              (r) =>
                r &&
                typeof r.event_id === "string" &&
                /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
                  r.event_id,
                ) &&
                Number.isInteger(r.revision) &&
                r.revision > 0 &&
                typeof r.deduplicated === "boolean" &&
                Number.isInteger(r.source_revision) &&
                r.source_revision >= 0,
            )))
      )
        return { response, result };
      // A partial/truncated or malformed 2xx is never an event receipt.
    } else if (response && response.status < 500 && response.status !== 429) {
      return { response, result: valid ? result : {} };
    } else if (response?.status === 429 && !replaySafe) {
      return { response, result: valid ? result : {} };
    }
    if (i + 1 < limit) {
      const value = response?.headers.get("Retry-After");
      const seconds =
        value && /^\d+$/.test(value)
          ? Number(value) * 1000
          : value
            ? Date.parse(value) - Date.now()
            : 0;
      // Don't retry a long server-imposed cooldown inside this invocation.
      if (seconds > 5000) break;
      await wait(
        Math.max(
          0,
          Number.isFinite(seconds) ? seconds : 0,
          500 * 2 ** i + Math.floor(Math.random() * 300),
        ),
      );
    }
  }
  throw new RequestUnconfirmed(replaySafe);
}
// A staging URL can expire while its owner's authorization is still valid.
// Only a denied grant or ended pairing is terminal for the connection.
export function terminalGrant(status, code) {
  return status === 401 || (status === 410 && code === "pairing_ended");
}
export function unconfirmedResult(replaySafe) {
  return {
    status: "unconfirmed",
    code: "receipt_unconfirmed",
    retry_same_request: replaySafe,
    message: replaySafe
      ? "请求尚未确认。如果是记录，不得宣称已保存。保留原消息标识和完整请求内容，网络恢复后以同一授权、同一标识重试；不要换身份补写。"
      : "操作尚未确认。先读取核对实际结果，不要自动重做或更换授权。",
  };
}
