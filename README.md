# Dayfolio · 人生手账

个人单用户 PWA。按天浏览生活漫画、照片、事件、健康快照和复盘，独立查看跨日趋势。通过已授权的对话智能体记录。日记页只负责阅读，收到新事件后自动刷新。源码没有日记、测试库、人物照片或默认密码。

## 本机启动

Node.js 22.22 或兼容版本，npm。无需云账号、模型、云数据库或容器。

```sh
npm ci
npm run build
npm run local
```

打开 [本机手账](http://127.0.0.1:3000)。首次自动建立 ~/.dayfolio，密码在该目录 password.txt。目录权限 700，文件 600。可停止服务后换成自己保存的 12 位以上密码。已有会话最长 24 小时，换密码前先退出。不要将目录同步到公共云盘。开发热更新可用 npm run dev。改变端口或存储目录时用 PORT 和 DAYFOLIO_HOME。仅限回环地址。每个目录同时运行一个进程。Mac 休眠期间无法收取外部请求。

本地 book.json 和媒体文件独立于仓库，使用进程内串行写与临时文件原子替换。只在操作系统账户内隔离，未端到端加密。建议启用系统磁盘加密。不要把密码、日记或原图提交到 Git。演示目录和私人目录必须分离。DAYFOLIO_DEMO=1 仅显示演示标识，不造数据。

如已有演示库，运行 npm run demo 可在 [演示入口](http://127.0.0.1:3430) 打开独立的 ~/.dayfolio-demo。全新安装的演示库同样为空。密码在各自目录的 password.txt 中。任何登录和测试都不要复用个人常用密码。

## 记录与连接

头像 → 设置可管理长期和阶段目标、智能体连接和角色授权。支持体重、饮水、睡眠、有氧运动、力量训练、冥想。启动本机 MCP 工具使用 node scripts/agent.mjs，由 MCP 客户端提供密钥。详见 [智能体操作规范](docs/agent.md) 和 [OpenAPI](docs/openapi.yaml)。API 的日期基准为 Asia/Shanghai。角色授权与图片上传分别确认。HEIC 依赖部署机器的 libvips 解码能力，解码失败保留本地原件，不伪装成 JPEG。目标用于自我记录，不做临床评分。

## 备份及恢复

备份命令默认连接本机 3000 端口并从默认目录读取密码。其他地址由受信任的进程注入 DAYFOLIO_URL、DAYFOLIO_PASSWORD，云端另需 DAYFOLIO_EMAIL。不要把值直接写在命令行。可选 FROM、TO 日期，单日两者相同。保存到新的私密或加密目录。明文导出包含健康资料和角色资料。

```sh
node scripts/backup.mjs export "$BACKUP_DIR" --confirm
node scripts/backup.mjs restore "$BACKUP_DIR"
node scripts/backup.mjs restore "$BACKUP_DIR" "$NEW_HOME" --confirm
DAYFOLIO_HOME="$NEW_HOME" PORT=3100 npm run local
```

导出包含 journal.json、按日期及区间的 Markdown、清单和按 UUID 命名的原始字节。重跑会核验并跳过已下载文件，内容冲突中止，续传粒度为单文件。恢复只接受本工具生成的可信备份，先检查日期、事件、重复、缺失和哈希，再写入不存在的新目录，重建缩略图。仅恢复当前内容，不带旧令牌、会话、审计或修订历史。删除线上数据不会自动删除备份。任意旧格式先在仓库外转换成协议，逐日核对来源，用脚本预检后发送。没有自动抓取个人聊天的功能。

## 可选云部署

连接池使用 Supabase 私有根证书时，将 [Supabase 根证书](https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt) 的完整 PEM 文本（保留换行）填入服务端环境变量 `SUPABASE_DB_CA`。未设置时使用系统默认信任链。两种配置均校验证书及主机名。

- 建立独立的 Supabase 测试项目。关闭注册，预建所有者邮箱密码账户。设置 OWNER_AUTH_USER_ID 为该账户 UUID。配置 [Supabase Auth](https://supabase.com/docs/guides/auth/server-side/creating-a-client) 对应项目 URL 和 publishable key。服务端登录后保留 HttpOnly Cookie，每次请求通过 getUser 和 UUID 校验并检查应用会话。会话过期需重登。
- 管理员运行 [迁移](supabase/migrations/001_books.sql)，为 dayfolio_app 安全设置独立随机密码。使用参数化 SQL 向 journal.books 插入一行 owner_id，值为上述 UUID。DATABASE_URL 只使用该受限角色，使用支持证书验证的连接。单独运行 [RLS 正反测试](supabase/tests.sql)。应用每次事务设置 owner 上下文。该数据库角色只能交给可信后端，持有连接串者能自行设置上下文。不要给前端或智能体。
- 配置 [私有 R2](https://developers.cloudflare.com/r2/api/s3/presigned-urls/)，禁止公开域名，精确来源 CORS 允许 PUT、GET、Content-Type。仅后端配置限定桶的读写密钥。临时对象前缀为所有者 UUID 加 /staging-，可配置仅该前缀一天过期。已签发的 GET 在 60 秒内仍可能有效。服务端图片处理需足够内存。达到 8 GB 时设置页面提醒。
- Vercel 选用 Next.js，设置 .env.example 中的云端项和 APP_ORIGIN（含 https，无尾斜杠）。不得设置 DAYFOLIO_LOCAL、DAYFOLIO_HOME 或 DAYFOLIO_PASSWORD。预览、生产使用独立库和桶。无数据库配置的生产实例拒绝写入。仅缓存通用图标。先测试未经授权访问、重放、撤销、上传和私桶，验证恢复后再迁移。回滚先停写、保全数据库和原图，再恢复兼容构建。不要将公开仓库接入含生产密钥的未受信任 PR。
- 当前单用户结构使用按所有者隔离的 JSONB，读写整册并加行锁。限流在进程内，公网上线前需补充边缘限流、日志脱敏和容量监控。数据库与对象存储没有跨服务原子事务，失败时需核查孤立对象。未验证云端前不要导入真实资料。

## 验证

```sh
npm run check
npm run lint
npm run build
npx playwright install chromium
npm test
```

集成测试启动独立生产构建，在临时目录中按需生成随机消息和最小图片，结束后清理。测试不连接实际云端。参考 [需求评审](docs/01-review.md)、[界面设计](docs/02-design.md)、[技术规划](docs/03-plan.md)。
