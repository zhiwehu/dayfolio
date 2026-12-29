import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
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
  sessions: [] as any[],
  requests: {} as Record<string, any>,
  media: [] as any[],
  characters: [] as any[],
  goals: [] as any[],
  history: [] as any[],
  periods: [] as any[],
  audit: [] as any[],
});
export type Book = ReturnType<typeof empty>;
let sql: ReturnType<typeof postgres> | undefined;
const lock = globalThis as typeof globalThis & { bookQueue?: Promise<void> };
export async function transaction(
  write: boolean,
  fn: (b: Book) => Promise<Response>,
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
      await fs.mkdir(root, { recursive: true, mode: 0o700 });
      const file = root + "/book.json";
      const b = await fs
        .readFile(file, "utf8")
        .then(JSON.parse)
        .catch((e) => {
          if (e.code === "ENOENT") return empty();
          throw e;
        });
      const out = await fn(b);
      if (write) {
        await fs.writeFile(file + ".tmp", JSON.stringify(b), { mode: 0o600 });
        await fs.rename(file + ".tmp", file);
      }
      return out;
    } finally {
      release();
    }
  }
  if (!owner || !env.DATABASE_URL || !origin.startsWith("https://"))
    fail(503, "unconfigured");
  sql ??= postgres(env.DATABASE_URL!, {
    prepare: false,
    ssl: env.SUPABASE_DB_CA
      ? { ca: env.SUPABASE_DB_CA, rejectUnauthorized: true }
      : "verify-full",
    max: 3,
  });
  return (await sql.begin(async (t) => {
    await t`select set_config('app.owner',${owner!},true)`;
    const [row] = write
      ? await t`select body from journal.books where owner_id=${owner!} for update`
      : await t`select body from journal.books where owner_id=${owner!}`;
    if (!row) fail(503, "owner_missing");
    const b = Object.assign(empty(), row.body);
    const out = await fn(b);
    if (write)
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
export async function login(email: string, password: string) {
  if (local) {
    if (
      !env.DAYFOLIO_PASSWORD ||
      hash(password) !== hash(env.DAYFOLIO_PASSWORD)
    )
      fail(401, "login_failed");
    return randomUUID() + randomUUID();
  }
  const { data, error } = await auth().auth.signInWithPassword({
    email,
    password,
  });
  if (error || data.user?.id !== owner || !data.session)
    fail(401, "login_failed");
  return data.session!.access_token;
}
export async function session(b: Book, key: string) {
  let s = b.sessions.find((s) => s.id === hash(key) && s.until > Date.now());
  if (!s) return false;
  if (!local) {
    const { data, error } = await auth().auth.getUser(key);
    if (error || data.user?.id !== owner) return false;
  }
  return true;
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
export function uploadURL(id: string, mime: string, size: number) {
  return getSignedUrl(
    client(),
    new PutObjectCommand({
      Bucket: bucket,
      Key: owner + "/staging-" + id,
      ContentType: mime,
      ContentLength: size,
    }),
    { expiresIn: 300, signableHeaders: new Set(["content-type"]) },
  );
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
