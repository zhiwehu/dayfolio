// Approved local connector requests must never pass through an environment
// HTTP/HTTPS proxy. Hosted HTTPS and signed object-storage URLs use their
// existing transport, never this helper.
import { Agent, request } from "node:http";
const API_LIMIT = 512000,
  UPLOAD_LIMIT = 20971520,
  RESPONSE_LIMIT = 8 * 1024 * 1024;
export function localOrigin(raw) {
  const match = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})\/?$/.exec(raw || "");
  if (!match || Number(match[1]) < 1024 || Number(match[1]) > 65535)
    throw Error("Invalid approved loopback origin");
  return "http://127.0.0.1:" + Number(match[1]);
}
// A new direct HTTP agent explicitly contains no proxy environment. The
// configured numeric loopback endpoint is checked before requesting a socket.
export function directLoopbackTransport(
  approved,
  { maxResponseBytes = RESPONSE_LIMIT } = {},
) {
  const origin = localOrigin(approved);
  if (
    !Number.isInteger(maxResponseBytes) ||
    maxResponseBytes < 1 ||
    maxResponseBytes > RESPONSE_LIMIT
  )
    throw Error("Invalid local response bound");
  return async function transport(
    target,
    { method = "GET", headers = {}, body, signal } = {},
  ) {
    const url = new URL(target);
    if (
      (typeof target === "string" && !target.startsWith(origin + "/api/v1/")) ||
      url.origin !== origin ||
      url.protocol !== "http:" ||
      url.hostname !== "127.0.0.1" ||
      url.username ||
      url.password ||
      url.hash ||
      !/^\/api\/v1\/[a-z][A-Za-z0-9_/-]*$/.test(url.pathname) ||
      !["GET", "POST", "PATCH", "DELETE", "PUT"].includes(method)
    )
      throw Error("Invalid local API target");
    const upload = method === "PUT";
    if (
      upload &&
      (!/^\/api\/v1\/upload\/[A-Za-z0-9_-]{43}$/.test(url.pathname) ||
        url.search)
    )
      throw Error("Invalid local upload target");
    if (!upload && url.pathname.startsWith("/api/v1/upload/"))
      throw Error("Invalid local upload method");
    if (
      body !== undefined &&
      body !== null &&
      typeof body !== "string" &&
      !Buffer.isBuffer(body) &&
      !(body instanceof Uint8Array)
    )
      throw Error("Invalid local request body");
    if (
      body !== undefined &&
      body !== null &&
      (method === "GET" ||
        Buffer.byteLength(body) > (upload ? UPLOAD_LIMIT : API_LIMIT))
    )
      throw Error("Local request too large");
    const bytes = body == null ? null : Buffer.from(body);
    const deadline = AbortSignal.timeout(upload ? 60000 : 30000);
    const boundedSignal = signal
      ? AbortSignal.any([signal, deadline])
      : deadline;
    const responseLimit = upload
      ? Math.min(maxResponseBytes, 65536)
      : maxResponseBytes;
    const outgoing = new Headers(headers);
    if (
      outgoing.has("host") ||
      outgoing.has("proxy-authorization") ||
      outgoing.has("transfer-encoding")
    )
      throw Error("Invalid local request headers");
    // Do not permit caller framing to affect the configured loopback endpoint.
    if (bytes !== null) outgoing.set("content-length", String(bytes.length));
    else outgoing.delete("content-length");
    return new Promise((resolve, reject) => {
      const agent = new Agent({ keepAlive: false, proxyEnv: {} });
      let settled = false,
        terminalStatus;
      const fail = () => {
        if (settled) return;
        settled = true;
        agent.destroy();
        // A known terminal status is not an ambiguous write, even if an
        // abort/error prevents its response body from being consumed.
        if (terminalStatus)
          resolve(new Response(null, { status: terminalStatus }));
        else reject(Error("Local Dayfolio request unconfirmed"));
      };
      const req = request(
        {
          hostname: "127.0.0.1",
          port: Number(url.port),
          path: url.pathname + url.search,
          method,
          headers: Object.fromEntries(outgoing),
          agent,
          signal: boundedSignal,
        },
        (res) => {
          const status = res.statusCode;
          if (status >= 400 && status < 500 && status !== 429)
            terminalStatus = status;
          // Once a terminal HTTP status is visible, malformed/oversized
          // error bodies must not turn a revoked grant into a retry.
          const failedBody = () => {
            if (settled) return;
            if (status >= 400 && status < 500 && status !== 429) {
              settled = true;
              res.destroy();
              agent.destroy();
              resolve(new Response(null, { status }));
              return;
            }
            res.destroy();
            fail();
          };
          // No redirect, even to loopback; callers must retain original endpoint.
          if ([301, 302, 303, 307, 308].includes(status)) {
            res.destroy();
            fail();
            return;
          }
          const declared = Number(res.headers["content-length"]);
          if (Number.isFinite(declared) && declared > responseLimit) {
            failedBody();
            return;
          }
          const chunks = [];
          let size = 0;
          res.on("error", failedBody);
          res.on("aborted", failedBody);
          res.on("data", (chunk) => {
            size += chunk.length;
            if (size > responseLimit) failedBody();
            else chunks.push(chunk);
          });
          res.on("end", () => {
            if (settled) return;
            if (
              !res.complete ||
              (Number.isFinite(declared) && size !== declared)
            )
              return failedBody();
            try {
              const responseHeaders = new Headers();
              for (const [name, value] of Object.entries(res.headers))
                if (value !== undefined)
                  responseHeaders.set(
                    name,
                    Array.isArray(value) ? value.join(",") : value,
                  );
              const result = new Response(
                [204, 205, 304].includes(status) ? null : Buffer.concat(chunks),
                { status, headers: responseHeaders },
              );
              settled = true;
              agent.destroy();
              resolve(result);
            } catch {
              fail();
            }
          });
        },
      );
      req.on("error", fail);
      req.end(bytes ?? undefined);
    });
  };
}
export async function readBounded(input, max) {
  const chunks = [];
  let size = 0;
  for await (const chunk of input) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.length;
    if (size > max) throw Error("Local input too large");
    chunks.push(bytes);
  }
  return Buffer.concat(chunks);
}
