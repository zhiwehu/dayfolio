# macOS 桌面构建与版本发布

目标：不需要用户事先安装 Node、Git、Docker 或配置端口。使用原生菜单栏程序启动随包附带的本地 Dayfolio，自动打开浏览器。现有本地、Docker 和生产部署保持原样。

- 适用平台：Apple Silicon macOS 13+；Windows 后续。用户无需在终端启动。
- 默认新数据目录：应用专属的用户级 Application Support（与现有 Docker 卷及 Node 版数据隔离）。升级、重新安装不覆盖数据；旧数据迁移必须另行预览和确认；可在设置内选择完整 ZIP，验证后恢复到全新空手账，或者明确选择覆盖并先生成一次本地恢复备份。
- 监听回环地址、启动时自动选择可用端口，尽量沿用上次端口。Dayfolio 保留菜单栏图标，也显示 Dock 图标；可从菜单栏、Dock 右键退出或在应用菜单按 ⌘Q，正常停止服务。连接工具随包附带，用户复制连接文字后由具备本机执行能力的助手调用，不需要安装 Docker 或 Node。
- 采用现有的网页首次密码设置、授权确认、范围受限的 API。电脑关机或休眠时无法提供服务，不会声称正在持续记录。
- 用户仅从 GitHub Releases 下载已经签名、公证的安装包。CI 构建包仅用于工程验证，不能作为普通用户发行包。不要要求普通用户绕过系统安全提示。

开发者命令（不是最终用户的安装方式）：

```sh
bash desktop/macos/build.sh /tmp/dayfolio-macos-build
```

包内严格仅复制源码必需运行资源和依赖，不复制 .env、实际手账、照片、健康记录或授权凭据。自动更新暂未开启。新版源码的菜单「查看正式版本…」仅在用户主动点击时打开固定 GitHub Releases 页面，不检查、下载或安装更新。原有已发行版本可能尚无此菜单。原生 smoke 使用本地回调验证菜单动作，不访问网络。

## 维护者：版本规划与准备

普通提交只运行检查及 CI-only 打包，不会创建 GitHub Release、自动发布未签名文件或覆盖旧版本。每次**有意发布**默认递增补丁版本；较大更新明确选择 minor 或 major。版本来源为 package.json 的 version 与单独递增的 dayfolioBuild，lockfile、构建时生成的 Info.plist 及 MCP 运行时版本保持一致。

从干净、与远程 main 完全一致的专用发布准备分支运行：

```sh
npm run release:plan
# 或：npm run release:plan -- minor
# 确认前一条命令实际返回的版本后，显式准备（仅修改两个本地 manifest）
npm run release:prepare -- --version 1.0.1
npm run release:check
git diff
```

规划需要 GitHub CLI 可读访问同一 origin，读取远程/本地 tags、GitHub Releases（包括可见草稿）和本地 manifest。不会写代码、创建 tag 或发布。严格稳定版本标签即使历史 Release 被标记为 prerelease，仍占用对应版本；已存在 v1.0.0 时默认下一版为 1.0.1。准备命令必须指定与最新规划相同的版本；脏工作树、旧 main、已使用版本、manifest 与上一已占用版本不一致或网络读取失败时拒绝。若一次准备未发布，不应重复递增；先确认前次版本和 Git 状态。准备命令只修改 package.json 及 package-lock.json；中断时先检查差异，禁止提交不一致版本。无需任何签名凭据。

## 正式发布（维护者在授权后单独操作）

1. 审核版本准备 PR，确保所选最终提交具有一致 manifest、普通/Docker 与 Mac 隔离验证。将版本和源码 SHA 一并记录，使用干净、独立的 Apple Silicon 构建目录与固定 Node 22.22.3。不得从含有个人数据或未提交修改的工作区复制安装包。
2. 从该准确源码构建，在受控 Mac 的本机钥匙串中使用 Developer ID 正式签名嵌套可执行代码和应用，再通过已配置的本机 notarytool Keychain profile 取得 Accepted。不要将身份文件、私钥、签名密码或公证凭据放进仓库、CI 或聊天。构建脚本默认只是 ad-hoc CI 验证，不代表公证。检查 hardened runtime 所需签名权限，不能用未公证文件代替。
3. 对同一个包执行 staple/validate、严格 codesign、Gatekeeper spctl 检查，以及干净解压后的独立 smoke、全新安装、旧版升级/退出/恢复验证。检查 app 的 CFBundleShortVersionString、合规递增的 CFBundleVersion 和包内 package.json/lockfile 版本一致。压缩成规划给出的 `Dayfolio-X.Y.Z-macos-arm64-notarized.zip`，为最终 zip 生成 SHA-256；不要签名后再修改包内文件。
4. 获得正式发布授权后，核对准确的源码 SHA 和未占用的 `vX.Y.Z`，先在 GitHub 创建草稿，仅上传验证通过的 ZIP 及 SHA-256；确认上传文件名、尺寸、哈希及目标源码一致，再设为稳定 Release。保留之前所有正式版本、tag 和文件，不覆盖、更不自动删除。任何测试、签名、公证、版本或上传检查失败都停止发布。此流程尚未自动上传或发布，也不会自动在用户机器安装升级。
