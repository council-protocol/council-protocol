#!/usr/bin/env tsx
/**
 * Print the Claude Code council slash-command file content.
 *
 * Usage:
 *   pnpm exec tsx scripts/print-claude-commands.ts
 *
 * Output is a sequence of file blocks:
 *
 *   === FILE: ~/.claude/commands/council.md
 *   <markdown body>
 *   === END FILE
 *
 * The user pipes this to a small writer or copies manually. We do
 * NOT auto-write into the user's home dir from this script — that
 * would be a sneaky side-effect for a "print" command.
 *
 * Install one-liner (bash):
 *   pnpm exec tsx scripts/print-claude-commands.ts | \\
 *     awk '/^=== FILE: /{f=substr($0,10); next} /^=== END FILE$/{f=""; next} f{print > f}'
 */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { homedir } from "node:os";
import { claudeCommandFile } from "./command-templates";

void mkdirSync; // referenced for editor IDE auto-import; not used here
void dirname;
void homedir;

function main(): void {
  const file = claudeCommandFile();
  process.stdout.write(`=== FILE: ${file.path}\n`);
  process.stdout.write(file.content);
  if (!file.content.endsWith("\n")) process.stdout.write("\n");
  process.stdout.write("=== END FILE\n");
}

main();
