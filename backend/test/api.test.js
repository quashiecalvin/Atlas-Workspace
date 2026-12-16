import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import { createTask, startTestServer } from './helpers.js';

/** @type {Awaited<ReturnType<typeof startTestServer>>} */
let server;
let request;

before(async () => {
  server = await startTestServer();
  request = server.request;
});

after(async () => {
  await server.close();
});

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** Every field a v2 task response carries. actualFocusSeconds is derived from
 *  focus sessions on the way out and is never persisted. */
export const TASK_FIELDS = [
  'actualFocusSeconds',
  'completed',
  'completedAt',
  'createdAt',
  'dependsOn',
  'description',
  'dueAt',
  'durationMinutes',
  'goalId',
  'id',
  'postponedCount',
  'priority',
  'projectId',
  'reminderAt',
  'scheduledDate',
  'title',
  'updatedAt',
];

function assertTaskShape(task) {
  assert.equal(typeof task, 'object');
  assert.deepEqual(Object.keys(task).sort(), TASK_FIELDS);
  assert.equal(typeof task.id, 'string');
  assert.ok(task.id.length > 0);
  assert.equal(typeof task.title, 'string');
  assert.equal(typeof task.completed, 'boolean');
  assert.match(task.createdAt, ISO);
  assert.match(task.updatedAt, ISO);
}

describe('GET /api/health', () => {
  it('reports ok', async () => {
    const res = await request('/api/health');
    assert.equal(res.status, 200);
    assert.deepEqual(res.json, { status: 'ok' });
  });
});

describe('POST /api/tasks', () => {
  it('creates a task and returns 201 with the task', async () => {
    const res = await request('/api/tasks', {
      method: 'POST',
      body: { title: 'Write the backend' },
    });

    assert.equal(res.status, 201);
    assertTaskShape(res.json.task);
    assert.equal(res.json.task.title, 'Write the backend');
    assert.equal(res.json.task.completed, false);
    assert.equal(res.json.task.createdAt, res.json.task.updatedAt);
  });

  it('trims surrounding whitespace from the title', async () => {
    const res = await request('/api/tasks', {
      method: 'POST',
      body: { title: '   padded title \n' },
    });

    assert.equal(res.status, 201);
    assert.equal(res.json.task.title, 'padded title');
  });

  it('assigns a distinct id to each task', async () => {
    const a = await createTask(request, 'first');
    const b = await createTask(request, 'second');
    assert.notEqual(a.id, b.id);
  });

  for (const [name, body] of [
    ['a missing title', {}],
    ['an empty title', { title: '' }],
    ['a whitespace-only title', { title: '    ' }],
    ['a non-string title', { title: 42 }],
    ['a null title', { title: null }],
    ['an array body', []],
  ]) {
    it(`rejects ${name} with 400 and an error message`, async () => {
      const res = await request('/api/tasks', { method: 'POST', body });
      assert.equal(res.status, 400);
      assert.equal(typeof res.json.error, 'string');
      assert.ok(res.json.error.length > 0);
    });
  }

  it('rejects a malformed JSON body with 400', async () => {
    const res = await request('/api/tasks', {
      method: 'POST',
      rawBody: '{"title": ',
    });
    assert.equal(res.status, 400);
    assert.equal(typeof res.json.error, 'string');
  });

  it('does not persist a rejected task', async () => {
    const before = (await request('/api/tasks')).json.tasks.length;
    await request('/api/tasks', { method: 'POST', body: { title: '  ' } });
    const after = (await request('/api/tasks')).json.tasks.length;
    assert.equal(after, before);
  });
});

describe('GET /api/tasks', () => {
  it('returns { tasks: [...] } with every task newest-created first', async () => {
    const fresh = await startTestServer();
    try {
      const first = await createTask(fresh.request, 'oldest');
      const second = await createTask(fresh.request, 'middle');
      const third = await createTask(fresh.request, 'newest');

      const res = await fresh.request('/api/tasks');
      assert.equal(res.status, 200);
      assert.ok(Array.isArray(res.json.tasks));
      assert.deepEqual(
        res.json.tasks.map((t) => t.id),
        [third.id, second.id, first.id],
      );
      for (const task of res.json.tasks) assertTaskShape(task);
    } finally {
      await fresh.close();
    }
  });

  it('returns an empty array when there are no tasks', async () => {
    const fresh = await startTestServer();
    try {
      const res = await fresh.request('/api/tasks');
      assert.equal(res.status, 200);
      assert.deepEqual(res.json, { tasks: [] });
    } finally {
      await fresh.close();
    }
  });
});

describe('PATCH /api/tasks/:id', () => {
  it('updates the title and bumps updatedAt', async () => {
    const task = await createTask(request, 'before rename');
    // updatedAt has millisecond resolution; make sure the bump is observable.
    await new Promise((resolve) => setTimeout(resolve, 5));

    const res = await request(`/api/tasks/${task.id}`, {
      method: 'PATCH',
      body: { title: 'after rename' },
    });

    assert.equal(res.status, 200);
    assertTaskShape(res.json.task);
    assert.equal(res.json.task.id, task.id);
    assert.equal(res.json.task.title, 'after rename');
    assert.equal(res.json.task.completed, false);
    assert.equal(res.json.task.createdAt, task.createdAt);
    assert.ok(res.json.task.updatedAt > task.updatedAt);
  });

  it('toggles completed', async () => {
    const task = await createTask(request, 'toggle me');

    const done = await request(`/api/tasks/${task.id}`, {
      method: 'PATCH',
      body: { completed: true },
    });
    assert.equal(done.status, 200);
    assert.equal(done.json.task.completed, true);
    assert.equal(done.json.task.title, 'toggle me');

    const undone = await request(`/api/tasks/${task.id}`, {
      method: 'PATCH',
      body: { completed: false },
    });
    assert.equal(undone.status, 200);
    assert.equal(undone.json.task.completed, false);
  });

  it('updates both fields at once and trims the title', async () => {
    const task = await createTask(request, 'both');
    const res = await request(`/api/tasks/${task.id}`, {
      method: 'PATCH',
      body: { title: '  renamed  ', completed: true },
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.task.title, 'renamed');
    assert.equal(res.json.task.completed, true);
  });

  it('ignores unknown fields', async () => {
    const task = await createTask(request, 'extra keys');
    const res = await request(`/api/tasks/${task.id}`, {
      method: 'PATCH',
      body: { completed: true, id: 'hacked', createdAt: 'nope', bogus: 1 },
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.task.id, task.id);
    assert.equal(res.json.task.createdAt, task.createdAt);
    assert.equal(res.json.task.completed, true);
  });

  it('persists the update', async () => {
    const task = await createTask(request, 'persist me');
    await request(`/api/tasks/${task.id}`, {
      method: 'PATCH',
      body: { completed: true },
    });

    const list = await request('/api/tasks');
    const found = list.json.tasks.find((t) => t.id === task.id);
    assert.equal(found.completed, true);
  });

  for (const [name, body] of [
    ['an empty body', {}],
    ['an empty title', { title: '' }],
    ['a whitespace-only title', { title: '   ' }],
    ['a non-string title', { title: { a: 1 } }],
    ['a non-boolean completed', { completed: 'true' }],
    ['a null completed', { completed: null }],
  ]) {
    it(`rejects ${name} with 400`, async () => {
      const task = await createTask(request);
      const res = await request(`/api/tasks/${task.id}`, {
        method: 'PATCH',
        body,
      });
      assert.equal(res.status, 400);
      assert.equal(typeof res.json.error, 'string');
    });
  }

  it('returns 404 for an unknown id', async () => {
    const res = await request('/api/tasks/does-not-exist', {
      method: 'PATCH',
      body: { completed: true },
    });
    assert.equal(res.status, 404);
    assert.equal(typeof res.json.error, 'string');
  });

  it('validates the body before checking whether the task exists', async () => {
    const res = await request('/api/tasks/does-not-exist', {
      method: 'PATCH',
      body: { completed: 'nope' },
    });
    assert.equal(res.status, 400);
  });
});

describe('DELETE /api/tasks/:id', () => {
  it('removes the task and returns 204 with no body', async () => {
    const task = await createTask(request, 'delete me');

    const res = await request(`/api/tasks/${task.id}`, { method: 'DELETE' });
    assert.equal(res.status, 204);
    assert.equal(res.text, '');

    const list = await request('/api/tasks');
    assert.equal(
      list.json.tasks.some((t) => t.id === task.id),
      false,
    );
  });

  it('returns 404 for an unknown id', async () => {
    const res = await request('/api/tasks/does-not-exist', { method: 'DELETE' });
    assert.equal(res.status, 404);
    assert.equal(typeof res.json.error, 'string');
  });

  it('returns 404 when deleting the same task twice', async () => {
    const task = await createTask(request, 'delete twice');
    const first = await request(`/api/tasks/${task.id}`, { method: 'DELETE' });
    const second = await request(`/api/tasks/${task.id}`, { method: 'DELETE' });
    assert.equal(first.status, 204);
    assert.equal(second.status, 404);
  });
});

describe('CORS', () => {
  it('allows the Vite dev origin', async () => {
    const res = await request('/api/tasks', {
      headers: { Origin: 'http://localhost:5173' },
    });
    assert.equal(res.status, 200);
    assert.equal(
      res.headers.get('access-control-allow-origin'),
      'http://localhost:5173',
    );
  });

  it('answers preflight for PATCH and DELETE', async () => {
    for (const method of ['PATCH', 'DELETE']) {
      const res = await request('/api/tasks/abc', {
        method: 'OPTIONS',
        headers: {
          Origin: 'http://localhost:5173',
          'Access-Control-Request-Method': method,
          'Access-Control-Request-Headers': 'content-type',
        },
      });
      assert.ok(
        res.status === 200 || res.status === 204,
        `preflight for ${method} returned ${res.status}`,
      );
      assert.equal(
        res.headers.get('access-control-allow-origin'),
        'http://localhost:5173',
      );
      assert.match(res.headers.get('access-control-allow-methods') ?? '', new RegExp(method));
    }
  });

  it('does not grant access to an unlisted origin', async () => {
    const res = await request('/api/tasks', {
      headers: { Origin: 'http://evil.example' },
    });
    assert.equal(res.headers.get('access-control-allow-origin'), null);
  });
});

describe('unknown routes', () => {
  it('returns 404 JSON', async () => {
    const res = await request('/api/nope');
    assert.equal(res.status, 404);
    assert.equal(typeof res.json.error, 'string');
  });
});
