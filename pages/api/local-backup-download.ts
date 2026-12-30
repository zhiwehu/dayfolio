import type { NextApiRequest, NextApiResponse } from "next";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  downloadLocalBackup,
  downloadCookieName,
  downloadCookiePath,
} from "../../lib/local-backup-download";
import {
  cookieName,
  fail,
  hash,
  local,
  origin,
  session,
  transaction,
} from "../../lib/store";

// App Router intentionally strips Content-Length from arbitrary Response
// objects. A local-only native Node response provides real transfer framing:
// a truncated stream cannot be reported as a completed ZIP by the browser.
export const config = {
  api: { bodyParser: false, responseLimit: false },
};
let minute = 0,
  requests = 0;
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  const abort = new AbortController();
  const disconnect = () => {
    if (!res.writableFinished) abort.abort();
  };
  req.once("aborted", disconnect);
  res.once("close", disconnect);
  res.setHeader("Cache-Control", "private, no-store, no-transform");
  try {
    if (!local || req.method !== "GET") fail(404, "route");
    if (
      req.headers.host !== new URL(origin).host ||
      (req.headers.origin !== undefined && req.headers.origin !== origin) ||
      req.headers.authorization !== undefined ||
      req.headers["sec-fetch-site"] !== "same-origin"
    )
      fail(403, "owner_only");
    const current = Math.floor(Date.now() / 60000);
    if (current !== minute) {
      minute = current;
      requests = 0;
    }
    if (++requests > 12) fail(429, "rate");
    // GET is only a same-origin browser download holding a server-generated
    // path-scoped HttpOnly ticket; arbitrary URL or body tokens are not accepted.
    if (
      Object.keys(req.query).length ||
      Number(req.headers["content-length"] || 0) !== 0 ||
      req.headers["transfer-encoding"]
    )
      fail(400, "invalid");
    const operation = req.cookies[downloadCookieName] || "";
    if (!/^[a-f0-9]{64}$/.test(operation)) fail(410, "backup_expired");
    const cookie = req.cookies[cookieName] || "";
    const response = await transaction(false, async (b) => {
      if (!(await session(b, cookie))) fail(401, "unauthorized");
      // Clear only a same-origin authenticated owner's short-lived cookie.
      // Server-side claim remains one-use regardless of client cookie handling.
      res.setHeader(
        "Set-Cookie",
        downloadCookieName +
          "=; Path=" +
          downloadCookiePath +
          "; Max-Age=0; HttpOnly; SameSite=Strict",
      );
      return downloadLocalBackup(operation, hash(cookie), abort.signal);
    });
    if (!response.body) fail(503, "backup_unavailable");
    for (const name of [
      "Content-Type",
      "Content-Disposition",
      "Content-Length",
      "Cache-Control",
      "Accept-Ranges",
    ]) {
      const value = response.headers.get(name);
      if (value) res.setHeader(name, value);
    }
    res.statusCode = 200;
    await pipeline(
      Readable.fromWeb(
        response.body as import("node:stream/web").ReadableStream,
      ),
      res,
    );
  } catch (error: any) {
    if (res.headersSent || res.destroyed) {
      if (!res.destroyed) res.destroy();
      return;
    }
    res.removeHeader("Content-Disposition");
    res.removeHeader("Content-Length");
    res.removeHeader("Content-Type");
    const status = error.safe ? error.status : 503;
    if (req.headers.accept?.includes("text/html")) {
      // Native form navigation errors need a readable result rather than raw JSON.
      const message =
        status === 410
          ? "下载已过期，请重新生成完整备份。"
          : status === 422
            ? "备份校验失败，未开始下载。请重新备份。"
            : status === 401 || status === 403
              ? "请重新登录并确认所有者身份。"
              : "备份暂时无法下载，请稍后重试。";
      res.status(status).setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(
        '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>手账备份</title><main style="max-width:32rem;margin:4rem auto;padding:1rem;font:1rem system-ui;line-height:1.6"><h1>完整备份</h1><p>' +
          message +
          '</p><p>没有保存此次备份文件。请勿使用不完整的下载。</p><a href="/settings#data">返回手账设置</a></main></html>',
      );
    } else
      res
        .status(status)
        .json({ error: { code: error.safe || "backup_unavailable" } });
  } finally {
    req.removeListener("aborted", disconnect);
    res.removeListener("close", disconnect);
  }
}
