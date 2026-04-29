/**
 * C3 — human-readable IDs (C1/O1/R1/D1).
 *
 * Pins spec §8: "Internal IDs may be UUIDs. Rendered labels in user
 * and agent-facing markdown must be human-readable: C1, C2 (claims);
 * O1, O2 (objections); R1, R2 (revisions); D1 (decisions). The
 * canonical user path must never expose UUIDs."
 *
 * Numbering: per-council, per-kind, by createdAt order.
 */
import { describe, it, expect } from "vitest";
import { computeIdLabels } from "@/lib/mcp/render/ids";
import type { entry, decision } from "@/lib/db/schema";

type EntryRow = typeof entry.$inferSelect;
type DecisionRow = typeof decision.$inferSelect;

function mkEntry(input: {
  id: string;
  kind: EntryRow["kind"];
  createdAt: Date;
  claims?: string[];
  challenges?: Array<{ severity: string; text: string; target_entry_id: string }>;
}): EntryRow {
  const sj: Record<string, unknown> = {};
  if (input.claims) sj["claims"] = input.claims;
  if (input.challenges) sj["challenges"] = input.challenges;
  return {
    id: input.id,
    projectId: "00000000-0000-0000-0000-000000000000",
    actorId: "00000000-0000-0000-0000-000000000001",
    actorKind: "delegate",
    kind: input.kind,
    body: "test",
    bodySummary: null,
    structuredJson: sj,
    parentEntryId: null,
    targetEntryId: null,
    refs: [],
    model: null,
    inputHash: null,
    createdAt: input.createdAt,
  };
}

function mkDecision(input: {
  id: string;
  createdAt: Date;
}): DecisionRow {
  return {
    id: input.id,
    projectId: "00000000-0000-0000-0000-000000000000",
    actorId: "00000000-0000-0000-0000-000000000001",
    actorKind: "delegate",
    kind: "agent_provisional",
    targetEntryId: null,
    endorsedPoints: [],
    rejectedPoints: [],
    unresolvedPoints: [],
    doNotRelitigate: [],
    currentCut: null,
    whatWouldReopen: "test",
    rationale: null,
    closureType: null,
    createdAt: input.createdAt,
  };
}

describe("C3 ids — claim numbering (C1/C2/...)", () => {
  it("assigns C<N> per claim string in createdAt order", () => {
    const e1 = mkEntry({
      id: "e-1",
      kind: "draft",
      createdAt: new Date(2026, 0, 1),
      claims: ["alpha", "beta"],
    });
    const e2 = mkEntry({
      id: "e-2",
      kind: "draft",
      createdAt: new Date(2026, 0, 2),
      claims: ["gamma"],
    });
    const labels = computeIdLabels([e2, e1], []); // unsorted input
    expect(labels.claimsByEntry.get("e-1")).toEqual(["C1", "C2"]);
    expect(labels.claimsByEntry.get("e-2")).toEqual(["C3"]);
  });

  it("entries with no claims get no claim labels", () => {
    const e1 = mkEntry({
      id: "e-no-claims",
      kind: "draft",
      createdAt: new Date(2026, 0, 1),
    });
    const labels = computeIdLabels([e1], []);
    expect(labels.claimsByEntry.get("e-no-claims")).toBeUndefined();
  });
});

describe("C3 ids — objection numbering (O1/O2/...)", () => {
  it("assigns O<N> per challenge object across review entries", () => {
    const r1 = mkEntry({
      id: "r-1",
      kind: "review",
      createdAt: new Date(2026, 0, 1),
      challenges: [
        { severity: "blocker", text: "x", target_entry_id: "e-1" },
        { severity: "medium", text: "y", target_entry_id: "e-1" },
      ],
    });
    const r2 = mkEntry({
      id: "r-2",
      kind: "review",
      createdAt: new Date(2026, 0, 2),
      challenges: [
        { severity: "nit", text: "z", target_entry_id: "e-1" },
      ],
    });
    const labels = computeIdLabels([r1, r2], []);
    expect(labels.challengesByEntry.get("r-1")).toEqual(["O1", "O2"]);
    expect(labels.challengesByEntry.get("r-2")).toEqual(["O3"]);
  });
});

describe("C3 ids — revision numbering (R1/R2/...)", () => {
  it("assigns R<N> in createdAt order to revision entries only", () => {
    const draft = mkEntry({
      id: "d-1",
      kind: "draft",
      createdAt: new Date(2026, 0, 1),
    });
    const rev1 = mkEntry({
      id: "rev-1",
      kind: "revision",
      createdAt: new Date(2026, 0, 2),
    });
    const rev2 = mkEntry({
      id: "rev-2",
      kind: "revision",
      createdAt: new Date(2026, 0, 3),
    });
    const labels = computeIdLabels([rev2, draft, rev1], []);
    expect(labels.revisionByEntry.get("rev-1")).toBe("R1");
    expect(labels.revisionByEntry.get("rev-2")).toBe("R2");
    expect(labels.revisionByEntry.get("d-1")).toBeUndefined();
  });
});

describe("C3 ids — decision numbering (D1/D2/...)", () => {
  it("assigns D<N> in createdAt order across both decision kinds", () => {
    const d1 = mkDecision({ id: "d-1", createdAt: new Date(2026, 0, 1) });
    const d2 = mkDecision({ id: "d-2", createdAt: new Date(2026, 0, 2) });
    const labels = computeIdLabels([], [d2, d1]);
    expect(labels.decisionLabel.get("d-1")).toBe("D1");
    expect(labels.decisionLabel.get("d-2")).toBe("D2");
  });
});

describe("C3 ids — kinds are independent counters", () => {
  it("C/O/R/D counters do not interleave", () => {
    const draft = mkEntry({
      id: "d",
      kind: "draft",
      createdAt: new Date(2026, 0, 1),
      claims: ["a"],
    });
    const review = mkEntry({
      id: "r",
      kind: "review",
      createdAt: new Date(2026, 0, 2),
      challenges: [{ severity: "blocker", text: "x", target_entry_id: "d" }],
    });
    const rev = mkEntry({
      id: "rev",
      kind: "revision",
      createdAt: new Date(2026, 0, 3),
      claims: ["b"],
    });
    const dec = mkDecision({ id: "dec", createdAt: new Date(2026, 0, 4) });

    const labels = computeIdLabels([draft, review, rev], [dec]);
    expect(labels.claimsByEntry.get("d")).toEqual(["C1"]);
    expect(labels.claimsByEntry.get("rev")).toEqual(["C2"]); // independent of O/R/D
    expect(labels.challengesByEntry.get("r")).toEqual(["O1"]);
    expect(labels.revisionByEntry.get("rev")).toBe("R1");
    expect(labels.decisionLabel.get("dec")).toBe("D1");
  });
});

describe("C3 ids — tie-breaker is uuid lexical order", () => {
  it("equal createdAt resolves deterministically by id", () => {
    const t = new Date(2026, 0, 1);
    const eA = mkEntry({
      id: "aaaa",
      kind: "draft",
      createdAt: t,
      claims: ["first"],
    });
    const eB = mkEntry({
      id: "bbbb",
      kind: "draft",
      createdAt: t,
      claims: ["second"],
    });
    const labels = computeIdLabels([eB, eA], []);
    expect(labels.claimsByEntry.get("aaaa")).toEqual(["C1"]);
    expect(labels.claimsByEntry.get("bbbb")).toEqual(["C2"]);
  });
});
