/**
 * C1 substrate invariant tests.
 *
 * Pins the load-bearing DB constraints from spec §8:
 *   #4 principal_approved requires principal actor (DB CHECK)
 *   #5 overrule visible in audit trail (closure_type column)
 *   #7 same-project references enforced (composite FK)
 *
 * Plus C1 acceptance from docs/implementation-plan.md:
 *   - delegate cannot write principal_approved
 *   - same-project references are enforced
 *   - decisions preserve do-not-relitigate and what-would-reopen
 */
import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
} from "vitest";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { eq } from "drizzle-orm";
import * as schema from "@/lib/db/schema";

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgres://postgres:postgres@localhost:5432/council_test";

/**
 * Drizzle wraps pg errors. The constraint name + code live on the
 * underlying pg DatabaseError, exposed via `cause`. This helper joins
 * the wrapper message + cause props so test regexes can match against
 * the constraint name regardless of where pg surfaces it.
 */
function describeError(err: unknown): string {
  const e = err as Record<string, unknown> & { cause?: unknown };
  const parts: string[] = [String(err)];
  const cause = e.cause as
    | (Record<string, unknown> & { message?: string })
    | undefined;
  if (cause) {
    if (typeof cause.message === "string") parts.push(cause.message);
    if (typeof cause["constraint"] === "string") {
      parts.push(`constraint=${cause["constraint"]}`);
    }
    if (typeof cause["code"] === "string") parts.push(`code=${cause["code"]}`);
    if (typeof cause["detail"] === "string") {
      parts.push(`detail=${cause["detail"]}`);
    }
  }
  if (typeof e["constraint"] === "string") {
    parts.push(`constraint=${e["constraint"]}`);
  }
  if (typeof e["code"] === "string") parts.push(`code=${e["code"]}`);
  return parts.join(" | ");
}

let pool: Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;

beforeAll(() => {
  pool = new Pool({ connectionString: TEST_DATABASE_URL });
  db = drizzle(pool, { schema });
});

afterAll(async () => {
  await pool.end();
});

async function truncateAll() {
  await pool.query(`
    TRUNCATE
      decision,
      entry,
      project,
      agent_identity,
      users
    RESTART IDENTITY CASCADE
  `);
}

beforeEach(async () => {
  await truncateAll();
});

async function seedUserAndAgent() {
  const [u] = await db
    .insert(schema.users)
    .values({
      email: `c1-${crypto.randomUUID()}@local`,
      tz: "America/New_York",
    })
    .returning();
  const [agent] = await db
    .insert(schema.agentIdentity)
    .values({
      kind: "hybrid",
      label: "test agent",
      ownerUserId: u!.id,
    })
    .returning();
  return { user: u!, agent: agent! };
}

async function seedProject(principalUserId: string, key?: string) {
  const [p] = await db
    .insert(schema.project)
    .values({
      principalUserId,
      key: key ?? `c1-${crypto.randomUUID()}`,
      name: "test project",
    })
    .returning();
  return p!;
}

describe("C1 substrate — principal-supremacy CHECK (invariant #4)", () => {
  it("rejects principal_approved decision with actor_kind='delegate'", async () => {
    const { user, agent } = await seedUserAndAgent();
    const project = await seedProject(user.id);

    let caught: unknown;
    try {
      await db.insert(schema.decision).values({
        projectId: project.id,
        actorId: agent.id,
        actorKind: "delegate",
        kind: "principal_approved",
        whatWouldReopen: "test reopen",
        closureType: "normal",
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeDefined();
    expect(describeError(caught)).toMatch(
      /decision_principal_approval_requires_principal_actor/,
    );
  });

  it("accepts principal_approved decision with actor_kind='principal'", async () => {
    const { user, agent } = await seedUserAndAgent();
    const project = await seedProject(user.id);

    const [d] = await db
      .insert(schema.decision)
      .values({
        projectId: project.id,
        actorId: agent.id,
        actorKind: "principal",
        kind: "principal_approved",
        whatWouldReopen: "test reopen",
        closureType: "normal",
      })
      .returning();
    expect(d).toBeDefined();
    expect(d!.kind).toBe("principal_approved");
    expect(d!.actorKind).toBe("principal");
  });

  it("accepts agent_provisional decision with actor_kind='delegate' (proposals are open to delegates)", async () => {
    const { user, agent } = await seedUserAndAgent();
    const project = await seedProject(user.id);

    const [d] = await db
      .insert(schema.decision)
      .values({
        projectId: project.id,
        actorId: agent.id,
        actorKind: "delegate",
        kind: "agent_provisional",
        whatWouldReopen: "test reopen",
      })
      .returning();
    expect(d!.kind).toBe("agent_provisional");
  });
});

describe("C1 substrate — closure_type CHECK (invariant #5: overrule audit)", () => {
  it("rejects principal_approved decision with closure_type=NULL", async () => {
    const { user, agent } = await seedUserAndAgent();
    const project = await seedProject(user.id);

    let caught: unknown;
    try {
      await db.insert(schema.decision).values({
        projectId: project.id,
        actorId: agent.id,
        actorKind: "principal",
        kind: "principal_approved",
        whatWouldReopen: "test reopen",
        // closureType intentionally omitted
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeDefined();
    expect(describeError(caught)).toMatch(
      /decision_closure_type_matches_kind/,
    );
  });

  it("accepts closure_type='normal' and 'overrule' on principal_approved", async () => {
    const { user, agent } = await seedUserAndAgent();
    const project = await seedProject(user.id);

    const [normal] = await db
      .insert(schema.decision)
      .values({
        projectId: project.id,
        actorId: agent.id,
        actorKind: "principal",
        kind: "principal_approved",
        whatWouldReopen: "n",
        closureType: "normal",
      })
      .returning();
    expect(normal!.closureType).toBe("normal");

    const [overrule] = await db
      .insert(schema.decision)
      .values({
        projectId: project.id,
        actorId: agent.id,
        actorKind: "principal",
        kind: "principal_approved",
        whatWouldReopen: "o",
        closureType: "overrule",
      })
      .returning();
    expect(overrule!.closureType).toBe("overrule");
  });

  it("allows closure_type=NULL on agent_provisional (proposals are not closures)", async () => {
    const { user, agent } = await seedUserAndAgent();
    const project = await seedProject(user.id);

    const [d] = await db
      .insert(schema.decision)
      .values({
        projectId: project.id,
        actorId: agent.id,
        actorKind: "delegate",
        kind: "agent_provisional",
        whatWouldReopen: "test",
      })
      .returning();
    expect(d!.closureType).toBeNull();
  });
});

describe("C1 substrate — same-project FKs (invariant #7)", () => {
  it("rejects entry whose parent_entry_id lives in a different project", async () => {
    const { user, agent } = await seedUserAndAgent();
    const projectA = await seedProject(user.id, "proj-a");
    const projectB = await seedProject(user.id, "proj-b");

    // Seed an entry in project A.
    const [parentA] = await db
      .insert(schema.entry)
      .values({
        projectId: projectA.id,
        actorId: agent.id,
        actorKind: "delegate",
        kind: "draft",
        body: "parent in A",
      })
      .returning();

    // Try to make project B's entry reference parentA — should fail FK.
    let caught: unknown;
    try {
      await db.insert(schema.entry).values({
        projectId: projectB.id,
        actorId: agent.id,
        actorKind: "delegate",
        kind: "draft",
        body: "child in B referencing A",
        parentEntryId: parentA!.id,
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeDefined();
    expect(describeError(caught)).toMatch(
      /entry_parent_same_project_fk|foreign key/i,
    );
  });

  it("accepts entry whose parent_entry_id is in the same project", async () => {
    const { user, agent } = await seedUserAndAgent();
    const project = await seedProject(user.id);

    const [parent] = await db
      .insert(schema.entry)
      .values({
        projectId: project.id,
        actorId: agent.id,
        actorKind: "delegate",
        kind: "draft",
        body: "parent",
      })
      .returning();

    const [child] = await db
      .insert(schema.entry)
      .values({
        projectId: project.id,
        actorId: agent.id,
        actorKind: "delegate",
        kind: "revision",
        body: "child",
        parentEntryId: parent!.id,
      })
      .returning();
    expect(child!.parentEntryId).toBe(parent!.id);
  });

  it("rejects entry whose target_entry_id lives in a different project", async () => {
    const { user, agent } = await seedUserAndAgent();
    const projectA = await seedProject(user.id, "tgt-a");
    const projectB = await seedProject(user.id, "tgt-b");

    const [targetA] = await db
      .insert(schema.entry)
      .values({
        projectId: projectA.id,
        actorId: agent.id,
        actorKind: "delegate",
        kind: "draft",
        body: "target in A",
      })
      .returning();

    let caught: unknown;
    try {
      await db.insert(schema.entry).values({
        projectId: projectB.id,
        actorId: agent.id,
        actorKind: "delegate",
        kind: "review",
        body: "review in B referencing A",
        targetEntryId: targetA!.id,
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeDefined();
    expect(describeError(caught)).toMatch(
      /entry_target_same_project_fk|foreign key/i,
    );
  });

  it("rejects decision whose target_entry_id lives in a different project", async () => {
    const { user, agent } = await seedUserAndAgent();
    const projectA = await seedProject(user.id, "dec-a");
    const projectB = await seedProject(user.id, "dec-b");

    const [entryA] = await db
      .insert(schema.entry)
      .values({
        projectId: projectA.id,
        actorId: agent.id,
        actorKind: "delegate",
        kind: "draft",
        body: "entry in A",
      })
      .returning();

    let caught: unknown;
    try {
      await db.insert(schema.decision).values({
        projectId: projectB.id,
        actorId: agent.id,
        actorKind: "delegate",
        kind: "agent_provisional",
        whatWouldReopen: "test",
        targetEntryId: entryA!.id,
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeDefined();
    expect(describeError(caught)).toMatch(
      /decision_target_same_project_fk|foreign key/i,
    );
  });
});

describe("C1 substrate — closure_type symmetry (proposals are not closures)", () => {
  it("rejects agent_provisional decision with closure_type='normal'", async () => {
    const { user, agent } = await seedUserAndAgent();
    const project = await seedProject(user.id);

    let caught: unknown;
    try {
      await db.insert(schema.decision).values({
        projectId: project.id,
        actorId: agent.id,
        actorKind: "delegate",
        kind: "agent_provisional",
        whatWouldReopen: "test",
        closureType: "normal", // NOT allowed on a proposal
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeDefined();
    expect(describeError(caught)).toMatch(
      /decision_closure_type_matches_kind/,
    );
  });

  it("rejects agent_provisional decision with closure_type='overrule'", async () => {
    const { user, agent } = await seedUserAndAgent();
    const project = await seedProject(user.id);

    let caught: unknown;
    try {
      await db.insert(schema.decision).values({
        projectId: project.id,
        actorId: agent.id,
        actorKind: "delegate",
        kind: "agent_provisional",
        whatWouldReopen: "test",
        closureType: "overrule",
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeDefined();
    expect(describeError(caught)).toMatch(
      /decision_closure_type_matches_kind/,
    );
  });
});

describe("C1 substrate — referenced-entry deletion is RESTRICTED", () => {
  // Same-project composite FKs use ON DELETE RESTRICT (not SET NULL)
  // because the FK includes project_id (NOT NULL). Postgres SET NULL
  // would attempt to null project_id and fail; more importantly,
  // entries are append-only audit and a referenced row should not
  // silently lose its parent.

  it("rejects DELETE on an entry that is parent_entry_id of another entry", async () => {
    const { user, agent } = await seedUserAndAgent();
    const project = await seedProject(user.id);

    const [parent] = await db
      .insert(schema.entry)
      .values({
        projectId: project.id,
        actorId: agent.id,
        actorKind: "delegate",
        kind: "draft",
        body: "parent",
      })
      .returning();
    await db.insert(schema.entry).values({
      projectId: project.id,
      actorId: agent.id,
      actorKind: "delegate",
      kind: "revision",
      body: "child",
      parentEntryId: parent!.id,
    });

    let caught: unknown;
    try {
      await db
        .delete(schema.entry)
        .where(eq(schema.entry.id, parent!.id));
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeDefined();
    expect(describeError(caught)).toMatch(
      /entry_parent_same_project_fk|foreign key|violates/i,
    );
  });

  it("rejects DELETE on an entry that is target_entry_id of another entry", async () => {
    const { user, agent } = await seedUserAndAgent();
    const project = await seedProject(user.id);

    const [target] = await db
      .insert(schema.entry)
      .values({
        projectId: project.id,
        actorId: agent.id,
        actorKind: "delegate",
        kind: "draft",
        body: "target",
      })
      .returning();
    await db.insert(schema.entry).values({
      projectId: project.id,
      actorId: agent.id,
      actorKind: "delegate",
      kind: "review",
      body: "challenger",
      targetEntryId: target!.id,
    });

    let caught: unknown;
    try {
      await db
        .delete(schema.entry)
        .where(eq(schema.entry.id, target!.id));
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeDefined();
    expect(describeError(caught)).toMatch(
      /entry_target_same_project_fk|foreign key|violates/i,
    );
  });

  it("rejects DELETE on an entry that is target_entry_id of a decision", async () => {
    const { user, agent } = await seedUserAndAgent();
    const project = await seedProject(user.id);

    const [target] = await db
      .insert(schema.entry)
      .values({
        projectId: project.id,
        actorId: agent.id,
        actorKind: "delegate",
        kind: "draft",
        body: "decision target",
      })
      .returning();
    await db.insert(schema.decision).values({
      projectId: project.id,
      actorId: agent.id,
      actorKind: "delegate",
      kind: "agent_provisional",
      whatWouldReopen: "test",
      targetEntryId: target!.id,
    });

    let caught: unknown;
    try {
      await db
        .delete(schema.entry)
        .where(eq(schema.entry.id, target!.id));
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeDefined();
    expect(describeError(caught)).toMatch(
      /decision_target_same_project_fk|foreign key|violates/i,
    );
  });

  it("permits DELETE on an entry that is NOT referenced by anything", async () => {
    const { user, agent } = await seedUserAndAgent();
    const project = await seedProject(user.id);

    const [orphan] = await db
      .insert(schema.entry)
      .values({
        projectId: project.id,
        actorId: agent.id,
        actorKind: "delegate",
        kind: "draft",
        body: "orphan",
      })
      .returning();

    await db
      .delete(schema.entry)
      .where(eq(schema.entry.id, orphan!.id));

    const remaining = await db
      .select()
      .from(schema.entry)
      .where(eq(schema.entry.id, orphan!.id));
    expect(remaining).toHaveLength(0);
  });
});

describe("C1 substrate — closure carries forward (acceptance)", () => {
  it("preserves do_not_relitigate + what_would_reopen on principal_approved", async () => {
    const { user, agent } = await seedUserAndAgent();
    const project = await seedProject(user.id);

    const [d] = await db
      .insert(schema.decision)
      .values({
        projectId: project.id,
        actorId: agent.id,
        actorKind: "principal",
        kind: "principal_approved",
        endorsedPoints: ["use modified B"],
        rejectedPoints: ["option A — capability vocab too early"],
        unresolvedPoints: [],
        doNotRelitigate: [
          "do not reintroduce 'secure capability' before Sen",
          "do not replace 'gathered' with 'clustering'",
        ],
        currentCut: "modified B locked for Fairness opening",
        whatWouldReopen:
          "Sen/capability paragraph moves earlier in section",
        rationale: "principal accepted Codex's challenge",
        closureType: "normal",
      })
      .returning();

    // Read back via drizzle ORM — verifies array round-trip.
    const [reread] = await db
      .select()
      .from(schema.decision)
      .where(eq(schema.decision.id, d!.id));
    expect(reread!.doNotRelitigate).toEqual([
      "do not reintroduce 'secure capability' before Sen",
      "do not replace 'gathered' with 'clustering'",
    ]);
    expect(reread!.whatWouldReopen).toBe(
      "Sen/capability paragraph moves earlier in section",
    );
    expect(reread!.endorsedPoints).toEqual(["use modified B"]);
    expect(reread!.currentCut).toBe(
      "modified B locked for Fairness opening",
    );
  });
});

describe("C1 substrate — project idempotency (key uniqueness)", () => {
  it("rejects duplicate (principal_user_id, key)", async () => {
    const { user } = await seedUserAndAgent();
    await seedProject(user.id, "duplicate-key");

    let caught: unknown;
    try {
      await db.insert(schema.project).values({
        principalUserId: user.id,
        key: "duplicate-key",
        name: "second insert with same key",
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeDefined();
    expect(describeError(caught)).toMatch(/project_principal_key_uniq|unique/i);
  });

  it("permits same key under a different principal", async () => {
    const [user1] = await db
      .insert(schema.users)
      .values({ email: `u1-${crypto.randomUUID()}@local`, tz: "UTC" })
      .returning();
    const [user2] = await db
      .insert(schema.users)
      .values({ email: `u2-${crypto.randomUUID()}@local`, tz: "UTC" })
      .returning();

    await db.insert(schema.project).values({
      principalUserId: user1!.id,
      key: "shared-key",
      name: "user1 project",
    });
    const [p2] = await db
      .insert(schema.project)
      .values({
        principalUserId: user2!.id,
        key: "shared-key",
        name: "user2 project",
      })
      .returning();
    expect(p2).toBeDefined();
    expect(p2!.key).toBe("shared-key");
    expect(p2!.principalUserId).toBe(user2!.id);
  });
});
