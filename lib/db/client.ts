/**
 * Council ledger — DB client with schema binding (C1).
 *
 * Lazy pool + drizzle instance bound to the C1 schema. Tests that hit
 * the DB import { db } and let the lazy pool spin up on first query.
 *
 * Connection string is read from DATABASE_URL at first-use time, so
 * tests/setup.ts can safely route DATABASE_URL → TEST_DATABASE_URL
 * before any module that touches the pool is imported.
 */
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type PoolConfig } from "pg";
import { schema } from "./schema";

let _pool: Pool | null = null;
let _db: ReturnType<typeof drizzle<typeof schema>> | null = null;

function poolConfigFromEnv(): PoolConfig {
  const url =
    process.env.DATABASE_URL ??
    "postgres://postgres:postgres@localhost:5432/council_dev";
  return { connectionString: url };
}

export function getPool(): Pool {
  if (_pool === null) {
    _pool = new Pool(poolConfigFromEnv());
  }
  return _pool;
}

export function getDb(): ReturnType<typeof drizzle<typeof schema>> {
  if (_db === null) {
    _db = drizzle(getPool(), { schema });
  }
  return _db;
}

export type DB = ReturnType<typeof getDb>;
export type DBOrTransaction = DB; // Reserved; tx wrappers land later.
