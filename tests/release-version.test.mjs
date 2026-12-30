import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  parseVersion,
  nextVersion,
  validateManifest,
  renderPlist,
  readRemoteState,
  planRelease,
  prepareRelease,
} from "../scripts/release-version.mjs";
const head = "a".repeat(40),
  tagsha = "b".repeat(40);
const template = await fs.readFile(
  new URL("../desktop/macos/Info.plist", import.meta.url),
  "utf8",
);
async function fixture(t) {
  const cwd = await fs.mkdtemp(join(tmpdir(), "df-release-plan-"));
  t.after(() => fs.rm(cwd, { recursive: true, force: true }));
  await fs.mkdir(join(cwd, "desktop/macos"), { recursive: true });
  const pkg = {
    name: "dayfolio",
    version: "1.0.0",
    dayfolioBuild: 2,
    private: true,
  };
  const lock = {
    name: "dayfolio",
    version: "1.0.0",
    lockfileVersion: 3,
    packages: {
      "": { name: "dayfolio", version: "1.0.0" },
      "node_modules/fixture": { version: "7.0.0" },
    },
  };
  const files = {
    "package.json": JSON.stringify(pkg, null, 2) + "\n",
    "package-lock.json": JSON.stringify(lock, null, 2) + "\n",
    "desktop/macos/Info.plist": template,
  };
  for (const [p, data] of Object.entries(files))
    await fs.writeFile(join(cwd, p), data);
  return { cwd, files, pkg, lock };
}
function remote({
  tags = ["v1.0.0"],
  releases = ["v1.0.0"],
  localTags = [],
  dirty = "",
  localHead = head,
  missingMain = false,
  remoteURL = "https://github.com/example/dayfolio.git",
  failRelease = false,
} = {}) {
  const calls = [];
  const command = async (_cwd, bin, args) => {
    calls.push([bin, ...args]);
    if (bin === "git" && args[0] === "remote") return remoteURL;
    if (bin === "git" && args[0] === "ls-remote")
      return [
        ...(missingMain ? [] : [head + "\trefs/heads/main"]),
        ...tags.map((t) => tagsha + "\trefs/tags/" + t),
      ].join("\n");
    if (bin === "git" && args[0] === "for-each-ref")
      return localTags.join("\n");
    if (bin === "gh" && args[0] === "api") {
      if (failRelease) throw Error("offline");
      return releases.join("\n");
    }
    if (bin === "git" && args[0] === "status") return dirty;
    if (bin === "git" && args[0] === "rev-parse") return localHead;
    throw Error("Unexpected command");
  };
  return { command, calls };
}
test("strict semver and patch/minor/major plans consider all reserved stable versions", () => {
  for (const invalid of [
    "v1.0.0",
    "1.0",
    "1.2.3-beta",
    "01.2.3",
    "1.2.3+build",
    "-1.2.3",
    "1.2.3 ",
    "9007199254740992.0.0",
  ])
    assert.throws(() => parseVersion(invalid));
  assert.deepEqual(parseVersion("1.0.0"), [1, 0, 0]);
  const tags = [
    "v1.0.0",
    "v1.0.0",
    "v0.9.9",
    "v2.0.0-beta.1",
    "notes",
    "0.7.5",
  ];
  assert.equal(nextVersion("1.0.0", tags).version, "1.0.1");
  assert.equal(nextVersion("1.0.0", tags, "minor").version, "1.1.0");
  assert.equal(nextVersion("1.0.0", tags, "major").version, "2.0.0");
  assert.equal(nextVersion("1.0.0", ["v1.10.0", "v1.9.99"]).version, "1.10.1");
  assert.equal(nextVersion("1.4.0", ["v1.0.0"]).version, "1.4.1");
  assert.throws(() => nextVersion("1.0.0", tags, "unknown"));
});
test("plans use stable release tags even when their release has a historical prerelease flag; no writes", async (t) => {
  const { cwd, files } = await fixture(t);
  // Reserved stable release tag is included even if absent from Git refs (draft).
  const { command, calls } = remote({ tags: [], releases: ["v1.0.0"] });
  const plan = await planRelease(cwd, "patch", command);
  assert.equal(plan.version, "1.0.1");
  assert.equal(plan.build, 3);
  assert.equal(plan.tag, "v1.0.1");
  assert.equal(plan.asset, "Dayfolio-1.0.1-macos-arm64-notarized.zip");
  assert.equal(plan.source, head);
  assert.ok(
    calls.some(
      (c) =>
        c[0] === "gh" &&
        c.includes("repos/example/dayfolio/releases?per_page=100"),
    ),
  );
  assert.ok(
    calls.every((c) =>
      ["remote", "ls-remote", "for-each-ref", "api"].includes(c[1]),
    ),
  );
  for (const [p, data] of Object.entries(files))
    assert.equal(await fs.readFile(join(cwd, p), "utf8"), data);
  const refs = await readRemoteState(
    cwd,
    remote({ tags: ["v1.1.0"], releases: ["v1.1.2"], localTags: ["v1.1.3"] })
      .command,
  );
  assert.equal(nextVersion("1.0.0", refs.tags).version, "1.1.4");
  await assert.rejects(
    planRelease(cwd, "patch", remote({ failRelease: true }).command),
    /offline/,
  );
  await assert.rejects(
    planRelease(
      cwd,
      "patch",
      remote({ remoteURL: "https://secret@github.com/example/dayfolio.git" })
        .command,
    ),
    /without embedded credentials/,
  );
});
test("only explicit matching prepare on clean exact main updates versions, no tag/release commands", async (t) => {
  const { cwd, files } = await fixture(t);
  for (const [options, expected, match] of [
    [{ dirty: " M package.json" }, "1.0.1", /clean checkout/],
    [{ localHead: "c".repeat(40) }, "1.0.1", /exact current remote main/],
    [{ tags: ["v1.0.0", "v1.0.1"] }, "1.0.1", /no longer matches/],
    [{ tags: ["v1.0.0", "v1.0.1"] }, "1.0.2", /Manifest and latest/],
    [{ localTags: ["v1.0.1"] }, "1.0.2", /Manifest and latest/],
    [{}, "1.0.0", /no longer matches/],
    [{ missingMain: true }, "1.0.1", /Remote main/],
  ]) {
    await assert.rejects(
      prepareRelease(cwd, "patch", expected, remote(options).command),
      match,
    );
    for (const [p, data] of Object.entries(files))
      assert.equal(await fs.readFile(join(cwd, p), "utf8"), data);
  }
  const { command, calls } = remote();
  const result = await prepareRelease(cwd, "patch", "1.0.1", command);
  assert.equal(result.prepared, true);
  const pkg = JSON.parse(await fs.readFile(join(cwd, "package.json"), "utf8"));
  const lock = JSON.parse(
    await fs.readFile(join(cwd, "package-lock.json"), "utf8"),
  );
  assert.deepEqual(validateManifest(pkg, lock), { version: "1.0.1", build: 3 });
  assert.equal(lock.packages["node_modules/fixture"].version, "7.0.0");
  assert.equal(
    await fs.readFile(join(cwd, "desktop/macos/Info.plist"), "utf8"),
    template,
  );
  const plist = renderPlist(template, validateManifest(pkg, lock));
  assert.match(
    plist,
    /<key>CFBundleShortVersionString<\/key><string>1\.0\.1<\/string>/,
  );
  assert.match(plist, /<key>CFBundleVersion<\/key><string>3<\/string>/);
  assert.ok(
    calls.every((c) =>
      [
        "remote",
        "ls-remote",
        "for-each-ref",
        "api",
        "status",
        "rev-parse",
      ].includes(c[1]),
    ),
  );
  assert.deepEqual((await fs.readdir(cwd)).sort(), [
    "desktop",
    "package-lock.json",
    "package.json",
  ]);
  await assert.rejects(
    prepareRelease(cwd, "patch", "1.0.2", command),
    /Manifest and latest/,
  );
  assert.throws(
    () => validateManifest({ ...pkg, version: "1.0.2" }, lock),
    /disagree/,
  );
  assert.throws(
    () =>
      renderPlist(template.replace("__DAYFOLIO_BUILD__", "2"), {
        version: "1.0.1",
        build: 3,
      }),
    /template/,
  );
  assert.throws(
    () => renderPlist(template, { version: "1.0.1", build: 10000 }),
    /exhausted/,
  );
});
test("current code manifest, lockfile and generated plist agree; CI never publishes", async () => {
  const manifest = JSON.parse(
    await fs.readFile(new URL("../package.json", import.meta.url), "utf8"),
  );
  const lock = JSON.parse(
    await fs.readFile(new URL("../package-lock.json", import.meta.url), "utf8"),
  );
  const metadata = validateManifest(manifest, lock);
  const plist = renderPlist(template, metadata);
  assert.ok(
    plist.includes(
      "<key>CFBundleShortVersionString</key><string>" +
        metadata.version +
        "</string>",
    ),
  );
  assert.ok(
    plist.includes(
      "<key>CFBundleVersion</key><string>" + metadata.build + "</string>",
    ),
  );
  const agent = await fs.readFile(
    new URL("../scripts/agent.mjs", import.meta.url),
    "utf8",
  );
  assert.match(agent, /readFile\(new URL\("\.\.\/package\.json"/);
  assert.match(agent, /\{ name: "dayfolio", version \}/);
  const workflow = await fs.readFile(
    new URL("../.github/workflows/macos-desktop-poc.yml", import.meta.url),
    "utf8",
  );
  assert.ok(workflow.includes("CI-ONLY"));
  assert.doesNotMatch(
    workflow,
    /contents:\s*write|gh release|--prerelease|release-1-0-0/,
  );
});

test("actual MCP initialize reports the manifest version", async () => {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport } =
    await import("@modelcontextprotocol/sdk/client/stdio.js");
  const { version } = JSON.parse(
    await fs.readFile(new URL("../package.json", import.meta.url), "utf8"),
  );
  const client = new Client({ name: "synthetic-version-probe", version: "1" });
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ["scripts/agent.mjs"],
        env: {
          // Valid configured loopback origin; this version probe never sends a request.
          DAYFOLIO_URL: "http://127.0.0.1:49151",
          DAYFOLIO_TOKEN: "synthetic-no-network-token",
        },
      }),
    );
    assert.deepEqual(client.getServerVersion(), { name: "dayfolio", version });
  } finally {
    await client.close();
  }
});
