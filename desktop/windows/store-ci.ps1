# The test signer is generated and removed in an ephemeral hosted Windows job.
# Never use this script on a personal machine, and never upload these packages.
param([Parameter(Mandatory=$true)][string]$Package)
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
if (-not $IsWindows -or $env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Disposable GitHub-hosted Windows runner required.' }
$name='Dayfolio.DisposableCI'
$publisher='CN=Dayfolio Disposable CI'
$display='Dayfolio CI Test'
if (Get-AppxPackage -Name $name) { throw 'Refuse an existing package.' }
if (Test-Path "$env:LOCALAPPDATA/Dayfolio Desktop") { throw 'Refuse an existing portable diary.' }
$signTool=Get-ChildItem "${env:ProgramFiles(x86)}/Windows Kits/10/bin/*/x64/signtool.exe" -File | Sort-Object { [version]$_.Directory.Parent.Name } -Descending | Select-Object -First 1
if (-not $signTool) { throw 'Windows SDK SignTool required.' }
$temp=Join-Path $env:RUNNER_TEMP ('Dayfolio Store CI '+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory $temp | Out-Null
$original=Join-Path $temp 'original.msix'
$upgrade=Join-Path $temp 'upgrade.msix'
$cert=$null
try {
  foreach ($mode in @('ci','ci-upgrade')) {
    $output=if ($mode -eq 'ci') { $original } else { $upgrade }
    & "$PSScriptRoot/store-pack.ps1" -Package $Package -Output $output -Mode $mode -IdentityName $name -Publisher $publisher -PublisherDisplayName $display
  }
  $cert=New-SelfSignedCertificate -Type CodeSigningCert -Subject $publisher -CertStoreLocation Cert:\CurrentUser\My -KeyExportPolicy NonExportable -NotAfter (Get-Date).AddHours(3)
  $cer=Join-Path $temp 'disposable.cer'
  Export-Certificate -Cert $cert -FilePath $cer | Out-Null
  Import-Certificate -FilePath $cer -CertStoreLocation Cert:\LocalMachine\TrustedPeople | Out-Null
  foreach($output in @($original,$upgrade)) {
    & $signTool.FullName sign /fd SHA256 /sha1 $cert.Thumbprint /s My $output
    & $signTool.FullName verify /pa $output
  }
  Add-AppxPackage -Path $original -ErrorAction Stop
  $p=Get-AppxPackage -Name $name
  if (-not $p -or [string]$p.Architecture -ne 'X64') { throw 'Synthetic MSIX was not installed.' }
  $env:DAYFOLIO_MSIX_TEST_FAMILY=$p.PackageFamilyName
  $env:DAYFOLIO_MSIX_TEST_ROOT=$p.InstallLocation
  $env:DAYFOLIO_MSIX_TEST_UPGRADE=$upgrade
  $env:DAYFOLIO_MSIX_TEST_NAME=$name
  $env:DAYFOLIO_MSIX_TEST_VERSION=$p.Version.ToString()
  node --trace-uncaught --unhandled-rejections=strict "$PSScriptRoot/smoke.mjs" $Package --installed-msix
} finally {
  # The test executes only under the synthetic package identity and refuses existing data.
  try { Get-AppxPackage -Name $name | Remove-AppxPackage -ErrorAction Stop } finally {
  if ($cert) {
    Remove-Item -LiteralPath "Cert:\LocalMachine\TrustedPeople\$($cert.Thumbprint)" -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath "Cert:\CurrentUser\My\$($cert.Thumbprint)" -Force -ErrorAction SilentlyContinue
  }
  Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue
  if ($env:DAYFOLIO_WIN_PORTABLE_TEST_ZIP) { Remove-Item -LiteralPath $env:DAYFOLIO_WIN_PORTABLE_TEST_ZIP -Force -ErrorAction SilentlyContinue }
  }
}
