/**
 * C4 — slash command file content snapshots.
 *
 * Pins the body shape so accidental edits to command-templates.ts
 * surface as test diffs. Verifies:
 *
 *   - Claude Code file lives at ~/.claude/commands/council.md
 *   - Codex spike + main files live under
 *     ~/.codex/plugins/council-commands/commands/
 *   - body references the correct env vars (COUNCIL_PRINCIPAL_EMAIL,
 *     COUNCIL_API_BASE_URL, COUNCIL_WINDOW_ID)
 *   - body uses the correct X-COUNCIL-Principal-Email header
 *   - body uses the correct agent_label per client
 */
import { describe, it, expect } from "vitest";
import {
  claudeCommandFile,
  codexCommandFile,
  codexPluginManifestFile,
  codexSpikeFile,
} from "../scripts/command-templates";

describe("C4 print — Claude Code council.md", () => {
  const file = claudeCommandFile();

  it("targets the canonical home-local command path", () => {
    expect(file.path).toBe("~/.claude/commands/council.md");
  });

  it("includes the description + argument-hint frontmatter keys", () => {
    expect(file.content).toContain("description:");
    expect(file.content).toContain("argument-hint:");
    expect(file.content).toContain("allowed-tools:");
  });

  it("does not require jq on the user's machine", () => {
    expect(file.content).toContain("Bash(node:*)");
    expect(file.content).not.toContain("Bash(jq:*)");
    expect(file.content).not.toContain("jq -");
  });

  it("references all three env vars", () => {
    expect(file.content).toContain("COUNCIL_PRINCIPAL_EMAIL");
    expect(file.content).toContain("COUNCIL_API_BASE_URL");
    expect(file.content).toContain("COUNCIL_WINDOW_ID");
  });

  it("posts to /api/command with X-COUNCIL-Principal-Email header", () => {
    expect(file.content).toContain("/api/command");
    expect(file.content).toContain("X-COUNCIL-Principal-Email");
  });

  it("declares agentLabel: claude-code", () => {
    expect(file.content).toContain('"claude-code"');
  });

  it("falls back to ~/.council files when env is unset", () => {
    expect(file.content).toContain("$STATE_DIR/principal-email");
    expect(file.content).toContain("$STATE_DIR/api-base-url");
    expect(file.content).toContain("$STATE_DIR/aliases.json");
  });

  it("the !`...` bash block contains no inner backticks (regression: literal backticks close the block in Claude Code's slash-command parser, breaking the entire command)", () => {
    const bash = extractBashBlock(file.content);
    expect(bash).not.toContain("`");
  });
});

describe("C4 print — Codex council.md (real)", () => {
  const file = codexCommandFile();

  it("targets the home-local plugin command path", () => {
    expect(file.path).toBe(
      "~/.codex/plugins/council-commands/commands/council.md",
    );
  });

  it("declares agentLabel: codex-cli", () => {
    expect(file.content).toContain('"codex-cli"');
    expect(file.content).not.toContain('"claude-code"');
  });

  it("uses the same /api/command bridge as Claude", () => {
    expect(file.content).toContain("/api/command");
    expect(file.content).toContain("X-COUNCIL-Principal-Email");
  });

  it("the !`...` bash block contains no inner backticks", () => {
    const bash = extractBashBlock(file.content);
    expect(bash).not.toContain("`");
  });
});

describe("C4 print — Codex plugin manifest", () => {
  const file = codexPluginManifestFile();

  it("targets the required Codex plugin manifest path", () => {
    expect(file.path).toBe(
      "~/.codex/plugins/council-commands/.codex-plugin/plugin.json",
    );
  });

  it("declares the council-commands plugin name", () => {
    const parsed = JSON.parse(file.content);
    expect(parsed.name).toBe("council-commands");
    expect(parsed.license).toBe("Apache-2.0");
    expect(parsed.interface.displayName).toBe("Council Commands");
  });
});

describe("C4 print — Codex council-test.md (spike)", () => {
  const file = codexSpikeFile();

  it("targets the same plugin commands directory", () => {
    expect(file.path).toBe(
      "~/.codex/plugins/council-commands/commands/council-test.md",
    );
  });

  it("emits a confirmation echo for spike verification", () => {
    expect(file.content).toContain(
      "Codex council-test command file loaded successfully",
    );
  });

  it("does NOT POST to /api/command (spike is a pure echo)", () => {
    expect(file.content).not.toContain("/api/command");
    expect(file.content).not.toContain("curl");
  });

  it("warns the operator NOT to install the real command if spike fails", () => {
    expect(file.content).toContain("DO NOT install the real commands");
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
