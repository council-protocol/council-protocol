/**
 * Council window id resolver.
 *
 * Per spec §5.5, every slash-command body and the MCP server itself
 * must use the same resolution order for the local window id:
 *
 *   1. COUNCIL_WINDOW_ID, if set
 *   2. WT_SESSION, when running under Windows Terminal
 *   3. tty/session fallback (TERM_SESSION_ID for iTerm2,
 *      WEZTERM_PANE for wezterm, otherwise tty path)
 *   4. otherwise null — caller decides whether to refuse or fall back
 *
 * The resolved id is the join key into ~/.council/aliases.json.
 *
 * This module never writes anywhere. It only reads env. The slash
 * command writes aliases.json; this module reads window_id only.
 */
import { readFileSync } from "node:fs";

export type WindowResolution = {
  id: string | null;
  source:
    | "COUNCIL_WINDOW_ID"
    | "WT_SESSION"
    | "TERM_SESSION_ID"
    | "WEZTERM_PANE"
    | "tty"
    | "none";
};

export function resolveWindowId(
  env: NodeJS.ProcessEnv = process.env,
): WindowResolution {
  const explicit = env.COUNCIL_WINDOW_ID?.trim();
  if (explicit) return { id: explicit, source: "COUNCIL_WINDOW_ID" };

  const wt = env.WT_SESSION?.trim();
  if (wt) return { id: wt, source: "WT_SESSION" };

  const iterm = env.TERM_SESSION_ID?.trim();
  if (iterm) return { id: iterm, source: "TERM_SESSION_ID" };

  const wezterm = env.WEZTERM_PANE?.trim();
  if (wezterm) return { id: wezterm, source: "WEZTERM_PANE" };

  // Best-effort tty fallback. /proc/self/fd/0 is a symlink to the
  // tty path on Linux; for non-Linux we leave it null.
  try {
    const ttyPath = readFileSync("/proc/self/fd/0", "utf8").trim();
    if (ttyPath && ttyPath.startsWith("/dev/")) {
      return { id: ttyPath, source: "tty" };
    }
  } catch {
    // not Linux, or no tty
  }

  return { id: null, source: "none" };
}
