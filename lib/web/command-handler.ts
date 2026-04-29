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
  setAlias,
} from "./state-files";
import {
  promptForRespond,
  promptForMemo,
  promptForEnd,
  promptForStart,
  promptForDirectiveAck,
} from "./next-action";
import { project, decision } from "@/lib/db/schema";
import { submitEntry } from "@/lib/mcp/internal/entries";
import { packHandoff } from "@/lib/mcp/tools/handoff";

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
      kind: "ended";
      projectKey: string;
      nextActionPrompt: string;
      /** Path to the close page on the same /api/command host.
       *  Slash-command body composes the absolute URL by prefixing
       *  COUNCIL_API_BASE_URL. Spec §11 conformance test #4: end must
       *  link the close page; no blind commit. */
      closeUrl: string;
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

  // Verify the council has at least one substantive entry. Spec §5.6
  // refuses end-on-empty with the fixed copy.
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

  // Write the principal's summarize directive so handoff renders it
  // as the "current phase = wrapping up" signal.
  await submitEntry(input.db, ctx, {
    projectId: proj.id,
    kind: "directive",
    body: note ?? "End of debate. Synthesize a final memo and propose closure.",
    structuredJson: {
      directive_type: "summarize",
      directive_target: null,
      window_id: input.windowId,
    },
  });

  const closeUrl = `/close/${proj.id}`;
  const viewerName = input.alias ?? input.agentLabel ?? "current agent";
  const prompt = promptForEnd({
    projectKey: proj.key,
    viewerName,
    note,
    closeUrl,
  });

  return {
    ok: true,
    kind: "ended",
    projectKey: proj.key,
    nextActionPrompt: prompt,
    closeUrl,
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
