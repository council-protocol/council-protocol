/**
 * Council MCP — auth context.
 *
 * Single principal (the principal) per local install. Auth resolves from MCP env:
 *
 *   COUNCIL_PRINCIPAL_EMAIL  → identifies the principal user row
 *   COUNCIL_MCP_AGENT_LABEL  → which delegate agent (claude-code,
 *                               codex-cli) is calling
 *
 * Resolution table:
 *   email unset                         → actorKind='anonymous'
 *   email set, user not in DB           → actorKind='anonymous'
 *   email set, label set, user in DB    → actorKind='delegate' with
 *                                          per-label llm_agent row
 *   email set, label unset, user in DB  → actorKind='delegate' with
 *                                          hybrid agent (legacy fallback)
 *
 * Production MCP path NEVER returns actorKind='principal'. Most
 * principal writes (start/directive, approve/overrule editing) flow
 * through the local HTTP bridge (`/api/command`) and the close page.
 * The MCP surface has one narrow bridge, `council.end`, for Codex-like
 * clients without slash commands; it builds a separate principal
 * context before writing closure.
 */
import { eq } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import {
  getOrCreateLocalAgent,
  getOrCreateLlmAgent,
  type AgentIdentity,
} from "@/lib/protocol/agent";
import { notAuthenticated } from "./errors";

export type ActorKind = "delegate" | "principal" | "anonymous";

export type CouncilUser = {
  id: string;
  email: string;
  tz: string;
};

export type CouncilAuthContext = {
  principal: CouncilUser | null;
  delegateAgent: AgentIdentity | null;
  actorKind: ActorKind;
};

export async function resolveAuthFromEnv(
  db: DB,
): Promise<CouncilAuthContext> {
  const email = process.env.COUNCIL_PRINCIPAL_EMAIL?.trim();
  if (!email) {
    return { principal: null, delegateAgent: null, actorKind: "anonymous" };
  }

  const [row] = await db
    .select()
    .from(users)
    .where(eq(users.email, email))
    .limit(1);
  if (!row) {
    // Email set but no user row exists yet — fail soft to anonymous so
    // probe-style tools can still report identity is missing.
    return { principal: null, delegateAgent: null, actorKind: "anonymous" };
  }

  const principal: CouncilUser = {
    id: row.id,
    email: row.email,
    tz: row.tz,
  };

  const label = process.env.COUNCIL_MCP_AGENT_LABEL?.trim();
  const agent = label
    ? await getOrCreateLlmAgent(db, principal.id, label)
    : await getOrCreateLocalAgent(db, principal.id);

  return {
    principal,
    delegateAgent: agent,
    actorKind: "delegate",
  };
}

/**
 * Throw `not_authenticated` if the context has no resolved principal.
 * Tool handlers that need an authenticated identity call this first.
 *
 * After this assertion, principal and delegateAgent are guaranteed
 * non-null and actorKind is 'delegate' (production MCP) or 'principal'
 * (test contexts only — see buildAuthContextForTest).
 */
export function requireAuthenticated(
  ctx: CouncilAuthContext,
): asserts ctx is CouncilAuthContext & {
  principal: CouncilUser;
  delegateAgent: AgentIdentity;
  actorKind: "delegate" | "principal";
} {
  if (
    ctx.actorKind === "anonymous" ||
    ctx.principal === null ||
    ctx.delegateAgent === null
  ) {
    throw notAuthenticated();
  }
}

/**
 * Test helper. Production code MUST use `resolveAuthFromEnv` instead.
 *
 * Two shapes:
 *   {user, agent}     → actorKind='delegate' (standard MCP path)
 *   {user, agent, principalKind: true}
 *                     → actorKind='principal' (web/HTTP bridge path,
 *                        only reachable in C4/C5; tests exercise
 *                        principal-only paths via this branch)
 */
export function buildAuthContextForTest(args: {
  user: CouncilUser | null;
  agent: AgentIdentity | null;
  principalKind?: boolean;
}): CouncilAuthContext {
  const { user, agent, principalKind } = args;
  if (!user || !agent) {
    return { principal: null, delegateAgent: null, actorKind: "anonymous" };
  }
  return {
    principal: user,
    delegateAgent: agent,
    actorKind: principalKind ? "principal" : "delegate",
  };
}
