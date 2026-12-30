// Verify the packaged Windows manifest/lock with the bundled Node runtime.
// The cross-platform version planner's CLI also checks the Mac plist template;
// a Windows portable package deliberately does not contain Mac files.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
const [app, version, build] = process.argv.slice(2);
assert(app && version && build, "Expected package directory, version and build");
const root = resolve(app);
const { validateManifest } = await import(
  pathToFileURL(join(root, "scripts/release-version.mjs")).href
);
const packageMetadata = JSON.parse(
  await readFile(join(root, "package.json"), "utf8"),
);
const lock = JSON.parse(await readFile(join(root, "package-lock.json"), "utf8"));
const actual = validateManifest(packageMetadata, lock);
assert.deepEqual(actual, { version, build: Number(build) });
console.log(JSON.stringify(actual));
