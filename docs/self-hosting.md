# Dayfolio 自托管指南

[中文首页](../README.zh-CN.md) · [English README](../README.md) · [连接智能体](agent.md)

## Docker 本地快速部署（推荐）

安装 Docker 与 Compose，在仓库根目录运行 `docker compose up --build -d`。访问 [http://127.0.0.1:3000](http://127.0.0.1:3000)，全新安装会在网页提示自行设置密码，正常使用不需要终端密码命令。仅在恢复非空旧库且尚无密码文件时，才使用 `docker compose exec -T dayfolio node scripts/initial-password.mjs` 获取随机初始密码（不转发密码）。

不需要创建任何云账号，也不需要 Node.js。构建阶段会获取官方 Node 镜像及锁定版本的依赖。默认绑定主机回环地址，容器以非 root 用户运行；绝不把端口改成 0.0.0.0 对外开放，也不要把 Docker socket 挂进容器。可通过 DAYFOLIO_PORT 更换端口，容器与宿主机端口保持相同。

手账及密码文件均在独立命名卷 `dayfolio_data` 内。正常升级使用 `git pull && docker compose up --build -d`；`docker compose down` 保留存储卷，**不要运行 `docker compose down -v`**，除非确认删除全部本地手账数据。建议通过设置页完整备份到加密磁盘。不同 Compose 项目的独立命名卷不自动共享数据。远程访问需要独立安全部署方案；不要直接暴露本地服务。

## 本机启动

Node.js 22.22 或兼容版本，npm。无需云账号、模型、云数据库或容器。

```sh
npm run quickstart
```

打开 [本机手账](http://127.0.0.1:3000)。全新安装首次打开网页，自行设置至少 12 位密码，账号只允许初始化一次。服务仅绑定回环地址并检查同源请求；密码文件保存加盐哈希。旧安装或恢复非空库且无密码文件时，在自己的终端使用 npm run initial-password 查看随机初始密码。目录权限 700，文件 600。可在「个人设置 → 账号与安全」修改密码，至少 12 位。更改后，原文件只保存加盐哈希。请在密码管理器中保存自设密码。修改后所有手账会话失效，智能体授权单独管理。不要将目录同步到公共云盘。开发热更新可用 npm run dev。改变端口或存储目录时用 PORT 和 DAYFOLIO_HOME。仅限回环地址。每个目录同时运行一个进程。主机休眠期间无法收取外部请求。

本地 book.json 和媒体文件独立于仓库。账本事务使用进程内队列和独立的 SQLite 文件锁跨进程串行（锁文件不含日记数据；进程崩溃后操作系统释放锁）。更新账本经独占临时文件、文件同步、同目录原子替换，并在 Linux/macOS 上同步目录；Windows 本机 Node 仅保证原子替换。旧版 book.json 格式不变，无需迁移。多进程锁不是媒体跨文件事务，仍建议每个数据目录只运行一个服务。升级前停止旧版服务，旧版不认识新锁文件；切勿删除正在使用的 .book-lock.sqlite。崩溃遗留的隐藏临时文件不会被读取或自动恢复。只在操作系统账户内隔离，未端到端加密。建议启用系统磁盘加密。不要把密码、日记或原图提交到 Git。演示目录和私人目录必须分离。DAYFOLIO_DEMO=1 仅显示演示标识，不造数据。

如已有演示库，运行 npm run demo 可在 [演示入口](http://127.0.0.1:3430) 打开独立的 ~/.dayfolio-demo。全新安装的演示库同样为空，并通过网页首次设置密码。旧库沿用各自密码。任何登录和测试都不要复用个人常用密码。

## 账号与单日导出

云端登录后在「个人设置 → 账号与安全」修改邮箱或密码。两项操作都需要当前密码。请在 Supabase Auth 中配置自己的站点地址和允许的登录回跳地址 `APP_ORIGIN/login`，确认邮件服务能向所需邮箱投递。按新旧邮箱收到的提示完成邮箱变更。保持原所有者 UUID，无需迁移日记。

### 新旧邮箱验证码

1. 在 Supabase Authentication → Sign In / Providers → Email 开启 **Confirm email** 和 **Secure email change**，保持两边都需要确认。建议验证码长度设为 8 位。验证时效和发送频率由 Supabase 控制。
2. 在 Authentication → Emails → SMTP Settings 配置能向两边投递的[自定义 SMTP](https://supabase.com/docs/guides/auth/auth-smtp)。默认邮件服务仅限项目团队成员。凭据只填在提供方控制台。
3. 在 Emails → Change email address 使用下方[验证码模板](https://supabase.com/docs/guides/auth/auth-email-templates)，主题填「Dayfolio · 更换登录邮箱」。保留 `{{ .Token }}`，删除确认链接。不要更改登录、注册模板。找回密码使用下文独立的验证码模板。

```html
<h2>Dayfolio · 更换登录邮箱</h2>
<p>请在手账的「登录与安全」中，将下方验证码填入本收件地址对应的输入框。</p>
<p style="font-size:28px;letter-spacing:4px">{{ .Token }}</p>
<p>请勿转发验证码。如果你没有申请更换邮箱，请忽略本邮件并检查账户安全。</p>
```

在独立测试项目中使用两个受控地址验证。确认一边后应继续使用旧邮箱，另一边完成后手账会退出登录。刷新页面后可从「修改邮箱」继续验证剩余地址。过期时可重新输入当前密码申请发送，以最新邮件为准。旧版链接模板不会自动变成验证码。

### 找回密码（云端）

在 Authentication → Emails → Reset password 设置主题「Dayfolio · 重置登录密码」，正文包含一次性验证码 `{{ .Token }}`，而非确认链接。说明「在 Dayfolio 找回密码页面输入验证码，自行设置新密码。非本人操作请忽略，不要转发验证码」。此模板仅用于密码重置，不改变更换邮箱双验证、登录或注册流程。使用已验证的自定义 SMTP。

登录页「忘记密码」使用当前绑定邮箱申请验证码，提交邮箱、验证码和新密码；Supabase 验证 recovery OTP，服务端核对固定所有者 UUID 和邮箱后才更新密码。验证码、密码和恢复会话不进入日志、账本、Git 或浏览器存储；不创建临时登录授权，旧 Dayfolio 浏览器会话被清除，智能体授权及手账数据不变。仅云端启用，限制同源并禁止智能体 bearer；请求采用通用回复，Supabase 自身限频仍适用。用户本人必须保存新密码。

日记日期栏的下载按钮导出当前日期和选中的漫画版本。浏览器将页面绘制为高清图片并打包进 A4 PDF，文字不可选取。文件含个人信息，图片按版面缩放，保留原始文件请使用完整备份。

## 备份及恢复（当前仅手动）

### 所有者完整备份（ZIP 或大容量命令行）

设置 → 手账与助手 → 下载手账 → 下载完整手账。所有者已登录后还需要再次确认其密码。远程环境同时填写登录邮箱。线上备份仍在用户浏览器生成标准 ZIP；本地客户端及 Docker 在本机逐件校验附件并生成私密暂存 ZIP，再由浏览器直接下载，不需要整个 ZIP 同时驻留内存。均不经过外部生成服务，不新增长期备份 token。包含完整的当前账本、修订历史、审计、幂等回执、目标、周月记、角色设置、原图与缩略图。包含 `book.json` 和 `checksums.json`，不包含所有者登录会话、智能体令牌或临时上传凭据。尚未完成的上传不包含在已提交数据中，会报告数量。任何已关联附件下载失败、原图哈希不符或大小不符，均不生成 ZIP。

本地网页下载 ZIP 总大小小于 2 GiB（账本 25 MiB、校验清单 3 MiB、10000 个文件上限），需要数据盘有足够空间暂存一次完整 ZIP。校验通过后才允许通过仅限同源、同一所有者会话的短期一次性下载凭据发起浏览器下载，请在浏览器下载列表确认完成，勿使用未完成的文件。一次仅允许一份暂存：未领取的下载两分钟过期，传输最长 30 分钟，完成或中断后删除暂存文件；异常退出残留的私密暂存会在下一次备份遇到超过有效期的文件时清理。线上网页下载仍限 128 MiB；本地大容量 ZIP（小于 2 GiB）可恢复到全新空手账，已有手账的网页替换仍限 128 MiB。超过网页导入上限的 ZIP 可以解压到全新的私密目录，再用下列工具验证和恢复；更大的备份也可使用同样要求所有者身份验证的命令行版本，逐件下载至版本化私密快照目录。通过受信任的密钥管理器临时注入 `DAYFOLIO_URL`（仅站点 origin）、`DAYFOLIO_EMAIL`（远程登录邮箱）及 `DAYFOLIO_PASSWORD`，不要在命令行、日志或 Git 中填写明文密钥。本机使用初始随机密码时可自动读取密码文件。自设密码后，两种命令行导出均需通过密钥管理器临时注入 DAYFOLIO_PASSWORD。

```sh
node scripts/full-backup.mjs "$BACKUP_ROOT" --confirm
node scripts/snapshot.mjs verify "$SNAPSHOT_DIR"
node scripts/snapshot.mjs restore "$SNAPSHOT_DIR" "$NEW_HOME"
```

本地版个人设置 → 数据与备份 → 下载手账 → 导入完整手账：选择完整 ZIP，自动预览校验结果，点击「恢复手账」，确认当前密码后恢复到全新的空手账。超过 128 MiB 的 Dayfolio 原始 ZIP（小于 2 GiB，请勿重新压缩或修改）逐件暂存、校验 ZIP 尾部及文件完整性，不将整包载入内存；只允许恢复到完全空白的手账，不允许覆盖已有数据。需要留出原始 ZIP 暂存、新附件和账本所需的本机磁盘空间，预览结果五分钟有效，取消或过期会清理私密暂存。恢复后请核对显示的记录及原图，保留原始 ZIP。保留目标安装的登录信息，不恢复源授权。非空本地手账可明确选择「替换当前手账」，在确认窗口核对新旧记录数量、确认密码后整本替换（不合并）；之前的助手连接全部撤销，需重新授权。覆盖前创建并校验一次性的本地恢复 ZIP，保存在该实例私有数据目录的 .pre-import-recovery 子目录（目录 700、文件 600），只有存在恢复副本时，导入区域才显示「旧手账恢复备份」折叠列表；逐项点击下载，确认当前密码。新旧完整 ZIP 都受 128 MiB 上限约束，磁盘不足、旧备份不完整、预览后本地记录变更、同编号图片字节冲突时均拒绝覆盖。恢复备份不会自动上传、不会定期创建；包含私密资料，建议使用加密磁盘并按需手动管理。若结果无法确认，先刷新检查手账及本地恢复备份，不要直接重复覆盖。空白线上手账也可使用完整 ZIP 恢复（最多 3 MiB、64 个附件文件，含缩略图），但不支持线上覆盖或合并。详见 [线上小型备份恢复](hosted-restore.md)；超过限制的备份请使用本地版或命令行。线上导出的完整 ZIP 可以导入本地。浏览器 ZIP 解压至一个新私密目录后，该目录也可直接作为 SNAPSHOT_DIR 校验及恢复。CLI 核对账本结构、完整校验清单、所有当前原图和缩略图的大小/哈希与可解码性、事件及媒体引用；额外文件（包括密码文件）或缺失文件都会拒绝，请使用仅含备份内容的新目录。恢复前核对成功不等于允许改动源文件；恢复中源内容变更、写入失败也会中止，不替换已有目标。大容量目录快照不受浏览器 128 MiB ZIP 总大小限制；账本和校验清单仍需 JSON 解析，工具按当前 Node 可用堆内存保守限制单次元数据读取，避免异常大文件耗尽内存。备份位置按真实路径检查，不允许通过符号链接写入代码仓库。命令行快照恢复只写入不存在的新本机目录，重新生成登录密码并独立授权智能体。ZIP 和快照本身含敏感健康资料，请保存在加密磁盘。不支持自动轮转密钥或自动上传备份。备份以清单生成时点为准。此后新记录属于下一份快照。

### 所有者逻辑导出（本地或生产）

备份命令默认连接本机 3000 端口。其他地址由受信任的进程注入 DAYFOLIO_URL、DAYFOLIO_PASSWORD，云端另需 DAYFOLIO_EMAIL。不要把值直接写在命令行。可选 FROM、TO 日期，单日两者相同。保存到新的私密或加密目录。明文导出包含健康资料和角色资料。

```sh
node scripts/backup.mjs export "$BACKUP_DIR" --confirm
node scripts/backup.mjs restore "$BACKUP_DIR"
node scripts/backup.mjs restore "$BACKUP_DIR" "$NEW_HOME" --confirm
DAYFOLIO_HOME="$NEW_HOME" PORT=3100 npm run local
```

导出包含 journal.json、按日期及区间的 Markdown、清单和按 UUID 命名的原始字节。重跑会核验并跳过已下载文件，内容冲突中止，续传粒度为单文件。恢复只接受本工具生成的可信备份，先检查日期、事件、重复、缺失和哈希，再写入不存在的新目录，重建缩略图。仅恢复当前内容，不带旧令牌、会话、审计或修订历史。删除线上数据不会自动删除备份。任意旧格式先在仓库外转换成协议，逐日核对来源，用脚本预检后发送。没有自动抓取个人聊天的功能。逻辑导出不是包含全部修订历史的物理快照。

### 本地完整快照和恢复（原图及缩略图）

先停止本机写入（确保快照期间不会修改账本或媒体），快照目录必须在仓库之外。此模式保留当前账本、修订历史、审计、幂等回执、目标、复盘、漫画、原图和缩略图，排除登录会话与智能体授权令牌。它不连接生产服务器。

```sh
node scripts/snapshot.mjs local "$DAYFOLIO_HOME" "$BACKUP_ROOT"
node scripts/snapshot.mjs verify "$SNAPSHOT_DIR"
node scripts/snapshot.mjs restore "$SNAPSHOT_DIR" "$NEW_HOME"
DAYFOLIO_HOME="$NEW_HOME" PORT=3100 npm run local
```

恢复至全新目录后重新生成本地登录密码、重新授权智能体。在命令成功退出前不要启动目标手账；异常中断可能留下未完成的新目录，应重新选择不存在的目录等命令成功之后才启动。建议保留两份独立私密备份并定期在空的临时实例演练恢复。生产完整定期快照与灾难恢复流程仍需独立设计和确认。勿将备份、原图、密钥或真实日志写入代码仓库。

## 生产部署与重新部署

这是可选的进阶模式，仅在需要手机外网访问或电脑关机后继续接收远程智能体的记录时使用。普通本地用户无需配置下列云服务。

连接池使用 Supabase 私有根证书时，将 [Supabase 根证书](https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt) 的完整 PEM 文本（保留换行）填入服务端环境变量 `SUPABASE_DB_CA`。未设置时使用系统默认信任链。两种配置均校验证书及主机名。

- 重新部署或搭建独立环境时，建立独立的 Supabase 项目。关闭注册，预建所有者邮箱密码账户。设置 OWNER_AUTH_USER_ID 为该账户 UUID。配置 [Supabase Auth](https://supabase.com/docs/guides/auth/server-side/creating-a-client) 对应项目 URL 和 publishable key。服务端登录后保留 HttpOnly Cookie，每次请求通过 getUser 和 UUID 校验并检查应用会话。会话过期需重登。
- 管理员运行 [迁移](../supabase/migrations/001_books.sql)，为 dayfolio_app 安全设置独立随机密码。使用参数化 SQL 向 journal.books 插入一行 owner_id，值为上述 UUID。DATABASE_URL 只使用该受限角色，使用支持证书验证的连接。单独运行 [RLS 正反测试](../supabase/tests.sql)。应用每次事务设置 owner 上下文。该数据库角色只能交给可信后端，持有连接串者能自行设置上下文。不要给前端或智能体。
- 配置 [私有 R2](https://developers.cloudflare.com/r2/api/s3/presigned-urls/)，禁止公开域名，精确来源 CORS 允许 PUT、GET、Content-Type。仅后端配置限定桶的读写密钥。临时对象前缀为所有者 UUID 加 /staging-，可配置仅该前缀一天过期。已签发的 GET 在 60 秒内仍可能有效。服务端图片处理需足够内存。达到 8 GB 时设置页面提醒。
- Vercel 选用 Next.js，设置 .env.example 中的云端项和 APP_ORIGIN（含 https，无尾斜杠）。不得设置 DAYFOLIO_LOCAL、DAYFOLIO_HOME 或 DAYFOLIO_PASSWORD。预览、生产使用独立库和桶。无数据库配置的生产实例拒绝写入。在 Vercel 项目 Settings → Functions → Function Regions 选择与 Supabase 数据库接近的单个区域（例如数据库位于悉尼 ap-southeast-2 时选 syd1），重新部署后检查实际区域；不要在通用仓库给所有用户硬编码区域。参见 [Vercel 区域配置](https://vercel.com/docs/functions/configuring-functions/region)。仅缓存公开的通用插画和图标，日记及私人图片始终保留 no-store。先测试未经授权访问、重放、撤销、上传和私桶，验证恢复后再迁移。回滚先停写、保全数据库和原图，再恢复兼容构建。不要将公开仓库接入含生产密钥的未受信任 PR。
- 当前单用户结构使用按所有者隔离的 JSONB，读取整册，写入时加行锁。限流在进程内，公网上线前需补充边缘限流、日志脱敏和容量监控。数据库与对象存储没有跨服务原子事务，失败时需核查孤立对象。 线上每个手账的有效 staging 签名 PUT 预留最多 32 个及 256 MiB，每个助手最多 8 个及 64 MiB；在账本行锁内原子计入已签名地址，签名锚定同一时间戳及 Content-Length/Content-Type，完成、去重、撤销或删除记录不会提前释放配额。旧格式记录/清理回执保守计入短暂宽限期。此限制只约束活跃签名能力数与预约容量，不代表总存储容量、实际流量、永久文件或重复 PUT 次数的上限；对象清理与总配额仍需独立设计。新环境未经验证前不要导入真实资料。

### Media commit and cleanup
Completion is retryable with the same upload ID during its original five-minute validity window. Original and thumbnail writes precede the journal commit, but staging bytes are not removed until the commit succeeds. Incomplete expired uploads are reconciled on later authenticated media operations in bounded batches (including partially written original/thumbnail objects). The private book stores pending cleanup receipts; these are deliberately excluded from portable backups. Older books load an empty queue without migration.

Owner-confirmed media deletion commits removal of diary references before deleting private object bytes. A 202 response with `ok: false, pending: true` indicates physical deletion is still pending, not completed; repeat the same owner-confirmed DELETE to retry. Later successful media operations also attempt up to ten due cleanup jobs. The queue is retained across process restart and transient storage failures. Owner deletion is not a backup operation.

Cloud staging cleanup waits until the presigned PUT deadline plus a grace period, to reduce the risk of a late upload recreating a staging object. This is not guaranteed to stop an already in-flight PUT; configure a short expiry lifecycle rule on the private bucket's staging-only prefix according to the deployment's storage policy. Do not apply expiry rules to final media. Without later media activity or a configured staging lifecycle, pending cleanup will not automatically progress. No real cloud bucket was changed by this implementation.
