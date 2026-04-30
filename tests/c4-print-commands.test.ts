/**
 * C4 — slash command file content snapshots.
 *
 * Pins the body shape so accidental edits to command-templates.ts
 * surface as test diffs. Verifies:
 *
 *   - Claude Code file lives at ~/.claude/commands/council.md
 *   - body delegates HTTP mechanics to scripts/council-slash-command.ts
 *   - body uses agent_label = claude-code through the helper
 *   - the !`...` bash block contains no inner backticks (regression
 *     against Claude Code's slash-command parser closing early)
 *
 * Codex CLI does NOT use plugin-defined slash commands (its `/`
 * namespace is client-only); see docs/dogfood-runbook.md §2 for the
 * AGENTS.md guidance Codex relies on instead.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { claudeCommandFile } from "../scripts/command-templates";
import { ensureTopicQuoted } from "../scripts/council-slash-command";

describe("C4 print — Claude Code council.md", () => {
  const file = claudeCommandFile();

  it("targets the canonical home-local command path", () => {
    expect(file.path).toBe("~/.claude/commands/council.md");
  });

  it("includes the description + argument-hint frontmatter keys", () => {
    expect(file.content).toContain("description:");
    expect(file.content).toContain("argument-hint:");
    expect(file.content).toContain("allowed-tools:");
    expect(file.content).toContain("note ...");
  });

  it("delegates HTTP mechanics to the helper and does not require jq/curl in the command template", () => {
    expect(file.content).toContain("Bash(pnpm:*)");
    expect(file.content).toContain("scripts/council-slash-command.ts");
    expect(file.content).not.toContain("Bash(jq:*)");
    expect(file.content).not.toContain("Bash(curl:*)");
    expect(file.content).not.toContain("jq -");
    expect(file.content).not.toContain("curl -");
  });

  it("declares agentLabel: claude-code through the helper argument", () => {
    expect(file.content).toContain("--agent-label 'claude-code'");
  });

  it("instructs the agent to execute only marked next-action blocks", () => {
    expect(file.content).toContain("COUNCIL_NEXT_ACTION_BEGIN");
    expect(file.content).toContain("COUNCIL_NEXT_ACTION_END");
  });

  it("warns that revise only resolves explicit review/import objections", () => {
    expect(file.content).toContain("only resolves explicit");
    expect(file.content).toContain("review`/`import");
    expect(file.content).toContain("call `council.respond` instead");
  });

  it("does not require duplicate agent_utterance notes when a structured entry is written", () => {
    expect(file.content).toContain("that structured entry is your");
    expect(file.content).toContain("on-record reply");
    expect(file.content).toContain("Do NOT also write an `agent_utterance` note");
    expect(file.content).toContain("only when your final reply is");
    expect(file.content).not.toContain("mirror BOTH directions");
  });

  it("instructs agents to keep visible tool arguments compact", () => {
    expect(file.content).toContain("Keep council tool arguments compact");
    expect(file.content).toContain("body` should be a short durable");
    expect(file.content).toContain("not the full prose");
  });

  it("the !`...` bash block contains no inner backticks (regression: literal backticks close the block in Claude Code's slash-command parser, breaking the entire command)", () => {
    const bash = extractBashBlock(file.content);
    expect(bash).not.toContain("`");
  });
});

describe("C4 print — persistent agent guidance", () => {
  it("keeps CLAUDE.md and AGENTS.md aligned on non-duplicated on-record replies", () => {
    for (const path of ["CLAUDE.md", "AGENTS.md"]) {
      const content = readFileSync(path, "utf8");
      expect(content).toContain("that structured entry is your on-record reply");
      expect(content).toContain("Do NOT also write");
      expect(content).toContain("agent_utterance");
      expect(content).toContain("only when");
      expect(content).toContain("final reply is substantive");
      expect(content).toContain("Keep council tool arguments compact");
      expect(content).toContain("not inside the tool arguments");
      expect(content).not.toContain("for both\n  directions of the conversation");
    }
  });
});

describe("C4 helper — topic quoting heuristic", () => {
  it("re-quotes bare topic text so /council topic starts a council", () => {
    expect(ensureTopicQuoted("default rate limit policy")).toBe(
      '"default rate limit policy"',
    );
  });

  it("does not quote known verb tails", () => {
    expect(ensureTopicQuoted("directive converge on option B")).toBe(
      "directive converge on option B",
    );
    expect(ensureTopicQuoted("note this constraint should be visible")).toBe(
      "note this constraint should be visible",
    );
    expect(ensureTopicQuoted("end final rationale")).toBe(
      "end final rationale",
    );
  });
});

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

/**
 * Extract the bash content between the `!\`` opener and its matching
 * `\`` closer. Claude Code's slash-command parser uses backticks to
 * delimit the bash block — any literal backtick inside the block ends
 * it prematurely, which truncates the bash command and breaks the
 * whole slash command. Tests use this to assert "no inner backticks".
 */
function extractBashBlock(content: string): string {
  const open = content.indexOf("!`");
  if (open < 0) throw new Error("no !` opener found in slash-command body");
  const start = open + 2;
  // Closer is a backtick that sits on its own line (the template
  // emits the closing backtick after a newline).
  const closeIdx = content.indexOf("\n`", start);
  if (closeIdx < 0) {
    throw new Error("no closing backtick after !` opener");
  }
  return content.slice(start, closeIdx);
}
