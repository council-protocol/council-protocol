/**
 * Close page — `/close/:id`.
 *
 * Spec §10 shape:
 *   - cross-principal guard (handoff returns not_found for foreign id)
 *   - localhost + local-email guard (api-close.ts wires it)
 *   - render handoff markdown above the form
 *   - prefill from latest agent_provisional decision
 *   - allow principal edits
 *   - support normal closure and overrule closure
 *   - require what-would-reopen
 *   - call the same principal-closure validation path
 *   - best-effort write `~/.council/sessions/<projectKey>/memo.md`
 *
 * This module is the rendering + submission core. It does not own
 * HTTP — `lib/web/api-close.ts` is the HTTP wrapper and dispatches
 * GET/POST to the helpers exported here.
 *
 * The submission path always builds a principal context, so the
 * resulting decision row carries actor_kind='principal'. The DB
 * CHECK (`decision_principal_approval_requires_principal_actor`)
 * blocks delegate decision writes from creating a principal_approved
 * row — the close page does not weaken that invariant; it just exposes
 * one principal-side workflow that the substrate already permits.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { and, eq } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { decision, project } from "@/lib/db/schema";
import { buildPrincipalWebContext, type PrincipalUser } from "./principal-context";
import { councilDir } from "./state-files";
import { packHandoff, type HandoffPack } from "@/lib/mcp/tools/handoff";
import type { CouncilAuthContext } from "@/lib/mcp/auth";
import { approveDecision } from "@/lib/mcp/internal/decisions";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ClosePageContext = {
  projectId: string;
  projectKey: string;
  principal: PrincipalUser;
  pack: HandoffPack;
  prefill: ClosurePrefill;
  /** True once a principal_approved row exists for this project. */
  alreadyClosed: boolean;
};

export type ClosurePrefill = {
  endorsedPoints: string[];
  rejectedPoints: string[];
  unresolvedPoints: string[];
  doNotRelitigate: string[];
  currentCut: string;
  whatWouldReopen: string;
  rationale: string;
  closureType: "normal" | "overrule";
};

export type CloseSubmitResult =
  | {
      ok: true;
      decisionId: string;
      memoFile: string | null;
      memoFileWarning: string | null;
    }
  | { ok: false; error: string; field?: keyof ClosurePrefill };

// ---------------------------------------------------------------------------
// Loaders
// ---------------------------------------------------------------------------

export async function loadClosePageContext(
  db: DB,
  principal: PrincipalUser,
  id: string,
): Promise<ClosePageContext | null> {
  const ctx = await buildPrincipalWebContext(db, principal);
  const projectId = await resolveCloseProjectId(db, principal, id);
  if (!projectId) return null;

  const [proj] = await db
    .select()
    .from(project)
    .where(eq(project.id, projectId))
    .limit(1);
  if (!proj) return null;
  if (proj.principalUserId !== principal.id) return null;

  const pack = await packHandoff(db, ctx, { projectId });
  const prefill = derivePrefill(pack);
  const alreadyClosed = pack.stateSource === "principal_approved";

  return {
    projectId,
    projectKey: proj.key,
    principal,
    pack,
    prefill,
    alreadyClosed,
  };
}

function derivePrefill(pack: HandoffPack): ClosurePrefill {
  // Most recent agent_provisional is the strongest seed for the
  // principal's edits. If no proposal yet, fall back to the
  // state-projection (still useful — the principal can shape closure
  // even from a partial council).
  const decisions = pack.decisions;
  const provisional =
    decisions.find((d) => d.kind === "agent_provisional") ?? null;

  if (provisional) {
    return {
      endorsedPoints: provisional.endorsedPoints ?? [],
      rejectedPoints: provisional.rejectedPoints ?? [],
      unresolvedPoints: provisional.unresolvedPoints ?? [],
      doNotRelitigate: provisional.doNotRelitigate ?? [],
      currentCut: provisional.currentCut ?? "",
      whatWouldReopen: provisional.whatWouldReopen ?? "",
      rationale: provisional.rationale ?? "",
      closureType: "normal",
    };
  }

  return {
    endorsedPoints: pack.endorsedPoints,
    rejectedPoints: pack.rejectedPoints,
    unresolvedPoints: pack.unresolvedPoints,
    doNotRelitigate: pack.doNotRelitigate,
    currentCut: pack.currentCut ?? "",
    whatWouldReopen: pack.whatWouldReopen ?? "",
    rationale: "",
    closureType: "normal",
  };
}

// ---------------------------------------------------------------------------
// Submission
// ---------------------------------------------------------------------------

export type CloseFormInput = {
  endorsedPoints?: string;
  rejectedPoints?: string;
  unresolvedPoints?: string;
  doNotRelitigate?: string;
  currentCut?: string;
  whatWouldReopen?: string;
  rationale?: string;
  closureType?: string;
};

export async function submitClose(
  db: DB,
  principal: PrincipalUser,
  id: string,
  form: CloseFormInput,
): Promise<CloseSubmitResult> {
  const whatWouldReopen = (form.whatWouldReopen ?? "").trim();
  if (!whatWouldReopen) {
    return {
      ok: false,
      error:
        "what-would-reopen is required. Use 'final_no_reopen' for a hard close.",
      field: "whatWouldReopen",
    };
  }

  const closureType =
    form.closureType === "overrule" ? "overrule" : "normal";

  const ctx = await buildPrincipalWebContext(db, principal);
  const projectId = await resolveCloseProjectId(db, principal, id);
  if (!projectId) {
    return { ok: false, error: "council not found for this principal" };
  }

  // Cross-principal + project-existence check via packHandoff (fails
  // closed by raising — but we wrap and return a structured error).
  let pack: HandoffPack;
  try {
    pack = await packHandoff(db, ctx, { projectId });
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error && /not_found/.test(err.message)
          ? "council not found for this principal"
          : `handoff failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const targetEntryId = pickTargetEntry(pack);
  const endorsedPoints = parseLines(form.endorsedPoints);
  const rejectedPoints = parseLines(form.rejectedPoints);
  const unresolvedPoints = parseLines(form.unresolvedPoints);
  const doNotRelitigate = parseLines(form.doNotRelitigate);
  const currentCut = emptyToUndefined(form.currentCut);
  const rationale = emptyToUndefined(form.rationale);

  let row;
  try {
    const approved = await approveDecision(db, ctx, {
      projectId,
      targetEntryId: targetEntryId ?? undefined,
      endorsedPoints,
      rejectedPoints,
      unresolvedPoints,
      doNotRelitigate,
      currentCut,
      whatWouldReopen,
      rationale,
      closureType,
    });
    row = approved.decision;
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  // Best-effort memo file. Failure must not roll back the decision —
  // the row is already committed and that is the load-bearing audit
  // event. The memo file is a convenience for the operator's local
  // ~/.council/sessions/ tree.
  const { path: memoFile, warning: memoFileWarning } = writeMemoFile({
    projectKey: pack.projectKey,
    closureType,
    whatWouldReopen,
    currentCut: currentCut ?? null,
    rationale: rationale ?? null,
    endorsedPoints,
    rejectedPoints,
    unresolvedPoints,
    doNotRelitigate,
    handoffMarkdown: pack.markdown,
  });

  return {
    ok: true,
    decisionId: row.id,
    memoFile,
    memoFileWarning,
  };
}

async function resolveCloseProjectId(
  db: DB,
  principal: PrincipalUser,
  id: string,
): Promise<string | null> {
  const [proj] = await db
    .select({ id: project.id })
    .from(project)
    .where(and(eq(project.id, id), eq(project.principalUserId, principal.id)))
    .limit(1);
  if (proj) return proj.id;

  // Be tolerant of older or incorrect agent output that used a
  // decision id in the close URL. The route remains `/close/:id`, but
  // `:id` may now be either a project id or a decision id belonging to
  // a project owned by this principal.
  const [byDecision] = await db
    .select({ projectId: decision.projectId })
    .from(decision)
    .innerJoin(project, eq(decision.projectId, project.id))
    .where(and(eq(decision.id, id), eq(project.principalUserId, principal.id)))
    .limit(1);
  return byDecision?.projectId ?? null;
}

function pickTargetEntry(pack: HandoffPack): string | null {
  // Prefer the latest memo entry if any — that is the canonical
  // "this is what survived" artifact the principal is approving.
  // Fall back to the latest provisional decision's target if present.
  const memo = pack.entries.find((e) => e.kind === "memo");
  if (memo) return memo.id;
  const prov = pack.decisions.find((d) => d.kind === "agent_provisional");
  return prov?.targetEntryId ?? null;
}

function parseLines(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function emptyToNull(raw: string | undefined): string | null {
  const t = (raw ?? "").trim();
  return t.length > 0 ? t : null;
}

function emptyToUndefined(raw: string | undefined): string | undefined {
  return emptyToNull(raw) ?? undefined;
}

// ---------------------------------------------------------------------------
// Memo file
// ---------------------------------------------------------------------------

type MemoFileInput = {
  projectKey: string;
  closureType: "normal" | "overrule";
  whatWouldReopen: string;
  currentCut: string | null;
  rationale: string | null;
  endorsedPoints: string[];
  rejectedPoints: string[];
  unresolvedPoints: string[];
  doNotRelitigate: string[];
  handoffMarkdown: string;
};

function writeMemoFile(
  input: MemoFileInput,
): { path: string | null; warning: string | null } {
  const dir = join(councilDir(), "sessions", input.projectKey);
  const path = join(dir, "memo.md");
  try {
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    writeFileSync(path, renderMemoFile(input), {
      encoding: "utf8",
      mode: 0o600,
    });
    return { path, warning: null };
  } catch (err) {
    return {
      path: null,
      warning: `failed to write ${path}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

function renderMemoFile(input: MemoFileInput): string {
  const lines: string[] = [];
  lines.push(`# Council memo — ${input.projectKey}`);
  lines.push("");
  lines.push(`Closure type: ${input.closureType}`);
  lines.push(`What would reopen: ${input.whatWouldReopen}`);
  if (input.currentCut) lines.push(`Current cut: ${input.currentCut}`);
  if (input.rationale) {
    lines.push("");
    lines.push("## Rationale");
    lines.push(input.rationale);
  }
  appendSection(lines, "Endorsed", input.endorsedPoints);
  appendSection(lines, "Rejected", input.rejectedPoints);
  appendSection(lines, "Unresolved", input.unresolvedPoints);
  appendSection(lines, "Do not relitigate", input.doNotRelitigate);
  lines.push("");
  lines.push("---");
  lines.push("");
  lines.push("## Handoff snapshot at closure");
  lines.push("");
  lines.push(input.handoffMarkdown);
  return lines.join("\n");
}

function appendSection(
  lines: string[],
  heading: string,
  items: string[],
): void {
  if (!items.length) return;
  lines.push("");
  lines.push(`## ${heading}`);
  for (const item of items) lines.push(`- ${item}`);
}

// ---------------------------------------------------------------------------
// HTML render
// ---------------------------------------------------------------------------

export type RenderOptions = {
  /** Optional banner shown above the form (e.g., "closure recorded"). */
  banner?: { kind: "success" | "error" | "warning"; text: string };
};

export function renderClosePageHtml(
  ctx: ClosePageContext,
  opts: RenderOptions = {},
): string {
  const banner = opts.banner ? renderBanner(opts.banner) : "";
  const closedNote = ctx.alreadyClosed
    ? `<div class="banner warning">This council has already been closed
      with a principal_approved decision. The form below would record
      a fresh closure on top of it.</div>`
    : "";

  const handoff = `<pre class="handoff">${escapeHtml(ctx.pack.markdown)}</pre>`;

  const form = renderForm(ctx);

  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    `<title>Close — ${escapeHtml(ctx.projectKey)}</title>`,
    "<style>",
    BASE_CSS,
    "</style>",
    "</head>",
    "<body>",
    `<h1>Close council: ${escapeHtml(ctx.projectKey)}</h1>`,
    banner,
    closedNote,
    "<section>",
    "<h2>Handoff snapshot</h2>",
    handoff,
    "</section>",
    "<section>",
    "<h2>Closure form</h2>",
    form,
    "</section>",
    "</body>",
    "</html>",
  ].join("\n");
}

function renderForm(ctx: ClosePageContext): string {
  const pre = ctx.prefill;
  return [
    `<form method="POST" action="/close/${encodeURIComponent(ctx.projectId)}">`,
    field(
      "Endorsed points (one per line)",
      "endorsedPoints",
      "textarea",
      pre.endorsedPoints.join("\n"),
    ),
    field(
      "Rejected points (one per line)",
      "rejectedPoints",
      "textarea",
      pre.rejectedPoints.join("\n"),
    ),
    field(
      "Unresolved points (one per line)",
      "unresolvedPoints",
      "textarea",
      pre.unresolvedPoints.join("\n"),
    ),
    field(
      "Do not relitigate (one per line)",
      "doNotRelitigate",
      "textarea",
      pre.doNotRelitigate.join("\n"),
    ),
    field("Current cut", "currentCut", "input", pre.currentCut),
    field(
      'What would reopen (REQUIRED — use "final_no_reopen" for hard close)',
      "whatWouldReopen",
      "input",
      pre.whatWouldReopen,
      { required: true },
    ),
    field("Rationale", "rationale", "textarea", pre.rationale),
    closureTypeRadio(pre.closureType),
    '<div class="actions">',
    '<button type="submit">Approve closure</button>',
    "</div>",
    "</form>",
  ].join("\n");
}

function field(
  label: string,
  name: string,
  kind: "input" | "textarea",
  value: string,
  attrs: { required?: boolean } = {},
): string {
  const required = attrs.required ? " required" : "";
  if (kind === "textarea") {
    return [
      '<label class="field">',
      `<span>${escapeHtml(label)}</span>`,
      `<textarea name="${escapeHtml(name)}" rows="4"${required}>${escapeHtml(value)}</textarea>`,
      "</label>",
    ].join("\n");
  }
  return [
    '<label class="field">',
    `<span>${escapeHtml(label)}</span>`,
    `<input type="text" name="${escapeHtml(name)}" value="${escapeHtml(value)}"${required}>`,
    "</label>",
  ].join("\n");
}

function closureTypeRadio(current: "normal" | "overrule"): string {
  const normal = current === "normal" ? " checked" : "";
  const overrule = current === "overrule" ? " checked" : "";
  return [
    '<fieldset class="closure-type">',
    "<legend>Closure type</legend>",
    `<label><input type="radio" name="closureType" value="normal"${normal}> Normal — closes by consent</label>`,
    `<label><input type="radio" name="closureType" value="overrule"${overrule}> Overrule — principal disagrees with the agent proposal (still visible in audit)</label>`,
    "</fieldset>",
  ].join("\n");
}

function renderBanner(b: NonNullable<RenderOptions["banner"]>): string {
  return `<div class="banner ${b.kind}">${escapeHtml(b.text)}</div>`;
}

const BASE_CSS = `
body { font-family: -apple-system, system-ui, sans-serif; max-width: 64rem; margin: 2rem auto; padding: 0 1rem; color: #1a1a1a; }
h1 { font-size: 1.5rem; }
h2 { font-size: 1.1rem; margin-top: 2rem; }
.handoff { background: #f6f6f6; padding: 1rem; overflow: auto; white-space: pre-wrap; font-family: ui-monospace, SFMono-Regular, monospace; font-size: 0.9rem; }
.field { display: block; margin: 0.75rem 0; }
.field span { display: block; font-weight: 600; margin-bottom: 0.25rem; }
.field input, .field textarea { width: 100%; box-sizing: border-box; padding: 0.5rem; font-family: inherit; font-size: 1rem; border: 1px solid #ccc; border-radius: 4px; }
.field input:focus, .field textarea:focus { outline: 2px solid #2563eb; outline-offset: 1px; }
.closure-type { margin: 1rem 0; padding: 0.75rem; border: 1px solid #ccc; border-radius: 4px; }
.closure-type label { display: block; margin: 0.25rem 0; }
.actions { margin-top: 1.5rem; }
button { padding: 0.6rem 1.2rem; font-size: 1rem; background: #1f2937; color: #fff; border: none; border-radius: 4px; cursor: pointer; }
button:hover { background: #111827; }
.banner { padding: 0.75rem 1rem; margin: 1rem 0; border-radius: 4px; }
.banner.success { background: #ecfdf5; color: #065f46; border: 1px solid #6ee7b7; }
.banner.error { background: #fef2f2; color: #991b1b; border: 1px solid #fecaca; }
.banner.warning { background: #fffbeb; color: #92400e; border: 1px solid #fde68a; }
`;

export function escapeHtml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

// Convenience: compose the principal context and re-export to keep
// api-close.ts focused on HTTP concerns. (Intentionally exported even
// though only api-close uses it today — keeps the surface tiny.)
export type { CouncilAuthContext };
