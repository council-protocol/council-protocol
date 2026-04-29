/**
 * C4 — state file helpers.
 *
 * Pins:
 *   - read returns null when files are missing/malformed
 *   - atomic temp+rename writes don't leak partial files
 *   - alias updates merge into existing map (don't clobber)
 *   - alias removal returns boolean signal
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  readCurrentProjectId,
  writeCurrentProjectId,
  clearCurrentProjectId,
  readAliasMap,
  setAlias,
  removeAlias,
} from "@/lib/web/state-files";

let tmpDir: string;

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), "council-state-"));
});

afterEach(() => {
  rmSync(tmpDir, { recursive: true, force: true });
});

function currentPath(): string {
  return join(tmpDir, "current-project");
}

function aliasPath(): string {
  return join(tmpDir, "aliases.json");
}

describe("C4 state-files — current-project pointer", () => {
  it("returns null when file is missing", () => {
    expect(readCurrentProjectId(currentPath())).toBeNull();
  });

  it("returns trimmed contents when file exists", () => {
    writeFileSync(currentPath(), "  abc-123-uuid  \n", "utf8");
    expect(readCurrentProjectId(currentPath())).toBe("abc-123-uuid");
  });

  it("returns null when file is empty", () => {
    writeFileSync(currentPath(), "", "utf8");
    expect(readCurrentProjectId(currentPath())).toBeNull();
  });

  it("write + read round-trips", () => {
    writeCurrentProjectId("project-id-xyz", currentPath());
    expect(readCurrentProjectId(currentPath())).toBe("project-id-xyz");
  });

  it("clear empties the file", () => {
    writeCurrentProjectId("a", currentPath());
    clearCurrentProjectId(currentPath());
    expect(readCurrentProjectId(currentPath())).toBeNull();
  });

  it("write creates the parent dir if missing", () => {
    const deepPath = join(tmpDir, "nested", "subdir", "current-project");
    writeCurrentProjectId("deep-id", deepPath);
    expect(readCurrentProjectId(deepPath)).toBe("deep-id");
  });
});

describe("C4 state-files — aliases.json", () => {
  it("readAliasMap returns empty map when file is missing", () => {
    expect(readAliasMap(aliasPath())).toEqual({});
  });

  it("readAliasMap returns empty map for malformed JSON", () => {
    writeFileSync(aliasPath(), "not json", "utf8");
    expect(readAliasMap(aliasPath())).toEqual({});
  });

  it("readAliasMap returns empty map for non-object JSON (array)", () => {
    writeFileSync(aliasPath(), "[1,2,3]", "utf8");
    expect(readAliasMap(aliasPath())).toEqual({});
  });

  it("readAliasMap drops non-string values silently", () => {
    writeFileSync(
      aliasPath(),
      JSON.stringify({ good: "x", bad: 42, also_bad: null, empty: "  " }),
      "utf8",
    );
    expect(readAliasMap(aliasPath())).toEqual({ good: "x" });
  });

  it("setAlias writes new entry preserving existing entries", () => {
    setAlias("/dev/pts/1", "claude-1", aliasPath());
    setAlias("/dev/pts/2", "codex-1", aliasPath());
    const map = readAliasMap(aliasPath());
    expect(map).toEqual({
      "/dev/pts/1": "claude-1",
      "/dev/pts/2": "codex-1",
    });
  });

  it("setAlias updates existing entry (last writer wins)", () => {
    setAlias("wt-abc", "first-name", aliasPath());
    setAlias("wt-abc", "second-name", aliasPath());
    expect(readAliasMap(aliasPath())["wt-abc"]).toBe("second-name");
  });

  it("setAlias rejects empty windowId / alias", () => {
    expect(() => setAlias("", "alias", aliasPath())).toThrow(
      /windowId must be non-empty/,
    );
    expect(() => setAlias("/dev/pts/1", "", aliasPath())).toThrow(
      /alias must be non-empty/,
    );
  });

  it("removeAlias returns true on hit, false on miss", () => {
    setAlias("wt-abc", "x", aliasPath());
    expect(removeAlias("wt-other", aliasPath())).toBe(false);
    expect(removeAlias("wt-abc", aliasPath())).toBe(true);
    expect(readAliasMap(aliasPath())).toEqual({});
  });

  it("written file is valid JSON", () => {
    setAlias("wt-abc", "claude-1", aliasPath());
    const raw = readFileSync(aliasPath(), "utf8");
    const parsed = JSON.parse(raw);
    expect(parsed).toEqual({ "wt-abc": "claude-1" });
  });
});
