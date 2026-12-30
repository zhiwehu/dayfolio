import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { createHash } from "node:crypto";
import {
  agentRequest,
  RequestUnconfirmed,
  unconfirmedResult,
  terminalGrant,
} from "./agent-request.mjs";
import { realpath, stat, readFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import {
  directLoopbackTransport,
  localOrigin,
  readBounded,
} from "./local-transport.mjs";
import { resolve, basename, sep } from "node:path";
import { parseVersion } from "./release-version.mjs";
const env = process.env,
  rawBase = env.DAYFOLIO_URL || "http://127.0.0.1:3000",
  base =
    new URL(rawBase).protocol === "http:"
      ? localOrigin(rawBase)
      : new URL(rawBase).origin;
const localTransport = base.startsWith("http:")
  ? directLoopbackTransport(base)
  : undefined;
if (
  !env.DAYFOLIO_TOKEN ||
  !(/^http:\/\/127\.0\.0\.1:\d+$/.test(base) || base.startsWith("https://"))
)
  throw Error("Dayfolio requires a scoped token and HTTPS or loopback.");
const { version } = JSON.parse(
  await readFile(new URL("../package.json", import.meta.url), "utf8"),
);
parseVersion(version);
const server = new McpServer(
  { name: "dayfolio", version },
  {
    instructions: await readFile(
      new URL("../skills/dayfolio/SKILL.md", import.meta.url),
      "utf8",
    ),
  },
);
const id = z.uuid(),
  date = z.iso.date(),
  time = z.iso.datetime({ offset: true }),
  digest = (b) => createHash("sha256").update(b).digest("hex");
class Failure extends Error {}
let endedGrant;
async function request(path, data, method = data ? "POST" : "GET", key) {
  if (endedGrant) throw new Failure(endedGrant);
  let r, result;
  try {
    ({ response: r, result } = await agentRequest(base + "/api/v1/" + path, {
      method,
      headers: {
        Authorization: "Bearer " + env.DAYFOLIO_TOKEN,
        "Content-Type": "application/json",
        ...(key ? { "Idempotency-Key": key } : {}),
      },
      body: JSON.stringify(data),
      eventKey: key,
      eventCount: Array.isArray(data) ? data.length : 1,
      eventBatch: Array.isArray(data),
      ...(localTransport ? { transport: localTransport } : {}),
    }));
  } catch (error) {
    if (error instanceof RequestUnconfirmed)
      throw new Failure(JSON.stringify(unconfirmedResult(error.replaySafe)));
    throw error;
  }
  if (r.ok) return result;
  const err = result?.error;
  const terminal = terminalGrant(r.status, err?.code);
  const detail = JSON.stringify({
    status: r.status,
    code: err?.code,
    request_id: err?.request_id,
    ...(terminal
      ? {
          stop_sync: true,
          message:
            "Dayfolio 授权已失效。停止自动记录、复盘及重试，告知用户。请等待新的独立授权并重新启动连接；不得换用其他凭据继续写入。",
        }
      : {}),
  });
  if (terminal) endedGrant = detail;
  throw new Failure(detail);
}
function register(name, description, inputSchema, fn) {
  server.registerTool(name, { description, inputSchema }, async (args) => {
    try {
      return {
        content: [{ type: "text", text: JSON.stringify(await fn(args)) }],
      };
    } catch (e) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text:
              e instanceof Failure
                ? e.message
                : "操作未确认，请核对权限与文件后重试。",
          },
        ],
      };
    }
  });
}
const accuracy = z.enum(["measured", "reported", "estimated"]);
const payload = z.strictObject({
  volume_ml: z.number().positive().optional(),
  kg: z.number().positive().optional(),
  morning: z.boolean().optional(),
  duration_s: z.number().int().positive().optional(),
  action: z.string().optional(),
  training_type: z.enum(["aerobic", "strength", "other"]).optional(),
  session_id: z.string().optional(),
  distance_m: z.number().optional(),
  reps: z.number().optional(),
  sets: z.number().optional(),
  meal: z.enum(["早餐", "午餐", "晚餐", "加餐"]).optional(),
  stages: z
    .array(
      z.object({
        stage: z.enum(["deep", "light", "rem", "awake"]),
        duration_s: z.number(),
      }),
    )
    .optional(),
});
register(
  "record_message",
  "用户在对话中报告已经发生的事实时自动调用。不要记录计划、假设或重复回顾。输入稳定消息标识、上海日期、必要原话与各条结构化事实。未知时间填 null，饮水只写本次增量，生活和感受用空 payload。成功后核对回执，按最新 goal_progress（网页设置的目标为准，勿使用旧记忆）反馈本次相关目标。力量按明确动作次数 reps 累计。",
  {
    message_id: z.string().min(1).max(150),
    journal_date: date,
    received_at: time.optional(),
    events: z
      .array(
        z.object({
          kind: z.enum([
            "sleep",
            "weight",
            "water",
            "meal",
            "exercise",
            "reading",
            "meditation",
            "mood",
            "life",
            "note",
          ]),
          raw_text: z.string(),
          payload,
          precision: accuracy,
          occurred_at: time.nullable(),
        }),
      )
      .min(1)
      .max(100),
  },
  async ({ events, message_id, journal_date, received_at }) => {
    const source_system = env.DAYFOLIO_SOURCE || "mcp";
    const batch = events.map((e, i) => ({
      ...e,
      journal_date,
      received_at,
      source_system,
      source_type: "conversation",
      external_event_id: message_id + "-" + i,
    }));
    return request(
      "events",
      batch,
      "POST",
      digest(JSON.stringify([source_system, message_id])),
    );
  },
);
register(
  "check_connection",
  "只验证当前 Dayfolio 授权，返回授权编号、权限和到期时间。不读取或写入日记，不返回密钥。",
  {},
  () => request("connection"),
);
register(
  "check_day",
  "读回授权日期的汇总、目标对比 goal_progress、事件 ID 和版本。绘制漫画前读取 comic_brief，主人公为成年男性。",
  { journal_date: date },
  (a) => request("days/" + a.journal_date + "/summary"),
);
register(
  "correct_event",
  "仅在本人更正记录时调用。版本冲突必须核对，不强制覆盖。",
  {
    event_id: id,
    expected_revision: z.number().int(),
    raw_text: z.string(),
    payload,
    precision: accuracy,
  },
  ({ event_id, ...patch }) => request("events/" + event_id, patch, "PATCH"),
);
register(
  "write_review",
  "依据已核实事实整理当天复盘。使用 check_day 返回的 source_revision，并把 review_revision 作为 expected_review_revision；冲突不自动覆盖。",
  {
    journal_date: date,
    source_revision: z.number().int(),
    expected_review_revision: z.number().int().nonnegative().optional(),
    title: z.string(),
    daily_summary: z.string(),
    reflection: z.string(),
    next_steps: z.string(),
  },
  ({ journal_date, ...body }) =>
    request("days/" + journal_date + "/review", body),
);
register(
  "write_period",
  "保存已核实的周记或月记，最多 31 天。",
  { from: date, to: date, content: z.string() },
  (data) => request("periods", data),
);
register(
  "attach_image",
  "只处理用户已发送给当前智能体的图片。相对路径限定在专用附件目录内。照片和截图必须关联事件。不要转发给第三方。",
  {
    journal_date: date,
    filename: z.string(),
    kind: z.enum(["original_screenshot", "photo", "comic"]),
    event_ids: z.array(id).max(30),
    captured_at: time.optional(),
  },
  async ({ filename, event_ids, kind, journal_date, captured_at }) => {
    if (!env.DAYFOLIO_INBOX || (!event_ids.length && kind !== "comic"))
      throw new Failure("缺少专用附件目录或事件 ID");
    const dir = await realpath(env.DAYFOLIO_INBOX),
      path = await realpath(resolve(dir, filename)),
      file = await stat(path);
    if (
      dir === "/" ||
      !path.startsWith(dir + sep) ||
      !file.isFile() ||
      file.size > 20971520
    )
      throw new Failure("不支持的路径或大小");
    const mime_type = {
      png: "image/png",
      jpg: "image/jpeg",
      jpeg: "image/jpeg",
      webp: "image/webp",
      heic: "image/heic",
    }[path.split(".").at(-1).toLowerCase()];
    if (!mime_type) throw new Failure("不支持此文件格式");
    const bytes = await readBounded(createReadStream(path), 20971520);
    const m = await request("media/init", {
      journal_date,
      kind,
      captured_at,
      filename: basename(path),
      size: bytes.length,
      sha256: digest(bytes),
      source: env.DAYFOLIO_SOURCE || "mcp",
      mime_type,
    });
    // Local deployments cannot delegate a user's local image to any remote
    // object store. Require the exact server-issued same-origin staging ID.
    if (
      localTransport &&
      (!/^[A-Za-z0-9_-]{43}$/.test(m.upload_id || "") ||
        m.put_url !== base + "/api/v1/upload/" + m.upload_id)
    )
      throw new Failure("不可信的本机上传地址");
    const url = new URL(m.put_url);
    if (
      !localTransport &&
      url.origin !== base &&
      !(
        url.protocol === "https:" &&
        url.hostname.endsWith(".r2.cloudflarestorage.com")
      )
    )
      throw new Failure("不可信的上传地址");
    const uploadTransport = localTransport || fetch;
    const r = await uploadTransport(url, {
      method: "PUT",
      redirect: "error",
      headers: { "Content-Type": mime_type },
      body: bytes,
      signal: AbortSignal.timeout(60000),
    });
    if (localTransport && r.status === 401) {
      endedGrant = JSON.stringify({
        status: 401,
        code: "unauthorized",
        stop_sync: true,
        message:
          "Dayfolio 授权已失效。停止自动记录、复盘及重试，告知用户。请等待新的独立授权并重新启动连接；不得换用其他凭据继续写入。",
      });
      throw new Failure(endedGrant);
    }
    if (!r.ok) throw new Failure("待重试，附件上传未确认");
    const { media_id } = await request("media/" + m.media_id + "/complete", {
      upload_id: m.upload_id,
    });
    let revision;
    if (kind !== "comic")
      for (const eid of event_ids)
        revision = (await request("events/" + eid + "/media", { media_id }))
          .source_revision;
    return { media_id, source_revision: revision };
  },
);
register(
  "propose_character",
  "根据用户指定的文字设定提出漫画角色。只返回待确认版本，需本人在设置确认，未经授权不可使用。",
  { name: z.string(), description: z.string() },
  async (data) => {
    const c = await request("characters", { ...data, consent: false });
    return { character_version: c.version, approved: false };
  },
);
register(
  "register_comic",
  "用已核实事件登记以成年男性为主人公的漫画。仅通用插画可传空角色，肖像必须使用已批准版本。",
  {
    journal_date: date,
    media_id: id,
    character_version: id.nullable(),
    source_revision: z.number().int(),
    generation_source: z.string(),
    style: z.string(),
    panels: z
      .array(
        z.object({
          caption: z.string(),
          time: z.string(),
          linked_event_ids: z.array(id).min(1),
        }),
      )
      .min(1)
      .max(6),
  },
  ({ journal_date, ...body }) =>
    request("days/" + journal_date + "/comics", body),
);
register(
  "comic_pending",
  "生成失败时保留旧版并标记待更新。",
  { journal_date: date, source_revision: z.number().int() },
  ({ journal_date, ...body }) =>
    request("days/" + journal_date + "/comic-pending", body),
);
await server.connect(new StdioServerTransport());
