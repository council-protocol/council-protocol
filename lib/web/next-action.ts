/**
 * Next-action prompts.
 *
 * After the HTTP API processes a slash command, it returns a string
 * the slash-command body hands to the agent as the agent's task for
 * THIS turn. The prompt is plain English: "call council.handoff
 * first, then submit a draft via council.respond with claims …".
 *
 * The agent reads the prompt, calls MCP tools accordingly, and
 * surfaces the result.
 *
 * These templates are tuned for Claude / Codex parsing. Keep them
 * imperative + structured. Agents handle natural language reliably
 * for tool composition; over-templating is unnecessary.
 */

export type AgentRole = "respond" | "synthesize" | "audit";

export type NextActionInput = {
  projectKey: string;
  /** The viewer's display name (alias if set, else label). */
  viewerName: string;
  /** Optional principal note attached to the slash command. */
  note?: string;
  /** Used by directive prompts to name who's expected to react next. */
  expectedNextAgent?: string | null;
};

// ---------------------------------------------------------------------------
// Per-command templates
// ---------------------------------------------------------------------------

export function promptForRespond(input: NextActionInput): string {
  return [
    `You are ${input.viewerName} in council \`${input.projectKey}\`.`,
    "",
    "Step 1: call the `council.handoff` MCP tool with this project's id.",
    "Read the returned markdown; pay attention to:",
    "  - your viewer block (Are you addressed? What is your action?)",
    "  - latest directive",
    "  - open challenges (must read)",
    "  - do_not_relitigate (binding)",
    "",
    "Step 2: contribute by calling ONE of these MCP tools:",
    "  - `council.respond`   — propose a draft (claims required)",
    "  - `council.challenge` — file a structured objection",
    "                          (challenges[] each with target_entry_id)",
    "  - `council.revise`    — revise your earlier draft",
    "                          (resolves_entry_ids required)",
    "  - `council.propose_close` — propose closure",
    "                          (only if discussion has converged)",
    "",
    "Hard rules:",
    "  - respond is not free chat — you MUST persist a structured state",
    "    change (claim / objection / amendment / proposed closure).",
    "  - do not re-litigate items in `doNotRelitigate`.",
    "  - if the directive is addressed to another window, reply that you",
    "    are standing by and ask the principal to switch to that window.",
    note(input.note),
  ]
    .filter(Boolean)
    .join("\n");
}

export function promptForMemo(input: NextActionInput): string {
  return [
    `You are ${input.viewerName} in council \`${input.projectKey}\`.`,
    "",
    "Step 1: call the `council.handoff` MCP tool to read current state.",
    "",
    "Step 2: synthesize a memo entry. Submit via the entries surface",
    "with `kind='memo'`. The memo is NOT a closure — it is a snapshot.",
    "structuredJson must include `claims` (non-empty); include also:",
    "  - what survived",
    "  - what was rejected",
    "  - what remains unresolved",
    "  - do-not-relitigate candidates",
    "  - current cut, if known",
    "",
    "Hard rule: `/council memo` does not approve closure. To propose a",
    "closure, the principal must run `/council end`.",
    note(input.note),
  ]
    .filter(Boolean)
    .join("\n");
}

export function promptForEnd(input: NextActionInput): string {
  return [
    `You are ${input.viewerName} in council \`${input.projectKey}\`.`,
    "",
    "The principal has called `/council end`.",
    "",
    "Step 1: call `council.handoff` to confirm current state.",
    "",
    "Step 2: write a final memo entry (kind='memo') summarizing what",
    "survived, what was rejected, what's unresolved, and the suggested",
    "current cut.",
    "",
    "Step 3: call `council.propose_close` with:",
    "  - endorsedPoints",
    "  - rejectedPoints",
    "  - unresolvedPoints",
    "  - doNotRelitigate",
    "  - currentCut",
    "  - whatWouldReopen  (REQUIRED — use 'final_no_reopen' for hard close)",
    "",
    "After your propose_close lands, the council enters",
    "`awaiting_principal_ruling`. The principal will approve or",
    "overrule on the close page.",
    note(input.note),
  ]
    .filter(Boolean)
    .join("\n");
}

export function promptForStart(input: NextActionInput): string {
  return [
    `Council \`${input.projectKey}\` started.`,
    "",
    `${input.viewerName}, you are addressed by the diverge directive.`,
    "",
    "Step 1: call `council.handoff` to read current state.",
    "",
    "Step 2: think INDEPENDENTLY about the topic. Submit your initial",
    "options/positions via `council.respond` with non-empty claims.",
    "Do not edit any files yet unless the principal explicitly asks.",
    "",
    "Step 3: print a one-line pointer for the next agent window. e.g.:",
    "  → Codex: open your council window and run `/council respond`",
    "",
    "Hard rule: respond is not free chat — every contribution must",
    "persist as a structured state change in the ledger.",
  ].join("\n");
}

export function promptForDirectiveAck(
  input: NextActionInput & { directiveBody: string },
): string {
  const target = input.expectedNextAgent
    ? input.expectedNextAgent
    : "the addressed agent";
  return [
    `Principal directive recorded in council \`${input.projectKey}\`:`,
    "",
    `> ${input.directiveBody}`,
    "",
    `Next: ${target} should run \`/council respond\` in their window.`,
    "If you (the current viewer) are the addressed agent, follow up",
    "with `/council respond` here. Otherwise this is a notification —",
    "wait for the addressed window to act.",
  ].join("\n");
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function note(text: string | undefined): string {
  if (!text || !text.trim()) return "";
  return `\nPrincipal note attached to this command: ${text.trim()}`;
}
