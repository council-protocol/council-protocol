/**
 * /api/command — HTTP wrapper around the command handler.
 *
 * Auth (in this exact order):
 *   1. host header must match ^(localhost|127\.0\.0\.1)(:\d+)?$  → 403 non_localhost
 *   2. X-Forwarded-For must NOT be present                       → 403 proxy_not_allowed
 *   3. principal email from X-COUNCIL-Principal-Email header,
 *      falling back to local principal-email file                 → 400 missing_principal_email
 *   4. that email must resolve to a users row                    → 401 unknown_principal
 *
 * After auth: parse + dispatch via handleCommand. Errors thrown by
 * the substrate path bubble up as 500 internal_error; user-facing
 * errors come back as 200 with `ok: false`.
 *
 * Request body:
 *   {
 *     command: string                 // raw slash command, e.g. /council "topic"
 *     windowId?: string | null
 *     alias?: string | null            // hint; server still re-reads file
 *     agentLabel?: string | null      // claude-code | codex-cli
 *   }
 *
 * Response: HandlerResponse, JSON-serialized.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { eq } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { parseCommand } from "./command-parser";
import { handleCommand, type HandlerResponse } from "./command-handler";
import { resolvePrincipalEmail } from "./principal-email";

const LOCALHOST_RE = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
const HEADER_PRINCIPAL_EMAIL = "x-council-principal-email";
const HEADER_X_FORWARDED_FOR = "x-forwarded-for";

type Json = Record<string, unknown>;

export async function handleCommandRequest(
  req: IncomingMessage,
  res: ServerResponse,
  db: DB,
): Promise<void> {
  if (req.method !== "POST") {
    return sendJson(res, 405, { error: "method_not_allowed" });
  }

  // 1. Localhost-only host header.
  const host = (req.headers.host ?? "").toLowerCase();
  if (!LOCALHOST_RE.test(host)) {
    return sendJson(res, 403, { error: "non_localhost" });
  }

  // 2. Reject if any proxy header is present.
  if (req.headers[HEADER_X_FORWARDED_FOR]) {
    return sendJson(res, 403, { error: "proxy_not_allowed" });
  }

  // 3. Principal email. Slash commands set the header explicitly.
  // Manual local calls may omit it, so fall back to the same local
  // principal guard used by the close page.
  const email = readHeader(req, HEADER_PRINCIPAL_EMAIL) ?? resolvePrincipalEmail();
  if (!email) {
    return sendJson(res, 400, { error: "missing_principal_email" });
  }

  // 4. Resolve user.
  const [user] = await db
    .select()
    .from(users)
    .where(eq(users.email, email))
    .limit(1);
  if (!user) {
    return sendJson(res, 401, { error: "unknown_principal" });
  }

  // Read body.
  let body: Json;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, {
      error: "invalid_json",
      hint: err instanceof Error ? err.message : String(err),
    });
  }

  const command = typeof body.command === "string" ? body.command : "";
  if (!command) {
    return sendJson(res, 400, { error: "missing_command" });
  }
  const windowId = typeof body.windowId === "string" ? body.windowId : null;
  const alias = typeof body.alias === "string" ? body.alias : null;
  const agentLabel =
    typeof body.agentLabel === "string" ? body.agentLabel : null;

  const parsed = parseCommand(command);

  let response: HandlerResponse;
  try {
    response = await handleCommand({
      db,
      parsed,
      principal: { id: user.id, email: user.email, tz: user.tz },
      windowId,
      alias,
      agentLabel,
    });
  } catch (err) {
    return sendJson(res, 500, {
      error: "internal_error",
      message: err instanceof Error ? err.message : String(err),
    });
  }
  return sendJson(res, 200, response as Record<string, unknown>);
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function readHeader(req: IncomingMessage, key: string): string | null {
  const v = req.headers[key];
  if (Array.isArray(v)) return v[0]?.trim() || null;
  return typeof v === "string" ? v.trim() || null : null;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(body));
}

async function readJsonBody(req: IncomingMessage): Promise<Json> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(chunk as Buffer);
    // Cap body size at 1 MB to avoid runaway requests.
    if (chunks.reduce((n, b) => n + b.length, 0) > 1024 * 1024) {
      throw new Error("request body too large");
    }
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(
      `JSON parse failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("body must be a JSON object");
  }
  return parsed as Json;
}
