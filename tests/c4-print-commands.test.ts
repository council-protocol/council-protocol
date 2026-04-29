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
