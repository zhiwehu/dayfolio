// Offline, read-only configuration syntax check. Never print values or errors
// from URL/JSON/PEM parsers: their messages can include private credentials.
import { X509Certificate } from "node:crypto";
import { isIP } from "node:net";
import { pathToFileURL } from "node:url";

export const required = [
  "APP_ORIGIN",
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
  "OWNER_AUTH_USER_ID",
  "DATABASE_URL",
  "R2_ACCOUNT_ID",
  "R2_ACCESS_KEY_ID",
  "R2_SECRET_ACCESS_KEY",
  "R2_BUCKET_NAME",
];

const uuid = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const placeholder =
  /^(?:your(?:[-_ ].*)?|replace(?:[-_ ].*)?|changeme|example|placeholder|<.*>|\[.*\])$/i;
const parse = (v) => {
  try {
    return new URL(v);
  } catch {
    return null;
  }
};
const ordinaryHost = (u) =>
  u &&
  !isIP(u.hostname.replace(/^\[|\]$/g, "")) &&
  u.hostname.includes(".") &&
  !/\.(?:localhost|local|internal|test|invalid|example)$/i.test(u.hostname);
const httpsOrigin = (v, trailingSlash) => {
  const u = parse(v);
  return ordinaryHost(u) &&
    u.protocol === "https:" &&
    !u.username &&
    !u.password &&
    !u.search &&
    !u.hash &&
    (v === u.origin || (trailingSlash && v === u.origin + "/"))
    ? u
    : null;
};
const secretShape = (v) =>
  !!v && v.length >= 16 && !/\s/.test(v) && !placeholder.test(v);
const publicKey = (v) => {
  if (/^sb_publishable_[A-Za-z\d_-]{12,}$/.test(v)) return true;
  if (!/^[A-Za-z\d_-]+\.[A-Za-z\d_-]+\.[A-Za-z\d_-]+$/.test(v)) return false;
  try {
    // Only a syntax/role-label check, NOT JWT signature or key validation.
    return (
      JSON.parse(Buffer.from(v.split(".")[1], "base64url")).role === "anon"
    );
  } catch {
    return false;
  }
};

export function checkHostedConfig(env) {
  const errors = [],
    warnings = [];
  const invalid = (name, reason) => errors.push({ name, reason });
  const warning = (name, reason) => warnings.push({ name, reason });
  const value = (name) => {
    const v = env[name];
    if (typeof v !== "string" || !v.trim() || placeholder.test(v)) {
      invalid(name, "missing");
      return null;
    }
    if (v !== v.trim()) {
      invalid(name, "spaces");
      return null;
    }
    return v;
  };
  const v = Object.fromEntries(required.map((name) => [name, value(name)]));

  if (v.APP_ORIGIN && !httpsOrigin(v.APP_ORIGIN, false))
    invalid("APP_ORIGIN", "https");
  const supa = v.NEXT_PUBLIC_SUPABASE_URL
    ? httpsOrigin(v.NEXT_PUBLIC_SUPABASE_URL, true)
    : null;
  if (v.NEXT_PUBLIC_SUPABASE_URL && !supa)
    invalid("NEXT_PUBLIC_SUPABASE_URL", "https");
  if (
    v.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY &&
    !publicKey(v.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY)
  )
    invalid("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "publicKey");
  if (
    v.OWNER_AUTH_USER_ID &&
    (!uuid.test(v.OWNER_AUTH_USER_ID) ||
      /^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(v.OWNER_AUTH_USER_ID))
  )
    invalid("OWNER_AUTH_USER_ID", "owner");
  if (v.DATABASE_URL) {
    const db = parse(v.DATABASE_URL);
    let user, pass;
    try {
      user = decodeURIComponent(db?.username ?? "");
      pass = decodeURIComponent(db?.password ?? "");
    } catch {
      // Never include the parser error.
    }
    if (
      !ordinaryHost(db) ||
      !["postgresql:", "postgres:"].includes(db.protocol) ||
      !db.pathname.slice(1) ||
      !!db.hash ||
      !pass ||
      placeholder.test(pass)
    )
      invalid("DATABASE_URL", "database");
    else {
      if (!/^dayfolio_app(?:\.[a-z0-9]+)?$/.test(user ?? ""))
        invalid("DATABASE_URL", "role");
      // The postgres.js driver supports query overrides to URL user/host/pass.
      // Restrict this beginner recipe to the ordinary URI fields and TLS mode.
      const params = [...db.searchParams.entries()];
      if (
        params.some(
          ([k, val]) =>
            k !== "sslmode" || !["verify-full", "require"].includes(val),
        ) ||
        params.length > 1
      )
        invalid("DATABASE_URL", "query");
      else if (db.searchParams.get("sslmode") === "require")
        warning("DATABASE_URL", "tls");
      const ref = supa?.hostname.match(/^([a-z0-9]+)\.supabase\.co$/)?.[1];
      const directRef = db.hostname.match(
        /^db\.([a-z0-9]+)\.supabase\.co$/,
      )?.[1];
      const poolerRef = user?.match(/^dayfolio_app\.([a-z0-9]+)$/)?.[1];
      if (
        ref &&
        ((directRef && directRef !== ref) ||
          (db.hostname.endsWith(".pooler.supabase.com") && poolerRef !== ref))
      )
        invalid("DATABASE_URL", "projectMismatch");
      else if (
        !ref ||
        (!directRef && !db.hostname.endsWith(".pooler.supabase.com"))
      )
        warning("DATABASE_URL", "projectManual");
    }
  }
  if (v.R2_ACCOUNT_ID && !/^[a-f\d]{32}$/i.test(v.R2_ACCOUNT_ID))
    invalid("R2_ACCOUNT_ID", "account");
  for (const name of ["R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"]) {
    if (v[name] && !secretShape(v[name])) invalid(name, "r2Key");
  }
  if (
    v.R2_BUCKET_NAME &&
    !/^[a-z\d][a-z\d-]{1,61}[a-z\d]$/.test(v.R2_BUCKET_NAME)
  )
    invalid("R2_BUCKET_NAME", "bucket");
  if (env.SUPABASE_DB_CA) {
    try {
      const certs =
        env.SUPABASE_DB_CA.match(
          /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g,
        ) ?? [];
      if (
        !certs.length ||
        env.SUPABASE_DB_CA.replace(
          /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g,
          "",
        ).trim()
      )
        throw Error("certificate");
      certs.forEach((cert) => new X509Certificate(cert));
    } catch {
      invalid("SUPABASE_DB_CA", "ca");
    }
  }
  if (
    env.UPLOAD_MAX_BYTES &&
    (!/^\d+$/.test(env.UPLOAD_MAX_BYTES) ||
      Number(env.UPLOAD_MAX_BYTES) < 1 ||
      Number(env.UPLOAD_MAX_BYTES) > 20971520)
  )
    invalid("UPLOAD_MAX_BYTES", "size");
  for (const name of [
    "DAYFOLIO_LOCAL",
    "DAYFOLIO_HOME",
    "DAYFOLIO_PASSWORD",
    "DAYFOLIO_DEMO",
    "DAYFOLIO_CONTAINER",
    "DAYFOLIO_DESKTOP_HELPER",
  ]) {
    if (env[name]) invalid(name, "local");
  }
  if (env.NODE_TLS_REJECT_UNAUTHORIZED === "0")
    invalid("NODE_TLS_REJECT_UNAUTHORIZED", "unsafeTls");
  if (
    Object.entries(env).some(
      ([name, val]) =>
        val &&
        name.startsWith("NEXT_PUBLIC_") &&
        /(?:DATABASE_URL|PASSWORD|SECRET|SERVICE_ROLE|R2_ACCESS_KEY)/i.test(
          name,
        ),
    )
  )
    invalid("NEXT_PUBLIC_*", "publicSecret");
  return { errors, warnings };
}

const messages = {
  missing: "Missing value (or placeholder). / 缺少实际值。",
  spaces: "Remove leading/trailing whitespace. / 去掉首尾空格。",
  https:
    "Use the exact HTTPS origin, without credentials or path. APP_ORIGIN has no trailing slash. / 使用准确 HTTPS 地址，不含账号、路径；APP_ORIGIN 不加尾斜杠。",
  publicKey:
    "Use Supabase publishable key or legacy anon key, never secret/service_role. / 只用 publishable 或旧 anon key，不用 secret/service_role。",
  owner:
    "Copy the owner user UUID from Supabase Auth Users. / 从 Supabase 用户列表复制所有者 UUID。",
  database:
    "Use an ordinary PostgreSQL URI with host, database and encoded password. / 填写标准数据库连接串，密码需 URL 编码。",
  role: "Use only dayfolio_app (shared pooler: dayfolio_app.<project-ref>). / 只使用受限 dayfolio_app 数据库角色。",
  query:
    "Remove extra URI parameters; only sslmode=verify-full (or existing require) is supported by this checklist. / 移除多余连接参数，只保留 sslmode。",
  tls: "Prefer sslmode=verify-full or omit it; Dayfolio supplies verified TLS explicitly. / 建议 verify-full 或省略，应用显式校验证书。",
  projectMismatch:
    "Auth project and database project do not match. / 登录项目和数据库项目不一致。",
  projectManual:
    "Nonstandard Supabase hostname: manually verify both belong to the same project. / 非标准域名，请手动确认登录和数据库属于同一项目。",
  account:
    "Use the R2 account ID, not account name or URL. / 使用 R2 Account ID，不是名称或网址。",
  r2Key:
    "Copy the generated R2 S3 access credentials (not a Cloudflare API bearer token). / 填写 R2 S3 访问凭据，而非普通 API token。",
  bucket: "Use valid private R2 bucket name. / 填写有效私有桶名称。",
  ca: "Paste complete PEM certificate text with actual line breaks, not a file path. / 使用完整 PEM 文本及真实换行，不是文件路径。",
  size: "Optional size is a positive integer up to 20971520 bytes. / 可选单文件上限为 1–20971520 字节。",
  local:
    "Remove local-only configuration from the hosted deployment. / 在线配置中删除本地专用变量。",
  unsafeTls:
    "Remove the TLS verification override. / 删除关闭 TLS 证书校验的设置。",
  publicSecret:
    "Do not publish private credentials using NEXT_PUBLIC_ variables. / 私密凭据不能放 NEXT_PUBLIC_ 变量。",
};

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const { errors, warnings } = checkHostedConfig(process.env);
  for (const { name, reason } of [...errors, ...warnings])
    console.log(
      `${errors.some((e) => e.name === name && e.reason === reason) ? "ERROR" : "CHECK"} ${name}: ${messages[reason]}`,
    );
  if (errors.length) {
    console.log("Fix the configuration above. / 请先修正以上配置。");
    process.exitCode = 1;
  } else
    console.log(
      "Configuration syntax OK; no connectivity, account, RLS or storage checks performed. / 格式通过，未连接云服务、验证账号、权限或存储。",
    );
}
