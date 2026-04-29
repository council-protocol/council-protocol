/**
 * C4 — slash command parser.
 *
 * Pins the grammar:
 *   /council                 → status
 *   /council "<topic>"       → start
 *   /council directive ...   → directive
 *   /council respond [note]  → respond
 *   /council memo [note]     → memo
 *   /council note ...        → note
 *   /council alias <name>    → alias
 *   /council end [note]      → end
 *
 * Plus the error envelope for malformed inputs.
 */
import { describe, it, expect } from "vitest";
import { parseCommand } from "@/lib/web/command-parser";

describe("C4 parser — top-level dispatch", () => {
  it("/council with no args → status", () => {
    const r = parseCommand("/council");
    expect(r.kind).toBe("status");
  });

  it("/council with trailing whitespace → status", () => {
    const r = parseCommand("/council   ");
    expect(r.kind).toBe("status");
  });

  it('/council "<topic>" → start', () => {
    const r = parseCommand('/council "default rate limit policy"');
    expect(r).toEqual({
      kind: "start",
      topic: "default rate limit policy",
    });
  });

  it("input that doesn't start with /council → error", () => {
    const r = parseCommand("/something else");
    expect(r.kind).toBe("error");
  });

  it("empty input → error", () => {
    const r = parseCommand("");
    expect(r.kind).toBe("error");
  });

  it("/councilfoo → error (must be followed by space or EOI)", () => {
    const r = parseCommand("/councilfoo");
    expect(r.kind).toBe("error");
  });
});

describe("C4 parser — start (/council \"<topic>\")", () => {
  it("rejects unmatched quote", () => {
    const r = parseCommand('/council "broken');
    expect(r.kind).toBe("error");
  });

  it("rejects empty topic", () => {
    const r = parseCommand('/council ""');
    expect(r.kind).toBe("error");
  });

  it("rejects extra args after topic", () => {
    const r = parseCommand('/council "topic" extra');
    expect(r.kind).toBe("error");
  });

  it("accepts curly quotes (smart-quote paste)", () => {
    const r = parseCommand("/council “smart quotes”");
    expect(r).toEqual({ kind: "start", topic: "smart quotes" });
  });
});

describe("C4 parser — directive", () => {
  it('/council directive "..." → directive', () => {
    const r = parseCommand(
      '/council directive "stop adding options; converge on B"',
    );
    expect(r).toEqual({
      kind: "directive",
      body: "stop adding options; converge on B",
    });
  });

  it("/council directive without body → error", () => {
    const r = parseCommand("/council directive");
    expect(r.kind).toBe("error");
  });

  it("/council directive accepts unquoted body (single-line)", () => {
    const r = parseCommand(
      "/council directive Codex should address Claude's objection",
    );
    expect(r).toEqual({
      kind: "directive",
      body: "Codex should address Claude's objection",
    });
  });
});

describe("C4 parser — respond / memo / end (optional notes)", () => {
  it("/council respond → respond, no note", () => {
    expect(parseCommand("/council respond")).toEqual({ kind: "respond" });
  });

  it("/council respond with bare note", () => {
    expect(parseCommand("/council respond focus on B")).toEqual({
      kind: "respond",
      note: "focus on B",
    });
  });

  it("/council memo with quoted note", () => {
    expect(parseCommand('/council memo "snapshot before lunch"')).toEqual({
      kind: "memo",
      note: "snapshot before lunch",
    });
  });

  it("/council end → end, no note", () => {
    expect(parseCommand("/council end")).toEqual({ kind: "end" });
  });

  it("/council end with note", () => {
    expect(parseCommand('/council end "wrap up"')).toEqual({
      kind: "end",
      note: "wrap up",
    });
  });
});

describe("C4 parser — note", () => {
  it("/council note \"...\" → note (quoted body)", () => {
    expect(parseCommand('/council note "X is the key constraint"')).toEqual({
      kind: "note",
      body: "X is the key constraint",
    });
  });

  it("/council note ... → note (unquoted body, single line)", () => {
    expect(parseCommand("/council note X is the key constraint")).toEqual({
      kind: "note",
      body: "X is the key constraint",
    });
  });

  it("/council note (empty body) is rejected", () => {
    const r = parseCommand("/council note");
    expect(r.kind).toBe("error");
    if (r.kind === "error") {
      expect(r.message).toMatch(/note requires a body/);
    }
  });

  it("/council note '\"' (empty quoted) is rejected", () => {
    const r = parseCommand('/council note ""');
    expect(r.kind).toBe("error");
  });
});

describe("C4 parser — alias", () => {
  it("/council alias <name> → alias", () => {
    expect(parseCommand("/council alias claude-1")).toEqual({
      kind: "alias",
      name: "claude-1",
    });
  });

  it("/council alias with no name → error", () => {
    const r = parseCommand("/council alias");
    expect(r.kind).toBe("error");
  });

  it("rejects alias with whitespace", () => {
    const r = parseCommand("/council alias has space");
    expect(r.kind).toBe("error");
  });

  it("rejects alias starting with digit", () => {
    const r = parseCommand("/council alias 1abc");
    expect(r.kind).toBe("error");
  });

  it("rejects alias with disallowed chars", () => {
    const r = parseCommand("/council alias foo$bar");
    expect(r.kind).toBe("error");
  });

  it("accepts kebab + dot + underscore", () => {
    expect(parseCommand("/council alias claude-research_2.beta")).toEqual({
      kind: "alias",
      name: "claude-research_2.beta",
    });
  });

  it("rejects too-long alias (>64 chars)", () => {
    const long = "a".repeat(65);
    expect(parseCommand(`/council alias ${long}`).kind).toBe("error");
  });
});

describe("C4 parser — unknown subcommand", () => {
  it("/council brouhaha → error with hint", () => {
    const r = parseCommand("/council brouhaha");
    expect(r.kind).toBe("error");
    if (r.kind === "error") {
      expect(r.hint).toMatch(/respond|memo|end|alias|directive/);
    }
  });
});
