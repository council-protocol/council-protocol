/**
 * Council MCP — error envelope.
 *
 * All public Council tools throw `CouncilMcpError` with a stable code.
 * The wrapper at registration time converts thrown errors into the
 * MCP `{ isError: true, content: [...], structuredContent }` shape.
 *
 * Codes (stable; clients may match on these):
 *   not_authenticated   — no auth context (COUNCIL_PRINCIPAL_EMAIL unset)
 *   forbidden           — caller authenticated but not permitted (e.g.,
 *                         delegate trying a principal-only path)
 *   invalid_input       — argument shape / validation failed
 *   not_found           — referenced resource not visible to caller
 *   internal_error      — last-resort wrapper for unexpected failures
 */
export type CouncilMcpErrorCode =
  | "not_authenticated"
  | "forbidden"
  | "invalid_input"
  | "not_found"
  | "internal_error";

export class CouncilMcpError extends Error {
  readonly code: CouncilMcpErrorCode;

  constructor(code: CouncilMcpErrorCode, message: string) {
    super(message);
    this.name = "CouncilMcpError";
    this.code = code;
  }
}

export function notAuthenticated(message = "no principal authenticated"): CouncilMcpError {
  return new CouncilMcpError("not_authenticated", message);
}

export function forbidden(message: string): CouncilMcpError {
  return new CouncilMcpError("forbidden", message);
}

export function invalidInput(message: string): CouncilMcpError {
  return new CouncilMcpError("invalid_input", message);
}

export function notFound(resource: string): CouncilMcpError {
  return new CouncilMcpError("not_found", `${resource} not found`);
}

/**
 * Convert any thrown value into the MCP tool-result error envelope.
 * Unknown errors collapse into `internal_error` with the original
 * message preserved on `structuredContent.message`.
 */
export type McpErrorResult = {
  isError: true;
  content: Array<{ type: "text"; text: string }>;
  structuredContent: { code: CouncilMcpErrorCode; message: string };
};

export function toMcpErrorResult(err: unknown): McpErrorResult {
  if (err instanceof CouncilMcpError) {
    return {
      isError: true,
      content: [{ type: "text" as const, text: `${err.code}: ${err.message}` }],
      structuredContent: { code: err.code, message: err.message },
    };
  }
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [
      { type: "text" as const, text: `internal_error: ${message}` },
    ],
    structuredContent: { code: "internal_error", message },
  };
}
