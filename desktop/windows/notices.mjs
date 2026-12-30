// Inventory the actual installed dependency tree without contacting the network.
// Package directories (including their original licenses/notices) are copied intact.
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve, join, relative, isAbsolute, sep } from "node:path";
const [appPath, outputPath] = process.argv.slice(2);
if (!appPath || !outputPath)
  throw Error("Expected packaged app and notice directory");
const app = resolve(appPath);
const notices = resolve(outputPath);
const lock = JSON.parse(readFileSync(join(app, "package-lock.json"), "utf8"));
const inventory = [];
for (const [name, locked] of Object.entries(lock.packages ?? {})) {
  if (!name.startsWith("node_modules/")) continue;
  const path = resolve(app, name);
  const inside = relative(app, path);
  if (
    !inside ||
    inside === ".." ||
    inside.startsWith(".." + sep) ||
    isAbsolute(inside)
  )
    throw Error("Invalid dependency inventory path");
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(join(path, "package.json"), "utf8"));
  } catch (e) {
    // Lockfile includes optional packages for platforms which are not installed.
    if (e.code === "ENOENT") continue;
    throw e;
  }
  const files = readdirSync(path, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() &&
        /^(licen[cs]e|copying|notice|third[-_ ]?party[-_ ]?notices?)([._-].*)?$/i.test(
          entry.name,
        ),
    )
    .map((entry) => name + "/" + entry.name);
  const declared =
    manifest.license ?? manifest.licenses ?? locked.license ?? null;
  inventory.push({
    path: name,
    name: manifest.name ?? null,
    version: manifest.version ?? null,
    license: declared,
    noticeFiles: files,
  });
}
if (!inventory.length) throw Error("No packaged dependency inventory");
mkdirSync(notices, { recursive: true });
writeFileSync(
  join(notices, "npm-dependencies.json"),
  JSON.stringify(inventory, null, 2) + "\n",
);
writeFileSync(
  join(notices, "README.txt"),
  [
    "Dayfolio Windows portable development package - third-party notices",
    "Node LICENSE and .NET runtime package license/notice files are copied from the exact build runtimes.",
    "npm-dependencies.json inventories installed packages and points to their original license/notice files in app/node_modules.",
    "An absent license field or noticeFiles entry is not a license clearance. Review all included third-party terms before distributing.",
    "Dayfolio itself has no declared reuse license in this repository; see its README.",
  ].join("\n") + "\n",
);
console.log(
  "Packaged npm inventory: " + inventory.length + " installed packages",
);
