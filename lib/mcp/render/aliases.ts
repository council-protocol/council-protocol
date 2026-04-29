/**
 * ~/.council/aliases.json reader.
 *
 * Per spec §5.5: `/council alias <name>` writes a (windowId → alias)
 * mapping into ~/.council/aliases.json. The handoff render reads that
 * file to resolve viewer.alias.
 *
 * Best-effort: if the file is missing, unreadable, or malformed,
 * lookup returns null and the handoff falls back to the canonical
 * agent label. Aliases are display sugar; handoff still works without
 * them.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type AliasMap = Record<string, string>;

const DEFAULT_ALIAS_PATH = join(homedir(), ".council", "aliases.json");

export function readAliasMap(path: string = DEFAULT_ALIAS_PATH): AliasMap {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {};
  }
  // Filter to string→string entries; drop anything malformed silently.
  const out: AliasMap = {};
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof v === "string" && v.trim()) {
      out[k] = v;
    }
  }
  return out;
}

export function resolveAlias(
  windowId: string | null,
  aliasPath: string = DEFAULT_ALIAS_PATH,
): string | null {
  if (windowId === null) return null;
  const map = readAliasMap(aliasPath);
  return map[windowId] ?? null;
}
