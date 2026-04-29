/**
 * Council ledger — minimal DB wiring (C0).
 *
 * C0 ships only the connection pool + a bare drizzle instance. The
 * schema is added in C1 when project/entry/decision tables land.
 *
 * The connection string is read from the environment lazily, so tests
 * that don't touch the DB never establish a pool.
 */
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type PoolConfig } from "pg";

let _pool: Pool | null = null;

function poolConfigFromEnv(): PoolConfig {
  const url =
    process.env.DATABASE_URL ??
    "postgres://postgres:postgres@localhost:5432/council_dev";
  return { connectionString: url };
}

/**
 * Returns the shared pg Pool, creating it on first use. Tests that
 * point at the test database should set DATABASE_URL (or
 * TEST_DATABASE_URL after C1's setup file routes it) before importing
 * anything that touches `pool` or `db`.
 */
export function getPool(): Pool {
  if (_pool === null) {
    _pool = new Pool(poolConfigFromEnv());
  }
  return _pool;
}

/**
 * Drizzle instance bound to the lazy pool. C1 will re-export a
 * schema-aware drizzle (`drizzle(pool, { schema })`); for now the
 * bare instance is enough to validate the import chain compiles.
 */
export function getDb(): ReturnType<typeof drizzle> {
  return drizzle(getPool());
}

export type DB = ReturnType<typeof getDb>;
