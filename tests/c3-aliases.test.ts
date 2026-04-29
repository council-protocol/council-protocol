/**
 * C3 — alias file resolution.
 *
 * `~/.council/aliases.json` is the join key from window_id → alias.
 * The reader is best-effort: missing/unreadable/malformed files
 * collapse to empty map; callers fall back to the canonical agent
 * label.
 */
import { describe, it, expect } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readAliasMap, resolveAlias } from "@/lib/mcp/render/aliases";

function withTempFile<T>(
  contents: string | null,
  fn: (path: string) => T,
): T {
  const dir = mkdtempSync(join(tmpdir(), "council-alias-"));
  const path = join(dir, "aliases.json");
  if (contents !== null) writeFileSync(path, contents, "utf8");
  try {
    return fn(path);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("C3 aliases — readAliasMap", () => {
  it("returns empty map when file is missing", () => {
    const result = readAliasMap("/nonexistent/path/aliases.json");
    expect(result).toEqual({});
  });

  it("returns empty map when file is malformed JSON", () => {
    withTempFile("not json {", (path) => {
      expect(readAliasMap(path)).toEqual({});
    });
  });

  it("returns empty map when JSON is not an object", () => {
    withTempFile('["array", "not", "object"]', (path) => {
      expect(readAliasMap(path)).toEqual({});
    });
  });

  it("parses string→string entries", () => {
    withTempFile(
      JSON.stringify({
        "/dev/pts/3": "claude-1",
        "wt-abc-123": "codex-2",
      }),
      (path) => {
        const map = readAliasMap(path);
        expect(map["/dev/pts/3"]).toBe("claude-1");
        expect(map["wt-abc-123"]).toBe("codex-2");
      },
    );
  });

  it("filters out non-string values silently", () => {
    withTempFile(
      JSON.stringify({
        good: "valid-alias",
        bad_number: 42,
        bad_object: { nested: true },
        bad_empty: "",
        bad_whitespace: "   ",
      }),
      (path) => {
        const map = readAliasMap(path);
        expect(map["good"]).toBe("valid-alias");
        expect(map["bad_number"]).toBeUndefined();
        expect(map["bad_object"]).toBeUndefined();
        expect(map["bad_empty"]).toBeUndefined();
        expect(map["bad_whitespace"]).toBeUndefined();
      },
    );
  });
});

describe("C3 aliases — resolveAlias", () => {
  it("returns null when windowId is null", () => {
    expect(resolveAlias(null, "/anything")).toBeNull();
  });

  it("returns null when windowId not in map", () => {
    withTempFile(JSON.stringify({ "wt-abc": "x" }), (path) => {
      expect(resolveAlias("wt-other", path)).toBeNull();
    });
  });

  it("returns alias when windowId matches", () => {
    withTempFile(
      JSON.stringify({ "wt-abc-123": "claude-1" }),
      (path) => {
        expect(resolveAlias("wt-abc-123", path)).toBe("claude-1");
      },
    );
  });
});
