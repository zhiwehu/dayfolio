// Derive a compact full-color 2x menu-bar icon from the actual Dayfolio brand
// artwork (no new mascot or template silhouette). Keep transparent optical space.
import sharp from "sharp";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(
  new URL("../../public/dayfolio.png", import.meta.url),
);
const output = process.argv[2];
if (!output) throw Error("Expected destination PNG for the menu-bar icon.");
const { data, info } = await sharp(source)
  .ensureAlpha()
  .raw()
  .toBuffer({ resolveWithObject: true });
let left = info.width,
  right = -1,
  top = info.height,
  bottom = -1;
for (let y = 0; y < info.height; y++) {
  for (let x = 0; x < info.width; x++) {
    if (data[(y * info.width + x) * info.channels + 3] > 8) {
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
}
if (right < left || bottom < top) throw Error("Brand artwork is empty.");
left = Math.max(0, left - 1);
right = Math.min(info.width - 1, right + 1);
top = Math.max(0, top - 1);
bottom = Math.min(info.height - 1, bottom + 1);
const transparent = { r: 0, g: 0, b: 0, alpha: 0 };
await sharp(source)
  .extract({ left, top, width: right - left + 1, height: bottom - top + 1 })
  .resize(32, 32, { fit: "contain", background: transparent })
  .extend({ top: 2, bottom: 2, left: 2, right: 2, background: transparent })
  .png()
  .toFile(output);
