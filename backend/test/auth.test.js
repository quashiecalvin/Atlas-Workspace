import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { hashIp, workspaceIdForToken } from '../src/middleware/auth.js';
import { loadConfig } from '../src/config.js';
import { startTestServer } from './helpers.js';

const TOKEN = 'a'.repeat(64);

async function withAuthServer(run, options = {}) {
  const server = await startTestServer({ authRequired: true, token: TOKEN, ...options });
  try {
    return await run(server);
  } finally {
    await server.close();
  }
}

describe('workspace authentication', () => {
  it('leaves GET /api/health open', async () => {
    await withAuthServer(async ({ request }) => {
      const res = await request('/api/health', { headers: { Authorization: '' } });
      assert.equal(res.status, 200);
      assert.deepEqual(res.json, { status: 'ok' });
    });
  });

  it('allows CORS preflight without a token', async () => {
    await withAuthServer(async ({ request }) => {
      const res = await request('/api/tasks', {
        method: 'OPTIONS',
        headers: {
          Authorization: '',
          Origin: 'http://localhost:5173',
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'content-type, authorization',
        },
      });
      assert.ok(res.status === 200 || res.status === 204);
      assert.match(
        res.headers.get('access-control-allow-headers') ?? '',
        /Authorization/i,
        'Authorization must be an allowed request header',
      );
    });
  });

  for (const path of [
    '/api/tasks',
    '/api/goals',
    '/api/projects',
    '/api/reminders',
    '/api/focus-sessions',
    '/api/insights',
    '/api/workspace',
  ]) {
    it(`rejects ${path} without a token`, async () => {
      await withAuthServer(async ({ request }) => {
        const res = await request(path, { headers: { Authorization: '' } });
        assert.equal(res.status, 401);
        assert.equal(res.json.code, 'UNAUTHORIZED');
      });
    });
  }

  it('rejects POST and PUT routes without a token', async () => {
    await withAuthServer(async ({ request }) => {
      const cases = [
        ['/api/tasks', 'POST', { title: 'x' }],
        ['/api/plan', 'POST', { goal: 'Run a 10K' }],
        ['/api/brain-dump', 'POST', { text: 'something' }],
        ['/api/daily-plans/2026-12-16', 'PUT', { expectedRevision: 0, proposal: {} }],
      ];
      for (const [path, method, body] of cases) {
        const res = await request(path, { method, body, headers: { Authorization: '' } });
        assert.equal(res.status, 401, `${method} ${path}`);
        assert.equal(res.json.code, 'UNAUTHORIZED');
      }
    });
  });

  for (const [name, value] of [
    ['too short', 'a'.repeat(63)],
    ['too long', 'a'.repeat(65)],
    ['uppercase hex', 'A'.repeat(64)],
    ['non-hex', 'z'.repeat(64)],
    ['empty', ''],
  ]) {
    it(`rejects a ${name} token`, async () => {
      await withAuthServer(async ({ request }) => {
        const res = await request('/api/tasks', {
          headers: { Authorization: `Bearer ${value}` },
        });
        assert.equal(res.status, 401);
        assert.equal(res.json.code, 'UNAUTHORIZED');
      });
    });
  }

  it('rejects a non-Bearer scheme', async () => {
    await withAuthServer(async ({ request }) => {
      const res = await request('/api/tasks', { headers: { Authorization: `Basic ${TOKEN}` } });
      assert.equal(res.status, 401);
    });
  });

  it('accepts a valid token and serves the workspace', async () => {
    await withAuthServer(async ({ request }) => {
      const res = await request('/api/tasks');
      assert.equal(res.status, 200);
      assert.ok(Array.isArray(res.json.tasks));
    });
  });

  it('never echoes the token back in an error', async () => {
    await withAuthServer(async ({ request }) => {
      const value = 'b'.repeat(63);
      const res = await request('/api/tasks', { headers: { Authorization: `Bearer ${value}` } });
      assert.equal(res.status, 401);
      assert.equal(res.text.includes(value), false, 'the rejected token must not be reflected');
    });
  });

  it('derives the workspace id as a hash, not the token itself', () => {
    const id = workspaceIdForToken(TOKEN);
    assert.match(id, /^[0-9a-f]{64}$/);
    assert.notEqual(id, TOKEN, 'the token is never used directly as an identifier');
    assert.equal(id, workspaceIdForToken(TOKEN), 'stable for the same token');
    assert.notEqual(id, workspaceIdForToken('c'.repeat(64)));
  });

  it('hashes IPs used as quota keys', () => {
    const hashed = hashIp('203.0.113.7');
    assert.match(hashed, /^[0-9a-f]{32}$/);
    assert.equal(hashed.includes('203.0.113.7'), false);
  });
});

describe('cache and CORS headers', () => {
  it('marks every API response no-store', async () => {
    await withAuthServer(async ({ request }) => {
      for (const path of ['/api/health', '/api/tasks', '/api/workspace']) {
        const res = await request(path);
        assert.equal(res.headers.get('cache-control'), 'no-store', path);
      }
    });
  });

  it('varies on Origin and Authorization', async () => {
    await withAuthServer(async ({ request }) => {
      const res = await request('/api/tasks');
      assert.match(res.headers.get('vary') ?? '', /Authorization/);
    });
  });
});

describe('production configuration', () => {
  const base = { NODE_ENV: 'production', DATABASE_URL: 'postgresql://db.example/atlas', PUBLIC_ORIGIN: 'https://atlas.example' };

  it('requires DATABASE_URL and refuses a JSON fallback', () => {
    assert.throws(
      () => loadConfig({ ...base, DATABASE_URL: '' }),
      /DATABASE_URL is required in production/,
    );
  });

  it('requires PUBLIC_ORIGIN and uses it as the only allowed origin', () => {
    assert.throws(() => loadConfig({ ...base, PUBLIC_ORIGIN: '' }), /PUBLIC_ORIGIN is required/);
    assert.deepEqual(loadConfig(base).corsOrigin, ['https://atlas.example']);
  });

  it('rejects any provider but gemini', () => {
    assert.throws(
      () => loadConfig({ ...base, AI_PROVIDER: 'openai' }),
      /must be "gemini" in production/,
    );
  });

  it('boots without GEMINI_API_KEY', () => {
    const config = loadConfig(base);
    assert.equal(config.geminiApiKey, '');
    assert.equal(config.production, true);
    assert.equal(config.authRequired, true, 'auth is forced on in production');
  });

  it('ignores OPENAI_API_KEY in production', () => {
    const config = loadConfig({ ...base, OPENAI_API_KEY: 'sk-should-be-ignored' });
    assert.equal(config.openaiApiKey, '', 'no paid fallback is reachable');
  });

  it('keeps the JSON store and optional auth locally', () => {
    const config = loadConfig({});
    assert.equal(config.production, false);
    assert.equal(config.databaseUrl, '');
    assert.equal(config.authRequired, false);
    assert.match(config.dataFile, /data\/tasks\.json$/);
  });

  it('reads quota limits and supports unlimited', () => {
    const config = loadConfig({ AI_QUOTA_WORKSPACE: '7', AI_QUOTA_GLOBAL: 'unlimited' });
    assert.equal(config.aiQuota.workspace, 7);
    assert.equal(config.aiQuota.global, Infinity);
  });
});
