import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import pg from 'pg';

import { createApp } from '../src/app.js';
import { resolveConnection } from '../src/storage/connection.js';
import { createBrainDumpService, createPlanService } from '../src/plan/service.js';
import { PgQuotaStore } from '../src/quota.js';
import { DocumentStore } from '../src/storage/document.js';
import { PgAdapter } from '../src/storage/pgAdapter.js';
import {
  SCHEMA,
  assertPrivilegesAcceptable,
  ensureSchema,
  verifySchemaPrivileges,
} from '../src/storage/schema.js';
import { samplePlanPayload, silentLogger, stubProvider } from './helpers.js';

/**
 * Integration tests against a REAL PostgreSQL.
 *
 * Skipped automatically when no database is reachable, so `npm test` still
 * runs anywhere. Point TEST_DATABASE_URL at a throwaway database:
 *   createdb atlas_test && npm test
 */
const DEFAULT_TEST_DATABASE_URL = 'postgresql://localhost/atlas_test';
const EXPLICIT_URL = Boolean(process.env.TEST_DATABASE_URL);
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? DEFAULT_TEST_DATABASE_URL;

/** Never put a connection string in output: it can carry a password. */
function redact(url) {
  try {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.username ? '***@' : ''}${parsed.host}${parsed.pathname}`;
  } catch {
    return '<unparseable connection string>';
  }
}

/** Driver messages can echo the DSN, so report only a code or an error name. */
const safeError = (err) => err?.code ?? err?.name ?? 'unknown error';

let pool = null;
let skipReason = null;

try {
  const { connectionString, ssl } = resolveConnection(TEST_DATABASE_URL, { production: false });
  pool = new pg.Pool({ connectionString, ssl, max: 12, connectionTimeoutMillis: 2000 });
  await pool.query('select 1');
  await ensureSchema(pool, silentLogger);
} catch (err) {
  if (pool) await pool.end().catch(() => {});
  pool = null;

  // An operator who set TEST_DATABASE_URL asked for these tests to run. Silently
  // skipping would report green for coverage that never executed, so fail loudly
  // and let only the default fallback skip.
  if (EXPLICIT_URL) {
    throw new Error(
      `TEST_DATABASE_URL was set but is unreachable: ${redact(TEST_DATABASE_URL)} (${safeError(err)})`,
    );
  }
  skipReason = `no PostgreSQL at ${redact(TEST_DATABASE_URL)} (${safeError(err)})`;
}

const suite = { skip: skipReason ?? false };

/** A distinct workspace id per test, so tests cannot interfere. */
let counter = 0;
const nextWorkspace = () => `ws-${process.pid}-${(counter += 1)}`;

function openStore(workspaceId, overrides = {}) {
  return new DocumentStore(
    new PgAdapter({
      pool,
      workspaceId,
      maxBytes: 1024 * 1024,
      maxWorkspaces: Infinity,
      ...overrides,
    }),
  ).init();
}

before(async () => {
  if (pool) await pool.query(`delete from ${SCHEMA}.workspaces where id like 'ws-%'`);
});

after(async () => {
  if (!pool) return;
  await pool.query(`delete from ${SCHEMA}.workspaces where id like 'ws-%'`);
  await pool.query(`delete from ${SCHEMA}.ai_quota_usage where subject like 'ws-%' or subject like 'ip-%'`);
  await pool.end();
});

describe('Postgres schema', suite, () => {
  it('creates its objects in the private atlas schema, not public', async () => {
    const { rows } = await pool.query(
      `select table_name from information_schema.tables where table_schema = $1 order by table_name`,
      [SCHEMA],
    );
    assert.deepEqual(
      rows.map((row) => row.table_name),
      ['ai_quota_usage', 'provisioning_usage', 'workspaces'],
    );

    const { rows: leaked } = await pool.query(
      `select table_name from information_schema.tables
       where table_schema = 'public' and table_name in ('workspaces','ai_quota_usage','provisioning_usage')`,
    );
    assert.deepEqual(leaked, [], 'nothing is created in the public schema');
  });

  it('revokes PUBLIC access to the schema', async () => {
    const { rows } = await pool.query(
      `select has_schema_privilege('public', $1, 'USAGE') as usage`,
      [SCHEMA],
    );
    assert.equal(rows[0].usage, false, 'PUBLIC must not have USAGE on the schema');
  });

  it('is idempotent — a second ensureSchema creates nothing', async () => {
    const { created } = await ensureSchema(pool, silentLogger);
    assert.deepEqual(created, [], 'no DDL is issued when everything already exists');
  });
});

describe('Postgres persistence', suite, () => {
  it('round-trips a task', async () => {
    const id = nextWorkspace();
    const store = await openStore(id);

    const created = await store.create({ title: 'Persisted in Postgres', priority: 'high' });
    assert.equal(created.title, 'Persisted in Postgres');

    const { rows } = await pool.query(
      `select document from ${SCHEMA}.workspaces where id = $1`,
      [id],
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].document.tasks[0].title, 'Persisted in Postgres');
  });

  it('survives a restart — a fresh store sees the same data', async () => {
    const id = nextWorkspace();
    const first = await openStore(id);
    const task = await first.create({ title: 'Outlives the process' });
    await first.update(task.id, { completed: true });

    // A brand-new store over a brand-new pool, as a restarted process would be.
    const otherPool = new pg.Pool({ connectionString: resolveConnection(TEST_DATABASE_URL, { production: false }).connectionString });
    try {
      const second = await new DocumentStore(
        new PgAdapter({ pool: otherPool, workspaceId: id, maxBytes: 1e6, maxWorkspaces: Infinity }),
      ).init();
      const tasks = second.list();
      assert.equal(tasks.length, 1);
      assert.equal(tasks[0].title, 'Outlives the process');
      assert.equal(tasks[0].completed, true);
      assert.equal(typeof tasks[0].completedAt, 'string');
    } finally {
      await otherPool.end();
    }
  });

  it('does not create a row on a read', async () => {
    const id = nextWorkspace();
    const store = await openStore(id);

    assert.deepEqual(store.list(), [], 'an unknown workspace reads as empty');
    assert.deepEqual(store.collection('reminders'), []);

    const { rows } = await pool.query(
      `select 1 from ${SCHEMA}.workspaces where id = $1`,
      [id],
    );
    assert.equal(rows.length, 0, 'reading must not provision storage');
  });

  it('creates the row on the first write only', async () => {
    const id = nextWorkspace();
    const store = await openStore(id);
    await store.create({ title: 'First write' });

    const { rows } = await pool.query(
      `select 1 from ${SCHEMA}.workspaces where id = $1`,
      [id],
    );
    assert.equal(rows.length, 1);
  });

  it('loses no writes under concurrency', async () => {
    const id = nextWorkspace();
    const store = await openStore(id);

    // 25 concurrent creates through independent transactions.
    await Promise.all(
      Array.from({ length: 25 }, (unused, i) => store.create({ title: `concurrent-${i}` })),
    );

    const { rows } = await pool.query(
      `select document from ${SCHEMA}.workspaces where id = $1`,
      [id],
    );
    assert.equal(rows[0].document.tasks.length, 25, 'every concurrent write landed');

    const titles = new Set(rows[0].document.tasks.map((task) => task.title));
    assert.equal(titles.size, 25, 'no write overwrote another');
  });

  it('serializes interleaved read-modify-write cycles', async () => {
    const id = nextWorkspace();
    const store = await openStore(id);
    const task = await store.create({ title: 'counter' });

    // Each postpone increments a counter that a lost update would clobber.
    await Promise.all(
      Array.from({ length: 15 }, () => store.update(task.id, { postpone: true })),
    );

    const { rows } = await pool.query(
      `select document from ${SCHEMA}.workspaces where id = $1`,
      [id],
    );
    assert.equal(rows[0].document.tasks[0].postponedCount, 15);
  });

  it('isolates workspaces from one another', async () => {
    const alice = nextWorkspace();
    const bob = nextWorkspace();
    const aliceStore = await openStore(alice);
    const bobStore = await openStore(bob);

    await aliceStore.create({ title: "alice's task" });
    await bobStore.create({ title: "bob's task" });

    const aliceFresh = await openStore(alice);
    const bobFresh = await openStore(bob);

    assert.deepEqual(aliceFresh.list().map((t) => t.title), ["alice's task"]);
    assert.deepEqual(bobFresh.list().map((t) => t.title), ["bob's task"]);

    // Neither can see or reach the other's rows.
    assert.equal(aliceFresh.hasTask(bobFresh.list()[0].id), false);
    assert.equal(bobFresh.hasTask(aliceFresh.list()[0].id), false);
  });

  it('starts every new workspace empty', async () => {
    const seeded = await openStore(nextWorkspace());
    await seeded.create({ title: 'existing data elsewhere' });

    const fresh = await openStore(nextWorkspace());
    assert.deepEqual(fresh.list(), []);
    assert.deepEqual(fresh.collection('goals'), []);
    assert.deepEqual(fresh.collection('activityEvents'), []);
  });

  it('round-trips reminders, including claim state', async () => {
    const id = nextWorkspace();
    const store = await openStore(id);

    const reminderAt = new Date(Date.now() - 60_000).toISOString();
    await store.create({ title: 'Remind me', reminderAt });

    let reminders = store.collection('reminders');
    assert.equal(reminders.length, 1);
    assert.equal(reminders[0].status, 'pending');

    await store.mutate((document) => {
      document.reminders[0].status = 'delivered';
      document.reminders[0].deliveredAt = new Date().toISOString();
    });

    const fresh = await openStore(id);
    reminders = fresh.collection('reminders');
    assert.equal(reminders[0].status, 'delivered');
    assert.equal(typeof reminders[0].deliveredAt, 'string');
  });

  it('refuses a document over the size cap without corrupting the stored one', async () => {
    const id = nextWorkspace();
    const store = await new DocumentStore(
      new PgAdapter({ pool, workspaceId: id, maxBytes: 4096, maxWorkspaces: Infinity }),
    ).init();

    await store.create({ title: 'small and fine' });

    await assert.rejects(
      store.create({ title: 'x'.repeat(5000) }),
      /over the 4096 byte limit/,
    );

    const fresh = await openStore(id);
    assert.deepEqual(
      fresh.list().map((task) => task.title),
      ['small and fine'],
      'the rejected write rolled back',
    );
  });
});

describe('workspace provisioning limits', suite, () => {
  it('refuses a new workspace past the cap', async () => {
    const prefix = nextWorkspace();
    const { rows } = await pool.query(`select count(*)::int as count from ${SCHEMA}.workspaces`);
    const cap = rows[0].count + 1;

    const first = await new DocumentStore(
      new PgAdapter({ pool, workspaceId: `${prefix}-a`, maxBytes: 1e6, maxWorkspaces: cap }),
    ).init();
    await first.create({ title: 'fits under the cap' });

    const second = await new DocumentStore(
      new PgAdapter({ pool, workspaceId: `${prefix}-b`, maxBytes: 1e6, maxWorkspaces: cap }),
    ).init();
    await assert.rejects(second.create({ title: 'over the cap' }), /limit of \d+ is reached/);
  });

  it('does not overshoot the cap when provisioning concurrently', async () => {
    const prefix = nextWorkspace();
    const { rows } = await pool.query(`select count(*)::int as count from ${SCHEMA}.workspaces`);
    const before = rows[0].count;
    const allowed = 3;
    const cap = before + allowed;

    // Ten callers race to provision; the advisory lock plus recheck must let
    // exactly `allowed` through.
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, async (unused, i) => {
        const store = await new DocumentStore(
          new PgAdapter({
            pool,
            workspaceId: `${prefix}-${i}`,
            maxBytes: 1e6,
            maxWorkspaces: cap,
          }),
        ).init();
        return store.create({ title: `race-${i}` });
      }),
    );

    const created = results.filter((r) => r.status === 'fulfilled').length;
    const { rows: afterRows } = await pool.query(
      `select count(*)::int as count from ${SCHEMA}.workspaces`,
    );

    assert.equal(created, allowed, `expected exactly ${allowed} to succeed, got ${created}`);
    assert.equal(
      afterRows[0].count,
      cap,
      'the stored workspace count must never exceed the cap',
    );
  });
});

describe('persistent AI quotas', suite, () => {
  const makeQuota = (limits, windowMs = 60_000) =>
    new PgQuotaStore({ pool, limits, windowMs });

  it('charges each scope and refuses once a limit is reached', async () => {
    const workspaceId = nextWorkspace();
    const quota = makeQuota({ workspace: 2, ip: 100, global: Infinity });

    assert.equal((await quota.consume({ workspaceId, ipHash: 'ip-a' })).ok, true);
    assert.equal((await quota.consume({ workspaceId, ipHash: 'ip-a' })).ok, true);

    const third = await quota.consume({ workspaceId, ipHash: 'ip-a' });
    assert.equal(third.ok, false);
    assert.equal(third.scope, 'workspace');
    assert.equal(third.limit, 2);
    assert.equal(typeof third.resetAt, 'string');
  });

  it('charges nothing when any scope is exhausted', async () => {
    const workspaceId = nextWorkspace();
    const quota = makeQuota({ workspace: 5, ip: 1, global: Infinity });

    assert.equal((await quota.consume({ workspaceId, ipHash: 'ip-b' })).ok, true);
    const blocked = await quota.consume({ workspaceId, ipHash: 'ip-b' });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.scope, 'ip');

    // The workspace budget must not have been charged for the rejected attempt.
    const { rows } = await pool.query(
      `select count from ${SCHEMA}.ai_quota_usage where scope = 'workspace' and subject = $1`,
      [workspaceId],
    );
    assert.equal(rows[0].count, 1, 'the ip rejection rolled back the workspace charge');
  });

  it('enforces the global scope across workspaces', async () => {
    const quota = makeQuota({ workspace: Infinity, ip: Infinity, global: 2 }, 3600_000);
    // Reset the shared row so this test is independent of others.
    await pool.query(`delete from ${SCHEMA}.ai_quota_usage where scope = 'global'`);

    assert.equal((await quota.consume({ workspaceId: nextWorkspace(), ipHash: 'ip-c' })).ok, true);
    assert.equal((await quota.consume({ workspaceId: nextWorkspace(), ipHash: 'ip-d' })).ok, true);

    const third = await quota.consume({ workspaceId: nextWorkspace(), ipHash: 'ip-e' });
    assert.equal(third.ok, false);
    assert.equal(third.scope, 'global', 'a different workspace still hits the shared cap');

    await pool.query(`delete from ${SCHEMA}.ai_quota_usage where scope = 'global'`);
  });

  it('persists across a restart', async () => {
    const workspaceId = nextWorkspace();
    await makeQuota({ workspace: 2, ip: Infinity, global: Infinity }).consume({
      workspaceId,
      ipHash: 'ip-f',
    });

    // A fresh store, as a restarted process would build.
    const afterRestart = makeQuota({ workspace: 2, ip: Infinity, global: Infinity });
    assert.equal((await afterRestart.consume({ workspaceId, ipHash: 'ip-f' })).ok, true);
    const third = await afterRestart.consume({ workspaceId, ipHash: 'ip-f' });
    assert.equal(third.ok, false, 'usage recorded before the restart still counts');
  });

  it('does not exceed the limit under concurrent consumption', async () => {
    const workspaceId = nextWorkspace();
    const quota = makeQuota({ workspace: 5, ip: Infinity, global: Infinity });

    const results = await Promise.all(
      Array.from({ length: 20 }, () => quota.consume({ workspaceId, ipHash: 'ip-g' })),
    );
    assert.equal(results.filter((r) => r.ok).length, 5, 'exactly the limit was granted');

    const { rows } = await pool.query(
      `select count from ${SCHEMA}.ai_quota_usage where scope = 'workspace' and subject = $1`,
      [workspaceId],
    );
    assert.equal(rows[0].count, 5, 'the stored counter never passed the cap');
  });

  it('counts a retry as a second attempt', async () => {
    const workspaceId = nextWorkspace();
    const quota = makeQuota({ workspace: 10, ip: Infinity, global: Infinity });

    // First attempt returns unusable output, so the service retries once.
    const provider = stubProvider({ tasks: [] }, samplePlanPayload());
    const service = createPlanService({ provider, quota, logger: silentLogger });

    await service.generatePlan({ goal: 'Prepare for my first 10K', workspaceId, ipHash: 'ip-h' });

    assert.equal(provider.callCount, 2, 'the provider was called twice');
    const { rows } = await pool.query(
      `select count from ${SCHEMA}.ai_quota_usage where scope = 'workspace' and subject = $1`,
      [workspaceId],
    );
    assert.equal(rows[0].count, 2, 'both attempts were charged, not just the request');
  });

  it('returns 429 RATE_LIMITED with Retry-After when the quota is spent', async () => {
    const workspaceId = nextWorkspace();
    const quota = makeQuota({ workspace: 1, ip: Infinity, global: Infinity });
    const provider = stubProvider(samplePlanPayload());
    const service = createPlanService({ provider, quota, logger: silentLogger });

    await service.generatePlan({ goal: 'Run a 10K', workspaceId, ipHash: 'ip-i' });

    await assert.rejects(
      service.generatePlan({ goal: 'Run a 10K again', workspaceId, ipHash: 'ip-i' }),
      (err) => {
        assert.equal(err.status, 429);
        assert.equal(err.code, 'RATE_LIMITED');
        assert.ok(Number(err.headers['Retry-After']) > 0);
        return true;
      },
    );
    assert.equal(provider.callCount, 1, 'a throttled request never reaches the provider');
  });
});

describe('the API over Postgres', suite, () => {
  let server;
  let baseUrl;
  const tokenA = 'a'.repeat(64);
  const tokenB = 'b'.repeat(64);

  before(async () => {
    if (!pool) return;
    const storage = {
      kind: 'postgres',
      quota: new PgQuotaStore({ pool, limits: { workspace: Infinity, ip: Infinity, global: Infinity }, windowMs: 60_000 }),
      async openWorkspace(workspaceId) {
        return openStore(`ws-api-${workspaceId.slice(0, 16)}`);
      },
      async close() {},
    };
    const app = createApp({
      storage,
      planService: createPlanService({ provider: null, logger: silentLogger }),
      brainDumpService: createBrainDumpService({ provider: null, logger: silentLogger }),
      authRequired: true,
    });
    server = await new Promise((resolve, reject) => {
      const s = app.listen(0, '127.0.0.1');
      s.once('listening', () => resolve(s));
      s.once('error', reject);
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (pool) await pool.query(`delete from ${SCHEMA}.workspaces where id like 'ws-api-%'`);
  });

  const call = async (path, token, options = {}) => {
    const res = await fetch(baseUrl + path, {
      method: options.method ?? 'GET',
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : undefined };
  };

  it('gives each token its own empty workspace', async () => {
    const created = await call('/api/tasks', tokenA, {
      method: 'POST',
      body: { title: 'only visible to A' },
    });
    assert.equal(created.status, 201);

    const aSees = await call('/api/tasks', tokenA);
    const bSees = await call('/api/tasks', tokenB);

    assert.deepEqual(aSees.json.tasks.map((t) => t.title), ['only visible to A']);
    assert.deepEqual(bSees.json.tasks, [], "B's workspace is empty and separate");
  });

  it('refuses access without a token even though Postgres is live', async () => {
    const res = await call('/api/tasks', null);
    assert.equal(res.status, 401);
    assert.equal(res.json.code, 'UNAUTHORIZED');
  });
});

// ---------------------------------------------------------------------------
// Boot-time privilege verification
// ---------------------------------------------------------------------------

describe('schema privilege verification', suite, () => {
  /** Wraps the pool so chosen statements fail, simulating a least-privilege role. */
  const poolThatFails = (pattern) => ({
    query: (text, params) =>
      typeof text === 'string' && pattern.test(text)
        ? Promise.reject(Object.assign(new Error('permission denied'), { code: '42501' }))
        : pool.query(text, params),
    connect: () => pool.connect(),
    end: async () => {},
  });

  it('passes on a correctly locked-down schema', async () => {
    const result = await verifySchemaPrivileges(pool);
    assert.equal(result.ok, true, `unexpected findings: ${result.findings.join('; ')}`);
    assert.deepEqual(result.findings, []);
    assert.ok(result.rolesChecked.includes('public'));
  });

  it('detects USAGE granted to PUBLIC on the schema', async () => {
    await pool.query(`grant usage on schema ${SCHEMA} to public`);
    try {
      const result = await verifySchemaPrivileges(pool);
      assert.equal(result.ok, false);
      assert.ok(
        result.findings.some((f) => /public has USAGE on schema atlas/.test(f)),
        `findings were: ${result.findings.join('; ')}`,
      );
    } finally {
      await pool.query(`revoke usage on schema ${SCHEMA} from public`);
    }
    assert.equal((await verifySchemaPrivileges(pool)).ok, true, 'clean again after revoke');
  });

  it('detects SELECT granted to PUBLIC on a table', async () => {
    // Table privileges are only reachable with schema USAGE, so grant both.
    await pool.query(`grant usage on schema ${SCHEMA} to public`);
    await pool.query(`grant select on ${SCHEMA}.workspaces to public`);
    try {
      const result = await verifySchemaPrivileges(pool);
      assert.equal(result.ok, false);
      assert.ok(
        result.findings.some((f) => /public has SELECT on atlas\.workspaces/.test(f)),
        `findings were: ${result.findings.join('; ')}`,
      );
    } finally {
      await pool.query(`revoke select on ${SCHEMA}.workspaces from public`);
      await pool.query(`revoke usage on schema ${SCHEMA} from public`);
    }
  });

  it('fails closed in production when the schema is exposed', async () => {
    await pool.query(`grant usage on schema ${SCHEMA} to public`);
    try {
      const privileges = await verifySchemaPrivileges(pool);
      assert.equal(privileges.ok, false, 'the grant is visible to verification');

      // The real boot decision, asserted directly rather than through a
      // connection that production would refuse for other reasons.
      assert.throws(
        () => assertPrivilegesAcceptable({ privileges, production: true }),
        (err) => {
          assert.equal(err.name, 'SchemaExposedError');
          assert.match(err.message, /reachable by roles that must have no access/);
          assert.match(err.message, /public has USAGE on schema atlas/);
          return true;
        },
      );

      // Development warns instead, naming what production would reject.
      const warnings = [];
      assertPrivilegesAcceptable({
        privileges,
        production: false,
        logger: { warn: (line) => warnings.push(line) },
      });
      assert.ok(warnings.some((line) => /would refuse to boot in production/.test(line)));
    } finally {
      await pool.query(`revoke usage on schema ${SCHEMA} from public`);
    }
  });

  it('permits startup once the schema verifies clean', async () => {
    const privileges = await verifySchemaPrivileges(pool);
    assert.equal(privileges.ok, true);
    assert.doesNotThrow(() => assertPrivilegesAcceptable({ privileges, production: true }));
  });

  it('throws rather than assuming privacy when verification cannot complete', async () => {
    await assert.rejects(
      verifySchemaPrivileges(poolThatFails(/has_schema_privilege/)),
      (err) => {
        assert.equal(err.name, 'PrivilegeVerificationError');
        assert.match(err.message, /Refusing to start/);
        return true;
      },
    );
  });

  it('permits a pre-locked schema whose revoke fails', async () => {
    // A role that cannot revoke but whose schema is already private: ensureSchema
    // warns, verification passes, and startup proceeds.
    const failing = poolThatFails(/^\s*revoke|^\s*do \$\$/i);
    const { revoked } = await ensureSchema(failing, silentLogger);
    assert.equal(revoked, false, 'the revoke was refused');

    const result = await verifySchemaPrivileges(failing);
    assert.equal(result.ok, true, 'but the schema is verifiably private, so this is safe');
  });
});
