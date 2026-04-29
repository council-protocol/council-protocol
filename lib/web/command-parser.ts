/**
 * Council slash-command parser.
 *
 * Grammar (per spec §4 + §5):
 *
 *   /council                       → status (renders handoff)
 *   /council "<topic>"             → start a new council
 *   /council directive <text>      → principal directive
 *   /council respond [<note>]      → current agent contributes
 *   /council memo [<note>]         → current agent synthesizes a memo
 *   /council note <text>           → principal context share
 *   /council alias <name>          → local window display name
 *   /council end [<note>]          → direct principal closure
 *
 * The leading `/council` is always present (spec §4 — single
 * namespace). Parser strips it, then dispatches on the first arg.
 *
 * Quoted arguments preserve internal whitespace. `/council "default
 * rate limit"` → topic="default rate limit".
 *
 * Returns a tagged-union ParsedCommand. `kind: 'error'` covers
 * malformed inputs; the caller surfaces a CouncilMcpError-shaped
 * response.
 */

export type ParsedCommand =
  | { kind: "status" }
  | { kind: "start"; topic: string }
  | { kind: "directive"; body: string }
  | { kind: "respond"; note?: string }
  | { kind: "memo"; note?: string }
  | { kind: "note"; body: string }
  | { kind: "alias"; name: string }
  | { kind: "end"; note?: string }
  | { kind: "error"; message: string; hint?: string };

const NS = "/council";

export function parseCommand(input: string): ParsedCommand {
  const text = input.trim();
  if (!text) {
    return {
      kind: "error",
      message: "empty command",
      hint: `Try: ${NS} "<topic>"`,
    };
  }

  if (!text.startsWith(NS)) {
    return {
      kind: "error",
      message: `command must start with '${NS}'`,
      hint: `Got: ${text.slice(0, 40)}`,
    };
  }

  // Strip the namespace.
  let rest = text.slice(NS.length);
  if (rest.length === 0) return { kind: "status" };
  if (!rest.startsWith(" ")) {
    return {
      kind: "error",
      message: `'${NS}' must be followed by a space or end-of-input`,
      hint: `Got: ${text.slice(0, 40)}`,
    };
  }
  rest = rest.trim();

  // If the first chunk is a quoted topic, this is the start form.
  if (rest.startsWith('"') || rest.startsWith("“")) {
    const quoted = readQuoted(rest);
    if (quoted === null) {
      return {
        kind: "error",
        message: "topic must be in matching quotes",
        hint: `Try: ${NS} "your topic here"`,
      };
    }
    if (quoted.rest.trim().length > 0) {
      return {
        kind: "error",
        message: "extra arguments after topic",
        hint: `Try: ${NS} "your topic here"`,
      };
    }
    if (!quoted.value.trim()) {
      return {
        kind: "error",
        message: "topic cannot be empty",
        hint: `Try: ${NS} "default rate limit policy"`,
      };
    }
    return { kind: "start", topic: quoted.value };
  }

  // Otherwise, the first whitespace-delimited token is the verb.
  const m = /^(\S+)([\s\S]*)$/.exec(rest);
  if (!m) {
    return {
      kind: "error",
      message: "could not parse subcommand",
      hint: `Try: ${NS} respond | memo | end | alias <name> | directive "..."`,
    };
  }
  const verb = m[1]!;
  const tail = m[2]!.trim();

  switch (verb) {
    case "directive":
      return parseDirective(tail);
    case "respond":
      return parseOptionalNote("respond", tail);
    case "memo":
      return parseOptionalNote("memo", tail);
    case "note":
      return parseNote(tail);
    case "alias":
      return parseAlias(tail);
    case "end":
      return parseOptionalNote("end", tail);
    default:
      return {
        kind: "error",
        message: `unknown subcommand: '${verb}'`,
        hint: `Known: respond | memo | note "..." | end | alias <name> | directive "..."`,
      };
  }
}

function parseNote(tail: string): ParsedCommand {
  if (!tail) {
    return {
      kind: "error",
      message: "note requires a body",
      hint: `Try: ${NS} note "X is the key constraint"`,
    };
  }
  if (tail.startsWith('"') || tail.startsWith("“")) {
    const quoted = readQuoted(tail);
    if (quoted === null) {
      return {
        kind: "error",
        message: "note body must be in matching quotes",
      };
    }
    if (quoted.rest.trim().length > 0) {
      return { kind: "error", message: "extra arguments after note body" };
    }
    if (!quoted.value.trim()) {
      return { kind: "error", message: "note body cannot be empty" };
    }
    return { kind: "note", body: quoted.value };
  }
  // Allow unquoted single-line note bodies. Collapse whitespace.
  const collapsed = tail.replace(/\s+/g, " ").trim();
  if (!collapsed) {
    return { kind: "error", message: "note body cannot be empty" };
  }
  return { kind: "note", body: collapsed };
}

// ---------------------------------------------------------------------------
// per-verb parsers
// ---------------------------------------------------------------------------

function parseDirective(tail: string): ParsedCommand {
  if (!tail) {
    return {
      kind: "error",
      message: "directive requires a body",
      hint: `Try: ${NS} directive "stop adding options; converge on B"`,
    };
  }
  if (tail.startsWith('"') || tail.startsWith("“")) {
    const quoted = readQuoted(tail);
    if (quoted === null) {
      return {
        kind: "error",
        message: "directive body must be in matching quotes",
      };
    }
    if (quoted.rest.trim().length > 0) {
      return {
        kind: "error",
        message: "extra arguments after directive body",
      };
    }
    if (!quoted.value.trim()) {
      return { kind: "error", message: "directive body cannot be empty" };
    }
    return { kind: "directive", body: quoted.value };
  }
  // Allow unquoted directives (single-line). Normalize internal
  // whitespace to a single space for storage.
  const collapsed = tail.replace(/\s+/g, " ").trim();
  if (!collapsed) {
    return { kind: "error", message: "directive body cannot be empty" };
  }
  return { kind: "directive", body: collapsed };
}

function parseOptionalNote(
  kind: "respond" | "memo" | "end",
  tail: string,
): ParsedCommand {
  if (!tail) return { kind };
  // Allow either quoted or bare tail.
  if (tail.startsWith('"') || tail.startsWith("“")) {
    const quoted = readQuoted(tail);
    if (quoted === null) {
      return {
        kind: "error",
        message: `${kind} note must be in matching quotes if quoted`,
      };
    }
    if (quoted.rest.trim().length > 0) {
      return {
        kind: "error",
        message: `extra arguments after ${kind} note`,
      };
    }
    return quoted.value.trim()
      ? { kind, note: quoted.value }
      : { kind };
  }
  const collapsed = tail.replace(/\s+/g, " ").trim();
  return collapsed ? { kind, note: collapsed } : { kind };
}

function parseAlias(tail: string): ParsedCommand {
  if (!tail) {
    return {
      kind: "error",
      message: "alias requires a name",
      hint: `Try: ${NS} alias claude-1`,
    };
  }
  // Single-token alias name. No quotes. No spaces. Reject anything
  // that doesn't look like a kebab/snake-cased identifier.
  if (!/^[a-zA-Z][a-zA-Z0-9._-]{0,63}$/.test(tail)) {
    return {
      kind: "error",
      message: "alias must be a single token (letters, digits, ._- only; ≤64 chars; starts with letter)",
      hint: `Try: ${NS} alias claude-1`,
    };
  }
  return { kind: "alias", name: tail };
}

// ---------------------------------------------------------------------------
// quoted string reader
// ---------------------------------------------------------------------------

type QuotedReadResult = { value: string; rest: string };

function readQuoted(text: string): QuotedReadResult | null {
  if (text.length === 0) return null;
  const open = text[0];
  if (open !== '"' && open !== "“") return null;
  // Match on either ASCII " or curly ”. Treat both as the same kind
  // of quote so naive copy-paste from a doc / chat works.
  const closeChars = open === '"' ? ['"'] : ['"', "”"];
  for (let i = 1; i < text.length; i++) {
    if (closeChars.includes(text[i]!)) {
      return { value: text.slice(1, i), rest: text.slice(i + 1) };
    }
  }
  return null;
}
