import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import os from "node:os";
import postgres from "postgres";
import { createClient } from "@supabase/supabase-js";
import {
  S3Client,
  GetObjectCommand,
  PutObjectCommand,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { Day } from "./model";
import type { UploadReservation } from "./upload-reservations";
import { replacePrivateFile, withLocalBookLock } from "./local-book.mjs";
import {
  parseLocalCredential,
  credentialFor,
  encodeLocalCredential,
  verifyLocalPassword,
  newRecoveryCode,
  checkRecoveryCode,
  attemptRecovery,
} from "./local-credentials.ts";
import { hostedRestoreStorage } from "./hosted-restore-storage.mjs";
export const env = process.env,
  local =
    (env.NODE_ENV === "development" || env.DAYFOLIO_LOCAL === "1") &&
    !env.VERCEL &&
    !env.DATABASE_URL;
const root = path.resolve(
  env.DAYFOLIO_HOME || path.join(os.homedir(), ".dayfolio"),
);
export const origin = env.APP_ORIGIN || "http://127.0.0.1:3000",
  owner = env.OWNER_AUTH_USER_ID;
export const cookieName = local ? "df_" + new URL(origin).port : "df";
export const hash = (s: string | Buffer) =>
  createHash("sha256").update(s).digest("hex");
export const fail = (status: number, code: string): never => {
  throw Object.assign(new Error(code), { status, safe: code });
};
const empty = () => ({
  days: {} as Record<string, Day>,
  tokens: [] as any[],
  pairings: [] as {
    id: string;
    name: string;
    hash: string;
    expires: number;
    replace_grant_id?: string;
  }[],
  sessions: [] as any[],
  requests: {} as Record<string, any>,
  media: [] as any[],
  media_cleanup: [] as { key: string; after: number; deletion?: string }[],
  characters: [] as any[],
  goals: [] as any[],
  history: [] as any[],
  periods: [] as any[],
  audit: [] as any[],
});
export type Book = ReturnType<typeof empty> & {
  pairing_budget?: { until: number; count: number };
  upload_reservations?: UploadReservation[];
  local_auth_epoch?: string;
  hosted_restore?: Record<string, unknown>;
};
let sql: ReturnType<typeof postgres> | undefined;
function hostedSql() {
  if (!owner || !env.DATABASE_URL || !origin.startsWith("https://"))
    fail(503, "unconfigured");
  return (sql ??= postgres(env.DATABASE_URL!, {
    prepare: false,
    ssl: env.SUPABASE_DB_CA
      ? { ca: env.SUPABASE_DB_CA, rejectUnauthorized: true }
      : "verify-full",
    max: 3,
  }));
}

// Narrow hosted owner-media read: use the same RLS transaction and session
// verifier, but do not transfer the whole JSONB journal for every thumbnail.
// A single SELECT snapshots session and media together, just as the legacy read
// does. No caching, no storage permission changes, no extra identity trust.
export async function hostedMediaAccess(
  cookie: string,
  id: string,
  respond: () => Promise<Response>,
): Promise<Response | undefined> {
  if (local || !cookie) return undefined;
  return (await hostedSql().begin(async (t) => {
    await t`select set_config('app.owner',${owner!},true)`;
    const [row] = await t`select /* hosted_media_projection */
      jsonb_typeof(body) = 'object'
        and jsonb_typeof(coalesce(body->'sessions', '[]'::jsonb)) = 'array'
        and jsonb_typeof(coalesce(body->'media', '[]'::jsonb)) = 'array'
        and sessions.valid and media.valid as supported,
      sessions.matches as sessions,
      media.matches->0 as media
      from journal.books
      cross join lateral (
        select coalesce(bool_and(jsonb_typeof(item) = 'object'), true) as valid,
          coalesce(jsonb_agg(jsonb_build_object('id', item->'id', 'until', item->'until')
            order by ordinal) filter (where item->'id' = to_jsonb(${hash(cookie)}::text)), '[]'::jsonb) as matches
        from jsonb_array_elements(case when jsonb_typeof(body->'sessions') = 'array'
          then body->'sessions' else '[]'::jsonb end) with ordinality as s(item, ordinal)
      ) as sessions
      cross join lateral (
        select coalesce(bool_and(jsonb_typeof(item) = 'object'), true) as valid,
          jsonb_agg(jsonb_build_object('ready', item->'ready') order by ordinal)
            filter (where item->'id' = to_jsonb(${id}::text)) as matches
        from jsonb_array_elements(case when jsonb_typeof(body->'media') = 'array'
          then body->'media' else '[]'::jsonb end) with ordinality as m(item, ordinal)
      ) as media
      where owner_id=${owner!}`;
    if (!row) fail(503, "owner_missing");
    // Unknown/corrupt legacy shapes retain the existing authorization and
    // error behavior rather than being normalized into an allowed request.
    if (row.supported !== true || !Array.isArray(row.sessions))
      return undefined;
    if (!(await session({ sessions: row.sessions }, cookie)))
      fail(401, "unauthorized");
    // Preserve first matching entry and existing ready truthiness exactly.
    if (!row.media?.ready) fail(404, "missing");
    return respond();
  })) as Response | undefined;
}
const lock = globalThis as typeof globalThis & { bookQueue?: Promise<void> };
export async function transaction(
  write: boolean,
  fn: (b: Book) => Promise<Response>,
  skipUnchanged = false,
): Promise<Response> {
  if (local) {
    if (
      root === process.cwd() ||
      root.startsWith(process.cwd() + "/") ||
      !/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)
    )
      fail(503, "local_only");
    const prior = lock.bookQueue;
    let release!: () => void;
    lock.bookQueue = new Promise((r) => (release = r));
    await prior;
    try {
      return await withLocalBookLock(root, async () => {
        const file = root + "/book.json";
        const b = await fs
          .readFile(file, "utf8")
          .then((raw) => Object.assign(empty(), JSON.parse(raw)))
          .catch((e) => {
            if (e.code === "ENOENT") return empty();
            throw e;
          });
        // The recovery password file commits before the ledger. A crash between
        // them cannot authorize old sessions/grants even on a read-only request.
        const credential = await readLocalCredential();
        applyLocalEpoch(b, credential?.metadata.epoch);
        const before = skipUnchanged && write ? JSON.stringify(b) : undefined;
        const out = await fn(b);
        if (write) {
          const after = JSON.stringify(b);
          if (after !== before) await replacePrivateFile(file, after);
        }
        return out;
      });
    } finally {
      release();
    }
  }
  return (await hostedSql().begin(async (t) => {
    await t`select set_config('app.owner',${owner!},true)`;
    const [row] = write
      ? await t`select body from journal.books where owner_id=${owner!} for update`
      : await t`select body from journal.books where owner_id=${owner!}`;
    if (!row) fail(503, "owner_missing");
    const b = Object.assign(empty(), row.body);
    const before = skipUnchanged && write ? JSON.stringify(b) : undefined;
    const out = await fn(b);
    if (write && (before === undefined || before !== JSON.stringify(b)))
      await t`update journal.books set body=${t.json(b)} where owner_id=${owner!}`;
    return out;
  })) as Response;
}
function auth() {
  return createClient(
    env.NEXT_PUBLIC_SUPABASE_URL!,
    env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
}
const passwordFile = path.join(root, "password.txt");
// Every local mutation is serialized by the same cross-process book lock.
async function readLocalCredential() {
  const raw = await fs.readFile(passwordFile, "utf8").catch((e) => {
    if (e.code === "ENOENT") return null;
    throw e;
  });
  if (raw === null) return null;
  try {
    return parseLocalCredential(raw);
  } catch {
    return fail(503, "local_credentials_invalid");
  }
}
function applyLocalEpoch(b: Book, epoch?: string) {
  if (epoch === b.local_auth_epoch) return;
  b.sessions = [];
  for (const grant of b.tokens)
    if (!grant.revoked) {
      grant.revoked = true;
      grant.revoked_at = Date.now();
    }
  b.pairings = [];
  for (const medium of b.media)
    if (!medium.ready && medium.upload_id) medium.expires = 0;
  if (epoch) b.local_auth_epoch = epoch;
  else delete b.local_auth_epoch;
}
export function localRecoverySupported() {
  return (
    local &&
    env.DAYFOLIO_LOCAL === "1" &&
    /^http:\/\/127\.0\.0\.1:\d+$/.test(origin)
  );
}
function requireLocalRecovery() {
  if (!localRecoverySupported()) fail(404, "route");
}
export async function localRecoveryEnabled() {
  if (!localRecoverySupported()) return undefined;
  return !!(await readLocalCredential())?.metadata.recovery;
}
export async function generateLocalRecovery(password: string) {
  requireLocalRecovery();
  const record = await readLocalCredential();
  if (!record || !(await verifyLocalPassword(record, password)))
    return fail(401, "login_failed");
  const { code, recovery } = newRecoveryCode(),
    meta = { epoch: record.metadata.epoch, recovery };
  const next =
    "legacy" in record
      ? await credentialFor(password, meta)
      : { ...record, metadata: meta };
  await replacePrivateFile(passwordFile, encodeLocalCredential(next));
  return code;
}
export async function resetLocalPassword(
  b: Book,
  code: string,
  password: string,
) {
  requireLocalRecovery();
  const record = await readLocalCredential();
  if (!record || "legacy" in record || !record.metadata.recovery)
    return fail(400, "local_recovery_unavailable");
  const attempts = attemptRecovery(record.metadata, Date.now());
  if (!attempts) return fail(429, "local_recovery_rate");
  if (!checkRecoveryCode(record.metadata.recovery, code)) {
    await replacePrivateFile(
      passwordFile,
      encodeLocalCredential({ ...record, metadata: attempts }),
    );
    return fail(400, "invalid_local_recovery_code");
  }
  const epoch = randomUUID(),
    next = await credentialFor(password, { epoch });
  // Atomic replacement consumes the code and commits new password and epoch.
  await replacePrivateFile(passwordFile, encodeLocalCredential(next));
  applyLocalEpoch(b, epoch);
}
async function absent(file: string) {
  try {
    await fs.lstat(file);
    return false;
  } catch (e: any) {
    if (e.code === "ENOENT") return true;
    throw e;
  }
}
export async function localSetupAvailable() {
  return (
    localRecoverySupported() &&
    (await absent(passwordFile)) &&
    (await absent(path.join(root, "book.json")))
  );
}
export async function initializeLocalPassword(
  password: string,
  withRecovery = false,
) {
  if (!(await localSetupAvailable())) fail(409, "already_initialized");
  const generated = withRecovery ? newRecoveryCode() : undefined;
  const record = await credentialFor(
    password,
    generated ? { recovery: generated.recovery } : {},
  );
  const temp = passwordFile + "." + randomUUID();
  await fs.mkdir(root, { mode: 0o700, recursive: true });
  const file = await fs.open(temp, "wx", 0o600);
  try {
    try {
      await file.writeFile(encodeLocalCredential(record));
      await file.sync();
    } finally {
      await file.close();
    }
    if (!(await localSetupAvailable())) fail(409, "already_initialized");
    await fs.link(temp, passwordFile).catch((e) => {
      if (e.code === "EEXIST") fail(409, "already_initialized");
      throw e;
    });
    if (process.platform !== "win32") {
      const directory = await fs.open(root, "r");
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
    }
  } finally {
    await fs.rm(temp, { force: true });
  }
  return generated?.code;
}
async function matchesPassword(password: string) {
  const record = await readLocalCredential();
  return record ? verifyLocalPassword(record, password) : false;
}
export async function login(
  email: string,
  password: string,
  client = local ? null : auth(),
) {
  if (local) {
    if (!password || !(await matchesPassword(password)))
      fail(401, "login_failed");
    return randomUUID() + randomUUID();
  }
  const { data, error } = await client!.auth.signInWithPassword({
    email,
    password,
  });
  if (error || data.user?.id !== owner || !data.session)
    fail(401, "login_failed");
  return data.session!.access_token;
}
export async function session(b: Pick<Book, "sessions">, key: string) {
  let s = b.sessions.find((s) => s.id === hash(key) && s.until > Date.now());
  if (!s) return null;
  if (!local) {
    const { data, error } = await auth().auth.getUser(key);
    if (error || !data.user || data.user.id !== owner) return null;
    return { email: data.user.email, pending: data.user.new_email };
  }
  return { email: undefined, pending: undefined };
}

export async function changeAccount(
  email: string | undefined,
  current: string,
  change: { password: string } | { email: string },
) {
  const client = local ? null : auth();
  await login(email ?? "", current, client);
  if ("password" in change && change.password === current)
    fail(400, "same_password");
  if (!client) {
    if (!("password" in change)) return fail(400, "local_only");
    const record = await readLocalCredential();
    const next = await credentialFor(change.password, record?.metadata ?? {});
    await replacePrivateFile(passwordFile, encodeLocalCredential(next));
    return false;
  }
  if ("email" in change && change.email.toLowerCase() === email?.toLowerCase())
    fail(400, "same_email");
  const { data, error } = await client.auth.updateUser(
    "password" in change ? { ...change, current_password: current } : change,
    { emailRedirectTo: origin + "/login" },
  );
  if (error || !data.user || data.user.id !== owner)
    fail(error?.status === 429 ? 429 : 400, "update_failed");
  return (
    "email" in change &&
    data.user?.email?.toLowerCase() !== change.email.toLowerCase()
  );
}
// Supabase returns a message (no user/session) after the first of two confirmations.
export async function verifyEmailChange(
  identity: { email?: string; pending?: string } | null,
  target: string,
  side: "current" | "new",
  code: string,
) {
  if (
    local ||
    !identity?.email ||
    !identity.pending ||
    identity.pending.toLowerCase() !== target.toLowerCase()
  )
    return fail(409, "email_change_stale");
  const { data, error } = await auth().auth.verifyOtp({
    type: "email_change",
    email: side === "current" ? identity.email : identity.pending,
    token: code,
  });
  if (error) {
    if (error.status === 429) fail(429, "rate");
    if (error.status && error.status >= 500) fail(503, "unavailable");
    return fail(400, "invalid_email_code");
  }
  if (!data.user && !data.session) return true;
  if (
    !data.user ||
    data.user.id !== owner ||
    data.user.email?.toLowerCase() !== identity.pending.toLowerCase()
  )
    return fail(409, "email_change_stale");
  return false;
}
// Recovery uses the provider's purpose-bound one-time code, never a service key.
export async function requestPasswordRecovery(email: string) {
  if (local || !owner) return fail(404, "route");
  const { error } = await auth().auth.resetPasswordForEmail(email, {
    redirectTo: origin + "/login",
  });
  if (error?.status === 429) fail(429, "rate");
  if (error?.status && error.status >= 500) fail(503, "unavailable");
  // Deliberately give the same response whether an address exists or not.
}
export async function completePasswordRecovery(
  email: string,
  code: string,
  password: string,
) {
  if (local || !owner) return fail(404, "route");
  const client = auth();
  const { data, error } = await client.auth.verifyOtp({
    type: "recovery",
    email,
    token: code,
  });
  if (error?.status === 429) fail(429, "rate");
  if (error?.status && error.status >= 500) fail(503, "unavailable");
  if (
    error ||
    !data.session ||
    data.user?.id !== owner ||
    data.user.email?.toLowerCase() !== email.toLowerCase()
  )
    return fail(400, "invalid_recovery_code");
  const updated = await client.auth.updateUser({ password });
  if (updated.error?.status === 429) fail(429, "rate");
  if (updated.error || updated.data.user?.id !== owner)
    return fail(400, "recovery_update_failed");
  // Revocation of Dayfolio browser sessions is handled transactionally by the route.
  // Also revoke the provider refresh sessions, without returning recovery credentials.
  await client.auth.signOut({ scope: "global" }).catch(() => undefined);
}
const bucket = env.R2_BUCKET_NAME;
function client() {
  return new S3Client({
    region: "auto",
    endpoint: "https://" + env.R2_ACCOUNT_ID + ".r2.cloudflarestorage.com",
    credentials: {
      accessKeyId: env.R2_ACCESS_KEY_ID!,
      secretAccessKey: env.R2_SECRET_ACCESS_KEY!,
    },
    requestChecksumCalculation: "WHEN_REQUIRED",
  });
}
export function hostedRestoreObjects() {
  if (local) fail(404, "route");
  return hostedRestoreStorage(client(), bucket, owner);
}
export const max = Math.min(Number(env.UPLOAD_MAX_BYTES) || 20971520, 20971520);
export async function put(id: string, body: Buffer, mime: string) {
  if (local) return fs.writeFile(root + "/" + id, body, { mode: 0o600 });
  await client().send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: owner + "/" + id,
      Body: body,
      ContentType: mime,
      CacheControl: "private, no-store",
    }),
  );
}
// Used only for verified local restore. Never overwrite an existing attachment.
export async function putRestoredMedia(name: string, data: Buffer) {
  if (!local || !/^[0-9a-f-]{36}(-thumb)?$/.test(name))
    fail(400, "restore_file");
  const destination = path.join(root, name);
  const temp = path.join(root, ".restore-" + randomUUID());
  try {
    const file = await fs.open(temp, "wx", 0o600);
    try {
      await file.writeFile(data);
      await file.sync();
    } finally {
      await file.close();
    }
    try {
      await fs.link(temp, destination);
      if (process.platform !== "win32") {
        const directory = await fs.open(root, "r");
        try {
          await directory.sync();
        } finally {
          await directory.close();
        }
      }
      return true;
    } catch (err: any) {
      if (err.code !== "EEXIST") throw err;
      const meta = await fs.lstat(destination);
      if (
        !meta.isFile() ||
        meta.size !== data.length ||
        hash(await fs.readFile(destination)) !== hash(data)
      )
        fail(409, "restore_media_conflict");
      return false;
    }
  } finally {
    await fs.rm(temp, { force: true });
  }
}
// Owner recovery archives are local-only, never part of the journal or portable
// backup manifest. UUID names are generated here and may not be user paths.
const recoveryDir = path.join(root, ".pre-import-recovery");
const recoveryName =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.zip$/;
async function ensureRecoveryDir() {
  if (!local) fail(404, "route");
  await fs.mkdir(recoveryDir, { recursive: true, mode: 0o700 });
  const info = await fs.lstat(recoveryDir);
  if (!info.isDirectory() || info.isSymbolicLink())
    fail(503, "recovery_unavailable");
  await fs.chmod(recoveryDir, 0o700);
  if (process.platform !== "win32") {
    const directory = await fs.open(root, "r");
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  }
}
export async function requireRestoreCapacity(bytes: number) {
  if (!local) fail(404, "route");
  const stats = await fs.statfs(root, { bigint: true });
  if (BigInt(bytes) > stats.bavail * stats.bsize) fail(409, "restore_space");
}
export async function checkRestoredMedia(name: string, data: Buffer) {
  if (!local || !/^[0-9a-f-]{36}(-thumb)?$/.test(name))
    fail(400, "restore_file");
  const destination = path.join(root, name);
  try {
    const info = await fs.lstat(destination);
    if (
      !info.isFile() ||
      info.size !== data.length ||
      hash(await fs.readFile(destination)) !== hash(data)
    )
      fail(409, "restore_media_conflict");
    return true;
  } catch (e: any) {
    if (e.code === "ENOENT") return false;
    throw e;
  }
}
export async function readRecoveryMedia(name: string, limit: number) {
  if (!local || !/^[0-9a-f-]{36}(-thumb)?$/.test(name))
    fail(400, "restore_file");
  const handle = await fs.open(
    path.join(root, name),
    constants.O_RDONLY | constants.O_NOFOLLOW,
  );
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size <= 0 || info.size > limit)
      fail(422, "restore_integrity");
    const bytes = await handle.readFile();
    if (bytes.length !== info.size || bytes.length > limit)
      fail(422, "restore_integrity");
    return bytes;
  } finally {
    await handle.close();
  }
}
export async function saveLocalRecovery(bytes: Buffer) {
  await ensureRecoveryDir();
  const id = randomUUID();
  const file = path.join(recoveryDir, id + ".zip");
  await replacePrivateFile(file, bytes);
  const check = await fs.readFile(file);
  if (hash(check) !== hash(bytes)) fail(503, "recovery_unavailable");
  return id;
}
export async function listLocalRecovery() {
  await ensureRecoveryDir();
  const entries = await fs.readdir(recoveryDir, { withFileTypes: true });
  const valid = await Promise.all(
    entries
      .filter((e) => e.isFile() && recoveryName.test(e.name))
      .slice(0, 1000)
      .map(async (e) => {
        const info = await fs.lstat(path.join(recoveryDir, e.name));
        return {
          id: recoveryName.exec(e.name)![1],
          created_at: new Date(info.mtimeMs).toISOString(),
          bytes: info.size,
        };
      }),
  );
  return valid
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .slice(0, 20);
}
export async function readLocalRecovery(id: string, limit: number) {
  await ensureRecoveryDir();
  const name = id + ".zip";
  if (!recoveryName.test(name)) fail(400, "invalid");
  const file = await fs.open(
    path.join(recoveryDir, name),
    constants.O_RDONLY | constants.O_NOFOLLOW,
  );
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size <= 0 || info.size > limit)
      fail(422, "restore_integrity");
    return await file.readFile();
  } finally {
    await file.close();
  }
}
export async function read(id: string) {
  if (local) return fs.readFile(root + "/" + id);
  const r = await client().send(
    new GetObjectCommand({
      Bucket: bucket,
      Key: owner + "/" + id,
      Range: "bytes=0-" + max,
    }),
  );
  return Buffer.from(await r.Body!.transformToByteArray());
}
export async function remove(id: string) {
  if (local) return fs.rm(root + "/" + id, { force: true });
  await client().send(
    new DeleteObjectCommand({ Bucket: bucket, Key: owner + "/" + id }),
  );
}
export async function uploadURL(
  id: string,
  mime: string,
  size: number,
  issuedAt = Date.now(),
) {
  const signingDate = new Date(issuedAt);
  const value = await getSignedUrl(
    client(),
    new PutObjectCommand({
      Bucket: bucket,
      Key: owner + "/staging-" + id,
      ContentType: mime,
      ContentLength: size,
    }),
    {
      expiresIn: 300,
      signingDate,
      signableHeaders: new Set(["content-type", "content-length"]),
    },
  );
  // Refuse to expose a capability if the SDK no longer signs the declared
  // byte length/type or uses a different expiration. Pinning signingDate to
  // the ledger timestamp ensures reservations cannot expire before the URL.
  const params = new URL(value).searchParams;
  const headers = params.get("X-Amz-SignedHeaders")?.split(";") || [];
  const date = signingDate
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}Z$/, "Z");
  if (
    !headers.includes("content-length") ||
    !headers.includes("content-type") ||
    params.get("X-Amz-Expires") !== "300" ||
    params.get("X-Amz-Date") !== date
  )
    fail(503, "upload_signature");
  return value;
}
export function accessURL(id: string, download: boolean) {
  return getSignedUrl(
    client(),
    new GetObjectCommand({
      Bucket: bucket,
      Key: owner + "/" + id,
      ResponseCacheControl: "private, no-store",
      ResponseContentDisposition: download ? "attachment" : "inline",
    }),
    { expiresIn: 60 },
  );
}
