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
    "Step 2: synthesize and persist the memo by calling the",
    "`council.memo` MCP tool. structuredJson must include non-empty",
    "`claims`. Strongly recommended additional fields (snake_case):",
    "  - surviving_points",
    "  - rejected_branches",
    "  - unresolved_objections",
    "  - do_not_relitigate (candidates; binding only after closure)",
    "  - current_cut, if known",
    "  - what_would_reopen, if known",
    "  - suggested_next_step",
    "",
    "Hard rule: `council.memo` is NOT closure. The substrate enforces",
    "this — memo entries cannot create or mutate any decision row,",
    "including principal_approved. To propose closure the principal",
    "must run `/council end`; the principal closes via the close page.",
    note(input.note),
  ]
    .filter(Boolean)
    .join("\n");
}

export function promptForEnd(
  input: NextActionInput & { closeUrl?: string },
): string {
  const closeLine = input.closeUrl
    ? `Then tell the principal to open the close page: ${input.closeUrl}\n` +
      "(prefix with COUNCIL_API_BASE_URL when printing — e.g.,\n" +
      `\`http://localhost:3000${input.closeUrl}\`).`
    : "After `council.propose_close` lands, the principal will approve or\n" +
      "overrule on the close page.";
  return [
    `You are ${input.viewerName} in council \`${input.projectKey}\`.`,
    "",
    "The principal has called `/council end`.",
    "",
    "Step 1: call `council.handoff` to confirm current state.",
    "",
    "Step 2: call `council.memo` to write the final memo. claims is",
    "required; populate the optional snake_case fields where you have",
    "evidence (surviving_points, rejected_branches, unresolved_objections,",
    "do_not_relitigate, current_cut, what_would_reopen, suggested_next_step).",
    "",
    "Step 3: call `council.propose_close` with:",
    "  - endorsedPoints",
    "  - rejectedPoints",
    "  - unresolvedPoints",
    "  - doNotRelitigate",
    "  - currentCut",
    "  - whatWouldReopen  (REQUIRED — use 'final_no_reopen' for hard close)",
    "",
    closeLine,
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
