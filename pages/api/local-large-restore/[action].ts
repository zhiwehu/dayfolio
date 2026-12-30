import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import {
  cookieName,
  fail,
  hash,
  local,
  login,
  origin,
  session,
  transaction,
} from "../../../lib/store";
import { restoreCounts, restoreFingerprint } from "../../../lib/backup-restore";
import { largeZipLimit } from "../../../lib/local-large-zip.mjs";
import {
  stageLargeRestore,
  canRestoreLargeFresh,
  claimLargeRestore,
  applyLargeFreshRestore,
  cleanupLargeRestore,
  releaseLargeRestore,
  cancelLargeRestore,
} from "../../../lib/local-large-restore";

export const config = { api: { bodyParser: false } };
const keys = z.string().regex(/^[a-f0-9]{64}$/);
let minute = 0;
const rate: Record<string, number> = {};
const summary = (b: unknown) => new Response(JSON.stringify(b));
async function smallJson(req: NextApiRequest) {
  if (req.headers["content-type"]?.split(";")[0] !== "application/json")
    fail(400, "invalid");
  if (Number(req.headers["content-length"] || 0) > 2048) fail(413, "size");
  const parts: Buffer[] = [];
  let total = 0;
  // These two requests contain only a tiny confirmation/cancel record. Do
  // not retain an unfinished local socket for the long ZIP upload deadline.
  const deadline = setTimeout(() => {
    if (!req.complete) req.destroy();
  }, 15000);
  deadline.unref();
  try {
    for await (const part of req) {
      const bytes = Buffer.from(part);
      total += bytes.length;
      if (total > 2048) fail(413, "size");
      parts.push(bytes);
    }
    try {
      return JSON.parse(Buffer.concat(parts).toString("utf8"));
    } catch {
      return fail(400, "invalid");
    }
  } finally {
    clearTimeout(deadline);
  }
}
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  res.setHeader("Cache-Control", "private, no-store");
  const abort = new AbortController();
  const disconnect = () => {
    if (!res.writableFinished) abort.abort();
  };
  req.once("aborted", disconnect);
  res.once("close", disconnect);
  const action = req.query.action;
  const deadline = setTimeout(() => {
    abort.abort();
    if (action === "preview" && !req.complete) req.destroy();
  }, 30 * 60000);
  deadline.unref();
  let staged: Awaited<ReturnType<typeof stageLargeRestore>> | undefined;
  let applied = false;
  const created: Parameters<typeof applyLargeFreshRestore>[2] = [];
  try {
    if (
      !local ||
      req.method !== "POST" ||
      typeof action !== "string" ||
      !["preview", "restore", "cancel"].includes(action) ||
      Object.keys(req.query).length !== 1
    )
      return fail(404, "route");
    if (
      req.headers.host !== new URL(origin).host ||
      req.headers.origin !== origin ||
      req.headers.authorization !== undefined ||
      req.headers["sec-fetch-site"] === "cross-site"
    )
      return fail(403, "owner_only");
    const currentMinute = Math.floor(Date.now() / 60000);
    if (currentMinute !== minute) {
      minute = currentMinute;
      for (const key of Object.keys(rate)) delete rate[key];
    }
    rate[action] = (rate[action] || 0) + 1;
    if (rate[action] > 12) return fail(429, "rate");
    const cookie = req.cookies[cookieName] || "",
      sessionHash = hash(cookie);
    // Authentication and destination snapshot are checked before accepting a
    // potentially large upload. No journal lock is held while bytes arrive.
    const check = async () => {
      const response = await transaction(false, async (b) => {
        if (!(await session(b, cookie))) fail(401, "unauthorized");
        if (!canRestoreLargeFresh(b)) fail(409, "restore_not_empty");
        return summary({
          destination: restoreFingerprint(b),
          current: restoreCounts(b),
        });
      });
      return response.json();
    };
    if (action === "preview") {
      if (req.headers["content-type"]?.split(";")[0] !== "application/zip")
        fail(400, "invalid");
      const size = Number(req.headers["content-length"]);
      if (!Number.isSafeInteger(size) || size <= 0 || size > largeZipLimit)
        fail(413, "restore_size");
      const before = await check();
      const stage = await stageLargeRestore(
        req,
        size,
        sessionHash,
        before.destination,
        abort.signal,
      );
      staged = stage;
      const after = await check();
      if (after.destination !== before.destination || abort.signal.aborted)
        fail(409, "restore_stale");
      // Stage remains private and expires; preview exposes counts, not diary data.
      staged = undefined;
      res.status(200).json({
        ...stage.archive.summary,
        stage_id: stage.operation,
        can_restore: true,
        destination: before.destination,
        current: after.current,
      });
      return;
    }
    const input = await smallJson(req);
    if (action === "cancel") {
      const { stage_id } = z.strictObject({ stage_id: keys }).parse(input);
      await transaction(false, async (b) => {
        if (!(await session(b, cookie))) fail(401, "unauthorized");
        return summary({ ok: true });
      });
      await cancelLargeRestore(stage_id, sessionHash);
      res.status(200).json({ ok: true });
      return;
    }
    const { stage_id, sha256, destination, password } = z
      .strictObject({
        stage_id: keys,
        sha256: keys,
        destination: keys,
        password: z.string().min(1).max(128),
        confirm: z.literal(true),
      })
      .parse(input);
    const response = await transaction(true, async (b) => {
      if (!(await session(b, cookie))) fail(401, "unauthorized");
      if (!canRestoreLargeFresh(b)) fail(409, "restore_not_empty");
      await login("", password);
      staged = claimLargeRestore(stage_id, sessionHash, sha256, destination, b);
      const receipt = await applyLargeFreshRestore(
        staged,
        b,
        created,
        abort.signal,
      );
      applied = true;
      return summary({ ok: true, ...receipt });
    });
    // transaction() has published the new ledger atomically before returning.
    const receipt = await response.json();
    if (staged) await releaseLargeRestore(staged).catch(() => {});
    staged = undefined;
    res.status(200).json(receipt);
  } catch (error: any) {
    if (staged && applied) {
      // A failed commit reply may mean the ledger rename actually happened.
      // Recheck under its lock; remove owned bytes only if the exact old empty
      // destination is still present. Otherwise preserve all possible references.
      const stage = staged;
      await transaction(false, async (b) => {
        if (
          canRestoreLargeFresh(b) &&
          restoreFingerprint(b) === stage.destination
        )
          await cleanupLargeRestore(stage, created);
        return summary({ ok: true });
      }).catch(() => {});
      error = { safe: "restore_uncertain", status: 503 };
    }
    if (staged) await releaseLargeRestore(staged).catch(() => {});
    if (res.destroyed || res.headersSent) return;
    const invalid = error instanceof z.ZodError;
    res.status(error.safe ? error.status : invalid ? 400 : 503).json({
      error: {
        code: error.safe || (invalid ? "invalid" : "restore_unavailable"),
      },
    });
  } finally {
    clearTimeout(deadline);
    req.removeListener("aborted", disconnect);
    res.removeListener("close", disconnect);
  }
}
