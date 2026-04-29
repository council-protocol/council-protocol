/**
 * Local state file helpers for the Council command bridge.
 *
 * Council keeps two small files in the user's home dir:
 *
 *   ~/.council/current-project   plain text, contents = project id
 *   ~/.council/aliases.json      { "<windowId>": "<alias>", ... }
 *
 * The HTTP API server (lib/web/api-command.ts) owns writes to both.
 * The MCP server / handoff renderer reads the alias file to resolve
 * viewer.alias.
 *
 * All writes use temp+rename for atomicity. Failures bubble up to the
 * caller — except where a higher level marks them best-effort (e.g.,
 * §10 close page memo.md write must not block closure).
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/**
 * State directory resolution:
 *   COUNCIL_STATE_DIR env var (used by tests + advanced installs)
 *   else ~/.council/
 *
 * Computed lazily on each call so tests can set the env var and not
 * be defeated by module-load caching.
 */
export function councilDir(): string {
  const fromEnv = process.env.COUNCIL_STATE_DIR?.trim();
  if (fromEnv) return fromEnv;
  return join(homedir(), ".council");
}

export function currentProjectPath(dir?: string): string {
  return join(dir ?? councilDir(), "current-project");
}

export function aliasFilePath(dir?: string): string {
  return join(dir ?? councilDir(), "aliases.json");
}

// ---------------------------------------------------------------------------
// current-project pointer
// ---------------------------------------------------------------------------

export function readCurrentProjectId(
  path: string = currentProjectPath(),
): string | null {
  try {
    const raw = readFileSync(path, "utf8").trim();
    return raw || null;
  } catch {
    return null;
  }
}

export function writeCurrentProjectId(
  projectId: string,
  path: string = currentProjectPath(),
): void {
  ensureDir(path);
  atomicWrite(path, projectId);
}

export function clearCurrentProjectId(
  path: string = currentProjectPath(),
): void {
  try {
    writeFileSync(path, "", "utf8");
  } catch {
    // Missing file is fine — already cleared.
  }
}

// ---------------------------------------------------------------------------
// aliases.json
// ---------------------------------------------------------------------------

export type AliasMap = Record<string, string>;

export function readAliasMap(path: string = aliasFilePath()): AliasMap {
  try {
    const raw = readFileSync(path, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return {};
    }
    const out: AliasMap = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "string" && v.trim()) {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function setAlias(
  windowId: string,
  alias: string,
  path: string = aliasFilePath(),
): void {
  if (!windowId.trim()) {
    throw new Error("setAlias: windowId must be non-empty");
  }
  if (!alias.trim()) {
    throw new Error("setAlias: alias must be non-empty");
  }
  const current = readAliasMap(path);
  current[windowId] = alias;
  ensureDir(path);
  atomicWrite(path, JSON.stringify(current, null, 2) + "\n");
}

export function removeAlias(
  windowId: string,
  path: string = aliasFilePath(),
): boolean {
  const current = readAliasMap(path);
  if (!(windowId in current)) return false;
  delete current[windowId];
  ensureDir(path);
  atomicWrite(path, JSON.stringify(current, null, 2) + "\n");
  return true;
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function ensureDir(path: string): void {
  const dir = dirname(path);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
}

function atomicWrite(path: string, content: string): void {
  const tmp = `${path}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmp, content, { encoding: "utf8", mode: 0o600 });
  renameSync(tmp, path);
}
