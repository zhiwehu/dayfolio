import {
  createHash,
  randomBytes,
  randomUUID,
  scrypt,
  timingSafeEqual,
} from "node:crypto";
import { z } from "zod";

const metadata = z.strictObject({
  epoch: z.uuid().optional(),
  recovery: z
    .strictObject({
      salt: z.uuid(),
      digest: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .optional(),
  attempts: z
    .strictObject({
      until: z.number().int().nonnegative(),
      count: z.number().int().min(1).max(5),
    })
    .optional(),
});
export type LocalCredentialMetadata = z.infer<typeof metadata>;
export type LocalCredential =
  | { legacy: string; metadata: LocalCredentialMetadata }
  | { salt: string; digest: string; metadata: LocalCredentialMetadata };
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const equal = (a: string, b: string) =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const localHash = (password: string, salt: string) =>
  new Promise<Buffer>((resolve, reject) =>
    scrypt(
      password,
      salt,
      64,
      { N: 131072, r: 8, p: 1, maxmem: 192 * 1024 * 1024 },
      (err, key) => (err ? reject(err) : resolve(key)),
    ),
  );

// The private password file retains the historical hash prefix for launcher
// compatibility. Strictly validate optional metadata rather than ignoring it.
export function parseLocalCredential(raw: string): LocalCredential {
  const saved = raw.trim();
  if (!saved.startsWith("scrypt-v1$")) {
    if (!saved || saved.startsWith("scrypt-"))
      throw Error("invalid local credential");
    return { legacy: saved, metadata: {} };
  }
  const parts = saved.split("$"),
    [, salt, digest, encoded] = parts;
  if (
    (parts.length !== 3 && parts.length !== 4) ||
    !z.uuid().safeParse(salt).success ||
    !/^[A-Za-z0-9_-]{86}$/.test(digest) ||
    Buffer.from(digest, "base64url").toString("base64url") !== digest
  )
    throw Error("invalid local credential");
  let meta: LocalCredentialMetadata = {};
  if (parts.length === 4) {
    if (!encoded || encoded.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(encoded))
      throw Error("invalid local credential");
    const bytes = Buffer.from(encoded, "base64url");
    if (bytes.toString("base64url") !== encoded)
      throw Error("invalid local credential");
    meta = metadata.parse(JSON.parse(bytes.toString("utf8")));
    if (meta.attempts && !meta.recovery)
      throw Error("invalid local credential");
  }
  return { salt, digest, metadata: meta };
}
export async function credentialFor(
  password: string,
  meta: LocalCredentialMetadata = {},
) {
  const salt = randomUUID(),
    digest = (await localHash(password, salt)).toString("base64url");
  return { salt, digest, metadata: meta };
}
export function encodeLocalCredential(
  record: Exclude<LocalCredential, { legacy: string }>,
) {
  const parts = ["scrypt-v1", record.salt, record.digest];
  const meta = metadata.parse(record.metadata);
  if (Object.values(meta).some((v) => v !== undefined))
    parts.push(Buffer.from(JSON.stringify(meta)).toString("base64url"));
  return parts.join("$");
}
export async function verifyLocalPassword(
  record: LocalCredential,
  password: string,
) {
  if ("legacy" in record) return equal(hash(password), hash(record.legacy));
  return equal(
    (await localHash(password, record.salt)).toString("base64url"),
    record.digest,
  );
}
function normalize(code: string) {
  return code.trim().toUpperCase().replace(/^DF-/, "").replace(/[\s-]/g, "");
}
// 160 bits, copyable case-insensitive groups. Only salted hash is persisted.
export function newRecoveryCode() {
  const secret = randomBytes(20).toString("hex").toUpperCase(),
    salt = randomUUID();
  return {
    code: "DF-" + secret.match(/.{8}/g)!.join("-"),
    recovery: {
      salt,
      digest: hash("dayfolio-recovery:" + salt + ":" + secret),
    },
  };
}
export function checkRecoveryCode(
  recovery: NonNullable<LocalCredentialMetadata["recovery"]>,
  code: string,
) {
  const normalized = normalize(code);
  return (
    /^[A-F0-9]{40}$/.test(normalized) &&
    equal(
      hash("dayfolio-recovery:" + recovery.salt + ":" + normalized),
      recovery.digest,
    )
  );
}
export function attemptRecovery(meta: LocalCredentialMetadata, now: number) {
  const old = meta.attempts,
    current =
      old && old.until > now ? old : { until: now + 15 * 60_000, count: 0 };
  if (current.count >= 5) return null;
  return {
    ...meta,
    attempts: { until: current.until, count: current.count + 1 },
  };
}
