import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { replacePrivateFile, withLocalBookLock } from "../lib/local-book.mjs";

const storeURL = new URL("../lib/store.ts", import.meta.url).href;
const lockURL = new URL("../lib/local-book.mjs", import.meta.url).href;
const fixture = { days: {}, goals: [], audit: [] };

async function home(t) {
  const dir = await fs.mkdtemp(join(tmpdir(), "df-local-book-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = join(dir, "book.json");
  await fs.writeFile(file, JSON.stringify(fixture), { mode: 0o600 });
  return { dir, file };
}

function child(code, dir, ...args) {
  return spawn(process.execPath, ["--input-type=module", "-e", code, ...args], {
    env: {
      ...process.env,
      DAYFOLIO_LOCAL: "1",
      VERCEL: "",
      DATABASE_URL: "",
      NODE_ENV: "test",
      DAYFOLIO_HOME: dir,
      APP_ORIGIN: "http://127.0.0.1:3001",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function completion(process) {
  let stderr = "";
  process.stderr.on("data", (data) => (stderr += data.toString()));
  return once(process, "exit").then(([code, signal]) => ({
    code,
    signal,
    stderr,
  }));
}

test("concurrent local store transactions in separate processes preserve all commits", async (t) => {
  const { dir, file } = await home(t);
  const workers = Array.from({ length: 3 }, (_, worker) =>
    child(
      `
        import { transaction } from ${JSON.stringify(storeURL)};
        import { setTimeout as wait } from "node:timers/promises";
        for (let i = 0; i < 10; i++)
          await transaction(true, async (book) => {
            const count = book.audit.length;
            await wait(8);
            book.audit.push({ id: process.argv[1] + ":" + i, count });
            return new Response(null);
          });
        await transaction(false, async (book) => {
          if (!Array.isArray(book.audit)) throw Error("book integrity");
          return new Response(null);
        });
      `,
      dir,
      String(worker),
    ),
  );
  t.after(() => {
    for (const worker of workers)
      if (worker.exitCode === null && !worker.signalCode)
        worker.kill("SIGKILL");
  });
  const results = await Promise.all(workers.map(completion));
  for (const result of results) assert.equal(result.code, 0, result.stderr);
  const book = JSON.parse(await fs.readFile(file, "utf8"));
  assert.equal(book.audit.length, 30);
  assert.equal(new Set(book.audit.map((x) => x.id)).size, 30);
  assert.deepEqual(
    book.audit.map((x) => x.count),
    Array.from({ length: 30 }, (_, i) => i),
  );
  assert.deepEqual(book.days, fixture.days);
  assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
  assert.equal(
    (await fs.stat(join(dir, ".book-lock.sqlite"))).mode & 0o777,
    0o600,
  );
  assert.equal(
    (await fs.readdir(dir)).filter((name) => name.endsWith(".tmp")).length,
    0,
  );
});

test("a failed rename leaves the old committed JSON and removes only its own temp", async (t) => {
  const { dir, file } = await home(t);
  const abandoned = join(dir, ".book.json.abandoned.tmp");
  await fs.writeFile(abandoned, "synthetic abandoned data", { mode: 0o600 });
  const previous = await fs.readFile(file, "utf8");
  let temp;
  const failure = Object.assign(new Error("injected rename failure"), {
    code: "EIO",
  });
  const rename = t.mock.method(fs, "rename", async (from, to) => {
    temp = from;
    assert.equal(to, file);
    assert.notEqual(from, file + ".tmp");
    throw failure;
  });
  try {
    await assert.rejects(replacePrivateFile(file, '{"new":true}'), failure);
  } finally {
    rename.mock.restore();
  }
  assert.equal(await fs.readFile(file, "utf8"), previous);
  await assert.rejects(fs.stat(temp), { code: "ENOENT" });
  assert.equal(
    await fs.readFile(abandoned, "utf8"),
    "synthetic abandoned data",
  );
  await replacePrivateFile(file, '{"new":true}');
  assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")), { new: true });
});

test("lock contention times out safely and SIGKILL releases the process lock", async (t) => {
  const { dir, file } = await home(t);
  const prior = await fs.readFile(file, "utf8");
  const holder = child(
    `
      import { replacePrivateFile, withLocalBookLock } from ${JSON.stringify(lockURL)};
      import fs from "node:fs/promises";
      import { join } from "node:path";
      import { setTimeout as wait } from "node:timers/promises";
      // Stop immediately before rename, after the private temp was fsynced.
      const rename = fs.rename;
      fs.rename = async (...args) => {
        console.log("locked");
        await wait(60000);
        return rename(...args);
      };
      await withLocalBookLock(process.env.DAYFOLIO_HOME, async () => {
        await replacePrivateFile(join(process.env.DAYFOLIO_HOME, "book.json"), '{"crashed":true}');
      });
    `,
    dir,
  );
  const exited = completion(holder);
  t.after(() => {
    if (holder.exitCode === null && !holder.signalCode) holder.kill("SIGKILL");
  });
  const ready = new Promise((resolve, reject) => {
    holder.stdout.on("data", (bytes) => {
      if (bytes.toString().includes("locked")) resolve();
    });
    exited.then((result) =>
      reject(Error(result.stderr || "lock worker exited")),
    );
  });
  await Promise.race([
    ready,
    wait(10000, undefined, { ref: false }).then(() => {
      throw Error("lock worker did not acquire");
    }),
  ]);
  let entered = false;
  await assert.rejects(
    withLocalBookLock(
      dir,
      async () => {
        entered = true;
      },
      100,
    ),
    { safe: "local_busy", status: 503 },
  );
  assert.equal(entered, false);
  const abandoned = (await fs.readdir(dir)).find(
    (name) => name.startsWith(".book.json.") && name.endsWith(".tmp"),
  );
  assert.ok(abandoned);
  assert.equal(
    await fs.readFile(join(dir, abandoned), "utf8"),
    '{"crashed":true}',
  );
  holder.kill("SIGKILL");
  const result = await exited;
  assert.equal(result.signal, "SIGKILL");
  assert.equal(await fs.readFile(file, "utf8"), prior);
  await withLocalBookLock(
    dir,
    async () => {
      await replacePrivateFile(file, '{"recovered":true}');
    },
    2000,
  );
  assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")), {
    recovered: true,
  });
  // An abandoned candidate is inert; do not guess at recovery or promote it.
  assert.equal(
    await fs.readFile(join(dir, abandoned), "utf8"),
    '{"crashed":true}',
  );
});

test("replacement bytes and recovery survive pre-rename failure and ambiguous post-rename fsync", async (t) => {
  const { dir, file } = await home(t);
  const prior = await fs.readFile(file, "utf8");
  for (const point of ["before-rename", "after-rename"]) {
    await fs.writeFile(file, prior);
    const result = await completion(
      child(
        `
      import { transaction,putRestoredMedia,saveLocalRecovery } from ${JSON.stringify(storeURL)};
      import fs from "node:fs/promises";
      import { join } from "node:path";
      import assert from "node:assert/strict";
      const root=process.env.DAYFOLIO_HOME, ledger=join(root,"book.json");
      const point=process.argv[1], oldId="11111111-1111-4111-8111-111111111111", newId="22222222-2222-4222-8222-222222222222";
      const prior=await fs.readFile(ledger);
      await fs.writeFile(join(root,oldId),"prior bytes");
      let recovery, renamed=false;
      const rename=fs.rename, open=fs.open;
      fs.rename=async(from,to)=>{
        if(to===ledger && point==="before-rename") throw Object.assign(Error("injected rename"),{code:"EIO"});
        const out=await rename(from,to);
        if(to===ledger) renamed=true;
        return out;
      };
      fs.open=async(...args)=>{
        const file=await open(...args);
        if(renamed && point==="after-rename" && args[0]===root) file.sync=async()=>{throw Object.assign(Error("injected fsync"),{code:"EIO"})};
        return file;
      };
      try{
        await assert.rejects(transaction(true,async book=>{
          // Validated snapshot bytes are saved before staging; test storage
          // failure boundary independently of the HTTP archive parser.
          recovery=await saveLocalRecovery(prior);
          await putRestoredMedia(newId,Buffer.from("staged replacement bytes"));
          book.goals=[{fixture:"new"}];
          return new Response(null);
        }),{code:"EIO"});
      }finally{fs.rename=rename;fs.open=open;}
      assert.deepEqual(await fs.readFile(join(root,".pre-import-recovery",recovery+".zip")),prior);
      assert.equal(await fs.readFile(join(root,oldId),"utf8"),"prior bytes");
      assert.equal(await fs.readFile(join(root,newId),"utf8"),"staged replacement bytes");
      const state=JSON.parse(await fs.readFile(ledger,"utf8"));
      assert.equal(state.goals.length,point==="before-rename"?0:1);
      // Do not delete newly staged files when durable commit outcome is unknown.
      // Reopen under an independent transaction and inspect the actual ledger.
      await transaction(false,async book=>{
        assert.equal(book.goals.length,state.goals.length);
        return new Response(null);
      });
    `,
        dir,
        point,
      ),
    );
    assert.equal(result.code, 0, result.stderr);
  }
});
