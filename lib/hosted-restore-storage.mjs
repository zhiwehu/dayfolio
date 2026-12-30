import { createHash } from "node:crypto";
import {
  PutObjectCommand,
  HeadObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";
import { hostedImportLimit } from "./hosted-restore.mjs";

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const sha = /^[a-f0-9]{64}$/;
const fail = (status, code) => {
  throw Object.assign(new Error(code), { status, safe: code });
};
const missing = (e) =>
  e?.$metadata?.httpStatusCode === 404 ||
  e?.name === "NoSuchKey" ||
  e?.name === "NotFound";
export function hostedRestoreStorage(client, bucket, owner) {
  if (!bucket || !uuid.test(owner || "")) fail(503, "unconfigured");
  const send = (command) =>
    client.send(command, { abortSignal: AbortSignal.timeout(20000) });
  const key = (job, f) => {
    if (
      !uuid.test(job) ||
      !uuid.test(f.name.replace(/-thumb$/, "")) ||
      !sha.test(f.sha256) ||
      !Number.isInteger(f.bytes) ||
      f.bytes <= 0 ||
      f.bytes > hostedImportLimit ||
      !["image/png", "image/jpeg", "image/webp", "image/heic"].includes(f.mime)
    )
      fail(422, "restore_integrity");
    return { Bucket: bucket, Key: owner + "/" + f.name };
  };
  async function head(params) {
    try {
      return await send(new HeadObjectCommand(params));
    } catch (e) {
      if (missing(e)) return null;
      throw e;
    }
  }
  const marked = (h, job, f) =>
    h?.Metadata?.["restore-job"] === job && h?.Metadata?.sha256 === f.sha256;
  async function verify(params, h, job, f) {
    if (
      !marked(h, job, f) ||
      h.ContentLength !== f.bytes ||
      h.ContentType !== f.mime ||
      !h.ETag
    )
      fail(409, "restore_media_conflict");
    const object = await send(
      new GetObjectCommand({
        ...params,
        IfMatch: h.ETag,
        Range: "bytes=0-" + f.bytes,
      }),
    );
    if (
      !marked(object, job, f) ||
      object.ContentLength !== f.bytes ||
      object.ETag !== h.ETag ||
      object.ContentType !== f.mime ||
      !object.Body
    )
      fail(409, "restore_media_conflict");
    if (
      object.ContentRange &&
      object.ContentRange !== "bytes 0-" + (f.bytes - 1) + "/" + f.bytes
    )
      fail(409, "restore_media_conflict");
    const bytes = Buffer.from(await object.Body.transformToByteArray());
    if (
      bytes.length !== f.bytes ||
      createHash("sha256").update(bytes).digest("hex") !== f.sha256
    )
      fail(409, "restore_media_conflict");
  }
  return {
    async putVerified(job, file, data) {
      const params = key(job, file);
      if (
        !Buffer.isBuffer(data) ||
        data.length !== file.bytes ||
        createHash("sha256").update(data).digest("hex") !== file.sha256
      )
        fail(422, "restore_integrity");
      try {
        await send(
          new PutObjectCommand({
            ...params,
            Body: data,
            ContentType: file.mime,
            ContentLength: file.bytes,
            CacheControl: "private, no-store",
            IfNoneMatch: "*",
            Metadata: { "restore-job": job, sha256: file.sha256 },
          }),
        );
      } catch {}
      const h = await head(params);
      if (!h) fail(503, "restore_storage");
      await verify(params, h, job, file);
    },
    async removeOwned(job, file) {
      const params = key(job, file),
        h = await head(params);
      if (!h || h.Metadata?.["restore-job"] !== job) return;
      await verify(params, h, job, file);
      // The calling transaction excludes all live media names under the
      // owner row lock, and no signed PUT can write these final keys.
      await send(new DeleteObjectCommand(params));
      if (await head(params)) fail(503, "restore_storage");
    },
  };
}
