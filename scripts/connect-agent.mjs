// The local helper keeps each agent's credential in the private application data
// directory. Never print it, put it in a command argument, or send it to a cloud vault.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  mkdir,
  readFile,
  writeFile,
  rename,
  rm,
  chmod,
  lstat,
} from "node:fs/promises";
import { writeSync } from "node:fs";
import {
  directLoopbackTransport,
  localOrigin,
  readBounded,
} from "./local-transport.mjs";
import { homedir } from "node:os";
import { join, resolve, relative, isAbsolute, sep } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  agentRequest,
  RequestUnconfirmed,
  unconfirmedResult,
  terminalGrant,
} from "./agent-request.mjs";
import {
  privateQueuePaths,
  queueCommand,
  readQueuedEvent,
  outboxGrantStopped,
} from "./local-outbox.mjs";
let [command, name, method, path, idempotency] = process.argv.slice(2);
const base = localOrigin(
  process.env.DAYFOLIO_URL ||
    "http://127.0.0.1:" + (process.env.PORT || "3000"),
);
const localTransport = directLoopbackTransport(base);
const root = resolve(process.env.DAYFOLIO_HOME || join(homedir(), ".dayfolio"));
const digest = (v) => createHash("sha256").update(v).digest("hex");
const fromCwd = relative(process.cwd(), root);
const windows = process.platform === "win32";
const protector = process.env.DAYFOLIO_WINDOWS_CREDENTIAL_TOOL;
if (windows && (!protector || !isAbsolute(protector))) {
  console.error(
    "Use the packaged Windows Dayfolio connection helper, which protects the credential for your Windows account.",
  );
  process.exit(1);
}
// DPAPI subprocess reads/writes through private pipes, never argv or logs.
// Fail closed; never create a plaintext Windows credential file.
async function crypt(data, seal) {
  if (!windows) return data;
  return await new Promise((done, reject) => {
    const child = spawn(
      protector,
      [seal ? "--credential-seal" : "--credential-open"],
      {
        windowsHide: true,
        stdio: ["pipe", "pipe", "ignore"],
      },
    );
    const chunks = [];
    let size = 0;
    const timeout = setTimeout(() => {
      child.kill();
      reject(Error("Credential protection failed"));
    }, 10000);
    child.stdout.on("data", (value) => {
      size += value.length;
      if (size > 65536) {
        child.kill();
        reject(Error("Credential protection failed"));
      } else chunks.push(value);
    });
    child.stdin.on("error", () =>
      reject(Error("Credential protection failed")),
    );
    child.on("error", () => {
      clearTimeout(timeout);
      reject(Error("Credential protection failed"));
    });
    child.on("close", (code) => {
      clearTimeout(timeout);
      if (code === 0 && size > 0 && size <= 65536) done(Buffer.concat(chunks));
      else reject(Error("Credential protection failed"));
    });
    child.stdin.end(data);
  });
}
const encodeState = async (value) => {
  const json = Buffer.from(JSON.stringify(value), "utf8");
  if (!windows) return json;
  const protectedBytes = await crypt(json, true);
  return "DPAPI1:" + protectedBytes.toString("base64");
};
async function decodeState(value) {
  if (!windows) return JSON.parse(value);
  if (!value.startsWith("DPAPI1:"))
    throw Error("Invalid Windows protected connection");
  return JSON.parse(
    (await crypt(Buffer.from(value.slice(7), "base64"), false)).toString(
      "utf8",
    ),
  );
}
if (
  !/^http:\/\/127\.0\.0\.1:\d+$/.test(base) ||
  !name?.trim() ||
  name.length > 60 ||
  !fromCwd ||
  (fromCwd !== ".." && !fromCwd.startsWith(".." + sep) && !isAbsolute(fromCwd))
) {
  console.error("Use a trusted local Dayfolio instance and a named agent.");
  process.exit(1);
}
const dir = join(root, "agent-links");
const file = join(dir, digest(base + "\n" + name.trim()) + ".json");
const queueMode = ["queue", "pending", "flush", "discard"].includes(command);
if (queueMode) {
  // No path creation or permissions change before canonical private-path checks.
  try {
    if (
      (command === "queue" &&
        (!method || path !== undefined || idempotency !== undefined)) ||
      (command !== "queue" && method !== undefined)
    )
      throw Error("invalid queue arguments");
    const queueFile = await privateQueuePaths(root, dir, file);
    const readState = async () => {
      await privateQueuePaths(root, dir, file);
      try {
        return await decodeState(await readFile(file, "utf8"));
      } catch (e) {
        if (e.code === "ENOENT") return undefined;
        throw Error("invalid connection");
      }
    };
    const item =
      command === "queue"
        ? await readQueuedEvent(process.stdin, method)
        : undefined;
    let result,
      confirmed = 0,
      expired = 0;
    for (let i = 0; i < (command === "flush" ? 20 : 1); i++) {
      result = await queueCommand({
        command,
        file: queueFile,
        base,
        name: name.trim(),
        readState,
        item,
      });
      confirmed += result.confirmed || 0;
      expired += result.expired_discarded || 0;
      if (
        command !== "flush" ||
        result.status !== "confirmed" ||
        !result.pending
      )
        break;
    }
    writeSync(
      1,
      JSON.stringify({
        ...result,
        ...(command === "flush"
          ? { confirmed, expired_discarded: expired }
          : {}),
        ...(command === "queue" ? { saved_to_journal: false } : {}),
      }) + "\n",
    );
    process.exitCode =
      [
        "queued",
        "already_queued",
        "pending",
        "discarded",
        "empty",
        "confirmed",
      ].includes(result.status) &&
      !(command === "queue" && result.status === "empty")
        ? 0
        : 1;
  } catch {
    // Never print arbitrary parse, SQLite, path, secret or event error content.
    console.error(
      "Dayfolio 本地队列不可用：检查已批准的本机连接、队列权限、输入大小和事件格式。",
    );
    process.exitCode = 1;
  }
  process.exit(process.exitCode || 0);
}
await mkdir(dir, { mode: 0o700, recursive: true });
await chmod(dir, 0o700);
let state;
try {
  state = await decodeState(await readFile(file, "utf8"));
} catch (e) {
  if (e.code !== "ENOENT") throw Error("Invalid local connection file");
}
const output = (v) => console.log(JSON.stringify(v));
if (
  command !== "forget" &&
  state?.active &&
  (await outboxGrantStopped({
    root,
    dir,
    file,
    base,
    name: name.trim(),
    state,
  }))
) {
  writeSync(
    1,
    JSON.stringify({
      status: "blocked",
      code: "queue_grant_stopped",
      stop_sync: true,
    }) + "\n",
  );
  process.exit(1);
}

async function save() {
  const tmp = file + "." + randomUUID();
  await writeFile(tmp, await encodeState(state), { mode: 0o600, flag: "wx" });
  try {
    await rename(tmp, file);
  } finally {
    await rm(tmp, { force: true });
  }
}
async function call(
  route,
  data,
  verb = data ? "POST" : "GET",
  auth = true,
  key,
) {
  const target = new URL(base + "/api/v1/" + route);
  if (target.origin !== base || !target.pathname.startsWith("/api/v1/"))
    throw Error("Invalid local API path");
  let response, result;
  ({ response, result } = await agentRequest(target, {
    method: verb,
    headers: {
      Origin: base,
      "Content-Type": "application/json",
      ...(auth ? { Authorization: "Bearer " + state.token } : {}),
      ...(key ? { "Idempotency-Key": key } : {}),
    },
    body: data === undefined ? undefined : JSON.stringify(data),
    eventKey: auth ? key : undefined,
    eventCount: Array.isArray(data) ? data.length : 1,
    eventBatch: Array.isArray(data),
    transport: localTransport,
  }));
  if (!response.ok) {
    const terminal = auth && terminalGrant(response.status, result.error?.code);
    if (terminal) {
      state.stopped = true;
      await save();
    }
    output({
      status: response.status,
      code: result.error?.code || "request_failed",
      ...(terminal ? { stop_sync: true } : {}),
    });
    process.exit(1);
  }
  return result;
}
// One entry point for initial pairing, completion and subsequent checks.
// A stopped grant must never be silently replaced.
if (command === "connect")
  command = state?.id || state?.active || state?.stopped ? "check" : "start";
try {
  if (command === "start") {
    if (state?.stopped || state?.active)
      throw Error(
        "Existing connection: revoke it in Dayfolio before explicitly forgetting and connecting again.",
      );
    if (!state) {
      state = {
        token: randomBytes(32).toString("base64url"),
        name: name.trim(),
        created_at: Date.now(),
      };
      // Reserve the profile atomically so concurrent helpers cannot silently replace it.
      await writeFile(file, await encodeState(state), {
        mode: 0o600,
        flag: "wx",
      });
    }
    if (
      (state.id && state.expires <= Date.now()) ||
      (!state.id && state.created_at && state.created_at + 300000 <= Date.now())
    ) {
      state.stopped = true;
      await save();
      throw Error("Pairing expired. Start a new explicit pairing.");
    }
    if (!state.id) {
      const p = await call(
        "pairing/start",
        { name: state.name, credential_hash: digest(state.token) },
        "POST",
        false,
      );
      state.id = p.id;
      state.expires = p.expires;
      await save();
    }
    output({
      status: "pending",
      name: state.name,
      pairing_id: state.id.slice(0, 8),
      approval_url: base + "/settings#connection",
      expires: state.expires,
      next: "请在浏览器的 Dayfolio 连接智能体页面确认相同编号，批准后运行 finish。",
    });
  } else if (command === "forget") {
    // This is explicit local cleanup only; the owner must revoke the old grant in UI.
    await rm(file, { force: true });
    // Remove credential promptly even if an encrypted queue is retained.
    // Any old outbox becomes inaccessible; a new grant cannot replay it.
    const retained = await lstat(file.replace(/\.json$/, ".outbox.sqlite"))
      .then(() => true)
      .catch((e) => e.code !== "ENOENT");
    output({
      status: "forgotten",
      reminder: "请先在 Dayfolio 中撤销旧授权。",
      ...(retained
        ? {
            encrypted_queue_retained: true,
            queue_action:
              "旧队列无法再解密或补写；仅在明确选择 discard 时清除。",
          }
        : {}),
    });
  } else {
    if (!state || state.stopped)
      throw Error(
        "No active connection. Stop synchronization; request a new explicit authorization.",
      );
    if (command === "finish" || command === "check") {
      if (!state.active) {
        if (!state.id)
          throw Error("Pairing expired. Start a new explicit pairing.");
        const status = await call("pairing/status", { id: state.id });
        if (status.status !== "approved") {
          output({
            status: "pending",
            approval_url: base + "/settings#connection",
          });
          process.exit(0);
        }
      }
      const connection = await call("connection");
      if (
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          connection.grant_id || "",
        ) ||
        !Array.isArray(connection.scopes) ||
        !Number.isFinite(connection.expires) ||
        connection.expires <= Date.now()
      )
        throw Error("Invalid connection response");
      if (state.grant_id && state.grant_id !== connection.grant_id) {
        state.stopped = true;
        await save();
        output({ status: "blocked", code: "grant_mismatch", stop_sync: true });
        process.exit(1);
      }
      state.active = true;
      state.grant_id = connection.grant_id;
      state.grant_scopes = connection.scopes;
      state.grant_expires = connection.expires;
      await save();
      output({
        status: "connected",
        grant_id: connection.grant_id.slice(0, 8),
        scopes: connection.scopes,
        expires: connection.expires,
      });
    } else {
      if (!state.active)
        throw Error("Complete the owner-approved connection check first.");
      if (command === "mcp") {
        await call("connection");
        const child = spawn(
          process.execPath,
          [fileURLToPath(new URL("./agent.mjs", import.meta.url))],
          {
            env: {
              ...process.env,
              DAYFOLIO_URL: base,
              DAYFOLIO_TOKEN: state.token,
              DAYFOLIO_SOURCE: name.trim(),
            },
            stdio: "inherit",
          },
        );
        for (const signal of ["SIGINT", "SIGTERM"])
          process.on(signal, () => child.kill(signal));
        child.on("exit", (code) => (process.exitCode = code || 0));
      } else if (command === "upload") {
        const mime = method,
          uploadId = path;
        if (
          !["image/png", "image/jpeg", "image/webp", "image/heic"].includes(
            mime,
          ) ||
          !/^[A-Za-z0-9_-]{43}$/.test(uploadId || "")
        )
          throw Error("Invalid upload arguments");
        // The server verifies that the staging grant is still active; no redirects.
        await call("connection");
        const chunks = [];
        let size = 0;
        for await (const chunk of process.stdin) {
          size += chunk.length;
          if (size > 20971520) throw Error("Invalid upload arguments");
          chunks.push(chunk);
        }
        if (!size) throw Error("Invalid upload arguments");
        const result = await localTransport(
          base + "/api/v1/upload/" + uploadId,
          {
            method: "PUT",
            redirect: "error",
            signal: AbortSignal.timeout(60000),
            headers: {
              "Content-Type": mime,
              Origin: base,
              Authorization: "Bearer " + state.token,
            },
            body: Buffer.concat(chunks),
          },
        );
        if (result.status === 401) {
          state.stopped = true;
          await save();
        }
        if (!result.ok) {
          output({
            status: result.status,
            code: "upload_failed",
            ...(result.status === 401 ? { stop_sync: true } : {}),
          });
          process.exit(1);
        }
        output({ ok: true });
      } else if (command === "api") {
        if (
          !["GET", "POST", "PATCH", "DELETE"].includes(method) ||
          !path ||
          !/^[a-z][a-z0-9_/-]*(?:\?[^#]*)?$/.test(path) ||
          path
            .split("?")[0]
            .split("/")
            .some((p) => p === ".." || p === ".") ||
          /^(pairing|tokens|login|setup|account|password-recovery|backup)(\/|\?|$)/.test(
            path,
          )
        ) {
          throw Error("Invalid or owner-only API operation");
        }
        const data =
          method === "GET"
            ? undefined
            : JSON.parse(
                new TextDecoder("utf-8", { fatal: true }).decode(
                  await readBounded(process.stdin, 512000),
                ) || "{}",
              );
        output(await call(path, data, method, true, idempotency));
      } else
        throw Error(
          "Use start, finish, check, api, upload, mcp, queue, pending, flush, discard or forget.",
        );
    }
  }
} catch (e) {
  if (e instanceof RequestUnconfirmed) {
    output(unconfirmedResult(e.replaySafe));
    process.exitCode = 1;
  } else {
    // Do not emit arbitrary exceptions, request headers, response bodies or credentials.
    console.error(
      e.message.startsWith("fetch failed")
        ? "无法连接本机 Dayfolio；确保持有已授权的本机执行能力且服务正在运行。"
        : /^Existing connection:|^No active connection\.|^Pairing expired\.|^Complete the owner|^Invalid or owner-only|^Invalid upload|^Use start/.test(
              e.message,
            )
          ? e.message
          : "Dayfolio 本地连接失败，请检查服务、权限与本机专用配置。",
    );
    process.exitCode = 1;
  }
}
