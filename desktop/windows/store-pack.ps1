param(
 [Parameter(Mandatory=$true)][string]$Package,
 [Parameter(Mandatory=$true)][string]$Output,
 [Parameter(Mandatory=$true)][string]$IdentityName,
 [Parameter(Mandatory=$true)][string]$Publisher,
 [Parameter(Mandatory=$true)][string]$PublisherDisplayName,
 [ValidateSet('store','ci','ci-upgrade')][string]$Mode='store'
)
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
if (-not $IsWindows -or (node -p 'process.arch') -ne 'x64') { throw 'Build on Windows x64.' }
if ($Mode -ne 'store' -and $env:GITHUB_ACTIONS -ne 'true') { throw 'Test MSIX is restricted to disposable CI.' }
if ([System.IO.Path]::GetExtension($Output) -ne '.msix' -or (Test-Path $Output)) { throw 'Use a new .msix output path.' }
$source=(Resolve-Path $Package).Path
$out=[System.IO.Path]::GetFullPath($Output)
if ($out.StartsWith($source+'\',[StringComparison]::OrdinalIgnoreCase)) { throw 'Output must not be inside the packaged source.' }
foreach ($forbidden in @("data","private","backups","book.json","password.txt","agent-links",".env")) { if (Test-Path -LiteralPath (Join-Path $source $forbidden)) { throw "Source includes non-package data." } }
if (-not (Test-Path "$source/Dayfolio.exe") -or -not (Test-Path "$source/connect/dayfolio-connect.exe") -or -not (Test-Path "$source/runtime/node.exe")) { throw 'Use a verified self-contained Dayfolio package.' }
$makeAppx=Get-ChildItem "${env:ProgramFiles(x86)}/Windows Kits/10/bin/*/x64/makeappx.exe" -File | Sort-Object { [version]$_.Directory.Parent.Name } -Descending | Select-Object -First 1
if (-not $makeAppx) { throw 'Windows SDK MakeAppx is required.' }
$stage=Join-Path ([System.IO.Path]::GetTempPath()) ('Dayfolio MSIX '+[guid]::NewGuid().ToString('N'))
try {
  $old=$PSNativeCommandUseErrorActionPreference
  $PSNativeCommandUseErrorActionPreference=$false
  try {
    & robocopy $source $stage /E /XJ /R:1 /W:1 /NFL /NDL /NJH /NJS /NC /NS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw 'Cannot stage the verified portable package.' }
  } finally { $PSNativeCommandUseErrorActionPreference=$old }
  node --input-type=module -e 'import assert from "node:assert/strict"; import {pathToFileURL} from "node:url"; const {packageFingerprint}=await import(pathToFileURL(process.argv[1])); const [source,stage]=process.argv.slice(2); const fingerprint=packageFingerprint(source); assert.deepEqual(packageFingerprint(stage),fingerprint); console.log("MSIX payload byte match",fingerprint);' "$PSScriptRoot/package-fingerprint.mjs" $source $stage
  node "$PSScriptRoot/store-manifest.mjs" $stage $Mode $IdentityName $Publisher $PublisherDisplayName
  # MakeAppx reports tens of thousands of file paths. Keep output bounded so
  # an actual SDK/install failure remains retrievable in CI logs.
  # SDK manifest/asset validation is intentionally not disabled.
  $packLog=Join-Path ([System.IO.Path]::GetTempPath()) ('Dayfolio MakeAppx '+[guid]::NewGuid().ToString('N')+'.log')
  $oldNative=$PSNativeCommandUseErrorActionPreference
  try {
    $PSNativeCommandUseErrorActionPreference=$false
    & $makeAppx.FullName pack /d $stage /p $out *> $packLog
    $packStatus=$LASTEXITCODE
    Get-Content -LiteralPath $packLog -Tail 25
    if ($packStatus -ne 0) {
      Select-String -LiteralPath $packLog -Pattern 'error|failed|0x[0-9a-fA-F]{8}' | Select-Object -First 30 | ForEach-Object { Write-Host $_.Line }
      throw ("MakeAppx failed with exit code "+$packStatus)
    }
    Write-Host 'MakeAppx completed with SDK validation enabled.'
  } finally {
    $PSNativeCommandUseErrorActionPreference=$oldNative
    Remove-Item -LiteralPath $packLog -Force -ErrorAction SilentlyContinue
  }
  if (-not (Test-Path -LiteralPath $out -PathType Leaf)) { throw 'MSIX missing.' }
  Get-FileHash -Algorithm SHA256 -LiteralPath $out
} finally {
  if (Test-Path -LiteralPath $stage) { Remove-Item -Recurse -Force -LiteralPath $stage }
}
