// Maintainer-only release preparation. This command never tags, pushes, signs,
// uploads, publishes, or changes a published version. Plan performs reads only.
import { readFile, writeFile, rename, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const exec = promisify(execFile);
const repositoryRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const modes = ["patch", "minor", "major"];
export function parseVersion(value) {
  if (typeof value !== "string" || !stable.test(value))
    throw Error("Expected a strict stable MAJOR.MINOR.PATCH version.");
  const parts = value.split(".").map(Number);
  if (!parts.every(Number.isSafeInteger))
    throw Error("Version number exceeds safe integer range.");
  return parts;
}
function compare(a, b) {
  const x = parseVersion(a),
    y = parseVersion(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1;
  return 0;
}
function usedVersions(tags) {
  const versions = [];
  for (const tag of tags) {
    const value = tag.startsWith("v") ? tag.slice(1) : tag;
    if (stable.test(value)) {
      parseVersion(value);
      versions.push(value);
    }
  }
  return [...new Set(versions)].sort(compare);
}
export function nextVersion(manifest, tags, mode = "patch") {
  parseVersion(manifest);
  if (!modes.includes(mode)) throw Error("Choose patch, minor or major.");
  const used = usedVersions(tags);
  const latest = used.at(-1) ?? null;
  const base = latest && compare(latest, manifest) > 0 ? latest : manifest;
  const numbers = parseVersion(base);
  const index = { major: 0, minor: 1, patch: 2 }[mode];
  numbers[index]++;
  for (let i = index + 1; i < 3; i++) numbers[i] = 0;
  const version = numbers.join(".");
  parseVersion(version);
  if (used.includes(version)) throw Error("Version already used.");
  return {
    base,
    latest,
    version,
    tag: "v" + version,
    asset: "Dayfolio-" + version + "-macos-arm64-notarized.zip",
    used,
  };
}
function checkBuild(build) {
  if (!Number.isSafeInteger(build) || build < 1 || build > 9999)
    throw Error("Invalid or exhausted macOS build number.");
  return build;
}
export function validateManifest(manifest, lock) {
  parseVersion(manifest.version);
  checkBuild(manifest.dayfolioBuild);
  if (
    manifest.name !== "dayfolio" ||
    lock.name !== manifest.name ||
    lock.version !== manifest.version ||
    lock.packages?.[""]?.name !== manifest.name ||
    lock.packages?.[""]?.version !== manifest.version
  )
    throw Error("Package and lockfile versions disagree.");
  return { version: manifest.version, build: manifest.dayfolioBuild };
}
export function renderPlist(template, metadata) {
  parseVersion(metadata.version);
  checkBuild(metadata.build);
  const match = (s) => template.split(s).length === 2;
  if (
    !match("__DAYFOLIO_VERSION__") ||
    !match("__DAYFOLIO_BUILD__") ||
    !template.includes(
      "<key>CFBundleShortVersionString</key><string>__DAYFOLIO_VERSION__</string>",
    ) ||
    !template.includes(
      "<key>CFBundleVersion</key><string>__DAYFOLIO_BUILD__</string>",
    )
  )
    throw Error("Invalid macOS version template.");
  return template
    .replace("__DAYFOLIO_VERSION__", metadata.version)
    .replace("__DAYFOLIO_BUILD__", String(metadata.build));
}
async function run(cwd, bin, args) {
  // Suppress optional Git index-refresh writes. No shell interpolation, no
  // credentials or raw remote error output passed to the console.
  try {
    const { stdout } = await exec(bin, args, {
      cwd,
      env: {
        ...process.env,
        GIT_OPTIONAL_LOCKS: "0",
        GIT_TERMINAL_PROMPT: "0",
        GH_PROMPT_DISABLED: "1",
      },
      timeout: 30000,
      maxBuffer: 8 * 1024 * 1024,
    });
    return stdout.trim();
  } catch {
    throw Error(
      "Release metadata read failed (" +
        bin +
        "). Ensure the repository and read-only GitHub CLI access are available.",
    );
  }
}
function githubRepository(remote) {
  const match =
    /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.-]+?)(?:\.git)?$/.exec(
      remote,
    );
  if (!match || [".", ".."].includes(match[1]?.split("/")[1]))
    throw Error(
      "Configure origin to a GitHub repository without embedded credentials.",
    );
  return match[1];
}
export async function readRemoteState(cwd, command = run) {
  const repo = githubRepository(
    await command(cwd, "git", ["remote", "get-url", "origin"]),
  );
  const remote = await command(cwd, "git", [
    "ls-remote",
    "--refs",
    "origin",
    "refs/heads/main",
    "refs/tags/*",
  ]);
  const refs = remote
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split(/\s+/));
  if (
    refs.some(
      ([sha, ref]) =>
        !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha) ||
        !(ref === "refs/heads/main" || ref?.startsWith("refs/tags/")),
    )
  )
    throw Error("Unexpected remote reference response.");
  const main = refs.find(([, ref]) => ref === "refs/heads/main")?.[0];
  if (!main) throw Error("Remote main is unavailable.");
  // Include drafts/prereleases returned by GitHub: a strict stable tag is
  // reserved even if its release is marked prerelease (e.g. historical v1.0.0).
  const releases = await command(cwd, "gh", [
    "api",
    "--paginate",
    "--jq",
    ".[].tag_name",
    "repos/" + repo + "/releases?per_page=100",
  ]);
  const local = await command(cwd, "git", [
    "for-each-ref",
    "--format=%(refname:strip=2)",
    "refs/tags",
  ]);
  const tags = [
    ...refs
      .filter(([, ref]) => ref.startsWith("refs/tags/"))
      .map(([, ref]) => ref.slice(10)),
    ...releases.split("\n"),
    ...local.split("\n"),
  ].filter(Boolean);
  return { main, tags };
}
async function readProject(cwd) {
  const paths = [
    "package.json",
    "package-lock.json",
    "desktop/macos/Info.plist",
  ];
  const [pkg, lock, plist] = await Promise.all(
    paths.map((p) => readFile(resolve(cwd, p), "utf8")),
  );
  const manifest = JSON.parse(pkg),
    lockfile = JSON.parse(lock);
  const metadata = validateManifest(manifest, lockfile);
  renderPlist(plist, metadata);
  return { manifest, lockfile, metadata, plist, pkg, lock };
}
export async function planRelease(cwd, mode = "patch", command = run) {
  const { metadata } = await readProject(cwd);
  const state = await readRemoteState(cwd, command);
  const plan = nextVersion(metadata.version, state.tags, mode);
  return {
    ...plan,
    manifest: metadata.version,
    build: checkBuild(metadata.build + 1),
    source: state.main,
    mode,
  };
}
export async function prepareRelease(cwd, mode, expected, command = run) {
  parseVersion(expected);
  const status = () =>
    command(cwd, "git", ["status", "--porcelain=v1", "--untracked-files=all"]);
  if (await status())
    throw Error("Release preparation requires a clean checkout.");
  const original = await readProject(cwd);
  const plan = await planRelease(cwd, mode, command);
  if (plan.version !== expected)
    throw Error("Expected version no longer matches the release plan.");
  if (plan.latest !== null && plan.latest !== original.metadata.version)
    throw Error(
      "Manifest and latest reserved version differ; review the previous release or update the source before preparing another.",
    );
  if ((await command(cwd, "git", ["rev-parse", "HEAD"])) !== plan.source)
    throw Error(
      "Prepare from the exact current remote main commit, on a dedicated release-prep branch.",
    );
  if (await status()) throw Error("Checkout changed during release planning.");
  const manifest = {
    ...original.manifest,
    version: plan.version,
    dayfolioBuild: plan.build,
  };
  const lockfile = {
    ...original.lockfile,
    version: plan.version,
    packages: {
      ...original.lockfile.packages,
      "": { ...original.lockfile.packages[""], version: plan.version },
    },
  };
  validateManifest(manifest, lockfile);
  renderPlist(original.plist, { version: plan.version, build: plan.build });
  // Only these two tracked metadata files are changed. An interrupted
  // preparation leaves an uncommitted diff; check rejects partial metadata.
  const pair = [
    ["package.json", manifest, original.pkg],
    ["package-lock.json", lockfile, original.lock],
  ];
  const staged = [],
    done = [];
  try {
    for (const [name, value, prior] of pair) {
      const target = resolve(cwd, name),
        temp = target + "." + randomUUID() + ".release-tmp";
      await writeFile(temp, JSON.stringify(value, null, 2) + "\n", {
        flag: "wx",
      });
      staged.push({ target, temp, prior });
    }
    for (const entry of staged) {
      await rename(entry.temp, entry.target);
      done.push(entry);
    }
  } catch (err) {
    for (const entry of done) await writeFile(entry.target, entry.prior);
    throw err;
  } finally {
    for (const entry of staged) await rm(entry.temp, { force: true });
  }
  return { ...plan, prepared: true };
}
async function main(args, cwd = repositoryRoot) {
  const [command, ...rest] = args;
  if (command === "check" && rest.length === 0) {
    const { metadata } = await readProject(cwd);
    console.log(JSON.stringify(metadata));
    return;
  }
  if (command === "render-plist" && rest.length === 1) {
    const { metadata, plist } = await readProject(cwd);
    await writeFile(resolve(rest[0]), renderPlist(plist, metadata), {
      flag: "wx",
    });
    return;
  }
  if (command === "plan" && rest.length <= 1) {
    console.log(
      JSON.stringify(await planRelease(cwd, rest[0] ?? "patch"), null, 2),
    );
    return;
  }
  if (command === "prepare") {
    const mode = modes.includes(rest[0]) ? rest.shift() : "patch";
    if (rest.length === 2 && rest[0] === "--version") {
      console.log(
        JSON.stringify(await prepareRelease(cwd, mode, rest[1]), null, 2),
      );
      return;
    }
  }
  throw Error(
    "Use plan [patch|minor|major], prepare [patch|minor|major] --version X.Y.Z, check, or render-plist PATH.",
  );
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  main(process.argv.slice(2)).catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
