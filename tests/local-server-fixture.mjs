import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as wait } from "node:timers/promises";

// Reserve an OS-selected loopback port, then release it for the actual Next
// process. A different worker may still bind between close and spawn; retry
// only an observed EADDRINUSE, never probe a competing server before our Ready.
export async function fixturePort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen({ host: "127.0.0.1", port: 0, exclusive: true }, resolve);
  });
  const port = server.address().port;
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}

async function stopChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGTERM");
  await Promise.race([exited, wait(2500, undefined, { ref: false })]);
  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL");
    await Promise.race([exited, wait(2500, undefined, { ref: false })]);
    if (child.exitCode === null && child.signalCode === null)
      throw Error("synthetic fixture did not exit after termination");
  }
}

// Caller owns its synthetic data directory. The wrapper's Ready line is from
// the spawned child/Next listener after bind; only then may health/setup run.
export async function startFixtureServer({
  home = "",
  local = true,
  ownerAuthUserId = "",
  env = {},
  portForAttempt = fixturePort,
} = {}) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const port = String(await portForAttempt(attempt));
    if (!/^\d+$/.test(port) || Number(port) < 1024 || Number(port) > 65535)
      throw Error("invalid synthetic fixture port");
    const origin = "http://127.0.0.1:" + port;
    const child = spawn(
      process.execPath,
      local
        ? ["scripts/local.mjs"]
        : [
            "node_modules/next/dist/bin/next",
            "start",
            "-H",
            "127.0.0.1",
            "-p",
            port,
          ],
      {
        env: {
          ...process.env,
          ...env,
          DAYFOLIO_HOME: home,
          PORT: port,
          ...(!local
            ? {
                DAYFOLIO_LOCAL: "0",
                DATABASE_URL: "",
                OWNER_AUTH_USER_ID: ownerAuthUserId,
                APP_ORIGIN: origin,
                NODE_ENV: "production",
                NEXT_TELEMETRY_DISABLED: "1",
              }
            : {}),
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let ready = false,
      addressInUse = false,
      exited = false,
      spawnError;
    let output = "";
    const observe = (chunk, stream) => {
      stream.write(chunk);
      output = (output + chunk.toString()).slice(-8192);
      if (/\bEADDRINUSE\b/.test(output)) addressInUse = true;
      if (/\bReady in\b/.test(output)) ready = true;
    };
    child.stdout.on("data", (chunk) => observe(chunk, process.stdout));
    child.stderr.on("data", (chunk) => observe(chunk, process.stderr));
    child.once("error", (e) => {
      spawnError = e;
    });
    child.once("exit", () => {
      exited = true;
    });
    const limit = Date.now() + 60000;
    while (
      !ready &&
      !addressInUse &&
      !exited &&
      !spawnError &&
      Date.now() < limit
    )
      await wait(50);
    if (addressInUse) {
      await stopChild(child);
      continue;
    }
    if (!ready || exited || spawnError) {
      await stopChild(child);
      throw Error("synthetic fixture did not start", { cause: spawnError });
    }
    // No HTTP traffic before this exact child confirms it bound its listener.
    let healthy = false;
    for (let i = 0; i < 40 && !exited; i++) {
      healthy = await fetch(origin + "/api/v1/health", {
        signal: AbortSignal.timeout(2000),
      })
        .then((r) => r.ok)
        .catch(() => false);
      if (healthy) break;
      await wait(100);
    }
    if (!healthy || exited) {
      await stopChild(child);
      throw Error("synthetic fixture health unavailable after Ready");
    }
    return { child, port, origin, close: () => stopChild(child) };
  }
  throw Error("synthetic fixture port unavailable after five bind attempts");
}
