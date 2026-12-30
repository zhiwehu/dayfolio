import {
  drainCleanup,
  enqueueCleanup,
  pendingCleanup,
} from "../../../../lib/media-cleanup";
import { journalView } from "../../../../lib/journal-view";
import {
  reserveHostedUpload,
  uploadLifetimeMs,
} from "../../../../lib/upload-reservations";
import { NextRequest, NextResponse } from "next/server";
import {
  canRestore,
  parseBackup,
  importLimit,
  restoreFingerprint,
  restoreCounts,
  recoveryArchive,
} from "../../../../lib/backup-restore";
import { fullBackupManifest } from "../../../../lib/full-backup";
import {
  hostedImportLimit,
  hostedRestorePreview,
  authorizeHostedRestore,
  reserveHostedRestore,
  stageHostedRestore,
  cancelHostedRestore,
} from "../../../../lib/hosted-restore.mjs";
import {
  prepareLocalBackup,
  downloadCookieName,
  downloadCookiePath,
  downloadCookieMaxAge,
} from "../../../../lib/local-backup-download";
import { randomBytes, randomUUID as uuid } from "node:crypto";
import sharp from "sharp";
import { z } from "zod";
import {
  aggregate,
  displayTime,
  chronological,
  event,
  date,
  blank,
  today,
  shift,
  Entry,
  reviewVersion,
} from "../../../../lib/model";
import {
  cookieName,
  transaction,
  hash,
  origin,
  local,
  fail,
  login,
  initializeLocalPassword,
  generateLocalRecovery,
  resetLocalPassword,
  localRecoveryEnabled,
  localRecoverySupported,
  localSetupAvailable,
  changeAccount,
  verifyEmailChange,
  requestPasswordRecovery,
  completePasswordRecovery,
  session,
  read,
  put,
  putRestoredMedia,
  checkRestoredMedia,
  requireRestoreCapacity,
  saveLocalRecovery,
  listLocalRecovery,
  readLocalRecovery,
  remove,
  max,
  accessURL,
  hostedMediaAccess,
  hostedRestoreObjects,
  uploadURL,
} from "../../../../lib/store";
const json = (x: unknown) =>
  NextResponse.json(x, { headers: { "Cache-Control": "private, no-store" } });
const secret = () => randomBytes(32).toString("base64url");
const eventKey = (e: { source_system: string; external_event_id: string }) =>
  hash(
    JSON.stringify(["event_identity", e.source_system, e.external_event_id]),
  );
const scopes = [
  "journal:write",
  "journal:read-summary",
  "media:write",
  "journal:correct",
] as const;
const text = z.string().max(6000),
  rev = z.number().int().nonnegative();
const rate = new Map<string, number>();
const restoreTickets = new Map<
  string,
  {
    session: string;
    sha256: string;
    expires: number;
    overwrite?: boolean;
    destination?: string;
  }
>();
async function handle(r: NextRequest) {
  const request_id = uuid();
  try {
    const path = r.nextUrl.pathname.slice(8),
      [p, id, op, extra] = path.split("/"),
      method = r.method,
      get = method === "GET",
      post = method === "POST",
      q = r.nextUrl.searchParams;
    if (extra !== undefined) fail(404, "route");
    if (get && path === "health")
      return json({
        status: "ok",
        api_version: "1.0",
        skill: "/skill.md",
        openapi: "/openapi.yaml",
      });
    const bearer = r.headers.get("authorization"),
      cookie = r.cookies.get(cookieName)?.value || "";
    if (local && r.headers.get("host") !== new URL(origin).host)
      fail(403, "host");
    if (
      ((!get && !bearer && method !== "PUT") || r.headers.has("origin")) &&
      r.headers.get("origin") !== origin
    )
      fail(403, "origin");
    const importing = p === "backup" && id?.startsWith("import-");
    const rawImport =
      importing &&
      ["backup/import-preview", "backup/import-restore"].includes(path);
    if (
      importing &&
      (!post ||
        ![
          "backup/import-preview",
          "backup/import-authorize",
          "backup/import-restore",
          "backup/import-recovery-list",
          "backup/import-recovery",
          "backup/import-cancel",
        ].includes(path) ||
        (!local &&
          ["backup/import-recovery-list", "backup/import-recovery"].includes(
            path,
          )) ||
        (local && path === "backup/import-cancel"))
    )
      fail(404, "route");
    if (importing && (bearer || r.headers.get("origin") !== origin))
      fail(403, "owner_only");
    const localDownload = path === "backup/download-prepare";
    if (localDownload && (!local || !post)) fail(404, "route");
    if (
      localDownload &&
      (bearer ||
        r.headers.get("origin") !== origin ||
        r.headers.get("sec-fetch-site") === "cross-site")
    )
      fail(403, "owner_only");
    const sensitive =
      importing ||
      localDownload ||
      path === "backup/full" ||
      p === "account" ||
      p === "password-recovery" ||
      p === "local-recovery" ||
      path === "setup" ||
      p === "pairing";
    const k =
      Math.floor(Date.now() / 60000) +
      ":" +
      (p === "login"
        ? "login"
        : path === "pairing/start"
          ? path
          : p === "pairing"
            ? path + ":" + hash(bearer || cookie)
            : sensitive
              ? path
              : hash(bearer || cookie));
    if (rate.size > 2000) rate.clear();
    rate.set(k, (rate.get(k) || 0) + 1);
    if (rate.get(k)! > (p === "login" || sensitive ? 12 : 300))
      fail(429, "rate");
    if (
      Number(r.headers.get("content-length")) >
      (rawImport
        ? local
          ? importLimit
          : hostedImportLimit
        : method === "PUT"
          ? max
          : 512000)
    )
      fail(413, "size");
    const body = async (limit: number) => {
      const stream = r.body?.getReader(),
        parts: Buffer[] = [];
      let n = 0;
      while (stream) {
        const { done, value } = await stream.read();
        if (done) break;
        n += value.length;
        if (n > limit) {
          await stream.cancel();
          fail(413, "size");
        }
        parts.push(Buffer.from(value!));
      }
      return Buffer.concat(parts);
    };
    const input =
      !get && method !== "PUT" && !rawImport
        ? JSON.parse(
            (await body(p === "pairing" ? 2048 : 512000)).toString() || "{}",
          )
        : {};
    // Hosted restore is deliberately a separate owner-only two-transaction
    // protocol. Commit the durable reservation before object writes; never
    // remove staged bytes on an ambiguous DB commit or HTTP response.
    if (importing && !local) {
      if (!cookie || r.headers.get("sec-fetch-site") === "cross-site")
        fail(403, "owner_only");
      const authenticated = async (
        b: Parameters<Parameters<typeof transaction>[1]>[0],
      ) => {
        const identity = await session(b, cookie);
        if (!identity) fail(401, "unauthorized");
        return identity!;
      };
      const archiveFromBody = async () => {
        const bytes = await body(hostedImportLimit);
        try {
          return await parseBackup(bytes);
        } catch {
          return fail(422, "restore_integrity");
        }
      };
      const sessionHash = hash(cookie);
      if (path === "backup/import-preview")
        return await transaction(false, async (b) => {
          await authenticated(b);
          return json(
            hostedRestorePreview(
              b,
              await archiveFromBody(),
              Date.now(),
              sessionHash,
            ),
          );
        });
      if (path === "backup/import-authorize") {
        const parsed = z
          .strictObject({
            sha256: z.string().regex(/^[a-f0-9]{64}$/),
            ticket: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
            password: z.string().min(1).max(128),
            confirm: z.literal(true),
          })
          .parse(input);
        return await transaction(true, async (b) => {
          const identity = await authenticated(b);
          await login(identity.email || "", parsed.password);
          return json(
            authorizeHostedRestore(b, {
              session: sessionHash,
              ticket: parsed.ticket,
              sha256: parsed.sha256,
            }),
          );
        });
      }
      if (path === "backup/import-cancel") {
        const parsed = z
          .strictObject({
            password: z.string().min(1).max(128),
            confirm: z.literal(true),
          })
          .parse(input);
        return await transaction(true, async (b) => {
          const identity = await authenticated(b);
          await login(identity.email || "", parsed.password);
          return json(await cancelHostedRestore(b, hostedRestoreObjects()));
        });
      }
      if (path === "backup/import-restore") {
        const ticket = z
          .string()
          .regex(/^[A-Za-z0-9_-]{43}$/)
          .parse(r.headers.get("x-dayfolio-import-ticket"));
        let archive: Awaited<ReturnType<typeof parseBackup>> | undefined;
        const reserved = await transaction(true, async (b) => {
          await authenticated(b);
          archive = await archiveFromBody();
          return json(
            reserveHostedRestore(
              b,
              { session: sessionHash, ticket, sha256: archive.summary.sha256 },
              archive,
            ),
          );
        });
        const result = await reserved.json();
        if (result.completed) return json(result.receipt);
        if (!archive) fail(422, "restore_integrity");
        const prepared = archive!;
        // Independently recheck the browser session and empty destination
        // after the reservation commit; a concurrent writer wins and this fails.
        return await transaction(true, async (b) => {
          await authenticated(b);
          return json(
            await stageHostedRestore(
              b,
              { session: sessionHash, ticket, sha256: prepared.summary.sha256 },
              prepared,
              hostedRestoreObjects(),
            ),
          );
        });
      }
      return fail(404, "route");
    }
    const startSchema = z.strictObject({
      name: z
        .string()
        .trim()
        .min(1)
        .max(60)
        .refine((v) => !/\p{C}/u.test(v)),
      credential_hash: z.string().regex(/^[a-f0-9]{64}$/),
      replace_grant_id: z.uuid().optional(),
    });
    const approveSchema = z.strictObject({
      id: z.uuid(),
      replace_grant_id: z.uuid().optional(),
    });
    let startData: z.infer<typeof startSchema> | undefined;
    // Local and hosted pairing use the same independently generated bearer.
    // Public starts never carry a cookie or bearer; exact Origin is required
    // even for non-browser agents. Browser requests from other sites are rejected.
    if (p === "pairing") {
      if (
        !post ||
        ![
          "pairing/start",
          "pairing/status",
          "pairing/approve",
          "pairing/deny",
        ].includes(path)
      )
        fail(404, "route");
      if (
        r.headers.get("origin") !== origin ||
        r.headers.get("sec-fetch-site") === "cross-site"
      )
        fail(403, "origin");
      if (path === "pairing/start") {
        if (bearer || r.headers.has("cookie")) fail(403, "origin");
        startData = startSchema.parse(input);
        if (local && startData.replace_grant_id) fail(400, "invalid");
      }
      if (path === "pairing/status") {
        if (
          !(local
            ? bearer?.startsWith("Bearer ")
            : /^Bearer [A-Za-z0-9_-]{43}$/.test(bearer || "")) ||
          r.headers.has("cookie")
        )
          fail(403, "agent_only");
        z.strictObject({ id: z.uuid() }).parse(input);
      }
      if (path === "pairing/approve" || path === "pairing/deny") {
        if (bearer) fail(403, "scope");
        if (!cookie) fail(401, "unauthorized");
        if (path === "pairing/approve") approveSchema.parse(input);
        else z.strictObject({ id: z.uuid() }).parse(input);
      }
      if (local && (await localSetupAvailable())) fail(409, "not_initialized");
    }
    // First setup exists only on the local loopback deployment.
    if (path === "setup") {
      if (!local || !post) fail(404, "route");
      if (bearer || r.headers.get("origin") !== origin) fail(403, "origin");
    }
    // Offline recovery accepts only the explicit local loopback deployment.
    if (p === "local-recovery") {
      if (
        !localRecoverySupported() ||
        !post ||
        !["local-recovery/generate", "local-recovery/complete"].includes(path)
      )
        fail(404, "route");
      if (
        bearer ||
        r.headers.get("origin") !== origin ||
        r.headers.get("sec-fetch-site") === "cross-site"
      )
        fail(403, "origin");
      if (path === "local-recovery/complete") {
        const { code, password } = z
          .strictObject({
            code: z.string().min(1).max(100),
            password: z
              .string()
              .min(12)
              .max(128)
              .refine((v) => v === v.trim()),
          })
          .parse(input);
        return await transaction(true, async (b) => {
          await resetLocalPassword(b, code, password);
          const out = json({ ok: true });
          out.cookies.delete(cookieName);
          return out;
        });
      }
      if (!cookie) fail(401, "unauthorized");
    }
    // Password recovery is deliberately public but same-origin only, never agent-authenticated.
    if (p === "password-recovery") {
      if (
        !post ||
        local ||
        !["password-recovery/request", "password-recovery/complete"].includes(
          path,
        )
      )
        fail(404, "route");
      if (bearer || r.headers.get("origin") !== origin) fail(403, "origin");
      if (path === "password-recovery/request") {
        const { email } = z
          .strictObject({ email: z.email().max(254) })
          .parse(input);
        await requestPasswordRecovery(email);
        return json({ ok: true });
      }
      const { email, code, password } = z
        .strictObject({
          email: z.email().max(254),
          code: z.string().regex(/^[0-9]{6,10}$/),
          password: z
            .string()
            .min(12)
            .max(128)
            .refine((v) => v === v.trim()),
        })
        .parse(input);
      return await transaction(true, async (b) => {
        await completePasswordRecovery(email, code, password);
        b.sessions = [];
        const out = json({ ok: true });
        out.cookies.delete(cookieName);
        return out;
      });
    }
    // Only the ordinary hosted owner-cookie thumbnail/original access path
    // gets the narrow projection. All other requests keep the legacy checks.
    if (
      !local &&
      get &&
      bearer === null &&
      cookie &&
      p === "media" &&
      op === "access" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
        id,
      ) &&
      [...q.keys()].every((name) => name === "thumb" || name === "download")
    ) {
      const response = await hostedMediaAccess(cookie, id, async () =>
        NextResponse.redirect(
          await accessURL(
            id + (q.has("thumb") ? "-thumb" : ""),
            q.has("download"),
          ),
          { headers: { "Cache-Control": "private,no-store" } },
        ),
      );
      if (response) return response;
    }
    const write =
      !get &&
      path !== "backup/full" &&
      !localDownload &&
      path !== "pairing/status" &&
      path !== "backup/import-authorize" &&
      path !== "backup/import-preview" &&
      path !== "backup/import-recovery-list" &&
      path !== "backup/import-recovery";
    let mediaCleanupDue = false;
    const runTransaction = (
      w: boolean,
      fn: Parameters<typeof transaction>[1],
    ) => transaction(w, fn, path === "pairing/start" && !local);
    const result = await runTransaction(write, async (b) => {
      const now = Date.now();
      if (path === "pairing/start") {
        if (bearer || cookie || r.headers.get("origin") !== origin)
          fail(403, "origin");
        const data = startData ?? fail(400, "invalid");
        b.pairings = b.pairings.filter((p) => p.expires > now);
        if (
          b.tokens.some(
            (t) =>
              t.hash === data.credential_hash ||
              (local &&
                !t.revoked &&
                t.expires > now &&
                t.name.trim() === data.name),
          )
        )
          fail(409, local ? "active_grant" : "pairing_unavailable");
        const old = b.pairings.find((p) => p.hash === data.credential_hash);
        if (old) {
          if (
            old.name !== data.name ||
            old.replace_grant_id !== data.replace_grant_id
          )
            fail(409, "pairing_conflict");
          return json({
            id: old.id,
            status: "pending",
            expires: old.expires,
          });
        }
        if (b.pairings.length >= 10) fail(429, "pairing_limit");
        // This cap is persistent across workers/cold starts and survives denial
        // or approval; only new accepted requests consume it. The owner row lock
        // serializes competing starts. No growing rate-limit map in the ledger.
        if (!local) {
          const budget = b.pairing_budget;
          if (budget && budget.until > now && budget.count >= 10)
            fail(429, "pairing_limit");
          b.pairing_budget =
            budget && budget.until > now
              ? { until: budget.until, count: budget.count + 1 }
              : { until: now + 5 * 60000, count: 1 };
        }
        const pending = {
          id: uuid(),
          name: data.name,
          hash: data.credential_hash,
          expires: now + 5 * 60000,
          // The public path does not resolve, inspect or disclose the target.
          // Only an owner can approve replacement of the exact requested grant.
          ...(data.replace_grant_id
            ? { replace_grant_id: data.replace_grant_id }
            : {}),
        };
        b.pairings.push(pending);
        return json({
          id: pending.id,
          status: "pending",
          expires: pending.expires,
        });
      }
      if (path === "pairing/status") {
        const { id } = z.strictObject({ id: z.uuid() }).parse(input);
        if (
          !(local
            ? bearer?.startsWith("Bearer ")
            : /^Bearer [A-Za-z0-9_-]{43}$/.test(bearer || "")) ||
          cookie
        )
          fail(403, "agent_only");
        const digest = hash(bearer!.slice(7));
        const grant = b.tokens.find(
          (t) => t.pairing_id === id && t.hash === digest,
        );
        if (grant?.revoked) fail(401, "grant_revoked");
        if (grant && grant.expires <= now) fail(401, "grant_expired");
        if (grant) return json({ status: "approved", grant_id: grant.id });
        const pending = b.pairings.find(
          (p) => p.id === id && p.hash === digest && p.expires > now,
        );
        if (!pending) fail(410, "pairing_ended");
        return json({ status: "pending" });
      }
      if (post && (path === "login" || path === "setup")) {
        const { email, password, create_recovery } =
          path === "setup"
            ? {
                email: "",
                ...z
                  .strictObject({
                    password: z
                      .string()
                      .min(12)
                      .max(128)
                      .refine((v) => v === v.trim()),
                    create_recovery: z.boolean().optional(),
                  })
                  .parse(input),
              }
            : z
                .object({
                  email: z.string().default(""),
                  password: z.string().min(1),
                  create_recovery: z.undefined().optional(),
                })
                .parse(input);
        const recovery_code =
          path === "setup"
            ? await initializeLocalPassword(password, create_recovery)
            : undefined;
        const key = await login(email, password);
        b.sessions = b.sessions.filter((s) => s.until > now).slice(-9);
        b.sessions.push({
          id: hash(key),
          until: now + (local ? 86400000 : 3600000),
        });
        const out = json({
          ok: true,
          ...(recovery_code ? { recovery_code } : {}),
        });
        out.cookies.set(cookieName, key, {
          httpOnly: true,
          sameSite: "strict",
          secure: !local,
          path: "/",
          maxAge: local ? 86400 : 3600,
        });
        return out;
      }
      if (local && method === "PUT" && p === "upload") {
        const m = b.media.find(
          (m) =>
            m.upload_id && m.upload_id === id && m.expires > now && !m.ready,
        );
        if (!m || m.alias || m.mime_type !== r.headers.get("content-type"))
          fail(403, "upload");
        if (
          !m.actors.some(
            (actor: string) =>
              actor === "owner" ||
              b.tokens.some(
                (t) => t.id === actor && !t.revoked && t.expires > now,
              ),
          )
        )
          fail(403, "upload");
        await put("staging-" + id, await body(max), m.mime_type);
        return json({ ok: true });
      }
      const tokenHash = bearer?.startsWith("Bearer ")
        ? hash(bearer.slice(7))
        : null;
      const token = tokenHash
        ? b.tokens.find((t) => t.hash === tokenHash)
        : null;
      // A former holder learns only that their exact grant has ended, never diary data.
      if (token?.revoked) fail(401, "grant_revoked");
      if (token && !(token.expires > now)) fail(401, "grant_expired");
      const identity = bearer ? null : await session(b, cookie);
      if (bearer ? !token : !identity) fail(401, "unauthorized");
      if (post && path === "local-recovery/generate") {
        if (token) fail(403, "scope");
        const { current } = z
          .strictObject({ current: z.string().min(1).max(128) })
          .parse(input);
        return json({ recovery_code: await generateLocalRecovery(current) });
      }
      if (get && path === "connection") {
        if (!token) fail(403, "agent_only");
        return json({
          grant_id: token.id,
          scopes: token.scopes,
          expires: token.expires,
        });
      }
      const actor = token?.id || "owner";
      function allow(scope?: string) {
        if (token && !token.scopes.includes(scope)) fail(403, "scope");
      }
      const confirm = async () => {
        allow();
        if (input.confirm !== true) fail(400, "confirm");
        await login(
          z.string().parse(input.email || ""),
          z.string().parse(input.password),
        );
      };
      if (importing) {
        allow();
        for (const [key, ticket] of restoreTickets)
          if (ticket.expires <= now) restoreTickets.delete(key);
        if (path === "backup/import-recovery-list")
          return json({ recoveries: await listLocalRecovery() });
        if (path === "backup/import-recovery") {
          const { id, password } = z
            .strictObject({
              id: z.uuid(),
              password: z.string().min(1).max(128),
              confirm: z.literal(true),
            })
            .parse(input);
          await login("", password);
          const data = await readLocalRecovery(id, importLimit);
          try {
            await parseBackup(data);
          } catch {
            fail(422, "restore_integrity");
          }
          return new Response(new Blob([data]).stream(), {
            headers: {
              "Content-Type": "application/zip",
              "Content-Disposition":
                'attachment; filename="Dayfolio-pre-import-' + id + '.zip"',
              "Cache-Control": "private, no-store",
            },
          });
        }
        if (path === "backup/import-authorize") {
          const { sha256, password, overwrite, destination } = z
            .strictObject({
              sha256: z.string().regex(/^[a-f0-9]{64}$/),
              password: z.string().min(1).max(128),
              confirm: z.literal(true),
              overwrite: z.literal(true).optional(),
              destination: z
                .string()
                .regex(/^[a-f0-9]{64}$/)
                .optional(),
            })
            .parse(input);
          if (overwrite) {
            if (!destination || destination !== restoreFingerprint(b))
              fail(409, "restore_stale");
          } else if (!canRestore(b) || destination)
            fail(409, "restore_not_empty");
          await login("", password);
          if (restoreTickets.size >= 10) fail(429, "restore_limit");
          const ticket = secret();
          restoreTickets.set(hash(ticket), {
            session: hash(cookie),
            sha256,
            expires: now + 5 * 60000,
            ...(overwrite ? { overwrite, destination } : {}),
          });
          return json({ ticket });
        }
        let ticket:
          | {
              session: string;
              sha256: string;
              expires: number;
              overwrite?: boolean;
              destination?: string;
            }
          | undefined;
        const ticketKey = hash(r.headers.get("x-dayfolio-import-ticket") || "");
        if (path === "backup/import-restore") {
          ticket = restoreTickets.get(ticketKey);
          if (!ticket?.overwrite && !canRestore(b))
            fail(409, "restore_not_empty");
          if (
            !ticket ||
            ticket.session !== hash(cookie) ||
            ticket.expires <= now
          )
            fail(403, "restore_ticket");
          if (ticket?.overwrite && ticket.destination !== restoreFingerprint(b))
            fail(409, "restore_stale");
        }
        const bytes = await body(importLimit);
        if (ticket && ticket.sha256 !== hash(bytes))
          fail(422, "restore_integrity");
        let archive: Awaited<ReturnType<typeof parseBackup>>;
        try {
          archive = await parseBackup(bytes);
        } catch {
          return fail(422, "restore_integrity");
        }
        if (path === "backup/import-preview")
          return json({
            ...archive.summary,
            can_restore: canRestore(b),
            destination: restoreFingerprint(b),
            current: restoreCounts(b),
          });
        restoreTickets.delete(ticketKey);
        const created: string[] = [];
        let recoveryId: string | undefined;
        // Refuse ANY differing existing object before snapshot or stage writes.
        let additionalBytes = 0;
        for (const f of archive.files)
          if (!(await checkRestoredMedia(f.name, f.data)))
            additionalBytes += f.data.length;
        if (ticket?.overwrite) {
          const recovery = await recoveryArchive(b);
          // Space for verified recovery ZIP, new immutable files and replacement
          // ledger. Actual ENOSPC is still fail-closed at every write.
          await requireRestoreCapacity(
            recovery.length +
              additionalBytes +
              Buffer.byteLength(JSON.stringify(archive.book)) +
              Buffer.byteLength(JSON.stringify(b)) +
              1024 * 1024,
          );
          recoveryId = await saveLocalRecovery(recovery);
        }
        try {
          for (const f of archive.files)
            if (await putRestoredMedia(f.name, f.data)) created.push(f.name);
          // Retain the destination login session; no source credential is restored.
          const { tokens, pairings, sessions, ...content } = archive.book;
          if (ticket?.overwrite) {
            const incoming = new Set(archive.book.media.map((m) => m.id));
            for (const m of b.media) {
              if (m.ready && !incoming.has(m.id)) {
                enqueueCleanup(b, m.id, Date.now());
                enqueueCleanup(b, m.id + "-thumb", Date.now());
              }
              if (m.upload_id && !m.ready && !m.alias)
                enqueueCleanup(b, "staging-" + m.upload_id, Date.now());
            }
            // Drop conflicting old cleanup entries rather than erase an incoming
            // media UUID. Keep the revocation records to deny lost credentials.
            b.media_cleanup = b.media_cleanup.filter(
              (x) => !incoming.has(x.key.replace(/-thumb$/, "")),
            );
            for (const grant of b.tokens)
              if (!grant.revoked) {
                grant.revoked = true;
                grant.revoked_at = Date.now();
              }
            b.pairings = [];
            mediaCleanupDue = b.media_cleanup.some(
              (x) => x.after <= Date.now(),
            );
          }
          Object.assign(b, content);
          return json({
            ok: true,
            ...archive.summary,
            ...(recoveryId ? { recovery_id: recoveryId } : {}),
          });
        } catch (err) {
          for (const name of created) await remove(name).catch(() => {});
          throw err;
        }
      }
      if (path === "backup/download-prepare") {
        await confirm();
        const { operation, ...metadata } = await prepareLocalBackup(
          b,
          hash(cookie),
          r.signal,
        );
        const response = json(metadata);
        // A short-lived, path-scoped HttpOnly cookie is never exposed to frontend
        // JS or a URL. The native endpoint also requires the same owner session.
        response.cookies.set(downloadCookieName, operation, {
          httpOnly: true,
          sameSite: "strict",
          secure: false,
          path: downloadCookiePath,
          maxAge: downloadCookieMaxAge,
        });
        return response;
      }
      if (post && path === "backup/full") {
        await confirm();
        let manifest;
        try {
          manifest = fullBackupManifest(b);
        } catch {
          fail(422, "backup_integrity");
        }
        return new Response(new Blob([JSON.stringify(manifest)]).stream(), {
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "private, no-store",
          },
        });
      }
      if (post && path === "account/verify-email") {
        allow();
        const { target, side, code } = z
          .strictObject({
            target: z.email().max(254),
            side: z.enum(["current", "new"]),
            code: z.string().regex(/^[0-9]{6,10}$/),
          })
          .parse(input);
        const pending = await verifyEmailChange(identity, target, side, code);
        const out = json({ pending });
        if (!pending) {
          b.sessions = [];
          out.cookies.delete(cookieName);
        }
        return out;
      }
      if (post && path === "account") {
        allow();
        const { current, change } = z
          .strictObject({
            current: z.string().min(1),
            change: z.union([
              z.strictObject({ email: z.email().max(254) }),
              z.strictObject({
                password: z
                  .string()
                  .min(12)
                  .max(128)
                  .refine((v) => v === v.trim()),
              }),
            ]),
          })
          .parse(input);
        const pending = await changeAccount(identity?.email, current, change);
        const out = json({ pending });
        if ("password" in change || !pending) {
          b.sessions = [];
          out.cookies.delete(cookieName);
        }
        return out;
      }
      if (post && path === "logout") {
        allow();
        b.sessions = b.sessions.filter((s) => s.id !== hash(cookie));
        const out = json({ ok: true });
        out.cookies.delete(cookieName);
        return out;
      }
      if (token && !get) token.last_used_at = now;
      const view = journalView(b, now);
      const { sync, info, goals, dayView } = view;
      const progress = (
        day: string,
        metrics = aggregate(b.days[day] || blank()),
      ) => {
        const units = {
          water: "mL",
          weight: "kg",
          sleep: "s",
          aerobic: "s",
          strength: "reps",
          meditation: "s",
        };
        const targets = goals(day);
        return Object.fromEntries(
          (Object.keys(units) as (keyof typeof units)[])
            .filter((k) => targets[k] != null)
            .map((k) => {
              const actual = metrics[k],
                target = targets[k];
              const difference =
                actual == null ? null : Number((actual - target).toFixed(6));
              return [
                k,
                {
                  actual,
                  target,
                  unit: units[k],
                  difference,
                  status:
                    difference === null
                      ? "unrecorded"
                      : k === "weight"
                        ? "reference"
                        : difference >= 0
                          ? "met"
                          : "below",
                },
              ];
            }),
        );
      };
      if (path === "pairing/approve" || path === "pairing/deny") {
        allow(); // an authenticated owner session only; never an agent grant
        // Authentication may involve a network call. Re-check expiry after it,
        // under the existing transaction lock, at the actual decision time.
        const decidedAt = Date.now();
        const { id } =
          path === "pairing/approve"
            ? approveSchema.parse(input)
            : z.strictObject({ id: z.uuid() }).parse(input);
        const pending =
          b.pairings.find((p) => p.id === id && p.expires > decidedAt) ??
          fail(404, "pairing_ended");
        if (path === "pairing/approve") {
          const { replace_grant_id } = approveSchema.parse(input);
          if (
            pending.replace_grant_id !== replace_grant_id ||
            (local && replace_grant_id)
          )
            fail(409, "replacement_conflict");
          let newScopes = [...scopes];
          const sameName = (t: any) =>
            !t.revoked &&
            t.expires > decidedAt &&
            t.name.trim() === pending.name;
          if (replace_grant_id) {
            const selected = b.tokens.find(
              (t) =>
                t.id === replace_grant_id &&
                sameName(t) &&
                t.scopes.includes("journal:write"),
            );
            if (
              !selected ||
              b.tokens.some(
                (t) =>
                  t.hash === pending.hash ||
                  (t.id !== replace_grant_id && sameName(t)),
              )
            )
              fail(409, "replacement_conflict");
            // Never expand privileges. The new actor owns none of the old
            // events or receipts; explicit past-date summary permissions are
            // deliberately not copied. Both changes commit in this transaction.
            newScopes = scopes.filter((s) => selected.scopes.includes(s));
            selected.revoked = true;
            selected.revoked_at = decidedAt;
          } else if (
            b.tokens.some((t) => t.hash === pending.hash || sameName(t))
          ) {
            fail(409, "active_grant");
          }
          b.tokens.push({
            id: uuid(),
            pairing_id: pending.id,
            name: pending.name,
            hash: pending.hash,
            scopes: newScopes,
            summary_dates: [],
            days: 30,
            expires: decidedAt + 30 * 86400000,
            revoked: false,
          });
        }
        b.pairings = b.pairings.filter(
          (p) => p.id !== id && p.expires > decidedAt,
        );
        return json({ ok: true });
      }
      if (path === "settings" && get) {
        allow();
        return json({
          local,
          ...(local
            ? { localRecoveryEnabled: await localRecoveryEnabled() }
            : {}),
          email: identity?.email,
          pendingEmail: identity?.pending,
          agentContainer: local && process.env.DAYFOLIO_CONTAINER === "1",
          agentPlatform:
            local &&
            process.platform === "win32" &&
            process.env.DAYFOLIO_DESKTOP_HELPER
              ? "windows"
              : undefined,
          agentConnectTool:
            local && process.env.DAYFOLIO_DESKTOP_HELPER
              ? process.env.DAYFOLIO_DESKTOP_HELPER
              : undefined,
          agentScript:
            local && process.env.DAYFOLIO_CONTAINER !== "1"
              ? process.cwd() + "/scripts/agent.mjs"
              : undefined,
          receipts: view.dates
            .map((date) => ({ date, ...sync(date) }))
            .filter((x) => x.count || x.pending)
            .slice(-5)
            .reverse(),
          pairings: b.pairings
            .filter((p) => p.expires > now)
            .map(({ hash, ...p }) => p),
          tokens: b.tokens.map(({ hash, ...t }) => t),
          characters: b.characters,
          goals: b.goals,
          currentGoals: goals(today()),
          bytes: b.media.reduce((n, m) => n + (m.ready ? m.size : 0), 0),
        });
      }
      if (post && path === "tokens") {
        allow();
        const { unique_name, ...data } = z
          .strictObject({
            unique_name: z.boolean().optional(),
            name: z.string().trim().min(1).max(60),
            scopes: z.array(z.enum(scopes)).min(1),
            days: z.number().int().min(1).max(90),
            summary_dates: z.array(date).max(31).default([]),
          })
          .parse(input);
        if (
          unique_name &&
          b.tokens.some(
            (t) => !t.revoked && t.expires > now && t.name.trim() === data.name,
          )
        )
          fail(409, "active_grant");
        const value = secret(),
          t = {
            ...data,
            id: uuid(),
            hash: hash(value),
            expires: now + 86400000 * data.days,
            revoked: false,
          };
        b.tokens.push(t);
        return json({ token: value, id: t.id });
      }
      if (method === "DELETE" && p === "tokens") {
        allow();
        const t = b.tokens.find((x) => x.id === id);
        if (!t) fail(404, "missing");
        if (!t.revoked) {
          t.revoked = true;
          t.revoked_at = now;
        }
        return json({ ok: true, revoked_at: t.revoked_at ?? null });
      }
      if (post && path === "goals") {
        allow();
        const schema = z.strictObject({
          date: date.default(today()),
          until: date.optional(),
          kind: z.enum([
            "water",
            "weight",
            "sleep",
            "aerobic",
            "strength",
            "meditation",
          ]),
          value: z.number().positive(),
        });
        const rows = z
          .array(schema)
          .min(1)
          .max(6)
          .parse(Array.isArray(input) ? input : [input]);
        if (new Set(rows.map((g) => g.kind)).size !== rows.length)
          fail(400, "duplicate_kind");
        for (const goal of rows) {
          if (
            goal.until &&
            (goal.until < goal.date ||
              Date.parse(goal.until) - Date.parse(goal.date) > 3649 * 86400000)
          )
            fail(400, "range");
          if (goal.kind === "strength" && !Number.isSafeInteger(goal.value))
            fail(400, "reps");
        }
        b.goals.push(...rows);
        return json({ ok: true, currentGoals: goals(today()) });
      }
      if (post && path === "characters") {
        allow("journal:write");
        const data = z
          .strictObject({
            name: z.string().min(1).max(60),
            description: text,
            consent: z.boolean(),
            reference_media_ids: z.array(z.uuid()).default([]),
          })
          .parse(input);
        if (
          (token && (data.consent || data.reference_media_ids.length)) ||
          data.reference_media_ids.some(
            (mid) =>
              !b.media.some(
                (m) => m.id === mid && m.ready && m.kind === "avatar_reference",
              ),
          )
        )
          fail(400, "reference");
        const c = {
          ...data,
          version: uuid(),
          approved_at: data.consent ? now : null,
        };
        b.characters.push(c);
        return json(c);
      }
      if (post && p === "characters" && op === "approve") {
        allow();
        const c = b.characters.find((x) => x.version === id);
        if (!c) fail(404, "missing");
        c.consent = true;
        c.approved_at = now;
        return json({ ok: true });
      }
      if (method === "DELETE" && p === "characters") {
        allow();
        const c = b.characters.find((x) => x.version === id);
        if (!c) fail(404, "missing");
        c.consent = false;
        return json({ ok: true });
      }
      if (post && path === "events") {
        allow("journal:write");
        const key = z
            .string()
            .min(1)
            .max(200)
            .parse(r.headers.get("idempotency-key")),
          rid = hash(actor + ":" + key),
          digest = hash(JSON.stringify(input)),
          old = b.requests[rid];
        const rows = z
          .array(event)
          .min(1)
          .max(100)
          .parse(Array.isArray(input) ? input : [input]);
        const day = rows[0].journal_date;
        const receipt = (result: object) => {
          if (
            token?.scopes.includes("journal:read-summary") &&
            rows.every((e) => e.journal_date === day) &&
            b.days[day]?.events.some((e: any) => e.actor === actor)
          ) {
            return json({
              ...result,
              journal_date: day,
              goal_progress: progress(day),
            });
          }
          return json(result);
        };
        if (old) {
          if (old.digest !== digest) fail(409, "key_reused");
          const prior = Array.isArray(input)
            ? old.result.results
            : [old.result];
          if (!Array.isArray(prior) || prior.length !== rows.length)
            fail(409, "receipt_conflict");
          const live = rows.map((row, i) => {
            const entry =
              b.days[row.journal_date]?.events.find(
                (e) => e.id === prior[i]?.event_id,
              ) ?? fail(409, "event_deleted");
            if (
              (entry as any).actor !== actor ||
              entry.source_system !== row.source_system ||
              entry.external_event_id !== row.external_event_id ||
              (entry as any).digest !== hash(JSON.stringify(row))
            )
              fail(409, "receipt_conflict");
            return {
              event_id: entry.id,
              revision: entry.revision,
              deduplicated: true,
              source_revision: b.days[row.journal_date].revision,
            };
          });
          // Keep the historical top-level batch duplicate indicator, but every
          // row is now an accurate live receipt, not a cached intermediate revision.
          return receipt(
            Array.isArray(input)
              ? { results: live, deduplicated: true }
              : live[0],
          );
        }
        const results = rows.map((e) => {
          const prev = Object.values(b.days)
            .flatMap((a) => a.events)
            .find(
              (x: any) =>
                x.source_system === e.source_system &&
                x.external_event_id === e.external_event_id,
            );
          if (prev) {
            if (
              (prev as any).actor !== actor ||
              (prev as any).digest !== hash(JSON.stringify(e))
            )
              fail(409, "external_id");
            return {
              event_id: prev.id,
              revision: prev.revision,
              deduplicated: true,
              source_revision: b.days[e.journal_date].revision,
            };
          }
          if (b.audit.some((x) => x.event_key === eventKey(e)))
            fail(409, "external_id");
          const day = (b.days[e.journal_date] ??= blank());
          const row = {
            ...e,
            occurred_at: e.occurred_at
              ? new Date(e.occurred_at).toISOString()
              : null,
            actor,
            digest: hash(JSON.stringify(e)),
            id: uuid(),
            revision: 1,
            media: [],
          };
          day.events.push(row);
          day.revision++;
          return {
            event_id: row.id,
            revision: 1,
            deduplicated: false,
            source_revision: day.revision,
          };
        });
        // A batch commits as one atomic unit: all rows for a date must point
        // to its final version, including a duplicate encountered earlier.
        results.forEach((row, i) => {
          row.source_revision = b.days[rows[i].journal_date].revision;
        });
        const result = Array.isArray(input) ? { results } : results[0];
        b.requests[rid] = { digest, result };
        return receipt(result);
      }
      if (p === "events" && id) {
        allow(
          method === "PATCH"
            ? "journal:correct"
            : post
              ? "journal:write"
              : undefined,
        );
        const a =
          Object.values(b.days).find((a) =>
            a.events.some((e) => e.id === id),
          ) ?? fail(404, "missing");
        const e = a.events.find((e) => e.id === id)!;
        if (token && (e as any).actor !== actor) fail(403, "actor");
        if (post && op === "media") {
          const m = b.media.find(
            (m) =>
              m.ready &&
              m.id === input.media_id &&
              m.dates.includes(e.journal_date) &&
              (!token || m.actors.includes(actor)) &&
              ["photo", "original_screenshot"].includes(m.kind),
          );
          if (!m) fail(404, "media");
          if (!e.media.includes(m.id)) {
            e.media.push(m.id);
            a.revision++;
          }
          return json({ source_revision: a.revision });
        }
        if (method === "PATCH") {
          const { expected_revision, ...patch } = z
            .strictObject({
              expected_revision: rev,
              raw_text: text.optional(),
              occurred_at: z.iso
                .datetime({ offset: true })
                .nullable()
                .optional(),
              payload: z.record(z.string(), z.unknown()).optional(),
              precision: z
                .enum(["reported", "measured", "estimated"])
                .optional(),
            })
            .parse(input);
          if (expected_revision !== e.revision) fail(409, "revision");
          const {
            id: _,
            media,
            revision,
            actor: author,
            digest,
            ...raw
          } = e as Entry & { actor: string; digest: string };
          const next = event.parse({ ...raw, ...patch });
          if (next.occurred_at)
            next.occurred_at = new Date(next.occurred_at).toISOString();
          b.history.push(structuredClone(e));
          Object.assign(e, next, { revision: revision + 1 });
          a.revision++;
          return json({
            event_id: id,
            revision: e.revision,
            source_revision: a.revision,
          });
        }
        if (method === "DELETE") {
          await confirm();
          a.events = a.events.filter((x) => x !== e);
          b.history = b.history.filter((x) => x.id !== id);
          a.revision++;
          b.audit.push({ id, now, event_key: eventKey(e) });
          return json({ ok: true });
        }
      }
      if (p === "days") {
        date.parse(id);
        const a = b.days[id] || blank();
        if (get && op === "summary") {
          allow("journal:read-summary");
          if (
            token &&
            !token.summary_dates?.includes(id) &&
            !a.events.some((x: any) => x.actor === actor)
          )
            fail(403, "date");
          const metrics = aggregate(a);
          return json({
            journal_date: id,
            source_revision: a.revision,
            review_revision: reviewVersion(a),
            metrics,
            goals: goals(id),
            goal_progress: progress(id, metrics),
            review_brief:
              "结合已确认的经历和最新 goal_progress（网页设置的目标为准，不使用历史记忆的目标），选一两项相关记录写回顾和可行建议。力量训练按实际动作总次数 reps，时间单位为秒；difference 为实绩减目标。未记录不等于零，体重只作参考，不推测健康结论。提交前核对 source_revision。",
            comic_brief:
              "日系极简卡通插画，柔和色块、手绘细线、适当留白，画内无文字。日记主人公为成年男性，四格保持同一人物。未获肖像授权时仅使用虚构男性角色。",
            events: a.events
              .filter((e: any) => !token || e.actor === actor)
              .map((e) => ({ id: e.id, revision: e.revision })),
          });
        }
        if (get && !op) {
          allow();
          return json(dayView(id));
        }
        if (post) {
          allow("journal:write");
          if (input.source_revision !== a.revision) fail(409, "stale");
          if (token && !a.events.some((x: any) => x.actor === actor))
            fail(403, "date");
          b.days[id] = a;
          if (op === "review") {
            const { expected_review_revision, ...next } = z
              .strictObject({
                title: text,
                daily_summary: text,
                reflection: text,
                next_steps: text,
                source_revision: rev,
                expected_review_revision: rev.optional(),
              })
              .parse(input);
            const version = reviewVersion(a);
            if (
              a.review &&
              Object.entries(next).every(
                ([key, value]) => a.review[key] === value,
              )
            )
              return json({ ...a.review, review_revision: version });
            // The fact version and review version are independent. Legacy
            // callers can still write a first/new-facts review, but may not
            // silently overwrite a different review for the same facts.
            if (
              expected_review_revision !== undefined
                ? expected_review_revision !== version
                : a.review?.source_revision === a.revision
            )
              fail(409, "review_conflict");
            a.review = next;
            a.review_revision = version + 1;
            return json({ ...a.review, review_revision: a.review_revision });
          }
          if (op === "comic-pending") {
            a.comic_pending = true;
            return json({ pending: true });
          }
          if (op === "comics") {
            const c = z
              .strictObject({
                media_id: z.uuid(),
                character_version: z.uuid().nullable(),
                source_revision: rev,
                generation_source: text.min(1),
                style: text,
                panels: z
                  .array(
                    z.strictObject({
                      caption: text.min(1),
                      time: text,
                      linked_event_ids: z.array(z.uuid()).min(1),
                    }),
                  )
                  .min(1)
                  .max(6),
              })
              .parse(input);
            if (
              (c.character_version === null
                ? c.style !== "通用插画" && (!!token || c.style !== "存档插画")
                : !b.characters.some(
                    (x) => x.version === c.character_version && x.consent,
                  )) ||
              !b.media.some(
                (m) =>
                  m.id === c.media_id &&
                  m.ready &&
                  m.dates.includes(id) &&
                  m.kind === "comic" &&
                  (!token || m.actors.includes(actor)),
              ) ||
              c.panels.some((x) =>
                x.linked_event_ids.some(
                  (i) =>
                    !a.events.some(
                      (e: any) => e.id === i && (!token || e.actor === actor),
                    ),
                ),
              )
            )
              fail(400, "links");
            if (
              Object.entries(b.days).some(
                ([d, day]) =>
                  d !== id && day.comics.some((x) => x.media_id === c.media_id),
              )
            )
              fail(409, "comic_date");
            const prior = a.comics.find((x) => x.media_id === c.media_id);
            if (prior && JSON.stringify(prior) !== JSON.stringify(c))
              fail(409, "comic_version");
            a.comic_pending = false;
            if (prior) return json(prior);
            a.comics = [c, ...a.comics];
            return json(c);
          }
          if (op === "select") {
            allow();
            const c = a.comics.find((c) => c.media_id === input.media_id);
            if (!c) fail(404, "missing");
            a.comics = [c, ...a.comics.filter((x) => x !== c)];
            return json(c);
          }
        }
      }
      if (path === "periods" && post) {
        allow("journal:write");
        const data = z
          .strictObject({ from: date, to: date, content: text })
          .parse(input);
        if (
          data.from > data.to ||
          Date.parse(data.to) - Date.parse(data.from) > 30 * 86400000
        )
          fail(400, "range");
        if (
          token &&
          !view.dates.some(
            (d) =>
              d >= data.from &&
              d <= data.to &&
              b.days[d].events.some((e: any) => e.actor === actor),
          )
        )
          fail(403, "date");
        if (
          token &&
          b.periods.some(
            (x) =>
              x.from === data.from && x.to === data.to && x.actor !== actor,
          )
        )
          fail(403, "actor");
        b.periods = b.periods.filter(
          (x) => x.from !== data.from || x.to !== data.to,
        );
        b.periods.push({ ...data, actor });
        return json(data);
      }
      if (get && (path === "trends" || path === "export")) {
        allow();
        const from = date.parse(q.get("from") || view.dates[0] || today()),
          to = date.parse(q.get("to") || view.dates.at(-1) || today());
        if (from > to || Date.parse(to) - Date.parse(from) > 86400000 * 36525)
          fail(400, "range");
        const range = view.dates.filter((d) => d >= from && d <= to),
          periods = b.periods.filter((x) => x.from >= from && x.to <= to);
        if (path === "export") {
          if (r.headers.get("x-confirm-export") !== "yes") fail(400, "confirm");
          const days = Object.fromEntries(range.map((d) => [d, b.days[d]]));
          const manifest = b.media
            .filter((m) => m.ready)
            .flatMap((m) =>
              m.dates
                .filter(
                  (d: string) =>
                    (!q.get("from") || d >= from) && (!q.get("to") || d <= to),
                )
                .map((d: string) => ({
                  ...info(m),
                  date: d,
                  linked_event_ids: [
                    ...new Set([
                      ...b.days[d].events
                        .filter((e) => e.media.includes(m.id))
                        .map((e) => e.id),
                      ...b.days[d].comics
                        .filter((c) => c.media_id === m.id)
                        .flatMap((c) =>
                          c.panels.flatMap((p: any) => p.linked_event_ids),
                        ),
                    ]),
                  ],
                })),
            );
          const markdown = Object.fromEntries(
            range.map((d) => [
              d,
              [
                "# " + d + " " + (days[d].review?.title || ""),
                ...days[d].events
                  .slice()
                  .sort(chronological)
                  .map(
                    (e) =>
                      "- " +
                      (displayTime(e) || "未知") +
                      (!e.occurred_at && e.received_at ? "（记录时间）" : "") +
                      " " +
                      e.raw_text +
                      " " +
                      JSON.stringify(e.payload),
                  ),
                ...["daily_summary", "reflection", "next_steps"].map(
                  (k) => days[d].review?.[k],
                ),
              ].join("\n\n"),
            ]),
          );
          return json({
            days,
            manifest,
            markdown,
            periods: !q.get("from") && !q.get("to") ? b.periods : periods,
            goals: b.goals.filter((g) => g.date <= to || !q.get("to")),
            characters: b.characters.filter(
              (c) =>
                (!q.get("from") && !q.get("to")) ||
                range.some((d) =>
                  b.days[d].comics.some(
                    (x) => x.character_version === c.version,
                  ),
                ),
            ),
          });
        }
        const rows = [];
        for (let d = from; d <= to; d = shift(d, 1)) {
          const a = b.days[d] || blank();
          rows.push({
            date: d,
            ...aggregate(a),
            goals: goals(d),
            sources: a.events.map((e) => [e.kind, e.precision]),
          });
          if (d === to) break;
        }
        return json({
          from,
          to,
          coverage: range.length,
          rows,
          periods,
          units: {
            weight: "kg",
            water: "mL",
            duration: "s",
            aerobic: "s",
            aerobic_distance_m: "m",
            strength: "reps",
            actions: "reps",
          },
        });
      }
      if (p === "media") {
        if (post && id === "init") {
          allow("media:write");
          for (const old of b.media
            .filter(
              (x) => !x.ready && !x.alias && x.expires < now && x.upload_id,
            )
            .slice(0, 10)) {
            enqueueCleanup(
              b,
              "staging-" + old.upload_id,
              local ? now : old.expires + 60000,
            );
            // An earlier completion may have written either final object but failed to commit.
            enqueueCleanup(b, old.id, now);
            enqueueCleanup(b, old.id + "-thumb", now);
            b.media = b.media.filter((x) => x !== old);
          }
          const data = z
            .strictObject({
              journal_date: date,
              kind: z.enum([
                "photo",
                "original_screenshot",
                "comic",
                "avatar_reference",
              ]),
              size: z.number().int().positive().max(max),
              mime_type: z.enum([
                "image/png",
                "image/jpeg",
                "image/webp",
                "image/heic",
              ]),
              filename: z.string().min(1).max(255),
              source: text.min(1),
              sha256: z.string().regex(/^[a-f0-9]{64}$/),
              captured_at: z.iso.datetime({ offset: true }).optional(),
            })
            .parse(input);
          if (data.kind === "avatar_reference") allow();
          const upload_id = secret(),
            mid = uuid();
          // Existing transaction is a write with the owner row lock. Limit
          // new signed capabilities before signing; expose the URL only after
          // the reservation and media metadata commit together.
          const reservations = local
            ? undefined
            : reserveHostedUpload(b, actor, upload_id, data.size, now);
          const put_url = local
            ? origin + "/api/v1/upload/" + upload_id
            : await uploadURL(upload_id, data.mime_type, data.size, now);
          if (reservations) b.upload_reservations = reservations;
          b.media.push({
            ...data,
            dates: [data.journal_date],
            actors: [actor],
            upload_id,
            id: mid,
            expires: now + uploadLifetimeMs,
            received_at: new Date().toISOString(),
          });
          mediaCleanupDue = b.media_cleanup.some((entry) => entry.after <= now);
          return json({
            media_id: mid,
            upload_id,
            expires_in: 300,
            put_url,
          });
        }
        allow(op === "complete" ? "media:write" : undefined);
        const m = b.media.find((m) => m.id === id);
        if (method === "DELETE" && !m && pendingCleanup(b, id)) {
          await confirm();
          return json({ ok: false, pending: true });
        }
        if (!m) fail(404, "missing");
        if (post && op === "complete") {
          if (
            !m.upload_id ||
            !m.actors.includes(actor) ||
            input.upload_id !== m.upload_id
          )
            fail(403, "actor");
          if (m.ready || m.alias) {
            mediaCleanupDue = b.media_cleanup.some(
              (entry) => entry.after <= now,
            );
            return json({ media_id: m.alias || id });
          }
          if (m.expires < now) fail(410, "expired");
          const buf = await read("staging-" + m.upload_id).catch(() =>
            fail(400, "upload_missing"),
          );
          if (buf.length !== m.size || hash(buf) !== m.sha256)
            fail(422, "integrity");
          const image = sharp(buf, { limitInputPixels: 50000000 });
          const meta = await image.metadata().catch(() => fail(422, "format"));
          if (
            "image/" +
              (meta.format === "heif" && meta.compression === "hevc"
                ? "heic"
                : meta.format) !==
            m.mime_type
          )
            fail(422, "mime");
          const thumb = await image
            .rotate()
            .resize(480, 480, { fit: "inside" })
            .webp()
            .toBuffer()
            .catch(() => fail(422, "decode"));
          const existing = b.media.find(
            (x) => x.ready && x.sha256 === m.sha256 && x.kind === m.kind,
          );
          if (existing) {
            m.alias = existing.id;
            if (!existing.dates.includes(m.journal_date))
              existing.dates.push(m.journal_date);
            if (!existing.actors.includes(actor)) existing.actors.push(actor);
          } else {
            await put(id, buf, m.mime_type);
            await put(id + "-thumb", thumb, "image/webp");
            m.ready = true;
          }
          // A cloud PUT URL can remain usable until its expiry; do not delete staging
          // until the ledger commit is durable and that capability has expired.
          enqueueCleanup(
            b,
            "staging-" + m.upload_id,
            local ? now : m.expires + 60000,
          );
          b.days[m.journal_date] ??= blank();
          mediaCleanupDue = b.media_cleanup.some((entry) => entry.after <= now);
          return json({ media_id: m.alias || id, deduplicated: !!existing });
        }
        if (!m.ready) fail(404, "missing");
        if (get && op === "access") {
          const thumb = q.has("thumb"),
            key = id + (thumb ? "-thumb" : ""),
            download = q.has("download");
          if (q.has("pdf")) {
            const preview = await sharp(await read(id))
              .rotate()
              .resize({
                width: 1450,
                height: 1450,
                fit: "inside",
                withoutEnlargement: true,
              })
              .flatten({ background: "#ffffff" })
              .jpeg({ quality: 90 })
              .toBuffer();
            return new Response(new Uint8Array(preview), {
              headers: {
                "Content-Type": "image/jpeg",
                "Cache-Control": "private,no-store",
              },
            });
          }
          if (!local)
            return NextResponse.redirect(await accessURL(key, download), {
              headers: { "Cache-Control": "private,no-store" },
            });
          return new Response(new Uint8Array(await read(key)), {
            headers: {
              "Content-Type": thumb ? "image/webp" : m.mime_type,
              "Cache-Control": "private,no-store",
              "Content-Disposition": download
                ? 'attachment; filename="' +
                  id +
                  "." +
                  m.mime_type.split("/")[1] +
                  '"'
                : "inline",
            },
          });
        }
        if (method === "DELETE") {
          await confirm();
          enqueueCleanup(b, id, now, id);
          enqueueCleanup(b, id + "-thumb", now, id);
          for (const item of b.media.filter(
            (x) => x.id === id || x.alias === id,
          )) {
            if (item.upload_id)
              enqueueCleanup(
                b,
                "staging-" + item.upload_id,
                local ? now : item.expires + 60000,
                id,
              );
          }
          b.media = b.media.filter((x) => x.id !== id && x.alias !== id);
          for (const a of Object.values(b.days)) {
            a.comics = a.comics.filter((c) => c.media_id !== id);
            for (const e of a.events)
              if (e.media.includes(id)) {
                e.media = e.media.filter((x) => x !== id);
                a.revision++;
              }
          }
          for (const c of b.characters)
            c.reference_media_ids = c.reference_media_ids.filter(
              (x: string) => x !== id,
            );
          b.audit.push({ id, now });
          return json({ ok: false, pending: true });
        }
      }
      return fail(404, "route");
    });
    // A restore's previous bytes are recoverable in its private ZIP. Remove only
    // unreferenced old media after the new ledger transaction has committed.
    if (path === "backup/import-restore" && result.ok && mediaCleanupDue)
      await transaction(true, async (b) => {
        await drainCleanup(b, Date.now(), remove);
        return json({ ok: true });
      }).catch(() => undefined);
    // External byte cleanup must follow, never precede, the ledger commit.
    if (
      p === "media" &&
      result.ok &&
      (method === "DELETE" || (post && (id === "init" || op === "complete")))
    ) {
      if (method === "DELETE") {
        return await transaction(true, async (b) => {
          await drainCleanup(b, Date.now(), remove, id);
          return pendingCleanup(b, id)
            ? NextResponse.json(
                { ok: false, pending: true },
                {
                  status: 202,
                  headers: { "Cache-Control": "private, no-store" },
                },
              )
            : json({ ok: true });
        });
      }
      // A successfully committed upload must not become a reported upload failure
      // just because unrelated deferred cleanup is temporarily unavailable.
      if (mediaCleanupDue)
        await transaction(true, async (b) => {
          await drainCleanup(b, Date.now(), remove);
          return json({ ok: true });
        }).catch(() => undefined);
    }
    return result;
  } catch (e: any) {
    const code =
      e.safe ||
      (e instanceof z.ZodError || e instanceof SyntaxError
        ? "invalid"
        : "unavailable");
    const grantEnded = code === "grant_revoked" || code === "grant_expired";
    return NextResponse.json(
      {
        error: {
          code,
          message: grantEnded
            ? (code === "grant_revoked" ? "授权已撤销" : "授权已到期") +
              "，停止自动同步，等待所有者重新授权。"
            : code,
          request_id,
          ...(grantEnded ? { stop_sync: true } : {}),
        },
      },
      {
        status: e.safe ? e.status : code === "invalid" ? 400 : 503,
        headers: { "Cache-Control": "no-store" },
      },
    );
  }
}
export {
  handle as GET,
  handle as POST,
  handle as PATCH,
  handle as DELETE,
  handle as PUT,
};
