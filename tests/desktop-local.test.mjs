import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { spawn } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";

test("desktop supervisor selects an available loopback port and preserves its book", async () => {
  const home = await mkdtemp(join(tmpdir(), "df-desktop-test-"));
  const busy = createServer();
  await new Promise((resolve) => busy.listen(0, "127.0.0.1", resolve));
  const oldPort = busy.address().port;
  await writeFile(join(home, "desktop-port"), String(oldPort));
  const env = {
    ...process.env,
    DAYFOLIO_DESKTOP_HOME: home,
    NODE_ENV: "production",
  };
  // Prevent use of any shell-installed node; the supervisor uses its own runtime.
  const start = () =>
    spawn(process.execPath, ["scripts/desktop-local.mjs"], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
  let p;
  try {
    p = start();
    let output = "",
      errors = "";
    p.stdout.on("data", (b) => (output += b.toString()));
    p.stderr.on("data", (b) => (errors += b.toString()));
    for (let i = 0; i < 120 && !output.includes("DAYFOLIO_READY "); i++) {
      if (p.exitCode !== null) throw Error(errors);
      await wait(250);
    }
    const url = output.match(/DAYFOLIO_READY (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
    assert(url, errors);
    assert.notEqual(Number(new URL(url).port), oldPort);
    const health = await (await fetch(url + "/api/v1/health")).json();
    assert.equal(health.status, "ok");
    assert.equal((await stat(home)).mode & 0o777, 0o700);
    const second = start();
    await new Promise((resolve) => second.once("exit", resolve));
    assert.notEqual(
      second.exitCode,
      0,
      "a second supervisor must not start the same store",
    );
    // A completely new store still requires owner setup and cannot be read anonymously.
    const first = await fetch(url + "/api/v1/setup", {
      method: "POST",
      headers: { Origin: url, "Content-Type": "application/json" },
      body: JSON.stringify({ password: "synthetic-desktop-test-password" }),
    });
    assert.equal(first.status, 200);
    assert.equal((await fetch(url + "/api/v1/settings")).status, 401);
    const hashed = await readFile(join(home, "password.txt"), "utf8");
    assert.match(hashed, /^scrypt-v1\$/);
    p.kill("SIGTERM");
    await new Promise((resolve) => p.once("exit", resolve));
    p = start();
    output = "";
    p.stdout.on("data", (b) => (output += b.toString()));
    p.stderr.on("data", (b) => (errors += b.toString()));
    for (let i = 0; i < 120 && !output.includes("DAYFOLIO_READY "); i++) {
      if (p.exitCode !== null) throw Error(errors);
      await wait(250);
    }
    assert.match(output, /DAYFOLIO_READY/);
    assert.equal(await readFile(join(home, "password.txt"), "utf8"), hashed);
  } finally {
    if (p && p.exitCode === null && p.signalCode === null) {
      p.kill("SIGTERM");
      await new Promise((r) => p.once("exit", r));
    }
    busy.close();
    await rm(home, { recursive: true, force: true });
  }
});
