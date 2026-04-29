/**
 * /close/:id — HTTP wrapper around the close page (C5).
 *
 * Auth (executed in this exact order):
 *   1. host header must match ^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$
 *      → 403 non_localhost
 *   2. X-Forwarded-For must NOT be present
 *      → 403 proxy_not_allowed
 *   3. principal email resolves via env or ~/.council/principal-email
 *      → 401 missing_principal_email when neither set
 *   4. that email maps to a users row
 *      → 401 unknown_principal
 *
 * After auth, dispatches:
 *   GET  /close/:id  → renders the close page HTML (handoff above
 *                      the form, prefilled with latest provisional)
 *   POST /close/:id  → parses application/x-www-form-urlencoded,
 *                      writes principal_approved + memo file,
 *                      303-redirects back to GET with a banner
 *
 * 405 for any other method, 404 for cross-principal projectId or
 * malformed UUID. The cross-principal collapse mirrors handoff
 * privacy semantics (foreign id is indistinguishable from a typo).
 *
 * Errors are HTML-rendered for browser-facing routes; only the auth
 * stage emits JSON (those callers shouldn't be browsers anyway).
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { eq } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { resolvePrincipalEmail } from "./principal-email";
import {
  loadClosePageContext,
  renderClosePageHtml,
  submitClose,
  escapeHtml,
  type CloseFormInput,
  type RenderOptions,
} from "./close-page";

const LOCALHOST_RE = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
const HEADER_X_FORWARDED_FOR = "x-forwarded-for";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const BANNER_QUERY_KEY = "banner";

export async function handleCloseRequest(
  req: IncomingMessage,
  res: ServerResponse,
  db: DB,
): Promise<void> {
  // 1. Localhost-only host header.
  const host = (req.headers.host ?? "").toLowerCase();
  if (!LOCALHOST_RE.test(host)) {
    return sendJson(res, 403, { error: "non_localhost" });
  }
  // 2. Reject any proxy header.
  if (req.headers[HEADER_X_FORWARDED_FOR]) {
    return sendJson(res, 403, { error: "proxy_not_allowed" });
  }

  const method = (req.method ?? "GET").toUpperCase();
  if (method !== "GET" && method !== "POST") {
    return sendJson(res, 405, { error: "method_not_allowed" });
  }

  const url = parseUrl(req);
  const pathMatch = matchClosePath(url.pathname);
  if (!pathMatch) {
    // The api-command server only mounts /api/command and /close/* —
    // a path that fails both falls through to the server's 404. We
    // assume the dispatcher already filtered, but defend anyway.
    return sendJson(res, 404, { error: "not_found" });
  }
  const projectId = pathMatch.id;
  if (!UUID_RE.test(projectId)) {
    return sendHtml(res, 404, errorHtml("Invalid project id"));
  }

  // 3. Local principal-email guard.
  const email = resolvePrincipalEmail();
  if (!email) {
    return sendHtml(
      res,
      401,
      errorHtml(
        "Set COUNCIL_PRINCIPAL_EMAIL or write ~/.council/principal-email " +
          "to identify the principal for this close page.",
      ),
    );
  }

  // 4. Map to user.
  const [user] = await db
    .select()
    .from(users)
    .where(eq(users.email, email))
    .limit(1);
  if (!user) {
    return sendHtml(
      res,
      401,
      errorHtml(`No users row for principal email '${email}'.`),
    );
  }
  const principal = { id: user.id, email: user.email, tz: user.tz };

  if (method === "GET") {
    return handleGet(db, principal, projectId, url, res);
  }
  return handlePost(req, db, principal, projectId, res);
}

// ---------------------------------------------------------------------------
// GET — render
// ---------------------------------------------------------------------------

async function handleGet(
  db: DB,
  principal: { id: string; email: string; tz: string },
  projectId: string,
  url: URL,
  res: ServerResponse,
): Promise<void> {
  const ctx = await loadClosePageContext(db, principal, projectId);
  if (!ctx) {
    // Cross-principal or non-existent — collapse to 404.
    return sendHtml(res, 404, errorHtml("Council not found."));
  }
  const banner = bannerFromQuery(url);
  return sendHtml(res, 200, renderClosePageHtml(ctx, { banner }));
}

function bannerFromQuery(url: URL): RenderOptions["banner"] {
  const code = url.searchParams.get(BANNER_QUERY_KEY);
  if (!code) return undefined;
  if (code === "closed") {
    return {
      kind: "success",
      text: "Closure recorded. The council is now principal_approved.",
    };
  }
  if (code.startsWith("warn:")) {
    return { kind: "warning", text: decodeURIComponent(code.slice(5)) };
  }
  if (code.startsWith("err:")) {
    return { kind: "error", text: decodeURIComponent(code.slice(4)) };
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// POST — submit
// ---------------------------------------------------------------------------

async function handlePost(
  req: IncomingMessage,
  db: DB,
  principal: { id: string; email: string; tz: string },
  projectId: string,
  res: ServerResponse,
): Promise<void> {
  const body = await readFormBody(req).catch((err) => err as Error);
  if (body instanceof Error) {
    return sendHtml(res, 400, errorHtml(`Invalid form body: ${body.message}`));
  }
  const form = paramsToForm(body);
  const result = await submitClose(db, principal, projectId, form);
  if (!result.ok) {
    // Re-render the page with an inline error banner so the principal
    // can correct without losing context. We re-load the context to
    // get fresh handoff state.
    const ctx = await loadClosePageContext(db, principal, projectId);
    if (!ctx) {
      return sendHtml(res, 404, errorHtml("Council not found."));
    }
    return sendHtml(
      res,
      400,
      renderClosePageHtml(ctx, {
        banner: { kind: "error", text: result.error },
      }),
    );
  }

  // Success — 303 to the GET so a refresh doesn't re-submit.
  const banner = result.memoFileWarning
    ? `warn:${encodeURIComponent("Closure recorded but memo file write failed: " + result.memoFileWarning)}`
    : "closed";
  res.statusCode = 303;
  res.setHeader(
    "Location",
    `/close/${encodeURIComponent(projectId)}?${BANNER_QUERY_KEY}=${banner}`,
  );
  res.end();
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function matchClosePath(pathname: string): { id: string } | null {
  // Accept both /close/:id and /close/:id/ (trailing slash tolerant).
  const m = pathname.match(/^\/close\/([^/]+)\/?$/);
  if (!m) return null;
  return { id: decodeURIComponent(m[1]!) };
}

function parseUrl(req: IncomingMessage): URL {
  const host = req.headers.host ?? "127.0.0.1";
  return new URL(req.url ?? "/", `http://${host}`);
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(body));
}

function sendHtml(res: ServerResponse, status: number, html: string): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.end(html);
}

function errorHtml(message: string): string {
  return [
    "<!doctype html>",
    '<html lang="en"><head><meta charset="utf-8">',
    "<title>Council — error</title></head>",
    '<body style="font-family: system-ui, sans-serif; max-width:48rem; margin:2rem auto; padding:0 1rem;">',
    "<h1>Cannot show close page</h1>",
    `<p>${escapeHtml(message)}</p>`,
    "</body></html>",
  ].join("\n");
}

async function readFormBody(req: IncomingMessage): Promise<URLSearchParams> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(chunk as Buffer);
    if (chunks.reduce((n, b) => n + b.length, 0) > 1024 * 1024) {
      throw new Error("request body too large");
    }
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return new URLSearchParams(text);
}

function paramsToForm(p: URLSearchParams): CloseFormInput {
  return {
    endorsedPoints: p.get("endorsedPoints") ?? undefined,
    rejectedPoints: p.get("rejectedPoints") ?? undefined,
    unresolvedPoints: p.get("unresolvedPoints") ?? undefined,
    doNotRelitigate: p.get("doNotRelitigate") ?? undefined,
    currentCut: p.get("currentCut") ?? undefined,
    whatWouldReopen: p.get("whatWouldReopen") ?? undefined,
    rationale: p.get("rationale") ?? undefined,
    closureType: p.get("closureType") ?? undefined,
  };
}
