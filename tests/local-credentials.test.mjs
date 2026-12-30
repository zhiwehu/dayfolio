import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  parseLocalCredential,
  encodeLocalCredential,
  credentialFor,
  verifyLocalPassword,
  newRecoveryCode,
  checkRecoveryCode,
} from "../lib/local-credentials.ts";

test("legacy configured and bootstrap credentials remain valid; malformed metadata fails closed", async () => {
  const password = randomUUID(),
    wrong = randomUUID();
  assert(await verifyLocalPassword(parseLocalCredential(password), password));
  assert(!(await verifyLocalPassword(parseLocalCredential(password), wrong)));
  const normal = encodeLocalCredential(await credentialFor(password));
  assert.equal(normal.split("$").length, 3);
  assert(await verifyLocalPassword(parseLocalCredential(normal), password));
  assert(!(await verifyLocalPassword(parseLocalCredential(normal), wrong)));
  const invalid = [
    normal + "$",
    normal + "$not-json",
    normal +
      "$" +
      Buffer.from(JSON.stringify({ unknown: true })).toString("base64url"),
    normal +
      "$" +
      Buffer.from(
        JSON.stringify({ attempts: { until: 0, count: 1 } }),
      ).toString("base64url"),
    normal +
      "$" +
      Buffer.from(JSON.stringify({ epoch: "invalid" })).toString("base64url"),
    normal + "$e30$extra",
  ];
  for (const record of invalid)
    assert.throws(() => parseLocalCredential(record));
  const { code, recovery } = newRecoveryCode();
  const record = await credentialFor(password, { recovery });
  const serialized = encodeLocalCredential(record);
  assert(!serialized.includes(code));
  const parsed = parseLocalCredential(serialized);
  assert(checkRecoveryCode(parsed.metadata.recovery, code.toLowerCase()));
  assert(!checkRecoveryCode(parsed.metadata.recovery, wrong));
});
