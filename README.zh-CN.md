<img src="public/seaside.webp" width="30%" align="right" alt="海边看火车的小猫">

# Dayfolio · 个人健康助手与人生手账

**跟你常用的 AI 聊天，把身体与生活记录成一本有温度的私人手账。**

不用每天填表，告诉已经连接的智能体你喝了多少水、做了什么运动、吃了什么，Dayfolio 就可以把你分享的内容整理成健康记录、照片、目标进度、趋势与漫画日记。Dayfolio 本身不要求另外订阅 AI 服务。

[English](README.md) · **简体中文** · [版本下载](https://github.com/zhiwehu/dayfolio/releases) · [问题反馈](https://github.com/zhiwehu/dayfolio/issues)

<br clear="right">

## 从一句话开始

> **你：** 刚喝了 300 毫升水，又快走了 25 分钟。
>
> **助手：** 已记下！今天距离 30 分钟有氧目标还差 5 分钟。

开启自动记录后，助手可以记录已经发生的事实、关联你分享的截图和照片，并对照目标整理进度。计划不会冒充完成的事项。

- **健康记录**：睡眠、体重、饮水、饮食、有氧与力量运动、冥想。
- **目标与趋势**：设定自己的目标，查看日、周、月进度；未记录不等于零。不同助手在一分钟内报告相同的实际测量值时，手账仅向本人显示可能重复的提示，所有记录仍照常统计，不自动合并或删除。
- **图文手账**：真实照片、截图、每日片段与漫画归在同一天。授权且具备图像生成能力的助手可在当日复盘后自动生成、登记漫画。Dayfolio 本身不会调用图像模型或凭空生成。
- **数据由你掌控**：本地运行无需云账号，也可以部署自己的 HTTPS 在线实例。
- **备份与恢复**：完整 ZIP 备份包含原图，支持日期导出与单日 PDF。

Dayfolio 用于个人记录和习惯管理，不提供医疗诊断。目前界面主要为简体中文。

## 三种使用方式

| 版本 | 适合谁 | 要求 |
| --- | --- | --- |
| **macOS 客户端** | 不想安装 Docker、Node.js 的个人用户 | Apple Silicon，macOS 13+；[1.0.1 公证版](https://github.com/zhiwehu/dayfolio/releases/download/v1.0.1/Dayfolio-1.0.1-macos-arm64-build3-notarized.zip) |
| **Docker 版** | 希望在电脑用浏览器访问本地手账的用户 | Docker Desktop 或 Docker Engine + Compose |
| **HTTPS 线上版** | 需要手机远程访问、电脑休眠时仍能由远程助手记录的用户 | 自有 Vercel、Supabase 和私有 Cloudflare R2 |

三种版本使用相同的逻辑手账格式，数据存储独立，不会自动互相同步。

### 1. macOS 客户端

1. 从 GitHub Releases [直接下载 Dayfolio 1.0.1 Apple Silicon 公证版](https://github.com/zhiwehu/dayfolio/releases/download/v1.0.1/Dayfolio-1.0.1-macos-arm64-build3-notarized.zip)。
2. 解压已完成 Apple 公证的安装包，将 Dayfolio.app 拖入「应用程序」并打开，手账会自动在浏览器中打开。
3. 首次使用时设置至少 12 位的个人密码，再连接智能体。可从菜单栏、Dock 右键菜单或按 ⌘Q 正常退出。

**安全升级：** 在「个人设置 → 数据与备份」下载完整备份，退出正在运行的旧版，从 [GitHub Releases](https://github.com/zhiwehu/dayfolio/releases) 下载新签名、公证正式版，仅替换「应用程序」中的 Dayfolio.app。重新打开并核对原手账。不要删除独立的 Application Support 数据目录。新版源码已提供「查看正式版本…」菜单入口，旧版使用上方链接；Dayfolio 不会自动下载或安装更新。请勿绕过 macOS 安全提示。

客户端拥有独立的 Application Support 数据目录，不与 Docker 或 Node.js 版自动共享。已有手账可以通过完整备份迁移到新空手账。Intel Mac 客户端尚未发布。

**Windows x64 客户端：** 优先面向 Windows 11；仍受支持的 Windows 10 环境需实测兼容性。原生 Windows 启动器源码可供开发与 CI 验证（见 [Windows 构建与测试说明](desktop/windows/README.md)）；通过 Windows 实测及发行者签名之后才提供正式便携 ZIP 下载（非安装器），请勿绕过 SmartScreen 或安装未签名的 CI 包。

### 2. Docker

安装并启动 Docker Desktop 或 Docker Engine + Compose 后，执行：

```sh
git clone https://github.com/zhiwehu/dayfolio.git
cd dayfolio
docker compose up --build -d --wait
```

打开 [http://127.0.0.1:3000](http://127.0.0.1:3000)。全新安装在网页设置至少 12 位的个人密码，不需要注册云账号，也不需要在终端获取密码。首次设置或「设置 → 账号与安全」可生成一次性恢复码，请私下保存，恢复码不会随备份导出。忘记本机密码时，用已保存的恢复码重设，手账内容不变，但旧登录会话和智能体授权会失效；未保存恢复码时无法在应用内重置本机密码。

升级时执行：

```sh
git pull --ff-only
docker compose up --build -d --wait
```

手账与图片保存在独立的 Docker 命名卷内，正常重启、升级会保留数据。**不要执行 `docker compose down -v`，除非确定要删除整本本地手账。**

<details>
<summary>端口被占用，或者不想使用 Docker？</summary>

更换本机端口：

```sh
DAYFOLIO_PORT=3100 docker compose up --build -d --wait
```

也可以安装 Node.js 22.22 与 npm：

```sh
git clone https://github.com/zhiwehu/dayfolio.git
cd dayfolio
npm run quickstart
```

按提示打开本机地址，之后用 `npm run local` 启动。数据默认保存在 `~/.dayfolio`。只有恢复缺少密码文件的非空旧库时，才需要使用[部署指南](docs/self-hosting.md)里的终端密码命令。

</details>

### 3. HTTPS 线上版

希望从手机或外网访问时，可以部署自己的私人 HTTPS 实例。当前支持的方案：

- Vercel：运行 Next.js 应用。
- Supabase：所有者登录和 PostgreSQL。
- 私有 Cloudflare R2：保存图片等媒体。

参考[5 步云端部署指南](docs/cloud-setup.zh-CN.md)，包含 Vercel 应用部署入口及可选本机配置检查。仍需本人开通云服务、创建所有者、初始化数据库及配置私有存储；云服务可能产生费用。进阶操作参见[自托管指南](docs/self-hosting.md)。不要把本地回环服务直接暴露到公网。

## 连接智能体

1. 打开「个人设置 → 连接智能体」。
2. 点击「连接新助手」，输入名字，复制连接文字发送给常用助手。
3. 按提示确认授权：
   - **本地版**：助手需要已授权的本机执行能力，发起配对后，你核对八位编号并在手账页面允许连接。助手再次执行同样的连接指令即可完成或检查。
   - **线上版**：助手自行安全生成并保存凭据，发起 5 分钟请求；本人在手账核对名称和 8 位编号并允许连接，不需要 Mac 或复制密钥。仅不支持自动配对、但有安全输入框的助手，可选择手动兼容方式。环境重置后可能需要重新授权：在原线上记录助手卡片选择「重新连接」，核对新旧编号并允许替换；批准前旧授权不变，新授权不继承旧记录权限。
4. 助手确认连接正常后，自行决定是否开启本对话自动记录。

后续检查或更新规则，只需从对应助手卡片复制同一段连接文字，不必反复授权。断开连接不会删除已有日记。

**不是每个智能体都具备连接能力。** Dayfolio 不内置模型，也不会自行抓取你的聊天记录。助手必须具备安全的工具调用能力。本地版要求授权的本机执行或安全回环访问；远程助手需要 HTTPS 或授权本机桥接。只能聊天的助手无法直接记录。电脑关机、休眠时不能接收本地请求。

| 实际验证过的连接方式 | 状态 |
| --- | --- |
| Dot（ChatGPT 个人助手）→ HTTPS 线上版 | 手动凭据及线上会话配对已验证；跨执行环境保留凭据仍需安全存储支持，尚未验证 |
| Muse → HTTPS 线上版 | 项目作者实测通过 |
| Grok Bot → 授权 Mac 桥接、本地 Docker | 手动本机凭据方式实测通过 |
| 附带连接工具的本地快速配对 | CI 和 Mac 已验证 |

以上是测试结果，不代表所有客户端版本均适用。Muse 实测的 Mac 桥接不支持本机执行和安全的本机 HTTP 访问，可以选择 HTTPS 线上版，不需要开放电脑端口。

开发者可参考 [Agent Skill](skills/dayfolio/SKILL.md)、[HTTP/MCP 接入指南](docs/agent.md)和[OpenAPI 接口](docs/openapi.yaml)。

## 备份、恢复与隐私

在个人设置的「数据与备份 → 下载手账」中：

- **完整备份**：校验 ZIP 包含日记、修订历史、目标、原图、缩略图和漫画。本地客户端及 Docker 可通过浏览器下载已校验的大容量 ZIP（小于 2 GiB，受磁盘空间及元数据限制）；线上网页下载仍限 128 MiB。本地小于 2 GiB 的 ZIP 可恢复到完全空白的手账；已有手账的网页替换仍限 128 MiB。更大文件使用文档中的目录快照工具。
- **导入完整备份**：本地客户端或 Docker 手账选择「导入完整手账」，选择 ZIP 后自动校验。空手账点击「恢复手账」，已有手账点击「替换当前手账」，核对确认窗口并输入当前密码。整本本地手账会被替换（不合并），原有助手授权被撤销，需重新连接。覆盖前先在本机保存可恢复的旧手账 ZIP（新旧 ZIP 均须符合 128 MiB 上限），可在导入区域下载。密码和源授权不迁移。完全空白的线上目标也可以输入当前密码恢复完整 ZIP（最多 3 MiB、64 个附件文件，含缩略图）。不支持线上覆盖、合并及更大文件，较大备份请用本地客户端或 Docker；收到核实回执前请保留原始 ZIP。
- **按日期分享**：可导出日期范围内的 JSON，或下载单日 PDF。这两种不是可完整恢复的备份。

详细参见[备份与恢复指南](docs/self-hosting.md)。本地数据保存在所选安装方式的独立目录或数据卷，并非端到端加密，建议启用系统磁盘加密，妥善保管私密备份。云端助手可能处理你主动分享给它的内容，Dayfolio 不会自行将你的手账发送给 AI 模型。

## 参与开发

```sh
npm ci
npm run check
npm run lint
npm run build
npx playwright install chromium
npm test
```

开发和测试请将 `DAYFOLIO_HOME` 指向仓库之外的独立空目录，使用合成数据。请勿提交真实日记、照片、密码、连接码或临时下载链接。

主分支包含本地、线上 Web 应用及 [macOS 客户端打包源码](desktop/macos/README.md)。

## 许可证

源码公开可查看，目前仓库尚未指定可复用的开源许可证。
