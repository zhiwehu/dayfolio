param([Parameter(Mandatory=$true)][string]$Output)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
if (-not $IsWindows -or (node -p 'process.arch') -ne 'x64') { throw 'Build on Windows x64.' }
if ((node -v) -ne 'v22.22.3') { throw 'Use the pinned Windows x64 Node 22.22.3 runtime.' }
$repo = (Resolve-Path "$PSScriptRoot/../..").Path
# SDK selection follows the working directory, not the .csproj path. On hosted
# runners several SDK majors coexist, so resolve the Windows-only global.json.
$expectedSdk = (Get-Content "$PSScriptRoot/global.json" -Raw | ConvertFrom-Json).sdk.version
Push-Location $PSScriptRoot
try {
  $selectedSdk = (dotnet --version | Select-Object -Last 1).Trim()
  Write-Host "Selected .NET SDK: $selectedSdk (expected $expectedSdk)"
  if ($selectedSdk -ne $expectedSdk) { throw 'Use the exact pinned Windows .NET SDK.' }
} finally { Pop-Location }
Set-Location $repo
if (Test-Path $Output) { throw 'Choose a new output directory.' }
$meta = node scripts/release-version.mjs check | ConvertFrom-Json
$version = $meta.version
$buildVersion = "$version.$($meta.build)"
npm ci --no-audit --no-fund
$env:NEXT_TELEMETRY_DISABLED='1'
npm run build
# Use existing artwork, not external assets. Windows supports PNG data in an ICO entry.
node --input-type=module -e 'import sharp from "sharp"; import {writeFileSync} from "node:fs"; const png=await sharp("public/dayfolio.png").resize(256,256).png().toBuffer();const h=Buffer.alloc(22);h.writeUInt16LE(1,2);h.writeUInt16LE(1,4);h.writeUInt16LE(1,10);h.writeUInt16LE(32,12);h.writeUInt32LE(png.length,14);h.writeUInt32LE(22,18);writeFileSync("desktop/windows/Dayfolio.ico",Buffer.concat([h,png]));'
New-Item -ItemType Directory -Path $Output | Out-Null
$target=(Resolve-Path $Output).Path
# Self-contained WinForms and console helper; no machine .NET installation.
Push-Location $PSScriptRoot
try {
  dotnet publish Launcher/Dayfolio.csproj -c Release -r win-x64 --self-contained true -o $target "-p:Version=$version" "-p:FileVersion=$buildVersion"
  dotnet publish Connector/DayfolioConnect.csproj -c Release -r win-x64 --self-contained true -o "$target/connect" "-p:Version=$version" "-p:FileVersion=$buildVersion"
} finally { Pop-Location }
New-Item -ItemType Directory -Path "$target/runtime","$target/app","$target/app/.next" | Out-Null
Copy-Item (node -p 'process.execPath') "$target/runtime/node.exe"
function Copy-Tree([string]$Source,[string]$Destination,[string[]]$Exclude=@()) {
  # robocopy nonfatal exit codes 0–7. Use explicit source allowlist and no junctions.
  $old=$PSNativeCommandUseErrorActionPreference
  $PSNativeCommandUseErrorActionPreference=$false
  try {
    & robocopy $Source $Destination /E /XJ /R:1 /W:1 /NFL /NDL /NJH /NJS /NC /NS @Exclude | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "Package file copy failed." }
  } finally { $PSNativeCommandUseErrorActionPreference=$old }
}
foreach($name in @('package.json','package-lock.json','next.config.mjs','tsconfig.json')) {
  Copy-Item "$repo/$name" "$target/app/$name"
}
foreach($name in @('public','scripts','docs','skills','node_modules')) {
  Copy-Tree "$repo/$name" "$target/app/$name"
}
Copy-Tree "$repo/.next" "$target/app/.next" @('/XD','cache','diagnostics','types')

# Preserve publisher-provided terms from the actual bundled runtimes and all
# installed npm package directories. Fail rather than silently omit core notices.
$notices = Join-Path $target 'Notices'
$nodeNotices = Join-Path $notices 'Node'
New-Item -ItemType Directory -Path $nodeNotices | Out-Null
$nodeDir = Split-Path (node -p 'process.execPath')
$nodeTerms = Get-ChildItem -LiteralPath $nodeDir -File | Where-Object Name -Match '^(LICENSE|LICENCE|COPYING|NOTICE|THIRD[-_ ]?PARTY[-_ ]?NOTICES?)([._-].*)?$'
if (-not ($nodeTerms | Where-Object Name -Match '^LICEN[CS]E')) { throw 'Bundled Node distribution lacks its license.' }
$nodeTerms | Copy-Item -Destination $nodeNotices
$packageFolders = @(
  ((Get-Content desktop/windows/Launcher/obj/project.assets.json -Raw | ConvertFrom-Json).packageFolders.PSObject.Properties.Name)
  ((Get-Content desktop/windows/Connector/obj/project.assets.json -Raw | ConvertFrom-Json).packageFolders.PSObject.Properties.Name)
) | Select-Object -Unique
$runtimeLibraries = @(
  ((Get-Content "$target/Dayfolio.deps.json" -Raw | ConvertFrom-Json).libraries.PSObject.Properties.Name)
  ((Get-Content "$target/connect/dayfolio-connect.deps.json" -Raw | ConvertFrom-Json).libraries.PSObject.Properties.Name)
) | Select-Object -Unique
$seen = @{}
foreach ($library in $runtimeLibraries) {
  if ($library -notmatch '^(?:runtimepack\.)?(Microsoft\.(?:NETCore\.App|WindowsDesktop\.App)\.Runtime\.win-x64)/([0-9][^/]+)$') { continue }
  $name = $Matches[1]; $runtimeVersion = $Matches[2]
  $folder = $packageFolders | ForEach-Object { Join-Path $_ ($name.ToLowerInvariant() + '/' + $runtimeVersion) } | Where-Object { Test-Path $_ -PathType Container } | Select-Object -First 1
  if (-not $folder) { throw "Exact runtime notice source missing: $name $runtimeVersion" }
  $terms = Get-ChildItem -LiteralPath $folder -File | Where-Object Name -Match '^(LICENSE|LICENCE|COPYING|NOTICE|THIRD[-_ ]?PARTY[-_ ]?NOTICES?)([._-].*)?$'
  if (-not ($terms | Where-Object Name -Match '^LICEN[CS]E')) { throw "Runtime license missing: $name" }
  $to = Join-Path $notices ('.NET/' + $name + '-' + $runtimeVersion)
  New-Item -ItemType Directory -Path $to -Force | Out-Null
  $terms | Copy-Item -Destination $to
  $seen[$name] = $true
}
foreach ($required in @('Microsoft.NETCore.App.Runtime.win-x64','Microsoft.WindowsDesktop.App.Runtime.win-x64')) {
  if (-not $seen[$required]) { throw "Bundled runtime not found in dependency metadata: $required" }
}
$dotnetRoot = Split-Path (Get-Command dotnet).Source
$sdkTerms = Get-ChildItem -LiteralPath $dotnetRoot -File | Where-Object Name -Match '^(LICENSE|LICENCE|COPYING|NOTICE|THIRD[-_ ]?PARTY[-_ ]?NOTICES?)([._-].*)?$'
if ($sdkTerms) {
  $sdkNotices = Join-Path $notices '.NET/SDK'
  New-Item -ItemType Directory -Path $sdkNotices -Force | Out-Null
  $sdkTerms | Copy-Item -Destination $sdkNotices
}
node desktop/windows/notices.mjs "$target/app" $notices
if ((& "$target/runtime/node.exe" -v) -ne 'v22.22.3') { throw 'Bundled Node mismatch.' }
if ((& "$target/runtime/node.exe" "$target/app/scripts/release-version.mjs" check | ConvertFrom-Json).version -ne $version) { throw 'Bundled manifest mismatch.' }
if ((Get-Item "$target/Dayfolio.exe").VersionInfo.FileVersion -ne $buildVersion -or
    (Get-Item "$target/connect/dayfolio-connect.exe").VersionInfo.FileVersion -ne $buildVersion) { throw 'Native executable version mismatch.' }
Write-Host "Windows x64 CI package built: $version ($($meta.build)); not a signed public release."
