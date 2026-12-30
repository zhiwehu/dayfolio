# Put your personal Dayfolio online

[简体中文](cloud-setup.zh-CN.md) · [Back to README](../README.md)

Choose this edition only if you want to record from your phone or an AI assistant when your computer is asleep. For ordinary use on a single computer, the desktop and Docker editions are easier and do not need any cloud account.

You need your own Vercel (website), Supabase (sign-in and journal) and Cloudflare R2 (private images) accounts. Each provider may require verification, billing setup or usage fees. **The button creates the application only.** It cannot manufacture accounts, create your private owner, initialize permissions or configure storage. Never use another person's credentials. This guide supports the existing managed provider architecture, not a public tunnel to local mode.

## 1. Decide your private site's address

Choose one permanent HTTPS address, for example `https://journal.example.org` (illustrative; use your own). Use the **same exact origin, without a trailing slash**, in Vercel, Supabase and R2. If you do not yet know the generated Vercel domain, import the GitHub repository as a new project in Vercel first, without giving it real credentials or journal data; an unconfigured app is not a usable journal. Confirm the assigned production domain in the project settings, then finish steps 2–4, enter the variables and redeploy. Do not assume a proposed project name guarantees its domain.

## 2. Prepare your sign-in and journal (Supabase)

- Create a **new dedicated project**. In [Authentication settings](https://supabase.com/docs/guides/auth/general-configuration) disable new-user sign-up and anonymous sign-in, enable email/password sign-in. In Authentication → Users create only your owner account with a strong unique password, and complete email confirmation (or create a confirmed user using the dashboard after verifying your own email). Save the password in your password manager. Copy the user's ID (UUID), not project/org ID. Under Auth URL configuration, use the permanent HTTPS Site URL and allow the exact `<origin>/login` redirect.
- Copy the project URL and [publishable API key](https://supabase.com/docs/guides/getting-started/api-keys) from the dashboard. A legacy anon key is also compatible. **Never put a Supabase secret or service-role key in a NEXT_PUBLIC variable.**
- Initialize the new database with [001_books.sql](../supabase/migrations/001_books.sql), which creates a private schema, row-level security and a limited application role. This is an administrator operation; do not run it against an existing unrelated database. Have a trusted project administrator help if needed. Only the restricted role belongs in the application connection string.

<details>
<summary>Database administrator steps (one time, on the new project)</summary>

Use Supabase's [verified-TLS psql connection guide](https://supabase.com/docs/guides/database/psql) to connect as the migration administrator to the new project with password prompt, certificate and hostname verification. From that psql session, run the migration once and insert exactly one owner row. Do not type database passwords in shell history, SQL files or dashboard query history. Use psql's [password command](https://www.postgresql.org/docs/current/app-psql.htm) to set a separate strong random password for `dayfolio_app`:

```text
\set ON_ERROR_STOP on
\i supabase/migrations/001_books.sql
\password dayfolio_app
\prompt 'Owner user UUID: ' owner
insert into journal.books(owner_id) values (:'owner'::uuid);
\i supabase/tests.sql
```

Run from the repository directory or provide actual file paths; no real data has been imported at this stage. Store the restricted password in your password manager. The RLS positive/negative checks roll back; if they fail, stop before deploying.

In the project's [Connect panel](https://supabase.com/docs/guides/database/connecting-to-postgres), get the serverless transaction-pooler connection format. Replace only the user (usually `dayfolio_app.<project-ref>` for the shared pooler), password (URL-encoded), and retain the exact project host, port and database. Direct connection may also work with the restricted `dayfolio_app` role, if the hosting network supports it. Never use the administrator `postgres` role. Download the Supabase CA if the pooler needs it; the app verifies TLS and hostname. The private PEM certificate text is optional when the system trust chain suffices; do not disable verification.

</details>

For account recovery and email changes, configure [custom SMTP](https://supabase.com/docs/guides/auth/auth-smtp). Keep **Confirm email** and **Secure email change** enabled; both old and new addresses should confirm a change. In Authentication → Emails, edit the separate [email templates](https://supabase.com/docs/guides/auth/auth-email-templates) for Reset password and Change email address. Each should include `{{ .Token }}`, explaining that the code belongs in the corresponding Dayfolio screen, not a confirmation link. Leave sign-in and sign-up templates unchanged. Test delivery before relying on recovery; provider defaults may be restricted to project team members. More detail in the [advanced guide](self-hosting.md#新旧邮箱验证码).

## 3. Create a private image bucket (Cloudflare)

Create a dedicated [R2 bucket](https://developers.cloudflare.com/r2/buckets/create-buckets/), leave all public URLs/domains disabled, and create a [bucket-scoped Object Read & Write S3-compatible credential](https://developers.cloudflare.com/r2/api/tokens/). Save the R2 account ID, S3 access key ID, secret access key and bucket name in your password manager. Do not use a broad account API token.

Configure [allowed browser origins (CORS)](https://developers.cloudflare.com/r2/buckets/cors/) on this bucket, replacing the illustrative origin with your exact site address:

```json
[
  {
    "AllowedOrigins": ["https://journal.example.org"],
    "AllowedMethods": ["GET", "PUT"],
    "AllowedHeaders": ["Content-Type"]
  }
]
```

Do not use wildcard origins or make the bucket public. If using a staging-only expiry rule, scope it to the actual owner's staging prefix only; do not set expiry on final photos/attachments. See [advanced hosting guide](self-hosting.md#生产部署与重新部署).

## 4. Deploy the application (Vercel)

After preparing everything above, use the [Deploy application on Vercel](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fzhiwehu%2Fdayfolio&env=APP_ORIGIN%2CNEXT_PUBLIC_SUPABASE_URL%2CNEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY%2COWNER_AUTH_USER_ID%2CDATABASE_URL%2CR2_ACCOUNT_ID%2CR2_ACCESS_KEY_ID%2CR2_SECRET_ACCESS_KEY%2CR2_BUCKET_NAME&envDescription=Prepare+your+private+Supabase+database%2C+confirmed+owner%2C+R2+bucket%2C+and+exact+HTTPS+origin+first.&envLink=https%3A%2F%2Fgithub.com%2Fzhiwehu%2Fdayfolio%2Fblob%2Fmain%2Fdocs%2Fcloud-setup.md) button to start a project from this repository. The button is based on the official [Deploy Button](https://vercel.com/docs/deploy-button) and asks for **names**, never embeds values in the link. Choose a private code repository for the copy. If you already created your Vercel project in step 1, enter these values directly in its Environment Variables settings instead.

| Variable | Where to obtain it |
| --- | --- |
| `APP_ORIGIN` | Exact final site HTTPS address, no trailing slash |
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Supabase publishable (or legacy anon) key |
| `OWNER_AUTH_USER_ID` | Supabase Auth owner user UUID |
| `DATABASE_URL` | Restricted dayfolio_app database URI |
| `R2_ACCOUNT_ID` | Cloudflare R2 account ID |
| `R2_ACCESS_KEY_ID` | Bucket-scoped S3 access key ID |
| `R2_SECRET_ACCESS_KEY` | Bucket-scoped S3 secret access key |
| `R2_BUCKET_NAME` | Dedicated private R2 bucket name |

Optional: `SUPABASE_DB_CA` (complete PEM with real line breaks), `UPLOAD_MAX_BYTES` (a smaller per-attachment byte limit, at most 20971520). See [.env.example](../.env.example); do not set local-only variables in hosted mode. Copy secret values directly from your password manager to [Vercel environment settings](https://vercel.com/docs/environment-variables/managing-environment-variables), not chat, screenshots, Git or command arguments. Keep production credentials out of development/preview and untrusted pull requests. Use separate services and origins to test preview. Select the function region closest to the database ([official guide](https://vercel.com/docs/functions/configuring-functions/region)); redeploy after changing settings.

### Optional local preflight (syntax only)

If you use Node 22+, the repository includes a read-only checker. It never sends a request, changes a setting, creates a resource or prints actual values. With test or authorized values already injected into your local process by a trusted password manager:

```sh
npm run cloud:check
```

It detects missing values, HTTPS origin problems, accidental public privileged keys, incorrect database role and common project mismatches, bad R2 names, malformed certificate text and local-only variables. It does **not** verify credentials, DNS, TLS certificates at the remote endpoint, database rows/RLS, storage permissions, CORS or deployment success. There is no need to export your real cloud settings to your computer just to run this optional check.

## 5. Prove it works before adding private records

- [ ] Exact final HTTPS domain opens the sign-in page. An unauthenticated browser cannot view journal or private media.
- [ ] Your own email/password work; unauthorized sign-in/pairing fails; reset email and logout work.
- [ ] From a test assistant, approve only its matching pairing request, make one **fictional** entry and add a non-personal test image. Refresh or reopen on phone; verify both.
- [ ] Download a complete test backup including that image. Test restoring into a separate empty compatible journal. Do not overwrite your real journal or enable automatic backups.
- [ ] Revoke the test assistant and verify it cannot record. Review provider charges and limits. Delete test material using normal owner controls, or use a separate test instance.

Only then start recording actual health details. A provider may be reachable but a wrong owner UUID, private bucket key, origin or RLS policy can still block recording. Use the [advanced guide](self-hosting.md) or seek a trusted administrator rather than broadening permissions or exposing local ports.

A genuinely automated cloud setup requires user-approved provider accounts, storage/billing decisions and owner identity initialization, plus a fresh deployment/recovery drill. This checked recipe does not claim that setup or a live provider test has already happened.
