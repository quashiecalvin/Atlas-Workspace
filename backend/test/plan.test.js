import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ProviderError } from '../src/plan/errors.js';
import { createTask, samplePlanPayload, startTestServer, stubProvider } from './helpers.js';

/** Runs a block against a server wired with the given provider, then closes it. */
async function withServer(options, run) {
  const server = await startTestServer(options);
  try {
    return await run(server);
  } finally {
    await server.close();
  }
}

const planBody = { goal: 'Prepare for my first 10K' };

describe('POST /api/plan — success', () => {
  it('returns 200 with the goal and validated tasks', async () => {
    const provider = stubProvider(samplePlanPayload());
    await withServer({ provider }, async ({ request }) => {
      const res = await request('/api/plan', { method: 'POST', body: planBody });

      assert.equal(res.status, 200);
      assert.deepEqual(Object.keys(res.json).sort(), ['goal', 'tasks']);
      assert.equal(res.json.goal, 'Prepare for my first 10K');
      assert.equal(res.json.tasks.length, 3);

      for (const task of res.json.tasks) {
        assert.deepEqual(Object.keys(task).sort(), [
          'dependsOn',
          'description',
          'durationMinutes',
          'id',
          'order',
          'priority',
          'reminderAt',
          'scheduledDate',
          'title',
        ]);
      }
      assert.deepEqual(
        res.json.tasks.map((t) => t.order),
        [1, 2, 3],
      );
    });
  });

  it('echoes the trimmed goal and forwards trimmed context to the provider', async () => {
    const provider = stubProvider(samplePlanPayload());
    await withServer({ provider }, async ({ request }) => {
      const res = await request('/api/plan', {
        method: 'POST',
        body: { goal: '   Run a 10K   ', context: '   knee injury last year   ' },
      });

      assert.equal(res.status, 200);
      assert.equal(res.json.goal, 'Run a 10K');
      assert.equal(provider.calls[0].goal, 'Run a 10K');
      assert.equal(provider.calls[0].context, 'knee injury last year');
    });
  });

  it('treats an empty or null context as absent', async () => {
    const provider = stubProvider(samplePlanPayload());
    await withServer({ provider }, async ({ request }) => {
      await request('/api/plan', { method: 'POST', body: { ...planBody, context: '   ' } });
      await request('/api/plan', { method: 'POST', body: { ...planBody, context: null } });
      assert.equal(provider.calls[0].context, undefined);
      assert.equal(provider.calls[1].context, undefined);
    });
  });

  it('ignores unknown request fields', async () => {
    const provider = stubProvider(samplePlanPayload());
    await withServer({ provider }, async ({ request }) => {
      const res = await request('/api/plan', {
        method: 'POST',
        body: { ...planBody, bogus: true, tasks: [] },
      });
      assert.equal(res.status, 200);
    });
  });

  it('returns tasks sorted and renumbered when the provider shuffles them', async () => {
    const payload = samplePlanPayload();
    payload.tasks[0].order = 7;
    payload.tasks[1].order = 8;
    payload.tasks[2].order = 9;
    payload.tasks.reverse();

    await withServer({ provider: stubProvider(payload) }, async ({ request }) => {
      const res = await request('/api/plan', { method: 'POST', body: planBody });
      assert.equal(res.status, 200);
      assert.deepEqual(
        res.json.tasks.map((t) => t.id),
        ['step-1', 'step-2', 'step-3'],
      );
      assert.deepEqual(
        res.json.tasks.map((t) => t.order),
        [1, 2, 3],
      );
    });
  });
});

describe('POST /api/plan — 400 INVALID_INPUT', () => {
  for (const [name, body] of [
    ['a missing goal', {}],
    ['a non-string goal', { goal: 7 }],
    ['a goal under 3 characters', { goal: 'ab' }],
    ['a whitespace-only goal', { goal: '     ' }],
    ['a goal over 1000 characters', { goal: 'x'.repeat(1001) }],
    ['a non-string context', { goal: 'Run a 10K', context: 42 }],
    ['a context over 2000 characters', { goal: 'Run a 10K', context: 'x'.repeat(2001) }],
    ['an array body', []],
  ]) {
    it(`rejects ${name}`, async () => {
      const provider = stubProvider(samplePlanPayload());
      await withServer({ provider }, async ({ request }) => {
        const res = await request('/api/plan', { method: 'POST', body });
        assert.equal(res.status, 400);
        assert.equal(res.json.code, 'INVALID_INPUT');
        assert.equal(typeof res.json.error, 'string');
        assert.equal(provider.callCount, 0, 'the provider must not be called');
      });
    });
  }

  it('accepts the 3 and 1000 character goal boundaries', async () => {
    const provider = stubProvider(samplePlanPayload());
    await withServer({ provider }, async ({ request }) => {
      for (const goal of ['abc', 'x'.repeat(1000)]) {
        const res = await request('/api/plan', { method: 'POST', body: { goal } });
        assert.equal(res.status, 200, `goal of length ${goal.length} should be accepted`);
      }
    });
  });

  it('rejects malformed JSON with a coded 400', async () => {
    await withServer({ provider: stubProvider(samplePlanPayload()) }, async ({ request }) => {
      const res = await request('/api/plan', { method: 'POST', rawBody: '{"goal": ' });
      assert.equal(res.status, 400);
      assert.equal(res.json.code, 'INVALID_INPUT');
    });
  });

  it('rejects a body over the 16 KB cap with a coded 400', async () => {
    await withServer({ provider: stubProvider(samplePlanPayload()) }, async ({ request }) => {
      const res = await request('/api/plan', {
        method: 'POST',
        rawBody: JSON.stringify({ goal: 'Run a 10K', padding: 'x'.repeat(20_000) }),
      });
      assert.equal(res.status, 400);
      assert.equal(res.json.code, 'INVALID_INPUT');
    });
  });
});

describe('POST /api/plan — 503 AI_UNAVAILABLE', () => {
  it('reports a non-retryable 503 when no provider is configured', async () => {
    await withServer({}, async ({ request }) => {
      const res = await request('/api/plan', { method: 'POST', body: planBody });
      assert.equal(res.status, 503);
      assert.equal(res.json.code, 'AI_UNAVAILABLE');
      assert.equal(res.json.retryable, false);
      assert.equal(typeof res.json.error, 'string');
    });
  });

  it('reports a non-retryable 503 when credentials are rejected', async () => {
    const provider = stubProvider(() => {
      throw new ProviderError('auth', 'bad key');
    });
    await withServer({ provider }, async ({ request }) => {
      const res = await request('/api/plan', { method: 'POST', body: planBody });
      assert.equal(res.status, 503);
      assert.equal(res.json.code, 'AI_UNAVAILABLE');
      assert.equal(res.json.retryable, false);
    });
  });

  it('reports a retryable 503 on a provider outage', async () => {
    const provider = stubProvider(() => {
      throw new ProviderError('outage', 'upstream 503');
    });
    await withServer({ provider }, async ({ request }) => {
      const res = await request('/api/plan', { method: 'POST', body: planBody });
      assert.equal(res.status, 503);
      assert.equal(res.json.code, 'AI_UNAVAILABLE');
      assert.equal(res.json.retryable, true);
    });
  });

  it('reports a retryable 503 — and never a plan — when output stays invalid', async () => {
    const provider = stubProvider({ tasks: [{ id: 'only-one' }] });
    await withServer({ provider }, async ({ request }) => {
      const res = await request('/api/plan', { method: 'POST', body: planBody });
      assert.equal(res.status, 503);
      assert.equal(res.json.code, 'AI_UNAVAILABLE');
      assert.equal(res.json.retryable, true);
      assert.equal(res.json.tasks, undefined, 'no fabricated plan may be returned');
    });
  });
});

describe('POST /api/plan — invalid-output retry', () => {
  it('retries once and succeeds when the second attempt validates', async () => {
    const provider = stubProvider({ tasks: [] }, samplePlanPayload());
    await withServer({ provider }, async ({ request }) => {
      const res = await request('/api/plan', { method: 'POST', body: planBody });
      assert.equal(res.status, 200);
      assert.equal(res.json.tasks.length, 3);
      assert.equal(provider.callCount, 2);
    });
  });

  it('retries at most once', async () => {
    const provider = stubProvider({ tasks: [] });
    await withServer({ provider }, async ({ request }) => {
      const res = await request('/api/plan', { method: 'POST', body: planBody });
      assert.equal(res.status, 503);
      assert.equal(provider.callCount, 2);
    });
  });

  it('does not retry when retryOnInvalidOutput is off', async () => {
    const provider = stubProvider({ tasks: [] });
    await withServer({ provider, retryOnInvalidOutput: false }, async ({ request }) => {
      const res = await request('/api/plan', { method: 'POST', body: planBody });
      assert.equal(res.status, 503);
      assert.equal(provider.callCount, 1);
    });
  });

  it('does not retry a transport failure', async () => {
    const provider = stubProvider(() => {
      throw new ProviderError('outage', 'unreachable');
    });
    await withServer({ provider }, async ({ request }) => {
      await request('/api/plan', { method: 'POST', body: planBody });
      assert.equal(provider.callCount, 1);
    });
  });
});

describe('POST /api/plan — 504 AI_TIMEOUT', () => {
  it('aborts the provider and returns 504 once the deadline passes', async () => {
    let sawAbort = false;
    const provider = stubProvider(
      ({ signal }) =>
        new Promise((resolve, reject) => {
          signal.addEventListener('abort', () => {
            sawAbort = true;
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          });
        }),
    );

    await withServer({ provider, timeoutMs: 80 }, async ({ request }) => {
      const res = await request('/api/plan', { method: 'POST', body: planBody });
      assert.equal(res.status, 504);
      assert.equal(res.json.code, 'AI_TIMEOUT');
      assert.equal(sawAbort, true, 'the provider call must be aborted');
    });
  });
});

describe('POST /api/plan — 500 AI_ERROR', () => {
  it('maps an unexpected provider failure to 500', async () => {
    const provider = stubProvider(() => {
      throw new TypeError('something unforeseen');
    });
    await withServer({ provider }, async ({ request }) => {
      const res = await request('/api/plan', { method: 'POST', body: planBody });
      assert.equal(res.status, 500);
      assert.equal(res.json.code, 'AI_ERROR');
      assert.equal(typeof res.json.error, 'string');
    });
  });
});

describe('POST /api/plan — 429 RATE_LIMITED', () => {
  it('limits after the configured number of requests and sets Retry-After', async () => {
    const provider = stubProvider(samplePlanPayload());
    await withServer(
      { provider, planRateLimit: { max: 2, windowMs: 60_000 } },
      async ({ request }) => {
        const first = await request('/api/plan', { method: 'POST', body: planBody });
        const second = await request('/api/plan', { method: 'POST', body: planBody });
        const third = await request('/api/plan', { method: 'POST', body: planBody });

        assert.equal(first.status, 200);
        assert.equal(second.status, 200);
        assert.equal(third.status, 429);
        assert.equal(third.json.code, 'RATE_LIMITED');

        assert.equal(third.headers.get('ratelimit-limit'), '2');
        assert.equal(third.headers.get('ratelimit-remaining'), '0');
        const retryAfter = Number(third.headers.get('retry-after'));
        assert.ok(retryAfter > 0 && retryAfter <= 60, `unexpected Retry-After: ${retryAfter}`);

        assert.equal(provider.callCount, 2, 'a throttled request must not reach the provider');
      },
    );
  });

  it('exposes RateLimit headers on a successful request', async () => {
    const provider = stubProvider(samplePlanPayload());
    await withServer(
      { provider, planRateLimit: { max: 5, windowMs: 60_000 } },
      async ({ request }) => {
        const res = await request('/api/plan', { method: 'POST', body: planBody });
        assert.equal(res.headers.get('ratelimit-limit'), '5');
        assert.equal(res.headers.get('ratelimit-remaining'), '4');
      },
    );
  });

  it('does not rate limit the task endpoints', async () => {
    await withServer(
      { planRateLimit: { max: 1, windowMs: 60_000 } },
      async ({ request }) => {
        for (let i = 0; i < 5; i += 1) {
          const res = await request('/api/tasks', {
            method: 'POST',
            body: { title: `task ${i}` },
          });
          assert.equal(res.status, 201);
        }
        assert.equal((await request('/api/tasks')).status, 200);
      },
    );
  });
});

describe('plan endpoint coexists with the task API', () => {
  it('leaves the task endpoints and their uncoded errors unchanged', async () => {
    const provider = stubProvider(samplePlanPayload());
    await withServer({ provider }, async ({ request }) => {
      const task = await createTask(request, 'still works');
      assert.equal((await request('/api/tasks')).json.tasks.length, 1);
      assert.equal((await request('/api/health')).status, 200);

      // Task validation errors keep their original shape: { error } with no code.
      const bad = await request('/api/tasks', { method: 'POST', body: { title: '' } });
      assert.equal(bad.status, 400);
      assert.equal(bad.json.code, undefined);

      const del = await request(`/api/tasks/${task.id}`, { method: 'DELETE' });
      assert.equal(del.status, 204);
    });
  });

  it('persists nothing from a generated plan', async () => {
    const provider = stubProvider(samplePlanPayload());
    await withServer({ provider }, async ({ request }) => {
      const res = await request('/api/plan', { method: 'POST', body: planBody });
      assert.equal(res.status, 200);

      const stored = await request('/api/tasks');
      assert.deepEqual(stored.json, { tasks: [] }, 'plans must stay ephemeral');
    });
  });

  it('allows the Vite origin to POST /api/plan', async () => {
    const provider = stubProvider(samplePlanPayload());
    await withServer({ provider }, async ({ request }) => {
      const preflight = await request('/api/plan', {
        method: 'OPTIONS',
        headers: {
          Origin: 'http://localhost:5173',
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'content-type',
        },
      });
      assert.ok(preflight.status === 200 || preflight.status === 204);
      assert.equal(
        preflight.headers.get('access-control-allow-origin'),
        'http://localhost:5173',
      );
    });
  });
});
