<img src="public/seaside.webp" width="32%" align="right" alt="小猫坐在海边，望着远山和驶过的列车">

# Dayfolio · 个人健康助手与人生手账

**通过与 AI 助手聊天，自动记录身体与生活，管理健康目标，并把每一天变成一页有温度的手账。**

Dayfolio 是开源、可自托管的个人 AI 健康助手（Personal AI Health Assistant & Illustrated Journal）。它不是要求你每天填表的健康管理 App：在常用智能体里说出饮水、睡眠、体重、饮食、运动或冥想，授权的助手即可为你记录、对照目标和整理回顾。打开 Dayfolio，就能查看健康趋势、真实照片、生活时间线和漫画日记。

本地版无需注册任何云服务，不绑定特定大模型。智能体由你选择，健康记录由你保管。Dayfolio 用于记录和习惯管理，不提供医疗诊断。

[本地启动](#本地启动) · [连接智能体](#连接智能体) · [部署与备份](docs/self-hosting.md) · [普通用户体验路线图](docs/beginner-experience.md)

<br clear="right">

## 从一句话开始

> **你**　下班后沿河跑了 25 分钟，回来冥想了 10 分钟。明天想试试游泳。
>
> **助手**　记好了。今天的有氧目标还差 5 分钟，冥想刚好完成。游泳留在明天的计划里。

这个例子假设你已开启自动记录，今天的目标是有氧 30 分钟、冥想 10 分钟。助手写入两条记录，Dayfolio 返回当天进度。明天的计划不会计入今天的运动。

- **自动健康记录**　睡眠、体重、饮水、饮食、有氧与力量训练等，通过日常对话、截图或照片记录，不需要重复填写。
- **目标与趋势**　设置每日饮水、睡眠、有氧、力量、冥想目标和目标体重。按周、月或自选区间查看实绩，缺少记录的日子保留空白。
- **生活与回顾**　照片和截图跟着事件走，阅读等生活记录与健康指标分开。具备能力的助手可整理晚间回顾、周月记与四格漫画。
- **带走数据**　下载包含日记、修订历史、原图和缩略图的完整备份，或导出便于阅读的 Markdown。

## 本地启动

**当前版本适合已安装 Docker 的用户，不需要云账号。** 普通用户桌面安装包正在规划，尚未发布；暂时没有 Docker 的用户需要先安装它。

安装并启动 Docker Desktop 或 Docker Engine（包含 Compose），然后：

```sh
git clone https://github.com/zhiwehu/dayfolio.git
cd dayfolio
docker compose up --build -d
```

打开 [http://127.0.0.1:3000](http://127.0.0.1:3000)（本地浏览器打开 localhost 同样会自动跳转至该地址）。全新安装会显示「创建我的私人手账」，在网页设置并确认自己的登录密码（至少 12 位），无需在终端获取密码。建议保存到密码管理器。以前已经创建的密码继续有效；从备份恢复的非空库如果尚未设置密码，则使用终端专属的随机初始密码（`docker compose exec -T dayfolio node scripts/initial-password.mjs`），防止通过网页重新初始化旧日记。

数据保存在独立的 Docker 命名卷中，容器重启或一般停止不会丢失日记。默认只允许本机访问，并以非 root 用户运行。不要执行 `docker compose down -v`（会删除存储卷）；需要升级时使用 `git pull` 后重新运行 `docker compose up --build -d`。如果 3000 端口已被占用，运行 `DAYFOLIO_PORT=3100 docker compose up --build -d`，并访问对应端口。

<details>
<summary>不想安装 Docker？已有 Node.js 也可以一键启动</summary>

准备 Node.js 22.22 与 npm：

```sh
git clone https://github.com/zhiwehu/dayfolio.git
cd dayfolio
npm run quickstart
```

访问 [127.0.0.1:3000](http://127.0.0.1:3000)。全新安装在网页设置自己的密码；首次之后可用 `npm run local` 启动。旧安装/恢复库需要终端随机密码时才使用 `npm run initial-password`。数据保存在 `~/.dayfolio`，而非项目目录。

</details>

新手账为空。登录后先设置健康目标，再连接你的智能体。**想通过手机或远程智能体访问？** 本机版不对公网开放；有需要再选择[可选的 HTTPS 自托管部署](docs/self-hosting.md#生产部署与重新部署)，不要直接暴露本地端口。

## 连接智能体

Dayfolio 把记录规则放在 [SKILL.md](skills/dayfolio/SKILL.md) 里。助手可以从中了解怎样区分计划和事实、避免重复记录、对照目标和生成复盘。换助手时可以沿用同一份规则。

### 第一次连接

**本地 Docker / Node（推荐：免复制密钥）**

1. 在「个人设置 → 连接智能体」点击「连接新助手」，输入助手名称（如 Grok Bot），点击「复制连接文字」，发到助手对话。
2. 助手的本机执行工具发起配对，返回 8 位编号和授权页面。核对名称和编号，在 Dayfolio 点击「允许连接」。请求 5 分钟有效，授权 30 天。
3. 告诉助手已批准。助手运行同一条连接命令完成检查；再由你决定是否为本对话开启自动记录。以后在「我的助手」点击同一个「复制连接文字」即可更新规则并检查已有连接，不会自动发放新密钥。

无需手动复制密钥、配置环境变量、钥匙串或云端 Vault；无需开放端口。助手必须已有受信任的本机执行能力，Docker 方式需要能调用当前 Compose 项目，不能将 Docker 管理权限交给不受信任的助手。Mac 休眠时远程助手无法写入本机版。凭据仅留在本机独立私有目录，不包含在日记备份中。

**在线版**：点击「连接新助手 → 开始连接」，复制同一段连接文字发给你的助手。第一次使用时，等助手打开安全输入框再填入连接码。更新连接仍复制同一段文字，无需重新生成连接码；若原连接已失效才重新授权。不要把连接码发到聊天里。技术细节及本机兼容方式见[接入指南](docs/agent.md)。

Docker 本地版支持已有客户端通过 HTTP 访问本机端口；如果使用 stdio MCP，可让助手通过 Docker 在容器内启动 MCP 服务，详细步骤见[接入指南](docs/agent.md#docker-本机接入)。远程助手无法直接访问电脑上的 `127.0.0.1`。

Dayfolio 只接收助手主动提交的内容，无法自行读取聊天。跨会话记忆和定时复盘需要助手端支持。你可以在设置里随时撤销授权，已有日记会保留。被撤销或到期的助手下一次 API/MCP 请求会收到明确失效反馈并停止同步；断开连接时可复制不含密钥的通知给对应助手；历史失效授权保留在后台用于审计，不在日常页面显示。Dayfolio 不假装能主动推送给任意离线聊天助手。

<details>
<summary>开发者：接入能力与已验证客户端</summary>

| 你的助手能做什么 | 接入方式 |
| --- | --- |
| 同机 HTTP API（本地优先） | Docker / Node 本地版均可直接使用本机回环地址，无需云服务。 |
| 启动本地 MCP stdio 工具 | Docker 内或本机 Node 启动 [MCP 服务](scripts/agent.mjs)，连接时下发记录规则。 |
| 通过后端安全调用 HTTP API | 让 Bot 读取本站的 `/skill.md` 和 `/openapi.yaml`，用独立授权调用 API。适合远程助手和自建 Bot。 |
| 安装 Agent Skills | 安装 [skills/dayfolio](skills/dayfolio)，再配置上面任一种写入方式。 |
| 只能对话或浏览网页 | 可以了解规则。要实际保存日记，还需要支持工具调用的客户端或 Bot 后端。 |

Dot 已验证 HTTPS 授权，Grok Bot 已通过本机执行 + macOS 钥匙串验证旧的本地 Docker 手动授权方式。新的本地快速配对将凭据保存在本机连接工具，不需要用户配置钥匙串或云端 Vault。其他客户端须具备已授权的本机执行或 MCP 能力。

</details>

## 数据存在哪里？

| 运行方式 | 手账与照片 | 适用场景 |
| --- | --- | --- |
| Docker 本地版 | Docker 独立命名卷 | 最简单的零云部署 |
| Node.js 本地版 | `~/.dayfolio` 下的 JSON 和媒体文件 | 在同一台电脑上使用手账和助手 |
| 自托管 HTTPS | Vercel 运行 Next.js，Supabase 管理登录和 PostgreSQL，私有 Cloudflare R2 保存图片 | 手机访问、远程 Bot、电脑休眠时接收记录 |

各运行方式的存储独立，备份需手动执行。本地文件和导出的 ZIP 含私人信息，请保存在加密磁盘上。详见[部署、备份与恢复](docs/self-hosting.md)和[环境变量示例](.env.example)。

## 参与开发

`npm run dev` 启动热更新。开发时将 `DAYFOLIO_HOME` 指向仓库外的空目录，避免使用私人手账。提交前运行以下检查。

```sh
npm run check
npm run lint
npm run build
npx playwright install chromium
npm test
```

集成测试使用合成数据和临时目录。欢迎提交客户端接入示例、问题报告和改进建议。请注明客户端版本、连接方式和复现步骤，移除密钥、私人日记、照片和临时下载链接。
