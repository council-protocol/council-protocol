/**
 * Council MCP — input validation helpers.
 *
 * MCP wire format: top-level args are camelCase. Nested keys inside
 * `structuredJson` are snake_case (the JSONB blob persisted to the DB).
 *
 * All helpers throw `CouncilMcpError('invalid_input', ...)` on failure.
 * Tools call these at the top of their handlers before touching the DB.
 */
import { invalidInput } from "./errors";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function expectString(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw invalidInput(`${field} must be a string`);
  }
  return value;
}

export function expectStringOptional(
  value: unknown,
  field: string,
): string | undefined {
  if (value === undefined || value === null) return undefined;
  return expectString(value, field);
}

export function expectStringArray(value: unknown, field: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw invalidInput(`${field} must be an array of strings`);
  }
  return value.map((v, i) => {
    if (typeof v !== "string") {
      throw invalidInput(`${field}[${i}] must be a string`);
    }
    return v;
  });
}

export function expectNonEmptyStringArray(
  value: unknown,
  field: string,
): string[] {
  const arr = expectStringArray(value, field);
  if (arr.length === 0) {
    throw invalidInput(`${field} must be a non-empty array of strings`);
  }
  return arr;
}

export function expectUuid(value: unknown, field: string): string {
  const s = expectString(value, field);
  if (!UUID_RE.test(s)) throw invalidInput(`${field} must be a UUID`);
  return s;
}

export function expectUuidOptional(
  value: unknown,
  field: string,
): string | undefined {
  if (value === undefined || value === null) return undefined;
  return expectUuid(value, field);
}

export function expectUuidArray(value: unknown, field: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw invalidInput(`${field} must be an array of UUIDs`);
  }
  return value.map((v, i) => {
    if (typeof v !== "string" || !UUID_RE.test(v)) {
      throw invalidInput(`${field}[${i}] must be a UUID`);
    }
    return v;
  });
}

export function expectNonEmptyUuidArray(
  value: unknown,
  field: string,
): string[] {
  const arr = expectUuidArray(value, field);
  if (arr.length === 0) {
    throw invalidInput(`${field} must be a non-empty array of UUIDs`);
  }
  return arr;
}

export function expectEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  field: string,
): T {
  const s = expectString(value, field);
  if (!(allowed as readonly string[]).includes(s)) {
    throw invalidInput(
      `${field} must be one of: ${allowed.join(", ")} (got: ${s})`,
    );
  }
  return s as T;
}

export function expectStructuredJson(
  value: unknown,
  field = "structuredJson",
): Record<string, unknown> {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    throw invalidInput(`${field} must be a JSON object`);
  }
  return value as Record<string, unknown>;
}
