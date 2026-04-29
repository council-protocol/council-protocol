#!/usr/bin/env tsx
/**
 * Print the Codex CLI council slash-command files.
 *
 * Per spec UX1 §5.4 (and reuse-map.md), Codex's home-local plugin
 * command path is not yet authoritatively documented. This printer
 * emits THREE files:
 *
 *   1. ~/.codex/plugins/cache/hui-local/council-commands/local/.codex-plugin/plugin.json
 *      — installed plugin manifest under Codex's local cache. Codex
 *        treats each child of cache/<marketplace>/<plugin>/ as an
 *        installed version; `local` is our deterministic dogfood
 *        install id.
 *
 *   2. ~/.codex/plugins/cache/hui-local/council-commands/local/commands/council-test.md
 *      — a throwaway spike that proves Codex CLI loads the file
 *      and triggers its body.
 *
 *   3. ~/.codex/plugins/cache/hui-local/council-commands/local/commands/council.md
 *      — the real /council command, same body as the Claude file
 *      with agent_label="codex-cli".
 *
 * BOTH files are printed regardless. The install procedure is:
 *
 *   1. Pipe this output to disk.
 *   2. Restart Codex CLI.
 *   3. Type /council-test in a Codex session.
 *      - If it prints "Codex council-test command file loaded
 *        successfully", the plugin path is live; proceed to use
 *        /council.
 *      - If nothing happens, DO NOT use /council — the path
 *        assumption is wrong and the real command will fail
 *        silently. Research Codex's canonical command path and
 *        update scripts/command-templates.ts.
 *
 * Usage:
 *   pnpm exec tsx scripts/print-codex-commands.ts
 *
 * Install one-liner (bash) — pre-creates the parent dir, expands `~`
 * to $HOME, and offsets past the "=== FILE: " prefix (11 chars, not
 * 10 — there's a space after the colon):
 *
 *   pnpm exec tsx scripts/print-codex-commands.ts | awk -v H="$HOME" '
 *     /^=== FILE: /  {
 *       path = substr($0, 11)
 *       sub(/^~/, H, path)
 *       dir = path
 *       sub(/\/[^\/]*$/, "", dir)
 *       system("mkdir -p \"" dir "\"")
 *       next
 *     }
 *     /^=== END FILE$/ { path = ""; next }
 *     path           { print > path }
 *   '
 */
import {
  codexCommandFile,
  codexPluginManifestFile,
  codexSpikeFile,
} from "./command-templates";

function main(): void {
  for (const file of [
    codexPluginManifestFile(),
    codexSpikeFile(),
    codexCommandFile(),
  ]) {
    process.stdout.write(`=== FILE: ${file.path}\n`);
    process.stdout.write(file.content);
    if (!file.content.endsWith("\n")) process.stdout.write("\n");
    process.stdout.write("=== END FILE\n");
  }
}

main();
