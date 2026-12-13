import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { testPostgresUrl } from "../../scripts/test-environment.mjs";
import { hashToken } from "./iam.mjs";
import { Metrics, serveMetrics } from "./metrics.mjs";
import { runFeedback, visitPublication } from "./pg/publications.mjs";
import { agentTask, startTask, taskCommand } from "./pg/tour-tasks.mjs";
import { PostgresStore } from "./postgres.mjs";
import { applyRls, inspectRls } from "./rls-admin.mjs";
import { testDatabaseStore } from "./test-db.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

/**
 * This suite applies DDL to enable RLS. Run it on its own database: `ALTER TABLE ...
 * FORCE` takes an ACCESS EXCLUSIVE lock and would deadlock with the suites that share
 * the normal test database (the runner is parallel).
 */
async function openDatabase() {
  const controlUrl = testPostgresUrl();
  const name = `remo_test_rls_${process.pid}_${Date.now()}`;
  const { default: pg } = await import("pg");
  const control = new pg.Client({ connectionString: controlUrl, connectionTimeoutMillis: 5000 });
  try {
    await control.connect();
    await control.query(`create database ${name}`);
  } catch {
    await control.end().catch(() => {});
    return { database: null, controlUrl, name: null };
  }
  await control.end().catch(() => {});
  const url = new URL(controlUrl);
  url.pathname = `/${name}`;
  const database = await testDatabaseStore("row-level security", { url: url.toString() });
  return { database, controlUrl, name };
}

const { database, controlUrl, name } = await openDatabase();
const store = database?.store ?? null;
const suite = store ? describe : describe.skip;

afterAll(async () => {
  await store?.close().catch(() => {});
  if (!name) return;
  const { default: pg } = await import("pg");
  const control = new pg.Client({ connectionString: controlUrl, connectionTimeoutMillis: 5000 });
  try {
    await control.connect();
    await control.query(`drop database if exists ${name}`);
  } catch {
    /* the test server is gone; the next run starts clean */
  } finally {
    await control.end().catch(() => {});
  }
});

let policySetup = null;

/** DDL takes an ACCESS EXCLUSIVE lock; apply it once per suite, not once per test. */
function setupPolicies() {
  policySetup ??= installPolicies();
  return policySetup;
}

async function installPolicies() {
  // The test cluster is a superuser; the app role is deliberately not one. One client
  // holds the lock_timeout and the whole policy batch, so a parallel suite cannot leave
  // half the DDL committed.
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const client = await store.pool.connect();
    try {
      await client.query("set lock_timeout = '10s'");
      await client.query(
        `do $$
         begin
           if not exists (select 1 from pg_roles where rolname = 'remo_app') then
             create role remo_app nologin;
           end if;
           if not exists (
             select 1 from pg_auth_members m
               join pg_roles r on r.oid = m.roleid
               join pg_roles u on u.oid = m.member
              where r.rolname = 'remo_app' and u.rolname = current_user
           ) then
             execute format('grant remo_app to %I', current_user);
           end if;
         end $$`,
      );
      await client.query("alter role remo_app nobypassrls nosuperuser");
      await client.query("grant usage on schema public to remo_app");
      await client.query(
        "grant select, insert, update, delete on all tables in schema public to remo_app",
      );
      await client.query("grant usage, select on all sequences in schema public to remo_app");
      await client.query("grant execute on all functions in schema public to remo_app");
      await client.query(readFileSync(join(HERE, "rls.sql"), "utf8"));
      return;
    } catch (error) {
      if (attempt === 3 || !/lock timeout|deadlock detected/i.test(error.message)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
    } finally {
      client.release();
    }
  }
}

async function seed() {
  const orgA = randomUUID();
  const orgB = randomUUID();
  const slugA = `rls-a-${orgA}`;
  const slugB = `rls-b-${orgB}`;
  const boardA = `rls-a-${Date.now()}`;
  const boardB = `rls-b-${Date.now()}`;
  const { rows: users } = await store.pool.query(
    "insert into users (email, password_hash, name, handle) values ($1, 'x', 'RLS', $2) returning id",
    [`rls-${orgA}@example.com`, `rls-${orgA}`],
  );
  const userId = users[0].id;
  await store.pool.query(
    "insert into orgs (id, name, slug) values ($1, $2, $3), ($4, $5, $6)",
    [orgA, "RLS A", slugA, orgB, "RLS B", slugB],
  );
  await store.pool.query(
    "insert into org_memberships (org_id, user_id, relation, state) values ($1, $2, 'member', 'active'), ($3, $2, 'member', 'active')",
    [orgA, userId, orgB],
  );
  await store.pool.query(
    "insert into boards (id, title, org_id, owner_id) values ($1, $2, $3, $5), ($4, $6, $7, $5)",
    [boardA, "A", orgA, boardB, userId, "B", orgB],
  );
  // The trigger fills org_id; the test writes no org_id on purpose.
  await store.pool.query(
    "insert into board_updates (board_id, update) values ($1, $2), ($3, $4)",
    [boardA, Buffer.from([0]), boardB, Buffer.from([0])],
  );
  await store.pool.query(
    `insert into widgets (board_id, id, type, x, y, width, height)
     values ($1, 'w1', 'sticky_note', 0, 0, 100, 100),
            ($2, 'w1', 'sticky_note', 0, 0, 100, 100)`,
    [boardA, boardB],
  );
  await store.pool.query(
    `insert into board_grants (board_id, subject_type, subject_id, role)
     values ($1, 'user', $2, 'viewer')`,
    [boardA, randomUUID()],
  );
  return { orgA, orgB, boardA, boardB, userId, slugA, slugB };
}

suite("row-level security (ADR-178 stage 2)", () => {
  it("shows one tenant its rows and refuses a write for another", async () => {
    await setupPolicies();
    const { orgA, orgB, boardA, boardB, userId, slugA } = await seed();

    const client = await store.pool.connect();
    try {
      await client.query("set role remo_app");
      await client.query("select set_config('app.org_id', $1, false)", [orgA]);

      const { rows } = await client.query("select board_id from board_updates order by board_id");
      expect(rows.map((row) => row.board_id)).toEqual([boardA]);

      await expect(
        client.query("insert into board_updates (board_id, update) values ($1, $2)", [
          boardB,
          Buffer.from([0]),
        ]),
      ).rejects.toThrow(/row-level security/);

      // Switching the setting is the only way to see the other tenant.
      await client.query("select set_config('app.org_id', $1, false)", [orgB]);
      const other = await client.query("select board_id from board_updates order by board_id");
      expect(other.rows.map((row) => row.board_id)).toEqual([boardB]);
    } finally {
      await client.query("reset role").catch(() => {});
      client.release();
    }
  });

  it("returns zero rows when no tenant is set", async () => {
    await setupPolicies();
    const client = await store.pool.connect();
    try {
      await client.query("set role remo_app");
      await client.query("reset app.org_id");
      const { rows } = await client.query("select board_id from board_updates");
      expect(rows).toEqual([]);
    } finally {
      await client.query("reset role").catch(() => {});
      client.release();
    }
  });

  it("bootstraps an external grant as remo_app while forcing tenant isolation on grant rows", async () => {
    await setupPolicies();
    const { orgA, orgB, boardA, boardB, userId } = await seed();
    const hashA = randomBytes(32);
    const hashB = randomBytes(32);
    const expires = new Date(Date.now() + 3600_000);
    await store.pool.query(
      `insert into external_agent_grants
         (org_id, board_id, issuer_id, token_hash, mode, expires_at)
       values ($1, $2, $3, $4, 'append', $5), ($6, $7, $3, $8, 'read_append', $5)`,
      [orgA, boardA, userId, hashA, expires, orgB, boardB, hashB],
    );
    const client = await store.pool.connect();
    try {
      await client.query("begin");
      await client.query("set local role remo_app");
      await client.query("select set_config('app.org_id', '', true)");
      const policy = await client.query(
        "select relrowsecurity, relforcerowsecurity from pg_class where oid = 'external_agent_grants'::regclass",
      );
      expect(policy.rows).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);
      const noTenant = await client.query("select board_id from external_agent_grants");
      expect(noTenant.rows).toEqual([]);
      const bootstrap = await client.query("select remo_external_agent_org($1) as org_id", [hashA]);
      expect(bootstrap.rows).toEqual([{ org_id: orgA }]);
      await client.query("select set_config('app.org_id', $1, true)", [orgB]);
      const wrongTenant = await client.query(
        "select board_id from external_agent_grants where token_hash = $1", [hashA],
      );
      expect(wrongTenant.rows).toEqual([]);
      await client.query("select set_config('app.org_id', $1, true)", [orgA]);
      const valid = await client.query("select board_id from external_agent_grants");
      expect(valid.rows).toEqual([{ board_id: boardA }]);
      await client.query(
        "update external_agent_grants set revoked_at = now() where token_hash = $1", [hashA],
      );
      const revoked = await client.query("select remo_external_agent_org($1) as org_id", [hashA]);
      expect(revoked.rows).toEqual([{ org_id: null }]);
    } finally {
      await client.query("rollback");
      client.release();
    }
  });

  it("runs the service as remo_app while migrations use the owner", async () => {
    await setupPolicies();
    await store.pool.query("alter role remo_app login password 'rls-test'");
    const appUrl = new URL(database.url);
    appUrl.username = "remo_app";
    appUrl.password = "rls-test";

    const { orgA, orgB, boardA, boardB, userId, slugA } = await seed();
    await store.pool.query(
      `insert into kanban_columns (board_id, kanban_id, id, title, position)
       values ($1, 'k1', 'c1', 'One', 0), ($2, 'k1', 'c1', 'One', 0)`,
      [boardA, boardB],
    );

    const appStore = new PostgresStore({
      connectionString: appUrl.toString(),
      migrationConnectionString: database.url,
      log: { log() {}, error() {} },
    });
    try {
      await appStore.connect();
      const mine = await appStore.withTenant(orgA, () => appStore.getBoard(boardA));
      expect(mine?.kanban.columns.map((column) => column.id)).toEqual(["c1"]);

      // The board row itself is not in the pilot yet; its protected children are.
      // `boards` is protected now, so another tenant's board is not even a row.
      const foreign = await appStore.withTenant(orgA, () => appStore.getBoard(boardB));
      expect(foreign).toBeNull();

      // The bootstrap lookup still resolves a board without a tenant context.
      const lookup = await appStore.boardLookup(boardB);
      expect(lookup).toEqual({ org_id: orgB, owner_id: userId });

      // A stage client lists votes by room but casts them by session UUID (ADR-338).
      const vote = await appStore.withTenant(orgA, () => appStore.createVoteSession({
        boardId: boardA, orgId: orgA, createdBy: userId, objectIds: ["w1"],
        votesPerSubject: 1, anonymous: true, minutes: 5,
      }));
      expect(await appStore.getVoteSession(vote.id)).toBeNull();
      const sessionOrg = await appStore.voteSessionOrg(vote.id);
      expect(sessionOrg).toBe(orgA);
      await appStore.withTenant(sessionOrg, async () => {
        await appStore.castVote({ sessionId: vote.id, subjectId: userId, objectId: "w1" });
        expect((await appStore.voteTally(vote.id)).voters).toBe(1);
      });

      // The organisation home: one query, one organisation, RLS on boards/widgets.
      const page = await appStore.withTenant(orgA, () =>
        appStore.listBoardDirectory(userId, { orgSlug: slugA }),
      );
      expect(page.boards.map((board) => board.id)).toEqual([boardA]);

      // Registration creates the org and its seats before a request context exists.
      const created = await appStore.createOrgWithOwner({
        name: "RLS new",
        slug: `rls-new-${Date.now()}`,
        userId,
        kind: "personal",
      });
      expect(created.org.id).toBeTruthy();
      const orgs = await appStore.listOrgsForUser(userId);
      expect(orgs.map((org) => org.id)).toContain(created.org.id);
      const bySlug = await appStore.getOrgBySlug(created.org.slug);
      expect(bySlug?.id).toBe(created.org.id);

      // Invitation acceptance looks the token up before the org is known, then writes
      // under that organisation.
      const inviteEmail = `invite-${orgA}@example.com`;
      const { rows: invitees } = await store.pool.query(
        `insert into users (email, password_hash, name, handle)
         values ($1, 'x', 'Invitee', $2) returning id`,
        [inviteEmail, `invitee-${orgA}`],
      );
      const invitee = invitees[0].id;
      const inviteToken = `invite-secret-${orgA}`;
      await store.pool.query(
        `insert into invitations
           (org_id, target_type, target_id, email, subject_kind, role, token_hash, expires_at)
         values ($1, 'org', $2, $3, 'member', 'editor', $4, now() + interval '1 day')`,
        [orgA, orgA, inviteEmail, hashToken(inviteToken)],
      );
      const accepted = await appStore.acceptInvitation({
        tokenHash: hashToken(inviteToken),
        userId: invitee,
        email: inviteEmail,
      });
      expect(accepted).not.toBeNull();
      expect((await appStore.listOrgsForUser(invitee)).map((org) => org.id)).toContain(orgA);

      // An integration token is found by bearer hash without a tenant, then touched
      // inside its organisation.
      const integrationSecret = `integration-secret-${orgA}`;
      await appStore.withTenant(orgA, () =>
        appStore.createIntegrationToken({
          orgId: orgA,
          ownerId: userId,
          label: "Test",
          scopes: ["board.read"],
          expiresAt: new Date(Date.now() + 60_000),
          tokenHash: hashToken(integrationSecret),
        }),
      );
      const integration = await appStore.findIntegrationToken(hashToken(integrationSecret));
      expect(integration.org_id).toBe(orgA);
      await appStore.withTenant(orgA, () => appStore.touchIntegrationToken(integration.id));

      // The scheduler reads a task's organisation before claiming it.
      const { rows: agents } = await store.pool.query(
        `insert into agents (org_id, owner_id, name, state)
         values ($1, $2, 'Runner', 'active') returning id`,
        [orgA, userId],
      );
      const { rows: tasks } = await store.pool.query(
        `insert into agent_tasks (org_id, agent_id, board_id, intent)
         values ($1, $2, $3, 'rls test') returning id`,
        [orgA, agents[0].id, boardA],
      );
      expect(await appStore.agentTaskOrg(tasks[0].id)).toBe(orgA);
      expect((await appStore.nextAgentTask()).id).toBe(tasks[0].id);
      expect(
        (await appStore.withTenant(orgA, () => appStore.claimAgentTask(tasks[0].id)))?.id,
      ).toBe(tasks[0].id);

      // Audit: own org passes, a foreign org is rejected, the pre-login null still works.
      await appStore.withTenant(orgA, () =>
        appStore.recordAudit({ orgId: orgA, boardId: boardA, action: "rls.test" }),
      );
      await expect(
        appStore.withTenant(orgA, () =>
          appStore.recordAudit({ orgId: orgB, boardId: boardB, action: "rls.test" }),
        ),
      ).rejects.toThrow(/row-level security/);
      await expect(
        appStore.recordAudit({ orgId: null, action: "rls.pre-login" }),
      ).resolves.toBeUndefined();

      // The outbox claim marks rows across organisations and finalizes inside each one.
      await appStore.withTenant(orgA, () =>
        appStore.recordEvents({
          boardId: boardA,
          orgId: orgA,
          actorType: "agent",
          events: [{ type: "rls.test", subject: "event", payload: {} }],
        }),
      );
      const drained = await appStore.drainEvents({ handle: async () => {}, limit: 10 });
      expect(drained.seen).toBeGreaterThanOrEqual(1);
    } finally {
      await appStore.close().catch(() => {});
    }
  });

  it("adds both organisations to the storage gauge and reads their separate totals under forced RLS", async () => {
    // Only this suite's private database changes. Use the installed role without
    // assigning a password, changing role attributes or granting cluster membership.
    const role = await store.pool.query(
      "select rolsuper, rolbypassrls from pg_roles where rolname = 'remo_app'",
    );
    expect(role.rows).toEqual([{ rolsuper: false, rolbypassrls: false }]);
    await applyRls(store.pool);
    await store.pool.query("grant usage on schema public to remo_app");
    await store.pool.query("grant select on files, boards to remo_app");
    const policies = await inspectRls(store.pool, "remo_app");
    for (const table of ["boards", "files"]) {
      expect(policies.rows.find(row => row.relname === table)).toMatchObject({
        rls: true, forced: true, policy: true, app_access: true,
      });
    }

    const appUrl = new URL(database.url);
    appUrl.searchParams.set("options", "-c role=remo_app");
    const app = new PostgresStore({
      connectionString: appUrl.toString(), migrationConnectionString: database.url,
      log: { log() {}, error() {} },
    });
    try {
      await app.connect();
      const gauge = async () => {
        let output;
        await serveMetrics({
          request: { headers: { authorization: `Bearer ${process.env.REMO_METRICS_TOKEN ?? ""}` } },
          response: { writeHead(status) { expect(status).toBe(200); }, end(body) { output = body; } },
          store: app, metrics: new Metrics(), startedAt: Date.now(), mailConfig: {driver: "disabled"},
        });
        const sample = /^remo_files_stored_bytes (\d+)$/m.exec(output);
        expect(sample, "the scrape must contain the unlabelled installation gauge").not.toBeNull();
        return Number(sample[1]);
      };
      const before = await gauge();
      const { orgA, orgB, boardA, boardB } = await seed();
      const fixtures = [
        { org: orgA, room: boardA, title: "A", file: 100, cover: 5 },
        { org: orgB, room: boardB, title: "B", file: 200, cover: 6 },
      ];
      let delta = 0;
      for (const { org, room, file, cover } of fixtures) {
        await store.withTenant(org, async () => {
          await store.createFile({
            id: randomUUID(), orgId: org, boardId: room, sha256: randomBytes(32).toString("hex"),
            mime: "image/png", bytes: 10, storedBytes: file, width: 1, height: 1, variants: {},
          });
          await store.pool.query("update boards set cover_data = $2 where id = $1", [room, Buffer.alloc(cover)]);
        });
        delta += file + cover;
        expect(await gauge() - before).toBe(delta);
      }
      for (const { org, room, title, file, cover } of fixtures) {
        await app.withTenant(org, async () => {
          const identity = await app.pool.query("select current_user as role, current_setting('app.org_id') as org");
          expect(identity.rows).toEqual([{ role: "remo_app", org }]);
          expect(await app.storedBytesForOrg(org)).toBe(file + cover);
          expect(await app.storageByRoom(org, 5)).toMatchObject([
            { boardId: room, title, bytes: file + cover },
          ]);
        });
      }
    } finally {
      await app.close();
    }
  });
});

suite("tour publication RLS", () => {
  it("resolves a keyed guest without revealing rows, creates a copy only in the destination", async () => {
    await setupPolicies();
    const { orgA, orgB, boardA, userId } = await seed();
    await store.pool.query("insert into teams (org_id,name) values ($1,'Recipients')", [orgB]);
    await store.pool.query("insert into org_policies (org_id,tour_publications_enabled) values ($1,true)", [orgA]);
    const key = randomBytes(32).toString("base64url");
    const hash = createHash("sha256").update(key).digest("hex");
    const publicationId = randomUUID();
    const stepId = randomUUID();
    const snapshot = {
      schema: 1,
      widgets: [{ id: "frame", type: "frame", title: "A", x: 0, y: 0, width: 40, height: 40 }],
      tour: {
        schema: 1, tourId: randomUUID(), revision: randomUUID(), order: [stepId], goal: "", title: "A",
        locale: "en", byId: { [stepId]: {
          stepId, seconds: 5, title: "", caption: "", target: { kind: "widget", widgetId: "frame" },
        } },
      },
    };
    await store.pool.query(
      `insert into tour_publications (publication_id,org_id,board_id,tour_id,revision,state,expires_at,allow_copy,
        snapshot,snapshot_hash,source_hash,key_hash)
       values ($1,$2,$3,$4,$5,'active',now()+interval '1 hour',true,$6,'preview','source',$7)`,
      [publicationId, orgA, boardA, randomUUID(), randomUUID(), snapshot, hash],
    );
    const url = new URL(database.url);
    url.searchParams.set("options", "-c role=remo_app");
    const app = new PostgresStore({
      connectionString: url.toString(), migrationConnectionString: database.url, log: { log() {}, error() {} },
    });
    try {
      await app.connect();
      const input = { orgId: orgB, requestId: randomUUID(), stepId, key };
      const params = { store: app, input, action: "copies", publicationId, userId };
      await expect(visitPublication({ ...params, input: { ...input, key: "wrong" } }))
        .rejects.toMatchObject({ status: 404 });
      await store.pool.query("update tour_publications set allow_feedback=true where publication_id=$1", [publicationId]);
      const question = await runFeedback({
        store: app, publicationId, guestHash: "a".repeat(64),
        input: { key, stepId, action: "ask", requestId: randomUUID(), text: "Private" },
      });
      const feedback = async () => (await app.pool.query(
        "select thread_id from tour_feedback join tour_feedback_receipts using(org_id,publication_id,thread_id)",
      )).rows;
      expect(await feedback()).toEqual([]);
      expect(await app.withTenant(orgA, feedback)).toEqual([{ thread_id: question.threadId }]);
      expect(await app.withTenant(orgB, feedback)).toEqual([]);
      const copy = await visitPublication(params);
      expect(copy.boardId).not.toBe(boardA);
      expect(await visitPublication(params)).toEqual(copy);
      const rows = async () => (await app.pool.query(
        `select (select count(*)::int from tour_publications) as sources,
                (select count(*)::int from tour_copy_receipts) as copies`,
      )).rows[0];
      expect(await rows()).toEqual({ sources: 0, copies: 0 });
      expect(await app.withTenant(orgA, rows)).toEqual({ sources: 1, copies: 0 });
      expect(await app.withTenant(orgB, rows)).toEqual({ sources: 0, copies: 1 });
    } finally {
      await app.close();
    }
  });
});

suite("personal tour task RLS", () => {
  it("keeps a private draft in its tenant through acceptance as the app role", async () => {
    await setupPolicies();
    const { orgA, orgB, userId } = await seed();
    const boardId = randomUUID();
    const baseTourId = randomUUID();
    const baseRevision = randomUUID();
    const stepId = randomUUID();
    const base = {
      schema: 1, tourId: baseTourId, title: "Internal", goal: "Review", locale: "en",
      order: [stepId], byId: { [stepId]: {
        stepId, seconds: 5, title: "", caption: "", target: { kind: "overview" },
      } },
    };
    await store.pool.query("insert into boards (id,title,org_id,owner_id) values ($1,'Tours',$2,$3)",
      [boardId, orgA, userId]);
    await store.pool.query(
      "insert into board_tours (org_id,board_id,tour_id,revision,body) values ($1,$2,$3,$4,$5)",
      [orgA, boardId, baseTourId, baseRevision, base],
    );
    const url = new URL(database.url);
    url.searchParams.set("options", "-c role=remo_app");
    const app = new PostgresStore({
      connectionString: url.toString(), migrationConnectionString: database.url, log: { log() {}, error() {} },
    });
    try {
      await app.connect();
      const actor = { orgId: orgA, boardId, actorId: userId, sessionId: randomUUID() };
      const { taskId, tourId, grantId } = await startTask(app, {
        ...actor, baseTourId, baseRevision, seconds: 10, goal: "Visit", audience: "Customer",
      });
      const { digest } = await app.withTenant(orgA, () => agentTask(app, grantId, "save_tour_draft", {
        taskId, tourId, baseRevision, idempotencyKey: randomUUID(), draft: { ...base, tourId, revision: null },
      }));
      const read = async () => (await app.pool.query(
        "select proposal->>'digest' as digest from tour_tasks where task_id=$1", [taskId],
      )).rows;
      expect(await read()).toEqual([]);
      expect(await app.withTenant(orgB, read)).toEqual([]);
      expect(await app.withTenant(orgA, read)).toEqual([{ digest }]);
      const result = await taskCommand(app, {
        ...actor, input: { taskId, action: "accept", digest, requestId: randomUUID() },
      });
      expect(result.tour.tourId).toBe(tourId);
      expect(await app.withTenant(orgA, read)).toEqual([]);
    } finally {
      await app.close();
    }
  });
});
