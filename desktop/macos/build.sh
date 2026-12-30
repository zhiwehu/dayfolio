#!/bin/bash
# Developer-only build; yields a self-contained ad-hoc-signed prototype app.
# Do not distribute as a normal macOS download before Developer ID/notarization.
set -euo pipefail
[[ "$(uname -s)" == Darwin && "$(uname -m)" == arm64 ]] || { echo "Use an Apple Silicon Mac build machine."; exit 1; }
repo="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$repo"
[[ "$(node -p process.arch)" == arm64 ]] || { echo "Use ARM64 Node."; exit 1; }
out="${1:-$repo/dist/macos}"
mkdir -p "$out"
out="$(cd "$out" && pwd)"
app="$out/Dayfolio.app"
[[ ! -e "$app" ]] || { echo "Choose an empty output directory."; exit 1; }

node scripts/release-version.mjs check
npm ci --no-audit --no-fund
NEXT_TELEMETRY_DISABLED=1 npm run build

mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources/bin" "$app/Contents/Resources/app"
resources="$app/Contents/Resources"
node desktop/macos/menu-icon.mjs "$resources/DayfolioMenuCat.png"
node scripts/release-version.mjs render-plist "$app/Contents/Info.plist"
plutil -lint "$app/Contents/Info.plist"
swiftc -swift-version 5 -parse-as-library -O -target arm64-apple-macos13.0 -framework AppKit desktop/macos/DayfolioLauncher.swift -o "$app/Contents/MacOS/Dayfolio"
cp "$(command -v node)" "$resources/bin/node"
cp desktop/macos/dayfolio-connect "$resources/bin/dayfolio-connect"
chmod 755 "$resources/bin/node" "$resources/bin/dayfolio-connect"
# Strict allowlist; not the repo itself, not its environment, and no actual data.
for name in package.json package-lock.json next.config.mjs tsconfig.json public scripts docs skills node_modules; do
  ditto "$repo/$name" "$resources/app/$name"
done
mkdir -p "$resources/app/.next"
rsync -a --exclude cache --exclude diagnostics --exclude types "$repo/.next/" "$resources/app/.next/"
# 512 & retina icon variants, using the project's existing cat artwork.
iconset="$(mktemp -d)/Dayfolio.iconset"
mkdir -p "$iconset"
for n in 16 32 128 256 512; do
  sips -z "$n" "$n" "$repo/public/dayfolio.png" --out "$iconset/icon_${n}x${n}.png" >/dev/null
  m=$((n*2))
  sips -z "$m" "$m" "$repo/public/dayfolio.png" --out "$iconset/icon_${n}x${n}@2x.png" >/dev/null
done
iconutil -c icns "$iconset" -o "$resources/Dayfolio.icns"
# Developer test artifact only; unsigned/notarized delivery is not supported.
codesign --force --deep --sign - "$app"
codesign --verify --deep --strict "$app"
echo "Built prototype: $app"
