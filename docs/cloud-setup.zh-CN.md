# 5 步把 Dayfolio 部署到自己的云端

[English](cloud-setup.md) · [返回首页](../README.zh-CN.md)

只有需要手机外网访问、电脑合盖后还想让 AI 助手继续记录时，才建议使用线上版。单台电脑使用，客户端或 Docker 更简单，无需注册云服务。

线上版需要你自己的 Vercel（网页）、Supabase（登录和手账数据库）、Cloudflare R2（私有图片）账号。各提供方可能要求身份/支付验证或产生费用。**部署按钮只创建网页应用**，不会代你注册账号、建立所有者、初始化数据库权限或存储。不要把本地版的端口直接暴露在公网。

## 1. 先确定自己的网站地址

例如 `https://journal.example.org` 仅为格式示例，实际使用你的域名。后面三个服务必须使用同一个地址，含 HTTPS、不带尾斜杠。如还不知道 Vercel 分配的域名，先在 Vercel 新建项目并导入本仓库，不填真实密钥、不导入日记；未配置的项目不是可用手账。查看分配的正式域名，完成第 2–4 步，填入变量后重新部署。不能假定项目名称等于最终域名。

## 2. 建立自己的登录账号和手账库（Supabase）

- 新建专用 Supabase 项目。在 [Authentication 配置](https://supabase.com/docs/guides/auth/general-configuration) 中关闭公开注册、匿名登录，启用邮箱密码登录。在 Users 中仅创建自己的所有者账户，设置独立强密码并完成邮箱确认（或先核实自己的邮箱，再由后台创建已确认用户）。密码保存到密码管理器。复制用户 ID（UUID），不是项目 ID。Auth URL Configuration 的 Site URL 填正式网站地址，允许精确的 `<网站地址>/login` 回跳地址。
- 从控制台复制项目 URL 和 [publishable key](https://supabase.com/docs/guides/getting-started/api-keys)（旧 anon key 也兼容）。**绝不能把 secret/service_role key 填入 NEXT_PUBLIC 变量。**
- 新数据库需一次性执行 [001_books.sql](../supabase/migrations/001_books.sql)，创建私有存储结构、行级权限以及受限的数据库账号。若你不熟悉数据库，请可信管理员协助，不要在其他现有数据库盲目执行。

<details>
<summary>给数据库管理员的一次性配置步骤</summary>

按照 Supabase 官方 [psql 连接教程](https://supabase.com/docs/guides/database/psql) 连接全新项目，用密码提示输入管理员密码并校验证书及主机名。进入 psql 后，在仓库目录执行以下命令（若目录不同，使用相应脚本路径）。不要将密码写到命令行、SQL 文件或控制台查询历史。[`\password`](https://www.postgresql.org/docs/current/app-psql.htm) 安全设置单独的随机应用密码：

```text
\set ON_ERROR_STOP on
\i supabase/migrations/001_books.sql
\password dayfolio_app
\prompt 'Owner user UUID: ' owner
insert into journal.books(owner_id) values (:'owner'::uuid);
\i supabase/tests.sql
```

此时没有导入真实记录。保存受限账号密码，行级权限正反向测试会回滚；测试失败时不要继续上线。

在项目 [Connect 面板](https://supabase.com/docs/guides/database/connecting-to-postgres) 获取适用于 Serverless 的事务连接池格式。将用户名改为受限账号（共享连接池通常为 `dayfolio_app.<project-ref>`），密码为其独立密码并进行 URL 编码，保留项目真实主机、端口和数据库名。若网络支持，也可使用受限账号 dayfolio_app 直接连接。绝不能使用 postgres 管理员连接串。连接池需要私有根证书时从 Supabase 下载 CA；应用校验证书及主机名，系统信任链足够时可不填私有 CA。不得关闭证书验证。

</details>

为了忘记密码和修改邮箱时能收到验证码，配置[自定义 SMTP](https://supabase.com/docs/guides/auth/auth-smtp)，并参考[验证码邮件模板](self-hosting.md#新旧邮箱验证码)分别设置找回密码和更换邮箱邮件。先用自己的受控邮箱验证投递，默认邮件服务可能只允许项目成员。

## 3. 建一个私有图片桶（Cloudflare）

创建专用 [R2 Bucket](https://developers.cloudflare.com/r2/buckets/create-buckets/)，保持公开网址和公开域名关闭。生成[只允许该桶 Object Read & Write 的 S3 兼容凭据](https://developers.cloudflare.com/r2/api/tokens/)，将 R2 Account ID、Access Key ID、Secret Access Key、桶名保存到密码管理器。不要用宽权限的账户通用 API token。

设置该桶的 [CORS](https://developers.cloudflare.com/r2/buckets/cors/)，将下方示例地址替换为第 1 步实际域名：

```json
[
  {
    "AllowedOrigins": ["https://journal.example.org"],
    "AllowedMethods": ["GET", "PUT"],
    "AllowedHeaders": ["Content-Type"]
  }
]
```

不要开放所有来源，不要把桶设为公开。可选临时对象到期规则仅用于该所有者真实 staging 前缀，不得让正常照片/附件过期删除。详见[高级部署说明](self-hosting.md#生产部署与重新部署)。

## 4. 部署网页（Vercel）

准备好以上内容后，点击 [在 Vercel 部署应用](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fzhiwehu%2Fdayfolio&env=APP_ORIGIN%2CNEXT_PUBLIC_SUPABASE_URL%2CNEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY%2COWNER_AUTH_USER_ID%2CDATABASE_URL%2CR2_ACCOUNT_ID%2CR2_ACCESS_KEY_ID%2CR2_SECRET_ACCESS_KEY%2CR2_BUCKET_NAME&envDescription=Prepare+your+private+Supabase+database%2C+confirmed+owner%2C+R2+bucket%2C+and+exact+HTTPS+origin+first.&envLink=https%3A%2F%2Fgithub.com%2Fzhiwehu%2Fdayfolio%2Fblob%2Fmain%2Fdocs%2Fcloud-setup.zh-CN.md)。这是基于官方 [Deploy Button](https://vercel.com/docs/deploy-button) 的应用部署入口，链接只带变量名，不带密钥；选择私有代码仓库保存副本。若第 1 步已创建项目，直接进入该项目的 Environment Variables 填写即可。

| 需要填的变量名 | 去哪里找 |
| --- | --- |
| `APP_ORIGIN` | 第 1 步最终 HTTPS 网站地址，无尾斜杠 |
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase 项目 URL |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Supabase publishable 或旧 anon key |
| `OWNER_AUTH_USER_ID` | Supabase Auth 所有者的用户 UUID |
| `DATABASE_URL` | dayfolio_app 受限账号连接串 |
| `R2_ACCOUNT_ID` | Cloudflare R2 Account ID |
| `R2_ACCESS_KEY_ID` | 该桶专用 S3 Access Key ID |
| `R2_SECRET_ACCESS_KEY` | 该桶专用 S3 Secret Access Key |
| `R2_BUCKET_NAME` | 专用私有桶名称 |

可选项：`SUPABASE_DB_CA`（完整 PEM 证书文本，保留真实换行）、`UPLOAD_MAX_BYTES`（更小的单附件字节限制，最大 20971520）。查看[变量示例](../.env.example)，不要填写本地专用变量。密钥从密码管理器直接填入 [Vercel 环境变量](https://vercel.com/docs/environment-variables/managing-environment-variables)，不能发到聊天、截屏、Git 或命令参数里。正式环境与预览环境使用独立的数据库和桶，不要让不受信任的 PR 接触正式环境密钥。[选择接近数据库的服务区域](https://vercel.com/docs/functions/configuring-functions/region)，修改后重新部署。

### 可选：本机格式检查

有 Node 22+ 的用户，可以在仓库目录、由可信密码管理器向进程提供测试或已授权的变量后运行：

```sh
npm run cloud:check
```

该工具仅检查格式，不向外部发请求，不创建资源、不修改设置、不显示任何实际变量值。可识别必填遗漏、网站地址错误、高权限公开 key、错误数据库账号、常见项目不一致、R2 格式、证书文本和误填的本地变量。**通过只是格式正确，不能证明账号、数据库权限、存储/CORS、远端 TLS 及部署正常。** 无需为了运行此可选工具而把真正的云密钥导出到电脑。

## 5. 上线后先试用，确认没问题再记真实日记

- [ ] 手机和电脑访问准确 HTTPS 网页，未登录不能看手账和私有图片。
- [ ] 自己的账号能登录，其他人无法访问；测试验证码找回、退出登录。
- [ ] 连接一个测试助手，本人核对配对编号授权，记一条虚构数据和一张非个人的测试图片。在手机刷新后核对记录与图片。
- [ ] 下载含图片的完整测试备份，到另一份空的兼容手账验证恢复。不覆盖真实手账，不自动开启长期备份。
- [ ] 撤销测试助手确认不再能记录，核对云服务用量/费用。通过正常的所有者操作删除测试内容，或保持独立测试环境。

这些都通过后，再开始写入真实健康数据。即使网页打开，所有者 UUID、私有桶权限、域名或数据库权限配置错误仍可能不能记录。可以参考[进阶自托管说明](self-hosting.md)，或交给可信管理员，不能通过放开权限或暴露本地端口解决。

真正的“一键云端部署”还需要经用户本人授权的提供方账号、计费与私有存储配置、所有者初始化以及新环境恢复演练；当前是更清晰的配置流程与应用部署入口，没有代你开通服务，也未进行实际云端部署验证。
