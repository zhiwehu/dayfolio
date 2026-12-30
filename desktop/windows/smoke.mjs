import assert from "node:assert/strict";
import {
  existsSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { chromium } from "playwright";
import { unzipSync } from "fflate";
import sharp from "sharp";
import { packageFingerprint } from "./package-fingerprint.mjs";

// Synchronous markers distinguish a failed dependency install, native host exit,
// hashing/copy failure, and UI assertion without logging credentials or diary data.
let phase = "startup";
function stage(value) {
  phase = value;
  writeSync(1, "WINDOWS_SMOKE " + phase + "\n");
}
process.on("uncaughtExceptionMonitor", (error) => {
  writeSync(
    2,
    "WINDOWS_SMOKE failed at " +
      phase +
      " (" +
      error.name +
      ", " +
      (error.code || "no-code") +
      ")\n",
  );
});
process.on("exit", (code) => {
  if (code) writeSync(2, "WINDOWS_SMOKE exit " + code + " at " + phase + "\n");
});
stage("validate isolated account and source artifact");
// Run only on a fresh, disposable Windows CI account; never overwrite an existing journal.
assert.equal(process.platform, "win32");
assert.equal(process.env.GITHUB_ACTIONS, "true");
assert(process.env.LOCALAPPDATA && process.argv[2]);
const installed = process.argv.includes("--installed-msix");
const family = process.env.DAYFOLIO_MSIX_TEST_FAMILY;
if (installed) {
  assert.equal(process.env.RUNNER_ENVIRONMENT, "github-hosted");
  assert.equal(process.env.DAYFOLIO_MSIX_TEST_NAME, "Dayfolio.DisposableCI");
  assert(/^Dayfolio\.DisposableCI_[a-z0-9]+$/.test(family));
}
const home = installed
  ? join(process.env.LOCALAPPDATA, "Packages", family, "LocalState", "Dayfolio")
  : join(process.env.LOCALAPPDATA, "Dayfolio Desktop");
const aliases = join(process.env.LOCALAPPDATA, "Microsoft", "WindowsApps");
assert(!existsSync(home), "Refuse to use an existing Windows journal");
const artifact = resolve(process.argv[2]);
assert(artifact.includes("测试空间"), "Test spaces and non-ASCII package path");
// Exercise a byte-identical copy, never modify or run the upload artifact.
let root = installed
  ? process.env.DAYFOLIO_MSIX_TEST_ROOT
  : join(dirname(artifact), "Dayfolio 测试副本");
if (!installed) {
  assert(!existsSync(root), "Smoke package destination already exists");
  stage("fingerprint original package");
  const artifactFingerprint = packageFingerprint(artifact);
  stage("copy package");
  // The actual Windows runner terminates Node inside fs.cpSync for this tree.
  // Use the native copy utility already exercised by the packaging step. The
  // subsequent recursive byte fingerprint remains the authoritative equality check.
  const copied = spawnSync(
    "robocopy.exe",
    [
      artifact,
      root,
      "/E",
      "/XJ",
      "/R:1",
      "/W:1",
      "/NFL",
      "/NDL",
      "/NJH",
      "/NJS",
      "/NC",
      "/NS",
      "/NP",
    ],
    {
      encoding: "utf8",
      windowsHide: true,
      timeout: 180000,
      maxBuffer: 4 * 1024 * 1024,
    },
  );
  assert(
    !copied.error,
    "Native portable package copy failed: " + (copied.error?.code || "unknown"),
  );
  assert(
    Number.isInteger(copied.status) && copied.status >= 0 && copied.status <= 7,
    "Native portable package copy failed: " + copied.status,
  );
  stage("fingerprint copied package");
  assert.deepEqual(
    packageFingerprint(root),
    artifactFingerprint,
    "Smoke copy differs from release candidate",
  );
  console.log("Verified complete smoke package copy:", artifactFingerprint);
} else {
  assert(
    root.includes("WindowsApps"),
    "Use installed protected package, not extracted ZIP",
  );
  // Windows app execution aliases are APPEXECLINK reparse points, not
  // ordinary files. Node existsSync follows the target, which can return
  // false for installed Store aliases. Require registration by enumerating
  // exact names without following reparse points; then execute the aliases
  // below and verify actual processes, responses and persistent data.
  const names = readdirSync(aliases);
  for (const name of ["dayfolio-journal.exe", "dayfolio-journal-connect.exe"]) {
    const present = names.some((value) => value.toLowerCase() === name);
    console.log("Installed alias directory entry", name, present);
    assert(present, "Installed alias not registered: " + name);
  }
}
// Fingerprint portable candidate in both flows; the installed directory itself
// is OS-protected and is never mutated by this test.
const candidateFingerprint = packageFingerprint(artifact);
const launcherPath = () =>
  installed
    ? join(aliases, "dayfolio-journal.exe")
    : join(root, "Dayfolio.exe");
const helperPath = () =>
  installed
    ? join(aliases, "dayfolio-journal-connect.exe")
    : join(root, "connect", "dayfolio-connect.exe");
let child,
  browser,
  origin,
  cookie,
  servicePid,
  launched = false;
const marker = join(home, "desktop-running.json");
const password = randomUUID();
const day = installed ? "2026-01-13" : "2026-01-12";
const profile = "Synthetic 助手 'one'";
const helper = (...args) =>
  JSON.parse(
    execFileSync(helperPath(), ["--url", origin, ...args], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 45000,
    }),
  );
const helperInput = (args, input) =>
  JSON.parse(
    execFileSync(helperPath(), ["--url", origin, ...args], {
      input,
      encoding: "utf8",
      windowsHide: true,
      timeout: 45000,
    }),
  );
async function launch() {
  child = spawn(launcherPath(), ["--no-browser"], {
    stdio: "ignore",
  });
  launched = true;
  for (let i = 0; i < 240; i++) {
    assert.equal(child.exitCode, null, "Native launcher exited early");
    if (existsSync(marker)) {
      const running = JSON.parse(readFileSync(marker, "utf8"));
      const target = "http://127.0.0.1:" + running.Port;
      if (
        await fetch(target + "/api/v1/health")
          .then((r) => r.ok)
          .catch(() => false)
      ) {
        origin = target;
        servicePid = Number(running.Pid);
        assert(Number.isSafeInteger(servicePid) && servicePid > 0);
        // The actual packaged Node service must not have a wildcard listener.
        const ips = execFileSync(
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "Get-NetTCPConnection -State Listen -OwningProcess " +
              Number(running.Pid) +
              " | Select-Object -ExpandProperty LocalAddress",
          ],
          { encoding: "utf8", windowsHide: true },
        )
          .trim()
          .split(/\r?\n/);
        assert.deepEqual([...new Set(ips)], ["127.0.0.1"]);
        if (installed) {
          const executable = execFileSync(
            "powershell.exe",
            [
              "-NoProfile",
              "-NonInteractive",
              "-Command",
              "(Get-Process -Id " + servicePid + ").Path",
            ],
            { encoding: "utf8", windowsHide: true },
          ).trim();
          assert.equal(
            executable.toLowerCase(),
            join(root, "runtime", "node.exe").toLowerCase(),
          );
        }
        return running;
      }
    }
    await wait(250);
  }
  throw Error("Packaged Windows app failed readiness");
}
function processAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === "ESRCH") return false;
    throw error;
  }
}
async function waitForPidExit(pid) {
  assert(Number.isSafeInteger(pid) && pid > 0);
  for (let i = 0; i < 40 && processAlive(pid); i++) await wait(250);
  assert(!processAlive(pid), "Packaged Node process survived launcher exit");
}
async function relocate(source, destination) {
  assert(!existsSync(destination), "Upgrade path already exists");
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      renameSync(source, destination);
      return;
    } catch (error) {
      // A real process-exit assertion precedes this; transient scanner/OS
      // file locks may persist for a short time after the process has exited.
      if (!["EPERM", "EBUSY", "EACCES"].includes(error.code) || attempt === 19)
        throw error;
      await wait(250);
    }
  }
}
async function quit() {
  if (!child) return;
  execFileSync(launcherPath(), ["--quit"], {
    windowsHide: true,
    timeout: 15000,
  });
  for (let i = 0; i < 60 && child.exitCode === null; i++) await wait(250);
  assert.notEqual(
    child.exitCode,
    null,
    "Native quit did not terminate launcher",
  );
  await waitForPidExit(servicePid);
  assert(!existsSync(marker), "Running marker should be removed");
  assert(
    !(await fetch(origin + "/api/v1/health", {
      signal: AbortSignal.timeout(1000),
    })
      .then((r) => r.ok)
      .catch(() => false)),
    "Server survived native quit",
  );
  child = undefined;
}
async function req(
  path,
  body,
  method = body === undefined ? "GET" : "POST",
  expected = 200,
  extra = {},
) {
  const response = await fetch(origin + "/api/v1/" + path, {
    method,
    redirect: "error",
    headers: {
      Origin: origin,
      "Content-Type": "application/json",
      Cookie: cookie || "",
      ...extra,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  assert.equal(response.status, expected, path);
  if (response.headers.get("set-cookie"))
    cookie = response.headers.get("set-cookie").split(";")[0];
  return response.json();
}
try {
  stage("native launcher and loopback startup");
  const first = await launch();
  const originalOrigin = origin;
  assert.equal((await fetch(origin + "/api/v1/settings")).status, 401);
  stage("browser first password setup");
  browser = await chromium.launch();
  const page = await browser.newPage({
    viewport: { width: 1100, height: 800 },
    serviceWorkers: "block",
  });
  await page.goto(origin + "/login");
  await page.getByRole("heading", { name: "创建我的私人手账" }).waitFor();
  await page.getByLabel("设置密码", { exact: true }).fill(password);
  await page.getByLabel("确认密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: "设置密码并打开手账" }).click();
  await page.locator(".folio").waitFor();
  cookie = (await page.context().cookies())
    .map(({ name, value }) => name + "=" + value)
    .join("; ");
  if (installed) {
    stage("explicit portable ZIP migration into empty Store journal");

    const imported = readFileSync(process.env.DAYFOLIO_WIN_PORTABLE_TEST_ZIP);
    // Import the separate portable application's verified synthetic backup,
    // not a silently shared portable data directory.
    await page.goto(origin + "/settings#data");
    const panel = page.locator(".backup-import");
    await panel.getByText("导入完整手账").click();
    await panel.locator('input[type="file"]').setInputFiles({
      name: "portable-synthetic.zip",
      mimeType: "application/zip",
      buffer: imported,
    });
    await panel.getByText("备份校验通过", { exact: true }).waitFor();
    await panel.getByRole("button", { name: "恢复手账", exact: true }).click();
    const restoreDialog = panel.getByRole("dialog");
    await restoreDialog.getByLabel("当前登录密码").fill(password);
    const result = page.waitForResponse(
      (r) =>
        r.url().endsWith("/backup/import-restore") &&
        r.request().method() === "POST",
    );
    await restoreDialog
      .getByRole("button", { name: "确认恢复", exact: true })
      .click();
    assert.equal((await result).status(), 200);
    await panel.getByText("恢复成功！手账已保存。").waitFor();
    assert.equal((await req("days/2026-01-12")).events.length, 1);
    // Today's new test event uses another date so migrated data remains intact.
  }
  const settings = await req("settings");
  assert.equal(settings.local, true);
  assert.equal(settings.agentPlatform, "windows");
  assert.equal(settings.agentConnectTool, helperPath());
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto(origin + "/settings#connection");
  await page.getByRole("button", { name: "连接新助手", exact: true }).click();
  await page.getByLabel("给助手起个名字").fill(profile);
  await page
    .locator("form.pairing-guide")
    .getByRole("button", { name: "复制连接文字", exact: true })
    .click();
  const prompt = await page.evaluate(() => navigator.clipboard.readText());
  const quote = (value) => "'" + value.replaceAll("'", "''") + "'";
  assert(
    prompt.includes(
      "& " +
        quote(helperPath()) +
        " --url " +
        quote(origin) +
        " connect " +
        quote(profile),
    ),
  );
  stage("native credential and owner pairing");
  const pending = helper("connect", profile);
  assert.equal(pending.status, "pending");
  const pairing = (await req("settings")).pairings.find(
    (p) => p.name === profile,
  );
  assert.equal(pairing.id.slice(0, 8), pending.pairing_id);
  await page.goto(origin + "/settings#connection");
  await page.getByText(profile + " · " + pending.pairing_id).waitFor();
  await page.getByRole("button", { name: "允许连接", exact: true }).click();
  await page
    .getByText("已允许连接。回到助手的聊天窗口，完成连接检查。")
    .waitFor();
  const grant = helper("connect", profile);
  assert.equal(grant.status, "connected");
  assert.equal(helper("connect", profile).grant_id, grant.grant_id);
  const files = readdirSync(join(home, "agent-links"));
  assert.equal(files.length, 1);
  assert.match(
    readFileSync(join(home, "agent-links", files[0]), "utf8"),
    /^DPAPI1:[A-Za-z0-9+/=]+$/,
  );
  stage("synthetic event and media");
  const event = {
    schema_version: "1.0",
    timezone: "Asia/Shanghai",
    journal_date: day,
    kind: "water",
    received_at: day + "T00:00:00Z",
    source_system: "windows-ci",
    source_type: "test",
    external_event_id: randomUUID(),
    raw_text: "Synthetic water",
    precision: "reported",
    payload: { volume_ml: 123 },
  };
  const receipt = helperInput(
    ["api", profile, "POST", "events", event.external_event_id],
    JSON.stringify(event),
  );
  assert(receipt.event_id);
  assert.equal((await req("days/" + day)).events.length, 1);
  const png = await sharp({
    create: {
      width: 24,
      height: 24,
      channels: 3,
      background: installed ? "#a88a99" : "#99aa88",
    },
  })
    .png()
    .toBuffer();
  const meta = {
    journal_date: day,
    kind: "original_screenshot",
    sha256: createHash("sha256").update(png).digest("hex"),
    source: "test",
    filename: "测试.png",
    size: png.length,
    mime_type: "image/png",
  };
  const media = helperInput(
    ["api", profile, "POST", "media/init"],
    JSON.stringify(meta),
  );
  assert.equal(
    helperInput(["upload", profile, "image/png", media.upload_id], png).ok,
    true,
  );
  const completed = helperInput(
    ["api", profile, "POST", "media/" + media.media_id + "/complete"],
    JSON.stringify({ upload_id: media.upload_id }),
  );
  const mediaId = completed.media_id;
  helperInput(
    ["api", profile, "POST", "events/" + receipt.event_id + "/media"],
    JSON.stringify({ media_id: mediaId }),
  );
  const checkImage = async () => {
    const response = await fetch(
      origin + "/api/v1/media/" + mediaId + "/access?download",
      { headers: { Cookie: cookie } },
    );
    assert.equal(response.status, 200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);
  };
  await checkImage();
  stage("browser ZIP export");
  // Real browser export produces ZIP bytes; verify exact synthetic attachment.
  await page.goto(origin + "/settings#data");
  const backup = page.locator(".full-backup");
  await backup.getByLabel("备份密码").fill(password);
  const downloaded = page.waitForEvent("download");
  await backup.getByRole("button", { name: "下载完整手账" }).click();
  const archive = readFileSync(await (await downloaded).path());
  if (!installed && process.env.DAYFOLIO_WIN_PORTABLE_TEST_ZIP)
    writeFileSync(process.env.DAYFOLIO_WIN_PORTABLE_TEST_ZIP, archive, {
      flag: "wx",
    });
  const contents = unzipSync(new Uint8Array(archive));
  const book = JSON.parse(Buffer.from(contents["book.json"]).toString("utf8"));
  assert.equal(book.days[day].events.length, 1);
  assert.deepEqual(book.tokens, []);
  assert.deepEqual(Buffer.from(contents[mediaId]), png);
  assert(contents[mediaId + "-thumb"]?.length);
  await quit();
  assert.throws(() => helper("connect", profile));
  // Rename the complete package to emulate an upgrade to a different installation path.
  stage("normal quit and package relocation");
  if (installed) {
    stage("install higher-version signed synthetic MSIX");
    const previous = process.env.DAYFOLIO_MSIX_TEST_VERSION;
    const p = execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "$ErrorActionPreference='Stop'; Add-AppxPackage -Path $env:DAYFOLIO_MSIX_TEST_UPGRADE -ErrorAction Stop; " +
          "$p=Get-AppxPackage -Name $env:DAYFOLIO_MSIX_TEST_NAME; " +
          "if(-not $p -or $p.PackageFamilyName -ne $env:DAYFOLIO_MSIX_TEST_FAMILY -or [version]$p.Version -le [version]$env:DAYFOLIO_MSIX_TEST_VERSION){throw 'Package upgrade failed'};" +
          "@{Version=$p.Version.ToString();InstallLocation=$p.InstallLocation}|ConvertTo-Json -Compress",
      ],
      { encoding: "utf8", timeout: 180000, windowsHide: true },
    );
    const upgraded = JSON.parse(p);
    assert.notEqual(upgraded.Version, previous);
    assert.notEqual(upgraded.InstallLocation, root);
    root = upgraded.InstallLocation;
  } else {
    const updated = join(dirname(root), "Dayfolio 更新");
    await relocate(root, updated);
    root = updated;
  }
  const second = await launch();
  assert.equal(
    origin,
    originalOrigin,
    "Saved port supports existing local authorization",
  );
  assert.notEqual(second.Pid, first.Pid);
  await req("login", { password });
  assert.equal((await req("days/" + day)).events.length, 1);
  assert.equal(helper("connect", profile).grant_id, grant.grant_id);
  if (installed) assert.equal((await req("days/2026-01-12")).events.length, 1);
  await checkImage();
  stage("owner-approved ZIP replacement and revoked grant");
  // Actual signed-in browser restore with explicit replacement and password.
  await page.context().addCookies([
    {
      name: cookie.split("=")[0],
      value: cookie.slice(cookie.indexOf("=") + 1),
      url: origin,
    },
  ]);
  await page.goto(origin + "/settings#data");
  const panel = page.locator(".backup-import");
  await panel.getByText("导入完整手账").click();
  await panel.locator('input[type="file"]').setInputFiles({
    name: "synthetic.zip",
    mimeType: "application/zip",
    buffer: archive,
  });
  await panel.getByText("备份校验通过", { exact: true }).waitFor();
  await panel
    .getByRole("button", { name: "替换当前手账", exact: true })
    .click();
  const dialog = panel.getByRole("dialog");
  await dialog.getByLabel("当前登录密码").fill(password);
  const restored = page.waitForResponse(
    (r) =>
      r.url().endsWith("/backup/import-restore") &&
      r.request().method() === "POST",
  );
  await dialog.getByRole("button", { name: "确认替换", exact: true }).click();
  assert.equal((await restored).status(), 200);
  assert.equal((await req("days/" + day)).events.length, 1);
  await checkImage();
  assert.throws(() => helper("connect", profile));
  await quit();
  stage("forced launcher termination and durable recovery");
  // Reopen after a forced launcher termination: Job closes, no service survives.
  const crash = await launch();
  const crashedLauncherPid = child.pid;
  if (installed) {
    const executable = execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "(Get-Process -Id " + crashedLauncherPid + ").Path",
      ],
      { encoding: "utf8", windowsHide: true },
    ).trim();
    assert.equal(
      executable.toLowerCase(),
      join(root, "Dayfolio.exe").toLowerCase(),
    );
  }
  child.kill();
  await waitForPidExit(crashedLauncherPid);
  await waitForPidExit(crash.Pid);
  for (let i = 0; i < 40; i++) {
    if (
      !(await fetch(origin + "/api/v1/health", {
        signal: AbortSignal.timeout(500),
      })
        .then((r) => r.ok)
        .catch(() => false))
    )
      break;
    await wait(250);
  }
  assert(
    !(await fetch(origin + "/api/v1/health", {
      signal: AbortSignal.timeout(500),
    })
      .then((r) => r.ok)
      .catch(() => false)),
  );
  child = undefined;
  await launch();
  await req("login", { password });
  assert.equal((await req("days/" + day)).events.length, 1);
  await quit();
  stage("verify immutable original package");
  // CI uploads the untouched original candidate, not the exercised copy or data.
  await browser.close();
  browser = undefined;
  assert.deepEqual(
    packageFingerprint(artifact),
    candidateFingerprint,
    "Release candidate changed during smoke",
  );
  console.log("Untouched CI package fingerprint:", candidateFingerprint);
  console.log(
    "PASS: native Windows launch, private loopback, browser first setup, DPAPI credential, pairing, backup/restore, relocation/reopen, quit and crash survival",
  );
} finally {
  if (browser) await browser.close();
  if (child) {
    try {
      await quit();
    } catch {
      child?.kill();
    }
  }
  if (launched && !installed && existsSync(home))
    rmSync(home, { recursive: true, force: true });
}
