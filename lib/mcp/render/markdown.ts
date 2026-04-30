/**
 * Council handoff markdown renderer.
 *
 * Layout per spec §9 + §9.1:
 *
 *   1. header: # Council: <projectKey>
 *   2. viewer block: who am I, am I addressed, what should I do
 *   3. state-source badge: none / agent_provisional / principal_approved
 *   4. survived-state section (always populated; empty arrays render
 *      as "(none)")
 *   5. active discussion section — REDACTED when stateSource is
 *      'principal_approved' (compaction by state-projection)
 *
 * Hard rules from spec §8:
 *   - canonical user path MUST NOT expose UUIDs
 *   - claims, challenges, revisions, decisions render with C/O/R/D
 *     human-readable labels
 *
 * Hard rule from spec §9.1:
 *   - stateSource='principal_approved' → no entries expansion by
 *     default; emit a "<N> entries archived" footer instead. Future
 *     agents inherit the compact survived state.
 */
import type { entry, decision } from "@/lib/db/schema";
import type { IdLabels } from "./ids";

type EntryRow = typeof entry.$inferSelect;
type DecisionRow = typeof decision.$inferSelect;

export type ViewerForRender = {
  agentLabel: string | null;
  windowId: string | null;
  alias: string | null;
  isAddressed: boolean;
  requestedAction: string | null;
};

export type MarkdownPack = {
  projectKey: string;
  purpose: string;
  pattern: string;
  status: string;
  stateSource: "none" | "agent_provisional" | "principal_approved";
  viewer: ViewerForRender;
  endorsedPoints: string[];
  rejectedPoints: string[];
  unresolvedPoints: string[];
  doNotRelitigate: string[];
  currentCut: string | null;
  whatWouldReopen: string | null;
  /** Recent principal directives, newest first. The latest directive
   *  controls viewer.addressed/action; the bounded stack keeps
   *  consecutive instructions visible without expanding the full log. */
  recentDirectives: EntryRow[];
  /** Entries selected as must-read for this view. Empty when
   *  stateSource is 'principal_approved' (compacted). */
  mustReadEntries: EntryRow[];
  /** Recent kind='note' entries (cross-window context shares).
   *  Surfaced in a dedicated section so principal/agent observations
   *  added via council.note + /council note land where the next
   *  window will actually see them. Windowed by default; full list only
   *  for purpose='audit'. Empty post-closure. */
  recentNotes: EntryRow[];
  /** Total note count behind the windowed recentNotes list. */
  contextNoteCount: number;
  /** Total entries in the council; used for "<N> archived" footer. */
  totalEntries: number;
  /** The active proposal (agent_provisional) or final ruling
   *  (principal_approved), if any. */
  activeDecision: DecisionRow | null;
  ids: IdLabels;
};

export function renderHandoffMarkdown(p: MarkdownPack): string {
  const lines: string[] = [];

  // 1. Header
  lines.push(`# Council: ${p.projectKey}`);
  lines.push("");

  // 2. Viewer block (always shown — agents need to know who they are)
  lines.push("## You are");
  lines.push("");
  lines.push(`- Identity: ${describeViewer(p.viewer)}`);
  lines.push(
    `- Addressed: ${p.viewer.isAddressed ? "yes" : `no (waiting on another window)`}`,
  );
  lines.push(
    `- Your action: ${p.viewer.requestedAction ?? "standby"}`,
  );
  lines.push("");

  // 3. State-source badge
  lines.push(`## Council state: \`${p.stateSource}\``);
  lines.push("");
  lines.push(`- Pattern: \`${p.pattern}\` · Status: \`${p.status}\` · Purpose: \`${p.purpose}\``);
  lines.push("");

  // 4. Survived-state section (always rendered; the canonical "5
  //    state questions" the demo's fresh agent must answer)
  lines.push("## Survived state");
  lines.push("");
  appendBulletList(lines, "What survived (endorsed)", p.endorsedPoints);
  appendBulletList(lines, "What was rejected", p.rejectedPoints);
  appendBulletList(lines, "What remains unresolved", p.unresolvedPoints);
  appendBulletList(lines, "Do not relitigate", p.doNotRelitigate);
  lines.push("");
  lines.push(`- Current cut: ${p.currentCut ?? "(none)"}`);
  lines.push(`- What would reopen: ${p.whatWouldReopen ?? "(none)"}`);
  lines.push("");

  // 5. Active discussion section — REDACTED on principal_approved.
  if (p.stateSource === "principal_approved") {
    lines.push("## Discussion");
    lines.push("");
    lines.push(
      `_Council is closed. Discussion log compacted. ${p.totalEntries} entries archived._`,
    );
    lines.push(
      "_(Re-run with `purpose='audit'` only when you intentionally need raw structured entries.)_",
    );
    lines.push("");
    if (p.activeDecision) {
      lines.push("## Final ruling");
      lines.push("");
      const dLabel = p.ids.decisionLabel.get(p.activeDecision.id) ?? "D?";
      lines.push(
        `- ${dLabel} · ${p.activeDecision.kind} · ${p.activeDecision.closureType ?? "(no closure type)"} · ${formatDate(p.activeDecision.createdAt)}`,
      );
      if (p.activeDecision.rationale) {
        lines.push(`  Rationale: ${p.activeDecision.rationale}`);
      }
      lines.push("");
    }
    return lines.join("\n");
  }

  // Active / agent_provisional path: show discussion.
  if (p.recentDirectives.length > 0) {
    lines.push("## Recent directives");
    lines.push("");
    for (const [i, directive] of p.recentDirectives.entries()) {
      lines.push(formatDirectiveLine(directive, i === 0));
      lines.push(`  > ${directive.body}`);
    }
    lines.push("");
  }

  lines.push("## On-record mirror");
  lines.push("");
  lines.push(`- Context notes: ${p.contextNoteCount}`);
  lines.push(`- Last note: ${describeLatestNote(p.recentNotes[0] ?? null)}`);
  if (p.contextNoteCount > p.recentNotes.length) {
    lines.push(
      `- Recent context shown: ${p.recentNotes.length} of ${p.contextNoteCount} (use \`purpose='audit'\` for the full log)`,
    );
  }
  lines.push("");

  if (p.recentNotes.length > 0) {
    lines.push("## Recent context");
    lines.push("");
    lines.push(
      "_Cross-window notes added via `council.note` or `/council note`. " +
        "Read these as in-meeting context — context_share, not agent positions._",
    );
    lines.push("");
    for (const e of p.recentNotes) {
      lines.push(formatNoteLine(e));
    }
    lines.push("");
  }

  if (p.mustReadEntries.length > 0) {
    lines.push("## Must read");
    lines.push("");
    for (const e of p.mustReadEntries) {
      lines.push(formatEntryLine(e, p.ids));
      const sub = formatEntryDetails(e, p.ids);
      for (const s of sub) lines.push(`  ${s}`);
    }
    lines.push("");
  }

  if (p.activeDecision) {
    lines.push("## Pending closure proposal");
    lines.push("");
    const dLabel = p.ids.decisionLabel.get(p.activeDecision.id) ?? "D?";
    lines.push(
      `- ${dLabel} · ${p.activeDecision.kind} · ${formatDate(p.activeDecision.createdAt)}`,
    );
    if (p.activeDecision.rationale) {
      lines.push(`  Rationale: ${p.activeDecision.rationale}`);
    }
    lines.push("");
  }

  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

/**
 * One Recent-context line per note. Prefer body_summary if the
 * agent supplied one; otherwise truncate the body so a long mirrored
 * reply doesn't blow up the handoff. The full body is still in the
 * ledger row for any tool that wants the unabridged text.
 */
const NOTE_BODY_RENDER_BUDGET = 400;

function formatNoteLine(e: EntryRow): string {
  const meta = noteMeta(e);
  const summary = e.bodySummary?.trim();
  let text: string;
  if (summary) {
    text = summary;
  } else {
    const body = e.body.replace(/\s+/g, " ").trim();
    text =
      body.length > NOTE_BODY_RENDER_BUDGET
        ? body.slice(0, NOTE_BODY_RENDER_BUDGET).trimEnd() + "…"
        : body;
  }
  return `- ${meta.tag ? meta.tag + " " : ""}(${meta.speaker}) ${text}`;
}

function describeLatestNote(e: EntryRow | null): string {
  if (!e) return "(none yet)";
  const meta = noteMeta(e);
  const prefix = meta.tag ? `${meta.tag} ` : "";
  return `${prefix}(${meta.speaker}) · ${formatDate(e.createdAt)}`;
}

function noteMeta(e: EntryRow): { speaker: string; tag: string } {
  const sj = e.structuredJson as Record<string, unknown> | null;
  const speaker =
    typeof sj?.["speaker_alias"] === "string" && sj["speaker_alias"]
      ? (sj["speaker_alias"] as string)
      : typeof sj?.["speaker"] === "string" && sj["speaker"]
        ? (sj["speaker"] as string)
        : "?";
  const noteType =
    typeof sj?.["note_type"] === "string" ? sj["note_type"] : null;
  const tag =
    noteType === "principal_context"
      ? "[principal]"
      : noteType === "agent_utterance"
        ? "[agent]"
        : "";
  return { speaker, tag };
}

function formatDirectiveLine(e: EntryRow, isLatest: boolean): string {
  const sj = e.structuredJson as Record<string, unknown> | null;
  const dirType =
    typeof sj?.["directive_type"] === "string"
      ? sj["directive_type"]
      : "?";
  const dirTarget =
    typeof sj?.["directive_target"] === "string" && sj["directive_target"]
      ? sj["directive_target"]
      : "everyone";
  return (
    `- ${isLatest ? "latest" : "prior"} · type: \`${dirType}\`` +
    ` · addressed to: \`${dirTarget}\``
  );
}

function describeViewer(v: ViewerForRender): string {
  if (v.alias) return `**${v.alias}** (${v.agentLabel ?? "?"})`;
  if (v.agentLabel) return v.agentLabel;
  return "anonymous viewer";
}

function appendBulletList(
  lines: string[],
  heading: string,
  items: string[],
): void {
  lines.push(`### ${heading}`);
  if (items.length === 0) {
    lines.push("");
    lines.push("(none)");
    lines.push("");
    return;
  }
  lines.push("");
  for (const item of items) {
    lines.push(`- ${item}`);
  }
  lines.push("");
}

function formatEntryLine(e: EntryRow, ids: IdLabels): string {
  const labelParts: string[] = [];
  const claimLabels = ids.claimsByEntry.get(e.id);
  if (claimLabels && claimLabels.length > 0) {
    labelParts.push(claimLabels.join("/"));
  }
  const challengeLabels = ids.challengesByEntry.get(e.id);
  if (challengeLabels && challengeLabels.length > 0) {
    labelParts.push(challengeLabels.join("/"));
  }
  const revLabel = ids.revisionByEntry.get(e.id);
  if (revLabel) labelParts.push(revLabel);

  const labelStr = labelParts.length > 0 ? `[${labelParts.join(" ")}] ` : "";
  const summary = e.bodySummary?.trim() || truncate(e.body, 80);
  return `- ${labelStr}\`${e.kind}\` · ${formatDate(e.createdAt)}: ${summary}`;
}

function formatEntryDetails(e: EntryRow, _ids: IdLabels): string[] {
  const out: string[] = [];
  const sj = e.structuredJson as Record<string, unknown> | null;
  if (sj && Array.isArray(sj["claims"]) && sj["claims"].length > 0) {
    for (const c of sj["claims"]) {
      if (typeof c === "string") out.push(`claim: ${c}`);
    }
  }
  if (sj && Array.isArray(sj["challenges"]) && sj["challenges"].length > 0) {
    for (const c of sj["challenges"]) {
      if (typeof c === "object" && c !== null) {
        const cc = c as Record<string, unknown>;
        const sev = cc["severity"];
        const text = cc["text"];
        if (typeof text === "string" && typeof sev === "string") {
          out.push(`objection (${sev}): ${text}`);
        }
      }
    }
  }
  return out;
}

function truncate(s: string, n: number): string {
  if (s.length <= n) return s;
  return s.slice(0, n - 1) + "…";
}

function formatDate(d: Date): string {
  // ISO date only (YYYY-MM-DD); avoids time-zone noise in render.
  return d.toISOString().slice(0, 10);
}
