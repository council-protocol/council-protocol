/**
 * C0 bootstrap smoke test.
 *
 * Verifies that:
 *   - vitest runs at all
 *   - the @-alias resolves
 *   - lib/db/client.ts compiles and exports the lazy helpers
 *
 * Does NOT connect to the database. C1 will add real DB-touching tests.
 */
import { describe, it, expect } from "vitest";
import { getDb, getPool } from "@/lib/db/client";

describe("council-ledger C0 bootstrap", () => {
  it("vitest runs and asserts work", () => {
    expect(1 + 1).toBe(2);
  });

  it("lib/db/client exports lazy helpers without connecting", () => {
    expect(typeof getDb).toBe("function");
    expect(typeof getPool).toBe("function");
  });
});
