/**
 * council.end — principal-requested normal closure from an MCP client.
 *
 * This is the Codex-side counterpart to the Claude slash command
 * `/council end`. It exists because Codex currently has no working
 * slash-command bridge: when the principal explicitly types
 * "council end" in a Codex window, the agent needs one MCP call that
 * routes to the same principal closure core.
 *
 * Agents must not call this autonomously. Agent consensus still uses
 * council.propose_close; principal closure remains a principal action.
 */
import { z } from "zod";
import type { DB } from "@/lib/db/client";
import type { CouncilAuthContext } from "../auth";
import { requireAuthenticated } from "../auth";
import { endCouncil } from "@/lib/web/end-council";
import { expectStringOptional, expectUuidOptional } from "../validate";
import { invalidInput } from "../errors";

export const endInputShape = {
  projectId: z.unknown().optional(),
  note: z.unknown().optional(),
} as const;

type EndArgs = {
  projectId?: unknown;
  note?: unknown;
};

export type EndOutput = {
  projectKey: string;
  decisionId: string;
  markdown: string;
};

export async function end(
  db: DB,
  ctx: CouncilAuthContext,
  args: EndArgs,
): Promise<EndOutput> {
  requireAuthenticated(ctx);
  const projectId = expectUuidOptional(args.projectId, "projectId");
  const note = expectStringOptional(args.note, "note");

  const result = await endCouncil(db, ctx.principal, {
    projectId,
    note,
  });
  if (!result.ok) {
    throw invalidInput(result.error);
  }
  return {
    projectKey: result.projectKey,
    decisionId: result.decisionId,
    markdown: result.markdown,
  };
}
