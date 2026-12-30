import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import sharp from "sharp";

test("the Mac status-bar icon is a deterministic transparent full-color Dayfolio cat", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "df-menu-icon-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const before = await readFile("public/dayfolio.png");
  const a = join(dir, "cat.png"),
    b = join(dir, "cat-again.png");
  for (const output of [a, b])
    execFileSync(process.execPath, ["desktop/macos/menu-icon.mjs", output]);
  assert.deepEqual(await readFile(a), await readFile(b));
  assert.deepEqual(await readFile("public/dayfolio.png"), before);
  const { data, info } = await sharp(a)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height, info.channels], [36, 36, 4]);
  let orange = 0,
    white = 0,
    outline = 0,
    pixels = 0;
  for (let y = 0; y < 36; y++) {
    for (let x = 0; x < 36; x++) {
      const p = (y * 36 + x) * 4;
      const [r, g, b, a] = data.subarray(p, p + 4);
      if (x < 2 || x > 33 || y < 2 || y > 33) assert.equal(a, 0);
      if (a > 200) {
        pixels++;
        if (r > 205 && g > 90 && g < 210 && b < 125) orange++;
        if (r > 220 && g > 220 && b > 220) white++;
        if (r < 120 && g < 100 && b < 95) outline++;
      }
    }
  }
  assert(
    pixels > 375 && pixels < 1024,
    "readable size, with generous transparent padding",
  );
  assert(
    orange > 25 && white > 180 && outline > 20,
    "color and outline are not flattened into a mask",
  );
});
