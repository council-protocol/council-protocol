/**
 * Council ledger — vitest setup (C1).
 *
 * Loads .env.local (if present), then forces DATABASE_URL ←
 * TEST_DATABASE_URL so tests can never accidentally touch the dev DB.
 *
 * Tests that need a clean slate truncate tables in beforeEach. This
 * setup file does not truncate — that's per-test-file responsibility,
 * because vitest's fileParallelism is off (one file at a time) but
 * within a file it's still up to the suite.
 */
import { loadEnvFile } from "node:process";

try {
  loadEnvFile(".env.local");
} catch {
  // .env.local is optional in CI
}

const testUrl =
  process.env.TEST_DATABASE_URL ??
  "postgres://postgres:postgres@localhost:5432/council_test";

// Hard-route any DATABASE_URL-aware import to the test database.
process.env.DATABASE_URL = testUrl;
