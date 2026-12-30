import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import {
  checkHostedConfig,
  required,
} from "../scripts/check-hosted-config.mjs";

const secret = "synthetic-private-marker-DO-NOT-PRINT";
const env = {
  APP_ORIGIN: "https://journal.example.org",
  NEXT_PUBLIC_SUPABASE_URL: "https://reference123.supabase.co",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:
    "sb_publishable_synthetic_fixture_123456",
  OWNER_AUTH_USER_ID: "61e191ba-bf77-483d-8080-99b545ace631",
  DATABASE_URL:
    "postgresql://dayfolio_app.reference123:" +
    secret +
    "@aws-0-us-west-1.pooler.supabase.com:6543/postgres?sslmode=require",
  R2_ACCOUNT_ID: "a".repeat(32),
  R2_ACCESS_KEY_ID: "a".repeat(32),
  R2_SECRET_ACCESS_KEY: secret,
  R2_BUCKET_NAME: "private-journal",
};
const jwt = (role) =>
  "eyJhbGciOiJIUzI1NiJ9." +
  Buffer.from(JSON.stringify({ role })).toString("base64url") +
  ".synthetic";
test("check supports pooler and direct connection conventions, publishable and legacy anon keys", () => {
  assert.deepEqual(checkHostedConfig(env), {
    errors: [],
    warnings: [{ name: "DATABASE_URL", reason: "tls" }],
  });
  assert.deepEqual(
    checkHostedConfig({
      ...env,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: jwt("anon"),
      DATABASE_URL:
        "postgres://dayfolio_app:encoded%40password@db.reference123.supabase.co:5432/postgres",
    }).errors,
    [],
  );
  assert.deepEqual(
    checkHostedConfig({
      ...env,
      NEXT_PUBLIC_SUPABASE_URL: "https://custom-db.example.org/",
      DATABASE_URL:
        "postgres://dayfolio_app:encoded%40password@custom-postgres.example.org/postgres?sslmode=verify-full",
    }).errors,
    [],
  );
});
test("missing, private/unsafe origins, privileged key/role, cross-project and local flags fail closed", () => {
  assert.deepEqual(
    checkHostedConfig({}).errors.map((e) => e.name),
    required,
  );
  for (const [name, val, reason] of [
    ["APP_ORIGIN", "https://journal.example.org/", "https"],
    ["APP_ORIGIN", "http://journal.example.org", "https"],
    ["APP_ORIGIN", "https://127.0.0.1", "https"],
    ["NEXT_PUBLIC_SUPABASE_URL", "https://host.example.org/auth/v1", "https"],
    ["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", jwt("service_role"), "publicKey"],
    [
      "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
      "sb_secret_" + secret,
      "publicKey",
    ],
    ["OWNER_AUTH_USER_ID", "not-an-id", "owner"],
    [
      "DATABASE_URL",
      env.DATABASE_URL.replace("dayfolio_app", "postgres"),
      "role",
    ],
    [
      "DATABASE_URL",
      env.DATABASE_URL.replace("reference123", "other"),
      "projectMismatch",
    ],
    ["DATABASE_URL", env.DATABASE_URL + "&user=postgres", "query"],
    [
      "DATABASE_URL",
      env.DATABASE_URL.replace("sslmode=require", "sslmode=disable"),
      "query",
    ],
    ["R2_ACCOUNT_ID", "not-an-account", "account"],
    ["R2_ACCESS_KEY_ID", "your-key", "missing"],
    ["R2_SECRET_ACCESS_KEY", "short", "r2Key"],
    ["R2_BUCKET_NAME", "Invalid_bucket", "bucket"],
    ["SUPABASE_DB_CA", secret, "ca"],
    ["UPLOAD_MAX_BYTES", "-1", "size"],
    ["NODE_TLS_REJECT_UNAUTHORIZED", "0", "unsafeTls"],
    ["DAYFOLIO_LOCAL", "1", "local"],
    ["DAYFOLIO_PASSWORD", secret, "local"],
    ["NEXT_PUBLIC_DATABASE_URL", secret, "publicSecret"],
  ]) {
    const errors = checkHostedConfig({ ...env, [name]: val }).errors;
    assert.ok(
      errors.some(
        (e) =>
          e.name ===
            name.replace("NEXT_PUBLIC_DATABASE_URL", "NEXT_PUBLIC_*") &&
          e.reason === reason,
      ),
      name,
    );
  }
});
test("real CLI only reports fixed labels, never values or parser exceptions", () => {
  for (const input of [
    env,
    {
      ...env,
      DATABASE_URL: "not-a-uri" + secret,
      R2_SECRET_ACCESS_KEY: " " + secret,
      SUPABASE_DB_CA: secret,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_secret_" + secret,
    },
  ]) {
    const result = spawnSync(
      process.execPath,
      ["scripts/check-hosted-config.mjs"],
      { env: input, encoding: "utf8" },
    );
    const out = result.stdout + result.stderr;
    assert.equal(result.status, input === env ? 0 : 1);
    for (const value of Object.values(input))
      assert.ok(!out.includes(value), "raw config value was logged");
    assert.ok(!out.includes(secret));
    assert.match(
      out,
      input === env ? /Configuration syntax OK/ : /Fix the configuration/,
    );
  }
});
test("both guide deploy buttons request only supported variable names, no values", () => {
  const example = readFileSync(".env.example", "utf8");
  for (const name of required)
    assert.match(example, new RegExp("^" + name + "=$", "m"));
  for (const path of ["docs/cloud-setup.md", "docs/cloud-setup.zh-CN.md"]) {
    const guide = readFileSync(path, "utf8");
    const url = new URL(
      guide.match(/https:\/\/vercel\.com\/new\/clone\?[^)\s]+/)[0],
    );
    assert.equal(
      url.searchParams.get("repository-url"),
      "https://github.com/zhiwehu/dayfolio",
    );
    assert.deepEqual(url.searchParams.get("env").split(","), required);
    assert.equal(url.searchParams.has("envDefaults"), false);
    assert.match(
      url.searchParams.get("envLink"),
      /^https:\/\/github\.com\/zhiwehu\/dayfolio\/blob\/main\/docs\/cloud-setup/,
    );
  }
});
