/**
 * Council ledger — agent identity helpers (C1).
 *
 * Two helpers, both idempotent + race-tolerant:
 *
 *   getOrCreateLocalAgent(db, userId)
 *     The user's hybrid agent — fallback when COUNCIL_MCP_AGENT_LABEL
 *     is unset. Partial unique index on (owner_user_id) WHERE
 *     kind='hybrid' guarantees one row per user.
 *
 *   getOrCreateLlmAgent(db, userId, label)
 *     A per-label llm_agent — used when COUNCIL_MCP_AGENT_LABEL is set
 *     (e.g., 'claude-code', 'codex-cli'). Partial unique index on
 *     (owner_user_id, label) WHERE kind='llm_agent' guarantees one row
 *     per (user, label).
 *
 * Race tolerance: try insert; on UNIQUE collision, re-read. Postgres'
 * partial unique index makes the second writer's INSERT collide; the
 * recovery path is a SELECT.
 */
import { and, eq } from "drizzle-orm";
import type { DBOrTransaction } from "@/lib/db/client";
import { agentIdentity } from "@/lib/db/schema";

export type AgentKind = "human" | "llm_agent" | "hybrid";

export type AgentIdentity = {
  id: string;
  label: string;
  kind: AgentKind;
  ownerUserId: string;
  createdAt: Date;
};

function rowToAgent(
  row: typeof agentIdentity.$inferSelect,
): AgentIdentity {
  return {
    id: row.id,
    label: row.label,
    kind: row.kind,
    ownerUserId: row.ownerUserId,
    createdAt: row.createdAt,
  };
}

// ---------------------------------------------------------------------------
// hybrid (legacy fallback)
// ---------------------------------------------------------------------------

export async function getOrCreateLocalAgent(
  db: DBOrTransaction,
  userId: string,
): Promise<AgentIdentity> {
  const existing = await readHybrid(db, userId);
  if (existing) return existing;

  try {
    const [row] = await db
      .insert(agentIdentity)
      .values({
        kind: "hybrid",
        label: "Local Council agent",
        ownerUserId: userId,
      })
      .returning();
    if (!row) {
      throw new Error("getOrCreateLocalAgent: INSERT returned no row");
    }
    return rowToAgent(row);
  } catch (err) {
    const raced = await readHybrid(db, userId);
    if (raced) return raced;
    throw err;
  }
}

async function readHybrid(
  db: DBOrTransaction,
  userId: string,
): Promise<AgentIdentity | null> {
  const [row] = await db
    .select()
    .from(agentIdentity)
    .where(
      and(
        eq(agentIdentity.ownerUserId, userId),
        eq(agentIdentity.kind, "hybrid"),
      ),
    )
    .limit(1);
  return row ? rowToAgent(row) : null;
}

// ---------------------------------------------------------------------------
// llm_agent (per-label; what COUNCIL_MCP_AGENT_LABEL resolves to)
// ---------------------------------------------------------------------------

export async function getOrCreateLlmAgent(
  db: DBOrTransaction,
  userId: string,
  label: string,
): Promise<AgentIdentity> {
  if (!label.trim()) {
    throw new Error("getOrCreateLlmAgent: label must be non-empty");
  }

  const existing = await readLlmAgent(db, userId, label);
  if (existing) return existing;

  try {
    const [row] = await db
      .insert(agentIdentity)
      .values({
        kind: "llm_agent",
        label,
        ownerUserId: userId,
      })
      .returning();
    if (!row) {
      throw new Error("getOrCreateLlmAgent: INSERT returned no row");
    }
    return rowToAgent(row);
  } catch (err) {
    const raced = await readLlmAgent(db, userId, label);
    if (raced) return raced;
    throw err;
  }
}

async function readLlmAgent(
  db: DBOrTransaction,
  userId: string,
  label: string,
): Promise<AgentIdentity | null> {
  const [row] = await db
    .select()
    .from(agentIdentity)
    .where(
      and(
        eq(agentIdentity.ownerUserId, userId),
        eq(agentIdentity.kind, "llm_agent"),
        eq(agentIdentity.label, label),
      ),
    )
    .limit(1);
  return row ? rowToAgent(row) : null;
}

// ---------------------------------------------------------------------------
// lookup
// ---------------------------------------------------------------------------

export async function findAgent(
  db: DBOrTransaction,
  agentId: string,
): Promise<AgentIdentity | null> {
  const [row] = await db
    .select()
    .from(agentIdentity)
    .where(eq(agentIdentity.id, agentId))
    .limit(1);
  return row ? rowToAgent(row) : null;
}
