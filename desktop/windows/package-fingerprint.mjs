import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

// Byte fingerprint of the complete portable package, not just the executables.
// Do not traverse links/junctions or accept a package that references outside files.
export function packageFingerprint(root) {
  const hash = createHash("sha256");
  let files = 0;
  function walk(directory, prefix = "") {
    for (const name of readdirSync(directory).sort()) {
      const path = join(directory, name),
        relative = prefix + name,
        stat = lstatSync(path);
      if (stat.isDirectory() && !stat.isSymbolicLink()) {
        hash.update(JSON.stringify(["directory", relative]));
        walk(path, relative + "/");
      } else if (stat.isFile() && !stat.isSymbolicLink()) {
        const bytes = readFileSync(path);
        assertSize(bytes.length, stat.size);
        hash.update(
          JSON.stringify([
            "file",
            relative,
            stat.size,
            createHash("sha256").update(bytes).digest("hex"),
          ]),
        );
        files++;
      } else throw Error("Unsupported link or special file in portable package");
    }
  }
  walk(root);
  if (!files) throw Error("Empty portable package");
  return { files, sha256: hash.digest("hex") };
}
function assertSize(actual, expected) {
  if (actual !== expected) throw Error("Portable package changed during hashing");
}
