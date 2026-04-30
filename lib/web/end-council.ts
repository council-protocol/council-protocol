/**
 * Shared principal closure path for `/council end` and `council.end`.
 *
 * This keeps the two "principal typed end in an agent window" paths
 * identical:
 *   - Claude Code slash command -> /api/command -> handleCommand
 *   - Codex/other MCP client    -> council.end
 *
 * Both routes are local-principal bridges. Agents still cannot write
 * principal_approved rows through council.propose_close; the closure
 * row is written by submitClose, which builds actor_kind='principal'
 * and calls approveDecision.
 */
import { and, desc, eq, ne } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { decision, entry, project } from "@/lib/db/schema";
import type { PrincipalUser } from "./principal-context";
import { buildPrincipalWebContext } from "./principal-context";
import {
  clearCurrentProjectId,
  readCurrentProjectId,
} from "./state-files";
import { packHandoff } from "@/lib/mcp/tools/handoff";
import { submitClose, type CloseFormInput } from "./close-page";

export type EndCouncilResult =
  | {
      ok: true;
      projectKey: string;
      decisionId: string;
      markdown: string;
    }
  | { ok: false; error: string; hint?: string };

export async function endCouncil(
  db: DB,
  principal: PrincipalUser,
  args: {
    projectId?: string;
    note?: string;
    clearPointer?: boolean;
  } = {},
): Promise<EndCouncilResult> {
  const activeProjectId = readCurrentProjectId();
  const projectId = args.projectId ?? activeProjectId;
  if (!projectId) {
    return {
      ok: false,
      error: 'no active council; start one with /council "<topic>"',
    };
  }

  const [proj] = await db
    .select()
    .from(project)
    .where(
      and(
        eq(project.id, projectId),
        eq(project.principalUserId, principal.id),
      ),
    )
    .limit(1);
  if (!proj) {
    return {
      ok: false,
      error: "active council not found for this principal",
    };
  }

  const [alreadyClosed] = await db
    .select({ id: decision.id })
    .from(decision)
    .where(
      and(
        eq(decision.projectId, proj.id),
        eq(decision.kind, "principal_approved"),
      ),
    )
    .orderBy(desc(decision.createdAt), desc(decision.id))
    .limit(1);
  if (alreadyClosed) {
    if (args.clearPointer !== false && activeProjectId === proj.id) {
      clearCurrentProjectId();
    }
    return {
      ok: false,
      error: `Council \`${proj.key}\` is already closed.`,
    };
  }

  // Refuse on empty council. Query the DB directly instead of using
  // pack.entries: active handoff intentionally exposes only focused
  // must-read rows, not the full entry list.
  const [substantive] = await db
    .select({ id: entry.id })
    .from(entry)
    .where(and(eq(entry.projectId, proj.id), ne(entry.kind, "directive")))
    .limit(1);
  if (!substantive) {
    return {
      ok: false,
      error:
        "No council state to close yet.\nAsk the current agent to contribute first:\n/council respond",
    };
  }

  const ctx = await buildPrincipalWebContext(db, principal);
  const pack = await packHandoff(db, ctx, { projectId: proj.id });
  const provisional =
    pack.decisions.find((d) => d.kind === "agent_provisional") ?? null;

  const surviving = provisional?.endorsedPoints ?? pack.endorsedPoints;
  const rejected = provisional?.rejectedPoints ?? pack.rejectedPoints;
  const unresolved = provisional?.unresolvedPoints ?? pack.unresolvedPoints;
  const dnr = provisional?.doNotRelitigate ?? pack.doNotRelitigate;
  const currentCut = provisional?.currentCut ?? pack.currentCut ?? "";
  const whatWouldReopen =
    provisional?.whatWouldReopen?.trim() ||
    pack.whatWouldReopen?.trim() ||
    "final_no_reopen";
  const rationale = (args.note ?? provisional?.rationale ?? "").trim();

  const form: CloseFormInput = {
    endorsedPoints: surviving.join("\n"),
    rejectedPoints: rejected.join("\n"),
    unresolvedPoints: unresolved.join("\n"),
    doNotRelitigate: dnr.join("\n"),
    currentCut,
    whatWouldReopen,
    rationale,
    closureType: "normal",
  };

  const result = await submitClose(db, principal, proj.id, form);
  if (!result.ok) return { ok: false, error: result.error };

  if (args.clearPointer !== false && activeProjectId === proj.id) {
    clearCurrentProjectId();
  }

  const lines: string[] = [];
  lines.push(`Council \`${proj.key}\` closed (normal).`);
  if (rationale) {
    lines.push("");
    lines.push(`Rationale: ${rationale}`);
  }
  if (surviving.length > 0) {
    lines.push("");
    lines.push("Survived:");
    for (const s of surviving) lines.push(`  - ${s}`);
  }
  if (whatWouldReopen !== "final_no_reopen") {
    lines.push("");
    lines.push(`What would reopen: ${whatWouldReopen}`);
  }
  if (result.memoFileWarning) {
    lines.push("");
    lines.push(`Warning: ${result.memoFileWarning}`);
  } else if (result.memoFile) {
    lines.push("");
    lines.push(`Memo saved: ${result.memoFile}`);
    lines.push(
      "Fresh handoff is compacted; future agents inherit the survived state.",
    );
  }

  return {
    ok: true,
    projectKey: proj.key,
    decisionId: result.decisionId,
    markdown: lines.join("\n"),
  };
}
