/**
 * Build a CouncilAuthContext with actorKind='principal' from a user
 * row.
 *
 * Production MCP path NEVER returns actorKind='principal' (production
 * guarantee in lib/mcp/auth.ts). Principal contexts only flow through:
 *   1. The /api/command HTTP bridge for principal commands (/council
 *      "topic", /council directive, /council end). [C4]
 *   2. The /close/:id close-page server action for principal closure
 *      (writes principal_approved decision). [C5]
 *   3. The council.end MCP bridge for Codex-like clients without slash
 *      commands. It is only for an explicit principal "council end"
 *      instruction.
 *
 * Both build the principal context here. The "delegateAgent" field on
 * the context — slightly misnomered when the actor is the principal —
 * still needs to be populated because every entry/decision write
 * requires a non-null actor_id, and that actor_id resolves to the
 * principal's hybrid agent_identity row (one per user).
 */
import type { CouncilAuthContext } from "@/lib/mcp/auth";
import type { DB } from "@/lib/db/client";
import { getOrCreateLocalAgent } from "@/lib/protocol/agent";

export type PrincipalUser = {
  id: string;
  email: string;
  tz: string;
};

export async function buildPrincipalWebContext(
  db: DB,
  user: PrincipalUser,
): Promise<CouncilAuthContext> {
  const agent = await getOrCreateLocalAgent(db, user.id);
  return {
    principal: user,
    delegateAgent: agent,
    actorKind: "principal",
  };
}
