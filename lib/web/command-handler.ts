/**
 * Council command handler.
 *
 * Dispatches a ParsedCommand to:
 *   - principal-only writes (start, directive, end) — uses
 *     buildPrincipalWebContext + submitEntry
 *   - agent-facing prompts (respond, memo) — generates a
 *     next-action prompt; the agent then calls MCP tools
 *   - state queries (status) — calls packHandoff with principal
 *     context and returns the rendered markdown
 *   - local file ops (alias) — writes ~/.council/aliases.json
 *
 * Commands fall into three categories:
 *
 *   1. Stateful writes through the substrate. Server fills actor_id
 *      / actor_kind from the principal context. The DB CHECK from C1
 *      gates principal-only kinds.
 *
 *   2. Read-only queries. Markdown render is generated and returned.
 *
 *   3. Local fs side-effects (current-project pointer, aliases).
 *      These never touch the substrate and have no auth requirements
 *      beyond localhost trust (enforced in api-command).
 *
 * The handler returns a tagged-union response. The HTTP wrapper
 * (api-command.ts) serializes it as JSON to the slash-command body.
 */
import { eq, and, desc } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import type { ParsedCommand } from "./command-parser";
import {
  buildPrincipalWebContext,
  type PrincipalUser,
} from "./principal-context";
import {
  readCurrentProjectId,
  writeCurrentProjectId,
  clearCurrentProjectId,
  setAlias,
} from "./state-files";
import {
  promptForRespond,
  promptForMemo,
  promptForStart,
  promptForDirectiveAck,
} from "./next-action";
import { project, decision } from "@/lib/db/schema";
import { submitEntry } from "@/lib/mcp/internal/entries";
import { packHandoff } from "@/lib/mcp/tools/handoff";
import { submitClose, type CloseFormInput } from "./close-page";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type HandlerInput = {
  db: DB;
  parsed: ParsedCommand;
  principal: PrincipalUser;
  /** Caller's window id, resolved by the slash-command body. */
  windowId: string | null;
  /** Caller's alias from ~/.council/aliases.json[windowId], if any. */
  alias: string | null;
  /** Caller's MCP agent label (claude-code / codex-cli). Used to
   *  populate viewer.agentLabel in the next-action prompt. */
  agentLabel: string | null;
};

export type HandlerResponse =
  | {
      ok: true;
      kind: "status";
      markdown: string;
      projectKey: string | null;
    }
  | {
      ok: true;
      kind: "session_started";
      projectId: string;
      projectKey: string;
      nextActionPrompt: string;
    }
  | {
      ok: true;
      kind: "directive_written";
      projectKey: string;
      nextActionPrompt: string;
    }
  | {
      ok: true;
      kind: "agent_action";
      projectKey: string;
      nextActionPrompt: string;
    }
  | {
      ok: true;
      kind: "alias_set";
      windowId: string;
      alias: string;
    }
  | {
      ok: true;
      kind: "note_recorded";
      projectKey: string;
      entryId: string;
      /** Short confirmation markdown the agent prints verbatim. */
      markdown: string;
    }
  | {
      ok: true;
      kind: "ended";
      projectKey: string;
      /** id of the principal_approved decision row written. */
      decisionId: string;
      /** Short confirmation markdown for the agent to print verbatim.
       *  No closeUrl — /council end IS the closure path now; the close
       *  page (C5) is the optional edit/overrule UI, not a required
       *  step. Spec §5.6 + §11 #4 (revised). */
      markdown: string;
    }
  | { ok: false; error: string; hint?: string };

// ---------------------------------------------------------------------------
// Top-level dispatch
// ---------------------------------------------------------------------------

export async function handleCommand(
  input: HandlerInput,
): Promise<HandlerResponse> {
  const { parsed } = input;
  switch (parsed.kind) {
    case "error":
      return { ok: false, error: parsed.message, hint: parsed.hint };
    case "status":
      return handleStatus(input);
    case "start":
      return handleStart(input, parsed.topic);
    case "directive":
      return handleDirective(input, parsed.body);
    case "respond":
      return handleRespond(input, parsed.note);
    case "memo":
      return handleMemo(input, parsed.note);
    case "note":
      return handleNote(input, parsed.body);
    case "alias":
      return handleAlias(input, parsed.name);
    case "end":
      return handleEnd(input, parsed.note);
    default: {
      const _exhaustive: never = parsed;
      void _exhaustive;
      return { ok: false, error: "unknown command kind" };
    }
  }
}

// ---------------------------------------------------------------------------
// status — /council
// ---------------------------------------------------------------------------

async function handleStatus(input: HandlerInput): Promise<HandlerResponse> {
  const projectId = readCurrentProjectId();
  if (!projectId) {
    return {
      ok: true,
      kind: "status",
      markdown: 'No active council. Type /council "<topic>" to start.',
      projectKey: null,
    };
  }
  const ctx = await buildPrincipalWebContext(input.db, input.principal);
  // Render the handoff with the calling window's viewer identity.
  // Without this override, status would show the principal's hybrid
  // agent on every call — the You-are/Addressed-to/Your-action lines
  // would not reflect which agent window actually ran /council.
  const pack = await packHandoff(input.db, ctx, {
    projectId,
    viewerOverride: {
      windowId: input.windowId,
      agentLabel: input.agentLabel,
    },
  });
  return {
    ok: true,
    kind: "status",
    markdown: pack.markdown,
    projectKey: pack.projectKey,
  };
}

// ---------------------------------------------------------------------------
// start — /council "topic"
// ---------------------------------------------------------------------------

async function handleStart(
  input: HandlerInput,
  topic: string,
): Promise<HandlerResponse> {
  const ctx = await buildPrincipalWebContext(input.db, input.principal);
  const key = slugifyTopic(topic);

  // Spec §5.1: refuse a new topic when an active council is already
  // pinned. "Active" = the current-project pointer references a
  // project owned by the principal that has no principal_approved
  // decision yet. Same-key invocation falls through to idempotent
  // reuse below; only a *different* topic on top of an active council
  // is the ambiguity we refuse.
  const pinnedId = readCurrentProjectId();
  if (pinnedId) {
    const [pinned] = await input.db
      .select()
      .from(project)
      .where(
        and(
          eq(project.id, pinnedId),
          eq(project.principalUserId, input.principal.id),
        ),
      )
      .limit(1);
    if (pinned && pinned.key !== key) {
      const [closed] = await input.db
        .select({ id: decision.id })
        .from(decision)
        .where(
          and(
            eq(decision.projectId, pinned.id),
            eq(decision.kind, "principal_approved"),
          ),
        )
        .orderBy(desc(decision.createdAt))
        .limit(1);
      if (!closed) {
        return {
          ok: false,
          error:
            `An active council exists: ${pinned.key}.\n` +
            `Run /council end to finalize it before starting a new one.\n` +
            `To switch context manually, edit ~/.council/current-project.`,
        };
      }
    }
  }

  // Idempotent: if a project with this key already exists for the
  // principal, reuse it. Otherwise insert a new one.
  const [existing] = await input.db
    .select()
    .from(project)
    .where(
      and(
        eq(project.principalUserId, input.principal.id),
        eq(project.key, key),
      ),
    )
    .limit(1);

  let p = existing;
  let isNew = false;
  if (!p) {
    const [inserted] = await input.db
      .insert(project)
      .values({
        principalUserId: input.principal.id,
        key,
        name: topic,
      })
      .returning();
    if (!inserted) throw new Error("handleStart: insert returned no row");
    p = inserted;
    isNew = true;
  }

  // On first creation, write the diverge directive. Re-runs do not
  // duplicate the directive.
  if (isNew) {
    await submitEntry(input.db, ctx, {
      projectId: p.id,
      kind: "directive",
      body: `Diverge: ${topic}. Each agent should think independently before reading others.`,
      structuredJson: {
        directive_type: "diverge",
        directive_target: null,
        window_id: input.windowId,
      },
    });
  }

  // Update the local pointer so subsequent /council commands target
  // this project without UUID typing.
  writeCurrentProjectId(p.id);

  const viewerName = input.alias ?? input.agentLabel ?? "current agent";
  const prompt = promptForStart({
    projectId: p.id,
    projectKey: p.key,
    viewerName,
  });

  return {
    ok: true,
    kind: "session_started",
    projectId: p.id,
    projectKey: p.key,
    nextActionPrompt: prompt,
  };
}

// ---------------------------------------------------------------------------
// directive — /council directive "..."
// ---------------------------------------------------------------------------

async function handleDirective(
  input: HandlerInput,
  body: string,
): Promise<HandlerResponse> {
  const proj = await requireActiveProject(input);
  if ("ok" in proj) return proj;

  const ctx = await buildPrincipalWebContext(input.db, input.principal);
  await submitEntry(input.db, ctx, {
    projectId: proj.id,
    kind: "directive",
    body,
    structuredJson: {
      directive_type: "address",
      directive_target: null,
      window_id: input.windowId,
    },
  });

  const viewerName = input.alias ?? input.agentLabel ?? "current agent";
  const prompt = promptForDirectiveAck({
    projectId: proj.id,
    projectKey: proj.key,
    viewerName,
    directiveBody: body,
    expectedNextAgent: null,
  });

  return {
    ok: true,
    kind: "directive_written",
    projectKey: proj.key,
    nextActionPrompt: prompt,
  };
}

// ---------------------------------------------------------------------------
// respond — /council respond
// ---------------------------------------------------------------------------

async function handleRespond(
  input: HandlerInput,
  note?: string,
): Promise<HandlerResponse> {
  const proj = await requireActiveProject(input);
  if ("ok" in proj) return proj;

  const viewerName = input.alias ?? input.agentLabel ?? "current agent";
  const prompt = promptForRespond({
    projectId: proj.id,
    projectKey: proj.key,
    viewerName,
    note,
  });
  return {
    ok: true,
    kind: "agent_action",
    projectKey: proj.key,
    nextActionPrompt: prompt,
  };
}

// ---------------------------------------------------------------------------
// memo — /council memo
// ---------------------------------------------------------------------------

async function handleMemo(
  input: HandlerInput,
  note?: string,
): Promise<HandlerResponse> {
  const proj = await requireActiveProject(input);
  if ("ok" in proj) return proj;

  const viewerName = input.alias ?? input.agentLabel ?? "current agent";
  const prompt = promptForMemo({
    projectId: proj.id,
    projectKey: proj.key,
    viewerName,
    note,
  });
  return {
    ok: true,
    kind: "agent_action",
    projectKey: proj.key,
    nextActionPrompt: prompt,
  };
}

// ---------------------------------------------------------------------------
// note — /council note "..."
// ---------------------------------------------------------------------------
//
// Direct write through the bridge: the principal said "X is the key
// constraint" in some agent window; the bridge writes a kind='note'
// entry with actor_kind='principal' so all OTHER windows see it on
// next handoff. No round-trip to the agent. Notes are explicitly
// non-state-changing — claims not required.

async function handleNote(
  input: HandlerInput,
  body: string,
): Promise<HandlerResponse> {
  const proj = await requireActiveProject(input);
  if ("ok" in proj) return proj;

  const ctx = await buildPrincipalWebContext(input.db, input.principal);
  const speakerAlias = input.alias ?? "principal";
  const { entry: row } = await submitEntry(input.db, ctx, {
    projectId: proj.id,
    kind: "note",
    body,
    structuredJson: {
      // /council note is the principal typing context into the bridge,
      // so the convention is principal_context. Agents calling
      // council.note via MCP set note_type='agent_utterance' or
      // 'principal_context' depending on which direction they're
      // mirroring (see AGENTS.md).
      note_type: "principal_context",
      speaker_alias: speakerAlias,
      context_share: true,
      window_id: input.windowId,
    },
  });

  return {
    ok: true,
    kind: "note_recorded",
    projectKey: proj.key,
    entryId: row.id,
    markdown: `Noted: ${body}`,
  };
}

// ---------------------------------------------------------------------------
// alias — /council alias <name>
// ---------------------------------------------------------------------------

async function handleAlias(
  input: HandlerInput,
  name: string,
): Promise<HandlerResponse> {
  if (!input.windowId) {
    return {
      ok: false,
      error:
        "no window id resolved — set COUNCIL_WINDOW_ID in this terminal's environment",
      hint: "Aliases are window-local; the resolver could not identify this terminal.",
    };
  }
  setAlias(input.windowId, name);
  return {
    ok: true,
    kind: "alias_set",
    windowId: input.windowId,
    alias: name,
  };
}

// ---------------------------------------------------------------------------
// end — /council end
// ---------------------------------------------------------------------------

async function handleEnd(
  input: HandlerInput,
  note?: string,
): Promise<HandlerResponse> {
  const proj = await requireActiveProject(input);
  if ("ok" in proj) return proj;

  // Refuse on empty council (spec §5.6 fixed copy).
  const ctx = await buildPrincipalWebContext(input.db, input.principal);
  const pack = await packHandoff(input.db, ctx, { projectId: proj.id });
  const substantive = pack.entries.filter((e) => e.kind !== "directive");
  if (substantive.length === 0) {
    return {
      ok: false,
      error:
        "No council state to close yet.\nAsk the current agent to contribute first:\n/council respond",
    };
  }

  // /council end IS the principal closure path (spec §5.6 revised).
  // The principal said "end" from a localhost-trusted agent window
  // with their email; the same trust level the close page used.
  // Write principal_approved directly — no readiness-check, no web
  // round-trip required. The close page (C5) remains as the optional
  // edit/overrule UI for the case where the principal wants to adjust
  // prefilled fields.
  //
  // Defaults: prefill from the latest agent_provisional decision when
  // present, otherwise from the handoff projection. whatWouldReopen
  // falls back to "final_no_reopen" so the principal isn't forced to
  // type one to close. closure_type = normal — overrule is reachable
  // only via the close page (kept intentionally rare).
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
  const rationale = (note ?? provisional?.rationale ?? "").trim();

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

  const result = await submitClose(input.db, input.principal, proj.id, form);
  if (!result.ok) {
    return { ok: false, error: result.error };
  }

  // Clear the active-project pointer — once a council is closed the
  // principal should be free to start the next topic without §5.1
  // "active council exists" friction.
  clearCurrentProjectId();

  // Confirmation markdown the agent prints verbatim. Keep it short
  // and avoid UUIDs (spec §12 disqualifying feel).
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
    lines.push("Fresh handoff is compacted; future agents inherit the survived state.");
  }
  return {
    ok: true,
    kind: "ended",
    projectKey: proj.key,
    decisionId: result.decisionId,
    markdown: lines.join("\n"),
  };
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

type ActiveProjectMiss = { ok: false; error: string; hint?: string };

async function requireActiveProject(
  input: HandlerInput,
): Promise<typeof project.$inferSelect | ActiveProjectMiss> {
  const projectId = readCurrentProjectId();
  if (!projectId) {
    return {
      ok: false,
      error: 'no active council; start one with /council "<topic>"',
    };
  }
  const [p] = await input.db
    .select()
    .from(project)
    .where(
      and(
        eq(project.id, projectId),
        eq(project.principalUserId, input.principal.id),
      ),
    )
    .limit(1);
  if (!p) {
    return {
      ok: false,
      error: "active council pointer references an unknown project",
      hint: "Reset the pointer by starting a new council, or clear ~/.council/current-project.",
    };
  }
  return p;
}

export function slugifyTopic(topic: string): string {
  // kebab-case lowercase, alphanumerics + hyphens, length-capped to
  // 60 chars. Strip diacritics by NFKD-decomposing.
  const normalized = topic
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "");
  const slug = normalized
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return slug || `council-${Date.now().toString(36)}`;
}
