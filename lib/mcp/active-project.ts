/**
 * Resolve the project id for MCP tools.
 *
 * The human-facing `/council` command keeps the active council in
 * `~/.council/current-project`. Agents should not have to paste UUIDs
 * into MCP calls, so public tools accept an omitted projectId and
 * fall back to that pointer.
 */
import { readCurrentProjectId } from "@/lib/web/state-files";
import { invalidInput } from "./errors";
import { expectUuid } from "./validate";

export function resolveProjectId(value: unknown): string {
  if (value !== undefined && value !== null) {
    return expectUuid(value, "projectId");
  }
  const current = readCurrentProjectId();
  if (!current) {
    throw invalidInput(
      "projectId is required because no active council is set. Start one with /council \"<topic>\".",
    );
  }
  return expectUuid(current, "~/.council/current-project");
}
