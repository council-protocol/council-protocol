/**
 * C4 — slash command file content snapshots.
 *
 * Pins the body shape so accidental edits to command-templates.ts
 * surface as test diffs. Verifies:
 *
 *   - Claude Code file lives at ~/.claude/commands/council.md
 *   - Codex spike + main files live under the Codex installed
 *     plugin cache path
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

  it("the !`...` bash block contains no inner backticks (regression: literal backticks close the block in Claude Code's slash-command parser, breaking the entire command)", () => {
    const bash = extractBashBlock(file.content);
    expect(bash).not.toContain("`");
  });
});

describe("C4 print — Codex council.md (real)", () => {
  const file = codexCommandFile();

  it("targets the home-local plugin command path", () => {
    expect(file.path).toBe(
      "~/.codex/plugins/cache/hui-local/council-commands/local/commands/council.md",
    );
  });

  it("declares agentLabel: codex-cli through the helper argument", () => {
    expect(file.content).toContain("--agent-label 'codex-cli'");
    expect(file.content).not.toContain("--agent-label 'claude-code'");
  });

  it("uses the same helper bridge as Claude", () => {
    expect(file.content).toContain("scripts/council-slash-command.ts");
    expect(file.content).not.toContain("curl -");
  });

  it("declares a slash-command heading for Codex command discovery", () => {
    expect(file.content).toContain("# /council");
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
      "~/.codex/plugins/cache/hui-local/council-commands/local/.codex-plugin/plugin.json",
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
      "~/.codex/plugins/cache/hui-local/council-commands/local/commands/council-test.md",
    );
  });

  it("emits a confirmation echo for spike verification", () => {
    expect(file.content).toContain("# /council-test");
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
