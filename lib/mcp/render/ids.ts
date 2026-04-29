/**
 * Human-readable IDs for handoff render (per spec §8).
 *
 * Internal IDs are UUIDs. Rendered labels in user-facing markdown
 * MUST be human-readable: C1/C2/... for claims, O1/O2/... for
 * objections (challenges), R1/R2/... for revisions, D1/D2/... for
 * decisions.
 *
 * Numbering rules:
 *   - per-council, per-kind
 *   - assigned by createdAt order (earliest = 1)
 *   - computed at render time, not stored
 *
 * Per-claim: each entry's structuredJson.claims[i] gets its own
 * C<N>. So a single draft entry that carries 3 claims contributes
 * C1, C2, C3 (assuming it's the earliest entry).
 *
 * Per-challenge: each entry's structuredJson.challenges[i] gets its
 * own O<N>.
 *
 * Per-revision: one R<N> per entry of kind='revision'.
 *
 * Per-decision: one D<N> per decision row.
 *
 * The canonical user path must never expose UUIDs (spec §8); render
 * code must use these labels everywhere it would otherwise show an
 * entry/decision/claim id.
 */
import type { entry, decision } from "@/lib/db/schema";

type EntryRow = typeof entry.$inferSelect;
type DecisionRow = typeof decision.$inferSelect;

export type IdLabels = {
  /** entry uuid → label of revision (R<N>), or null if not a revision */
  revisionByEntry: Map<string, string>;
  /** entry uuid → array of claim labels for that entry's claims */
  claimsByEntry: Map<string, string[]>;
  /** entry uuid → array of challenge labels for that entry's challenges */
  challengesByEntry: Map<string, string[]>;
  /** decision uuid → label (D<N>) */
  decisionLabel: Map<string, string>;
};

/**
 * Compute labels for every claim / challenge / revision / decision
 * in a council, in createdAt order.
 *
 * Inputs are arrays of ROWS in any order; this function sorts by
 * createdAt ASC internally so the lowest N goes to the earliest item.
 */
export function computeIdLabels(
  entries: EntryRow[],
  decisions: DecisionRow[],
): IdLabels {
  const sortedEntries = [...entries].sort(
    (a, b) =>
      a.createdAt.getTime() - b.createdAt.getTime() ||
      a.id.localeCompare(b.id),
  );
  const sortedDecisions = [...decisions].sort(
    (a, b) =>
      a.createdAt.getTime() - b.createdAt.getTime() ||
      a.id.localeCompare(b.id),
  );

  const revisionByEntry = new Map<string, string>();
  const claimsByEntry = new Map<string, string[]>();
  const challengesByEntry = new Map<string, string[]>();
  const decisionLabel = new Map<string, string>();

  let claimN = 0;
  let objectionN = 0;
  let revisionN = 0;
  let decisionN = 0;

  for (const e of sortedEntries) {
    const sj = e.structuredJson as Record<string, unknown> | null;

    // C<N> for each claim string, in array order, in this entry.
    if (sj && Array.isArray(sj["claims"])) {
      const labels: string[] = [];
      for (const c of sj["claims"]) {
        if (typeof c === "string") {
          claimN += 1;
          labels.push(`C${claimN}`);
        }
      }
      if (labels.length > 0) claimsByEntry.set(e.id, labels);
    }

    // O<N> for each challenge object, in array order, in this entry.
    if (sj && Array.isArray(sj["challenges"])) {
      const labels: string[] = [];
      for (const c of sj["challenges"]) {
        if (typeof c === "object" && c !== null) {
          objectionN += 1;
          labels.push(`O${objectionN}`);
        }
      }
      if (labels.length > 0) challengesByEntry.set(e.id, labels);
    }

    // R<N> for kind='revision' entries.
    if (e.kind === "revision") {
      revisionN += 1;
      revisionByEntry.set(e.id, `R${revisionN}`);
    }
  }

  for (const d of sortedDecisions) {
    decisionN += 1;
    decisionLabel.set(d.id, `D${decisionN}`);
  }

  return { revisionByEntry, claimsByEntry, challengesByEntry, decisionLabel };
}
