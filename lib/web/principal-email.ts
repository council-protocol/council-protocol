/**
 * Principal-email resolver for principal-authenticated local routes.
 *
 * /api/command reads the email from the X-COUNCIL-Principal-Email
 * header — slash commands set it explicitly, and the agent runs the
 * curl. The close page is a browser-rendered HTML form, so we cannot
 * count on a custom header being present on every request.
 *
 * Spec §10 calls for a "principal-only local session token or
 * equivalent local guard." For MVP, the equivalent guard is the
 * combination of:
 *   - localhost-only network binding (api-close.ts enforces)
 *   - reading the principal email from a local source the browser
 *     cannot influence: the `COUNCIL_PRINCIPAL_EMAIL` env var or the
 *     `~/.council/principal-email` file. The browser doesn't reach
 *     either; only the server process does.
 *
 * Resolution order (first hit wins):
 *   1. process.env.COUNCIL_PRINCIPAL_EMAIL
 *   2. <stateDir>/principal-email file (exact same dir conventions as
 *      state-files.ts: COUNCIL_STATE_DIR, else ~/.council)
 *
 * Returns null when neither source has a non-empty email.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { councilDir } from "./state-files";

export function principalEmailPath(dir?: string): string {
  return join(dir ?? councilDir(), "principal-email");
}

export function resolvePrincipalEmail(): string | null {
  const fromEnv = process.env.COUNCIL_PRINCIPAL_EMAIL?.trim();
  if (fromEnv) return fromEnv;
  try {
    const raw = readFileSync(principalEmailPath(), "utf8").trim();
    return raw || null;
  } catch {
    return null;
  }
}
