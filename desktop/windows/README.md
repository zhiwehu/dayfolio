# Dayfolio for Windows x64 — developer/CI stage

This is the native desktop launcher for the same private local Dayfolio journal.
The intended ordinary use of the portable package is: download the **signed official Windows
package**, extract the entire folder, open `Dayfolio.exe`, then choose a password
in the browser. To reopen, use the taskbar or notification-area window; choose
**Quit** to stop the local service. You do not need Docker, Node.js, .NET, a
terminal, cloud services, or administrator privileges with the packaged edition.
A public Windows download is **not available yet**. Do not bypass SmartScreen,
disable security protections, or use an unsigned CI artifact as a normal
portable release.

Windows 11 x64 is the first intended desktop platform. A maintained Windows 10
x64 installation may be compatible; actual Windows 10/11 workstation tests and
publisher signing remain required before claiming support. ARM64 and x86 are not
included in this first Windows package. GitHub Actions uses Windows Server 2025
x64 (a build/smoke environment, not proof of desktop edition support).

## Data and assistants

- All records and images stay in the current Windows account's
  `%LOCALAPPDATA%\Dayfolio Desktop`, outside the application folder. The launcher
  restricts the root ACL to the current user and SYSTEM. Quit before replacing
  the extracted application folder; the journal stays in its separate directory.
  Editing/removing that data directory is not a normal uninstall. Export a full
  ZIP before migrating. The same backup/restore format as macOS, Docker and
  hosted Dayfolio is used, with no automatic synchronization or automatic backup.
- A browser opens the service on **127.0.0.1 only**, using its previous port when
  available. If it must change, use the current connection instructions and
  explicitly authorize again if required; there is no automatic grant replacement.
- Use Settings → Connect AI assistant, copy the friendly instructions, and approve
  the matching request. The packaged helper uses Windows DPAPI current-user
  encryption for its connection profile; secrets do not appear in command
  arguments or ordinary plaintext profile files. DPAPI protects at rest against
  other accounts, not software already running as you. This is not end-to-end
  encryption for the journal itself; use BitLocker/device encryption.
- The Windows helper runs only while the exact bundled service process is alive,
  and checks the current loopback URL. Local assistants need authorized local
  execution. Cloud-only assistants cannot reach the local loopback service
  without an authorized bridge. Use the hosted edition when remote access is
  needed; never expose this local port.

## Developer build (Windows x64 only)

Install Node **22.22.3 x64**, the exact .NET SDK pinned in `desktop/windows/global.json` (**10.0.405**) and PowerShell 7 on a trusted
Windows build machine. Build from a clean source snapshot:

```powershell
./desktop/windows/build.ps1 -Output "$env:TEMP\Dayfolio Build"
```

The output is a portable folder, not an MSI/MSIX installer. It contains a native WinForms launcher and console connector, a
self-contained .NET runtime, the official Windows x64 Node runtime, and the
allowlisted application resources. Generated binaries must not be committed.
The build checks the native file version and bundled package/lock metadata.
The packaged `Notices/` folder includes the exact Node and .NET runtime license/notice files plus an inventory of installed npm packages and their notice paths; dependency package directories retain their original notices. Missing or unclear licenses require review before public redistribution.

CI runs the actual packaged program on an isolated Windows account, with a
space/non-ASCII installation path, local first-password setup, agent approval
and DPAPI profile, ZIP backup/restore, normal quit, relocation/reopen, and
forced launcher crash/reopen. The smoke refuses to run outside GitHub Actions
or if the account already has a Dayfolio journal.

A passing CI package is an **unsigned development artifact**, not a release.
For a formal release, choose the tested source/version, sign the application
and connector executables using an authorized verified Windows publisher
certificate/signing service, verify Authenticode signatures and timestamp on
Windows, confirm the bundled third-party runtime provenance, test the
final package on supported Windows desktop editions and verify SHA-256.
Do not publish an unsigned package or replace any prior stable release.

---

## 中文说明

正式 Windows 版的目标是：下载经过发行者签名的便携发布包（ZIP，不是安装器），完整解压，双击
`Dayfolio.exe`；浏览器自动打开，首次自行设置密码。无需额外安装 Docker、Node、
.NET 或使用命令行。可从 Windows 任务栏/通知区域打开手账，点击「退出」安全停止。
目前只进行开发与 CI 验证，**尚无正式 Windows 下载**，不要绕过 SmartScreen。

本机数据位于当前 Windows 账号的 `%LOCALAPPDATA%\Dayfolio Desktop`，升级前先退出，
替换应用文件夹不会清除独立手账目录。建议迁移前下载完整 ZIP。Windows 版与
Mac、Docker 和线上版使用同一逻辑格式；独立存储，不自动同步或备份。
智能体连接仍在设置中批准，Windows 专用助手凭据用当前用户 DPAPI 加密，不从聊天
索要或回显密钥。纯云端助手无法直接访问本机回环地址，不开放公网端口。

初期目标 Windows 11 x64；受维护的 Windows 10 x64 仍需真机兼容测试。
正式发布前必须通过 Windows CI、实际桌面验证与发行者签名/时间戳校验。

## Microsoft Store distribution (maintainer workflow, pending verification)

The Store edition is a separate MSIX installation. Users will open Dayfolio
from Start; Windows provides installation, updates and the Microsoft Store
signature. No public Store listing is available yet.

It uses a private version-independent package LocalState directory, separate
from the portable Windows journal. To move from portable, Mac, Docker or hosted
Dayfolio, export the complete ZIP and explicitly restore it from Settings →
Data and backup. Choose the backup before uninstalling/resetting the Store app:
Windows may remove its LocalState including diary, credential profiles and
recovery ZIPs. Updates retaining the same package identity are designed to
preserve this state; a different publisher/name is a different installation.

The connection helper has a stable Windows app execution alias, not a
version-specific WindowsApps package path. Copy the current connection text
in Settings and approve only the matching request. If an alias is disabled
or unavailable, use Windows Settings → App execution aliases to enable the
Dayfolio connection helper or use the hosted edition. Never open the
localhost service to the public Internet. The portable and Store launchers
share a single-instance mutex for the same account.

The unsigned submission payload can be created from the exact approved
portable output on Windows x64 with Windows SDK MakeAppx:

    ./desktop/windows/store-pack.ps1 -Package "<verified package folder>" -Output "<new file>.msix" -IdentityName "<exact reserved name>" -Publisher "<exact Partner Center publisher>" -PublisherDisplayName "<exact publisher display name>"

Use only the values shown for the actual reserved product in Partner Center;
do not guess them or use CI test values. Metadata uses the deliberate project
release version with fourth component zero, not the native build number.
Microsoft signs an accepted Store MSIX. A developer may have to complete
identity verification, listing/privacy policy, full-trust capability
justification and certification. No account credentials should be sent in
chat or stored in this repository. This command does not submit, publish or
sign anything. Keep existing portable/Mac releases unchanged.

CI uses a separate disposable name and short-lived test signing certificate
in the disposable hosted Windows account, exercises an installed MSIX and a
higher synthetic manifest-version update with identical app binaries. Test
packages and signer are not uploaded. This proves only the specific checks
that actually pass, not Store acceptance or desktop Windows 10/11 support.
Before submission, run Windows App Certification Kit (WACK) where supported on
a Windows 11 test machine, validate Start launch/notifications/quit, disabled
aliases, clean install and update on the intended desktop OS. Check listing
assets and privacy URL, and test the exact Store-delivered build once approved.

**Capability explanation for Store reviewers:** `runFullTrust` is necessary
because Dayfolio is a WinForms desktop launcher and a bundled Node.js service.
The launcher uses a Windows Job Object to stop the service when it quits,
opens the user's normal browser on a loopback-only port, reads/writes private
user-local journal data, and supplies a separate command-line connector for
owner-approved assistant integration. No elevated privileges, background
startup, firewall changes, broad filesystem capability, drivers, or special
network capabilities are declared. No tray or service survives explicit
Quit. This is not an AppContainer app.

### Microsoft Store 版说明

商店版暂未上架。上架后可从 Microsoft Store 安装和更新，从「开始」菜单打开，
首次自行设置密码。无需 Docker 或 Node.js；不需要自行导入测试证书。

商店版和便携版独立存储，不会自动混合旧数据。请先在旧版导出完整 ZIP，再使用
商店版设置中的「数据与备份」明确导入。升级前建议手动导出；卸载或重置商店版
可能会删除应用专属数据和恢复副本，因此必须先将 ZIP 保存到自己选择的其他位置。
智能体连接仍需要本人授权，不会由于应用更新自动新增权限。
