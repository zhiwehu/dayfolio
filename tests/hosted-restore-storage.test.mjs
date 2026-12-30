import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { hostedRestoreStorage } from "../lib/hosted-restore-storage.mjs";

test("conditional R2 command adapter never overwrites foreign bytes and verifies readback including ambiguous PUT", async () => {
  const owner = randomUUID(),
    job = randomUUID(),
    other = randomUUID(),
    name = randomUUID();
  const data = Buffer.from("synthetic image bytes");
  const sha256 = createHash("sha256").update(data).digest("hex");
  const file = { name, sha256, bytes: data.length, mime: "image/png" };
  const key = owner + "/" + name;
  const objects = new Map(),
    logs = [];
  let losePut = false,
    loseDelete = false;
  const client = {
    async send(command, options) {
      assert(options.abortSignal);
      const input = command.input,
        type = command.constructor.name;
      assert.equal(input.Key, key);
      assert.equal(input.Bucket, "synthetic");
      logs.push(type);
      if (type === "PutObjectCommand") {
        assert.equal(input.IfNoneMatch, "*");
        assert.equal(input.ContentType, file.mime);
        assert.equal(input.ContentLength, data.length);
        assert.equal(input.CacheControl, "private, no-store");
        assert.equal(input.Metadata["restore-job"], job);
        if (objects.has(key))
          throw Object.assign(Error("condition"), {
            $metadata: { httpStatusCode: 412 },
          });
        objects.set(key, {
          Metadata: input.Metadata,
          ContentLength: input.ContentLength,
          ContentType: input.ContentType,
          ETag: "synthetic-etag",
          data: Buffer.from(input.Body),
        });
        if (losePut) throw Error("connection lost after object commit");
        return {};
      }
      if (type === "HeadObjectCommand") {
        if (!objects.has(key))
          throw Object.assign(Error("missing"), {
            $metadata: { httpStatusCode: 404 },
          });
        const { data, ...meta } = objects.get(key);
        return meta;
      }
      if (type === "GetObjectCommand") {
        const obj = objects.get(key);
        assert.equal(input.IfMatch, obj.ETag);
        assert.equal(input.Range, "bytes=0-" + file.bytes);
        return {
          ...obj,
          ContentRange: "bytes 0-" + (file.bytes - 1) + "/" + file.bytes,
          Body: { transformToByteArray: async () => obj.data },
        };
      }
      if (type === "DeleteObjectCommand") {
        objects.delete(key);
        if (loseDelete) throw Error("delete acknowledgement lost");
        return {};
      }
      throw Error("Unexpected SDK request");
    },
  };
  const storage = hostedRestoreStorage(client, "synthetic", owner);
  losePut = true;
  await storage.putVerified(job, file, data);
  assert.equal(objects.size, 1);
  await storage.putVerified(job, file, data);
  assert.equal(objects.size, 1);
  await assert.rejects(
    () => storage.putVerified(job, { ...file, sha256: "a".repeat(64) }, data),
    /restore_integrity/,
  );
  const own = objects.get(key);
  objects.set(key, { ...own, Metadata: { "restore-job": other, sha256 } });
  await assert.rejects(
    () => storage.putVerified(job, file, data),
    /restore_media_conflict/,
  );
  await storage.removeOwned(job, file);
  assert.equal(objects.get(key).Metadata["restore-job"], other);
  objects.set(key, { ...own, data: Buffer.from("a".repeat(data.length)) });
  await assert.rejects(
    () => storage.removeOwned(job, file),
    /restore_media_conflict/,
  );
  assert(objects.has(key));
  objects.set(key, own);
  loseDelete = true;
  await assert.rejects(
    () => storage.removeOwned(job, file),
    /delete acknowledgement lost/,
  );
  assert.equal(objects.size, 0);
  await storage.removeOwned(job, file);
  assert.equal(objects.size, 0);
  assert(logs.includes("DeleteObjectCommand"));
});
