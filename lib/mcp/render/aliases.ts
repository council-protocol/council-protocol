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

/**
 * Resolve aliases.json path. Honors COUNCIL_STATE_DIR (used by tests
 * and advanced installs) before falling back to ~/.council/.
 *
 * Computed on each call to stay consistent with lib/web/state-files
 * (the same env-var convention is used there). Must NOT be cached at
 * module load — vitest setting process.env.COUNCIL_STATE_DIR per
 * suite would otherwise lose to module-level capture.
 */
function defaultAliasPath(): string {
  const stateDir =
    process.env.COUNCIL_STATE_DIR?.trim() || join(homedir(), ".council");
  return join(stateDir, "aliases.json");
}

export function readAliasMap(path?: string): AliasMap {
  const target = path ?? defaultAliasPath();
  let raw: string;
  try {
    raw = readFileSync(target, "utf8");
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
  aliasPath?: string,
): string | null {
  if (windowId === null) return null;
  const map = readAliasMap(aliasPath);
  return map[windowId] ?? null;
}
