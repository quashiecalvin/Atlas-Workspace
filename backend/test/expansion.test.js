import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  createTask,
  samplePlanPayload,
  sampleSuggestionsPayload,
  startTestServer,
  stubProvider,
} from './helpers.js';

async function withServer(options, run) {
  const server = await startTestServer(options);
  try {
    return await run(server);
  } finally {
    await server.close();
  }
}

const planInput = {
  localDate: '2026-12-16',
  timeZone: 'UTC',
  availableMinutes: 240,
  startTime: '09:00',
  breakMinutes: 0,
  energyLevel: 'high',
};

// ---------------------------------------------------------------------------
// Additive task fields
// ---------------------------------------------------------------------------

describe('task endpoints — additive fields', () => {
  it('accepts every additive field on create', async () => {
    await withServer({}, async ({ request }) => {
      const goal = (await request('/api/goals', { method: 'POST', body: { title: 'Ship Atlas' } }))
        .json.goal;

      const res = await request('/api/tasks', {
        method: 'POST',
        body: {
          title: 'Write the migration',
          description: 'Cover the legacy array case',
          priority: 'high',
          durationMinutes: 90,
          dueAt: '2026-12-20T17:00:00.000Z',
          goalId: goal.id,
        },
      });

      assert.equal(res.status, 201);
      assert.equal(res.json.task.description, 'Cover the legacy array case');
      assert.equal(res.json.task.priority, 'high');
      assert.equal(res.json.task.durationMinutes, 90);
      assert.equal(res.json.task.dueAt, '2026-12-20T17:00:00.000Z');
      assert.equal(res.json.task.goalId, goal.id);
      assert.equal(res.json.task.actualFocusSeconds, 0);
    });
  });

  it('defaults the additive fields when they are omitted', async () => {
    await withServer({}, async ({ request }) => {
      const task = await createTask(request, 'bare task');
      assert.equal(task.description, '');
      assert.equal(task.priority, 'medium');
      assert.equal(task.durationMinutes, null);
      assert.equal(task.dueAt, null);
      assert.deepEqual(task.dependsOn, []);
      assert.equal(task.goalId, null);
      assert.equal(task.projectId, null);
      assert.equal(task.completedAt, null);
      assert.equal(task.postponedCount, 0);
    });
  });

  it('accepts a patch carrying only a new additive field', async () => {
    await withServer({}, async ({ request }) => {
      const task = await createTask(request, 'repriortise me');
      const res = await request(`/api/tasks/${task.id}`, {
        method: 'PATCH',
        body: { priority: 'high' },
      });

      assert.equal(res.status, 200, 'a priority-only patch must not be rejected');
      assert.equal(res.json.task.priority, 'high');
    });
  });

  it('sets completedAt on completion and clears it on reopening', async () => {
    await withServer({}, async ({ request }) => {
      const task = await createTask(request, 'finish me');

      const done = await request(`/api/tasks/${task.id}`, {
        method: 'PATCH',
        body: { completed: true },
      });
      assert.equal(done.json.task.completed, true);
      assert.equal(typeof done.json.task.completedAt, 'string');

      const reopened = await request(`/api/tasks/${task.id}`, {
        method: 'PATCH',
        body: { completed: false },
      });
      assert.equal(reopened.json.task.completedAt, null);
    });
  });

  it('increments postponedCount only via the postpone directive', async () => {
    await withServer({}, async ({ request }) => {
      const task = await createTask(request, 'postpone me');
      const res = await request(`/api/tasks/${task.id}`, {
        method: 'PATCH',
        body: { postpone: true },
      });
      assert.equal(res.status, 200);
      assert.equal(res.json.task.postponedCount, 1);

      const rejected = await request(`/api/tasks/${task.id}`, {
        method: 'PATCH',
        body: { postpone: false },
      });
      assert.equal(rejected.status, 400);
    });
  });

  for (const [name, body] of [
    ['an unknown priority', { priority: 'urgent' }],
    ['a zero duration', { durationMinutes: 0 }],
    ['an over-long duration', { durationMinutes: 1441 }],
    ['a non-ISO dueAt', { dueAt: 'tomorrow' }],
    ['a date-only dueAt', { dueAt: '2026-12-20' }],
    ['a non-array dependsOn', { dependsOn: 'other' }],
  ]) {
    it(`rejects ${name}`, async () => {
      await withServer({}, async ({ request }) => {
        const task = await createTask(request);
        const res = await request(`/api/tasks/${task.id}`, { method: 'PATCH', body });
        assert.equal(res.status, 400);
        assert.equal(typeof res.json.error, 'string');
      });
    });
  }
});

// ---------------------------------------------------------------------------
// Bulk create
// ---------------------------------------------------------------------------

describe('POST /api/tasks/bulk', () => {
  it('creates every task in one call and returns { tasks }', async () => {
    await withServer({}, async ({ request }) => {
      const res = await request('/api/tasks/bulk', {
        method: 'POST',
        body: {
          tasks: [
            { clientRef: 'step-1', title: 'First', priority: 'high' },
            { clientRef: 'step-2', title: 'Second' },
          ],
        },
      });

      assert.equal(res.status, 201);
      assert.equal(res.json.tasks.length, 2);
      assert.equal((await request('/api/tasks')).json.tasks.length, 2);
    });
  });

  it('resolves in-batch clientRef dependencies to the new task ids', async () => {
    await withServer({}, async ({ request }) => {
      const res = await request('/api/tasks/bulk', {
        method: 'POST',
        body: {
          tasks: [
            { clientRef: 'step-1', title: 'First' },
            { clientRef: 'step-2', title: 'Second', dependsOn: ['step-1'] },
            { clientRef: 'step-3', title: 'Third', dependsOn: ['step-1', 'step-2'] },
          ],
        },
      });

      assert.equal(res.status, 201);
      const byTitle = Object.fromEntries(res.json.tasks.map((t) => [t.title, t]));

      assert.deepEqual(byTitle.First.dependsOn, []);
      assert.deepEqual(byTitle.Second.dependsOn, [byTitle.First.id]);
      assert.deepEqual(byTitle.Third.dependsOn, [byTitle.First.id, byTitle.Second.id]);

      // Crucially, no clientRef survives into storage.
      for (const task of res.json.tasks) {
        assert.equal(task.clientRef, undefined);
        for (const dep of task.dependsOn) {
          assert.match(dep, /^[0-9a-f-]{36}$/, 'dependencies are real task UUIDs');
        }
      }
    });
  });

  it('accepts a dependency on an existing task id', async () => {
    await withServer({}, async ({ request }) => {
      const existing = await createTask(request, 'already here');
      const res = await request('/api/tasks/bulk', {
        method: 'POST',
        body: { tasks: [{ title: 'Follows on', dependsOn: [existing.id] }] },
      });

      assert.equal(res.status, 201);
      assert.deepEqual(res.json.tasks[0].dependsOn, [existing.id]);
    });
  });

  it('carries an AI plan end to end, using plan-local ids as clientRefs', async () => {
    const provider = stubProvider(samplePlanPayload());
    await withServer({ provider }, async ({ request }) => {
      const plan = await request('/api/plan', {
        method: 'POST',
        body: { goal: 'Prepare for my first 10K' },
      });
      assert.equal(plan.status, 200);

      // Exactly what the frontend does: plan-local id becomes clientRef.
      const res = await request('/api/tasks/bulk', {
        method: 'POST',
        body: {
          tasks: plan.json.tasks.map((task) => ({
            clientRef: task.id,
            title: task.title,
            description: task.description,
            priority: task.priority,
            durationMinutes: task.durationMinutes,
            dependsOn: task.dependsOn,
          })),
        },
      });

      assert.equal(res.status, 201);
      assert.equal(res.json.tasks.length, 3);

      const byTitle = Object.fromEntries(res.json.tasks.map((t) => [t.title, t]));
      const first = byTitle['Choose a training plan'];
      const second = byTitle['Buy running shoes'];
      const third = byTitle['Run the first training week'];

      // The plan's dependency graph survives the remap rather than being lost.
      assert.deepEqual(second.dependsOn, [first.id]);
      assert.deepEqual(third.dependsOn, [first.id, second.id]);
    });
  });

  it('writes nothing when any reference is unresolvable', async () => {
    await withServer({}, async ({ request }) => {
      const res = await request('/api/tasks/bulk', {
        method: 'POST',
        body: {
          tasks: [
            { clientRef: 'a', title: 'Valid' },
            { clientRef: 'b', title: 'Broken', dependsOn: ['does-not-exist'] },
          ],
        },
      });

      assert.equal(res.status, 400);
      assert.equal(res.json.code, 'INVALID_INPUT');
      assert.match(res.json.error, /neither a clientRef in this batch nor an existing task id/);
      assert.deepEqual(
        (await request('/api/tasks')).json.tasks,
        [],
        'an invalid batch must leave storage untouched',
      );
    });
  });

  for (const [name, body, pattern] of [
    ['a missing tasks array', {}, /"tasks" must be an array/],
    ['an empty batch', { tasks: [] }, /must not be empty/],
    ['a batch over the limit', { tasks: Array.from({ length: 51 }, () => ({ title: 'x' })) }, /at most 50/],
    ['a duplicated clientRef', { tasks: [{ clientRef: 'a', title: 'x' }, { clientRef: 'a', title: 'y' }] }, /duplicated/],
    ['a missing title', { tasks: [{ clientRef: 'a' }] }, /"title" is required/],
    ['a self-dependency', { tasks: [{ clientRef: 'a', title: 'x', dependsOn: ['a'] }] }, /depends on itself/],
  ]) {
    it(`rejects ${name}`, async () => {
      await withServer({}, async ({ request }) => {
        const res = await request('/api/tasks/bulk', { method: 'POST', body });
        assert.equal(res.status, 400);
        assert.match(res.json.error, pattern);
      });
    });
  }
});

// ---------------------------------------------------------------------------
// Goals and projects
// ---------------------------------------------------------------------------

describe('goals and projects', () => {
  it('creates, lists and patches a goal', async () => {
    await withServer({}, async ({ request }) => {
      const created = await request('/api/goals', {
        method: 'POST',
        body: { title: 'Run a 10K', description: 'By spring' },
      });
      assert.equal(created.status, 201);
      assert.equal(created.json.goal.status, 'active');
      assert.equal(created.json.goal.completedAt, null);

      const listed = await request('/api/goals');
      assert.equal(listed.status, 200);
      assert.equal(listed.json.goals.length, 1);

      const patched = await request(`/api/goals/${created.json.goal.id}`, {
        method: 'PATCH',
        body: { status: 'completed' },
      });
      assert.equal(patched.json.goal.status, 'completed');
      assert.equal(typeof patched.json.goal.completedAt, 'string');
    });
  });

  it('archives rather than deleting, and never cascades', async () => {
    await withServer({}, async ({ request }) => {
      const goal = (await request('/api/goals', { method: 'POST', body: { title: 'Parent' } }))
        .json.goal;
      const project = (
        await request('/api/projects', {
          method: 'POST',
          body: { title: 'Child', goalId: goal.id },
        })
      ).json.project;
      const task = await createTask(request, 'grandchild');

      assert.equal(
        (await request(`/api/goals/${goal.id}`, { method: 'DELETE' })).status,
        404,
        'there is no DELETE for goals',
      );

      await request(`/api/goals/${goal.id}`, { method: 'PATCH', body: { status: 'archived' } });

      // The project and task are untouched.
      assert.equal((await request('/api/projects')).json.projects[0].id, project.id);
      assert.equal((await request('/api/tasks')).json.tasks[0].id, task.id);
    });
  });

  it('rejects a project pointing at a goal that does not exist', async () => {
    await withServer({}, async ({ request }) => {
      const res = await request('/api/projects', {
        method: 'POST',
        body: { title: 'Orphan', goalId: 'nope' },
      });
      assert.equal(res.status, 400);
      assert.match(res.json.error, /does not match an existing goal/);
    });
  });

  it('rejects an unknown status and an empty patch', async () => {
    await withServer({}, async ({ request }) => {
      const goal = (await request('/api/goals', { method: 'POST', body: { title: 'G' } })).json.goal;

      assert.equal(
        (await request(`/api/goals/${goal.id}`, { method: 'PATCH', body: { status: 'paused' } }))
          .status,
        400,
      );
      assert.equal(
        (await request(`/api/goals/${goal.id}`, { method: 'PATCH', body: {} })).status,
        400,
      );
    });
  });

  it('404s a patch to a missing goal', async () => {
    await withServer({}, async ({ request }) => {
      const res = await request('/api/goals/nope', { method: 'PATCH', body: { title: 'x' } });
      assert.equal(res.status, 404);
    });
  });
});

// ---------------------------------------------------------------------------
// Daily plans
// ---------------------------------------------------------------------------

describe('daily plans', () => {
  it('proposes without persisting or calling the provider', async () => {
    const provider = stubProvider(samplePlanPayload());
    await withServer({ provider }, async ({ request }) => {
      await createTask(request, 'something to schedule');

      const res = await request('/api/daily-plans/propose', { method: 'POST', body: planInput });
      assert.equal(res.status, 200);
      assert.ok(Array.isArray(res.json.proposal.items));
      assert.ok(Array.isArray(res.json.unscheduled));

      assert.equal(provider.callCount, 0, 'proposing must never call the AI provider');
      assert.equal(
        (await request('/api/daily-plans/2026-12-16')).status,
        404,
        'proposing must not persist a plan',
      );
    });
  });

  it('saves a proposal with expectedRevision 0 and increments the revision', async () => {
    await withServer({}, async ({ request }) => {
      const task = await createTask(request, 'planned work');
      const proposed = await request('/api/daily-plans/propose', {
        method: 'POST',
        body: planInput,
      });

      const saved = await request('/api/daily-plans/2026-12-16', {
        method: 'PUT',
        body: { proposal: proposed.json.proposal, expectedRevision: 0 },
      });

      assert.equal(saved.status, 200);
      assert.equal(saved.json.plan.revision, 1);
      assert.equal(saved.json.plan.localDate, '2026-12-16');
      assert.equal(saved.json.plan.items[0].taskId, task.id);

      const second = await request('/api/daily-plans/2026-12-16', {
        method: 'PUT',
        body: { proposal: proposed.json.proposal, expectedRevision: 1 },
      });
      assert.equal(second.json.plan.revision, 2);
      assert.equal(second.json.plan.id, saved.json.plan.id, 'one plan per localDate');
    });
  });

  it('reports a revision conflict with the current revision', async () => {
    await withServer({}, async ({ request }) => {
      await createTask(request, 'planned work');
      const proposed = await request('/api/daily-plans/propose', {
        method: 'POST',
        body: planInput,
      });
      const proposal = proposed.json.proposal;

      await request('/api/daily-plans/2026-12-16', {
        method: 'PUT',
        body: { proposal, expectedRevision: 0 },
      });

      // A second client still thinks the plan is at revision 0.
      const conflict = await request('/api/daily-plans/2026-12-16', {
        method: 'PUT',
        body: { proposal, expectedRevision: 0 },
      });

      assert.equal(conflict.status, 409);
      assert.equal(conflict.json.code, 'PLAN_REVISION_CONFLICT');
      assert.equal(conflict.json.currentRevision, 1);
    });
  });

  it('reports currentRevision 0 when the date has no plan yet', async () => {
    await withServer({}, async ({ request }) => {
      await createTask(request, 'planned work');
      const proposed = await request('/api/daily-plans/propose', {
        method: 'POST',
        body: planInput,
      });

      const conflict = await request('/api/daily-plans/2026-12-16', {
        method: 'PUT',
        body: { proposal: proposed.json.proposal, expectedRevision: 5 },
      });

      assert.equal(conflict.status, 409);
      assert.equal(conflict.json.currentRevision, 0);
    });
  });

  it('rejects a plan item pointing at a task that does not exist', async () => {
    await withServer({}, async ({ request }) => {
      const res = await request('/api/daily-plans/2026-12-16', {
        method: 'PUT',
        body: {
          expectedRevision: 0,
          proposal: {
            availableMinutes: 240,
            startTime: '09:00',
            items: [
              {
                taskId: 'ghost',
                startAt: '2026-12-16T09:00:00.000Z',
                endAt: '2026-12-16T09:30:00.000Z',
                order: 1,
              },
            ],
          },
        },
      });

      assert.equal(res.status, 400);
      assert.match(res.json.error, /does not match an existing task/);
    });
  });

  for (const [name, body] of [
    ['a missing localDate', { ...planInput, localDate: undefined }],
    ['a malformed localDate', { ...planInput, localDate: '16-12-2026' }],
    ['an unknown time zone', { ...planInput, timeZone: 'Mars/Olympus' }],
    ['a malformed startTime', { ...planInput, startTime: '9am' }],
    ['a zero availableMinutes', { ...planInput, availableMinutes: 0 }],
    ['an unknown energyLevel', { ...planInput, energyLevel: 'turbo' }],
  ]) {
    it(`rejects propose with ${name}`, async () => {
      await withServer({}, async ({ request }) => {
        const res = await request('/api/daily-plans/propose', { method: 'POST', body });
        assert.equal(res.status, 400);
        assert.equal(res.json.code, 'INVALID_INPUT');
      });
    });
  }
});

// ---------------------------------------------------------------------------
// Focus sessions
// ---------------------------------------------------------------------------

/**
 * Session timestamps must be in the past: the server rejects an `at` that is
 * meaningfully ahead of its own clock. Anchoring to "two hours ago" keeps these
 * tests valid on any date.
 */
const SESSION_EPOCH = Date.now() - 2 * 60 * 60 * 1000;
const sessionAt = (minutes) => new Date(SESSION_EPOCH + minutes * 60_000).toISOString();

describe('focus sessions', () => {
  it('starts a session and returns { session }', async () => {
    await withServer({}, async ({ request }) => {
      const task = await createTask(request, 'focus target');
      const res = await request('/api/focus-sessions', {
        method: 'POST',
        body: { taskId: task.id, mode: 'focus', plannedSeconds: 1500 },
      });

      assert.equal(res.status, 201);
      assert.equal(res.json.session.status, 'running');
      assert.equal(res.json.session.elapsedSeconds, 0);
      assert.equal(res.json.session.endedAt, null);
      assert.equal(res.json.session.ambientSound, 'off', 'ambient sound defaults to off');
    });
  });

  it('computes elapsed time from timestamps, not from the client', async () => {
    await withServer({}, async ({ request }) => {
      const started = await request('/api/focus-sessions', {
        method: 'POST',
        body: { mode: 'focus', plannedSeconds: 1500, startedAt: sessionAt(0) },
      });

      const paused = await request(`/api/focus-sessions/${started.json.session.id}`, {
        method: 'PATCH',
        body: { action: 'pause', at: sessionAt(10) },
      });

      assert.equal(paused.status, 200);
      assert.equal(paused.json.session.status, 'paused');
      assert.equal(paused.json.session.elapsedSeconds, 600, 'ten minutes of real elapsed time');
    });
  });

  it('accumulates across pause and resume', async () => {
    await withServer({}, async ({ request }) => {
      const { json } = await request('/api/focus-sessions', {
        method: 'POST',
        body: { mode: 'focus', plannedSeconds: 3600, startedAt: sessionAt(0) },
      });
      const id = json.session.id;

      await request(`/api/focus-sessions/${id}`, {
        method: 'PATCH',
        body: { action: 'pause', at: sessionAt(10) },
      });
      await request(`/api/focus-sessions/${id}`, {
        method: 'PATCH',
        body: { action: 'resume', at: sessionAt(30) },
      });
      const done = await request(`/api/focus-sessions/${id}`, {
        method: 'PATCH',
        body: { action: 'complete', at: sessionAt(35) },
      });

      // 10 minutes + 5 minutes of running; the 20-minute pause is excluded.
      assert.equal(done.json.session.elapsedSeconds, 900);
      assert.equal(done.json.session.status, 'completed');
      assert.equal(done.json.session.endedAt, sessionAt(35));
    });
  });

  it('surfaces elapsed focus time as actualFocusSeconds on the task', async () => {
    await withServer({}, async ({ request }) => {
      const task = await createTask(request, 'tracked');
      const { json } = await request('/api/focus-sessions', {
        method: 'POST',
        body: {
          taskId: task.id,
          mode: 'focus',
          plannedSeconds: 1500,
          startedAt: sessionAt(0),
        },
      });
      await request(`/api/focus-sessions/${json.session.id}`, {
        method: 'PATCH',
        body: { action: 'complete', at: sessionAt(25) },
      });

      const tasks = (await request('/api/tasks')).json.tasks;
      assert.equal(tasks[0].actualFocusSeconds, 1500);
    });
  });

  it('rejects an invalid transition and a backwards timestamp', async () => {
    await withServer({}, async ({ request }) => {
      const { json } = await request('/api/focus-sessions', {
        method: 'POST',
        body: { mode: 'focus', plannedSeconds: 1500, startedAt: sessionAt(0) },
      });
      const id = json.session.id;

      const resumeWhileRunning = await request(`/api/focus-sessions/${id}`, {
        method: 'PATCH',
        body: { action: 'resume' },
      });
      assert.equal(resumeWhileRunning.status, 400);
      assert.match(resumeWhileRunning.json.error, /only a paused session can be resumed/);

      const backwards = await request(`/api/focus-sessions/${id}`, {
        method: 'PATCH',
        body: { action: 'pause', at: sessionAt(-60) },
      });
      assert.equal(backwards.status, 400);
      assert.match(backwards.json.error, /before the previous transition/);
    });
  });

  it('treats reset as abandoning the session', async () => {
    await withServer({}, async ({ request }) => {
      const { json } = await request('/api/focus-sessions', {
        method: 'POST',
        body: { mode: 'countdown', plannedSeconds: 600, startedAt: sessionAt(0) },
      });

      const reset = await request(`/api/focus-sessions/${json.session.id}`, {
        method: 'PATCH',
        body: { action: 'reset', at: sessionAt(2) },
      });

      assert.equal(reset.json.session.status, 'abandoned');
      assert.equal(reset.json.session.elapsedSeconds, 120);

      const again = await request(`/api/focus-sessions/${json.session.id}`, {
        method: 'PATCH',
        body: { action: 'pause' },
      });
      assert.equal(again.status, 400, 'a finished session accepts no further actions');
    });
  });

  it('lists history filtered by an inclusive from and exclusive to', async () => {
    await withServer({}, async ({ request }) => {
      for (const startedAt of [
        '2026-12-14T09:00:00.000Z',
        '2026-12-15T09:00:00.000Z',
        '2026-12-16T09:00:00.000Z',
      ]) {
        await request('/api/focus-sessions', {
          method: 'POST',
          body: { mode: 'focus', plannedSeconds: 60, startedAt },
        });
      }

      const all = await request('/api/focus-sessions');
      assert.equal(all.json.sessions.length, 3);

      const ranged = await request(
        '/api/focus-sessions?from=2026-12-15T00:00:00.000Z&to=2026-12-16T00:00:00.000Z',
      );
      assert.equal(ranged.json.sessions.length, 1);
      assert.equal(ranged.json.sessions[0].startedAt, '2026-12-15T09:00:00.000Z');
    });
  });

  it('rejects an unknown mode, a bad range and a missing session', async () => {
    await withServer({}, async ({ request }) => {
      assert.equal(
        (
          await request('/api/focus-sessions', {
            method: 'POST',
            body: { mode: 'nap', plannedSeconds: 60 },
          })
        ).status,
        400,
      );
      assert.equal((await request('/api/focus-sessions?from=nonsense')).status, 400);
      assert.equal(
        (await request('/api/focus-sessions/ghost', { method: 'PATCH', body: { action: 'pause' } }))
          .status,
        404,
      );
    });
  });
});

// ---------------------------------------------------------------------------
// Insights and workspace
// ---------------------------------------------------------------------------

describe('insights', () => {
  it('reports insufficient history rather than inventing metrics', async () => {
    await withServer({}, async ({ request }) => {
      const res = await request('/api/insights?from=2020-01-01T00:00:00.000Z&to=2020-02-01T00:00:00.000Z');

      assert.equal(res.status, 200);
      assert.equal(res.json.status, 'insufficient_history');
      assert.equal(res.json.totals.tasksCompleted, 0);
      assert.deepEqual(res.json.byDay, []);
      assert.equal(typeof res.json.reason, 'string');
    });
  });

  it('counts only events that actually happened', async () => {
    await withServer({}, async ({ request }) => {
      const task = await createTask(request, 'do the thing');
      await request(`/api/tasks/${task.id}`, { method: 'PATCH', body: { completed: true } });
      await request(`/api/tasks/${task.id}`, { method: 'PATCH', body: { postpone: true } });

      const res = await request('/api/insights');
      assert.equal(res.json.status, 'ok');
      assert.equal(res.json.totals.tasksCreated, 1);
      assert.equal(res.json.totals.tasksCompleted, 1);
      assert.equal(res.json.totals.tasksPostponed, 1);
      assert.equal(res.json.totals.tasksReopened, 0);
      assert.ok(res.json.byDay.length >= 1);
    });
  });

  it('counts imported tasks as having no history', async () => {
    await withServer({}, async ({ request, store }) => {
      // Imported exactly as migration leaves it: a task with no events.
      await store.mutate((document) => {
        document.tasks.push({
          id: 'legacy-1',
          title: 'Imported task',
          completed: true,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
          description: '',
          priority: 'medium',
          durationMinutes: null,
          dueAt: null,
          dependsOn: [],
          goalId: null,
          projectId: null,
          completedAt: null,
          postponedCount: 0,
        });
      });

      const res = await request('/api/insights');
      assert.equal(res.json.tasksWithoutHistory, 1);
      assert.equal(
        res.json.totals.tasksCompleted,
        0,
        'an imported completion is never counted as a completion event',
      );
    });
  });
});

describe('GET /api/workspace', () => {
  it('returns goals, projects, tasks and dailyPlans in one read', async () => {
    await withServer({}, async ({ request }) => {
      await request('/api/goals', { method: 'POST', body: { title: 'A goal' } });
      await createTask(request, 'a task');

      const res = await request('/api/workspace');
      assert.equal(res.status, 200);
      assert.deepEqual(Object.keys(res.json).sort(), [
        'dailyPlans',
        'goals',
        'projects',
        'tasks',
      ]);
      assert.equal(res.json.goals.length, 1);
      assert.equal(res.json.tasks.length, 1);
    });
  });
});

// ---------------------------------------------------------------------------
// Brain dump
// ---------------------------------------------------------------------------

describe('POST /api/brain-dump', () => {
  it('returns reviewable suggestions without persisting anything', async () => {
    const provider = stubProvider(sampleSuggestionsPayload());
    await withServer({ provider }, async ({ request }) => {
      const res = await request('/api/brain-dump', {
        method: 'POST',
        body: { text: 'boiler is broken, need a dentist, book flights' },
      });

      assert.equal(res.status, 200);
      assert.deepEqual(Object.keys(res.json), ['suggestions']);
      assert.equal(res.json.suggestions.length, 2);
      for (const suggestion of res.json.suggestions) {
        assert.deepEqual(Object.keys(suggestion).sort(), [
          'description',
          'dueAt',
          'durationMinutes',
          'id',
          'priority',
          'reminderAt',
          'scheduledDate',
          'title',
        ]);
      }

      assert.deepEqual(
        (await request('/api/tasks')).json.tasks,
        [],
        'suggestions are proposals only',
      );
    });
  });

  it('passes the text and context to the provider', async () => {
    const provider = stubProvider(sampleSuggestionsPayload());
    await withServer({ provider }, async ({ request }) => {
      await request('/api/brain-dump', {
        method: 'POST',
        body: { text: '  tidy the garage  ', context: '  weekend only  ' },
      });

      assert.equal(provider.calls[0].text, 'tidy the garage');
      assert.equal(provider.calls[0].context, 'weekend only');
    });
  });

  it('keeps a stated due date and rejects a fabricated one', async () => {
    const withDue = sampleSuggestionsPayload();
    withDue.suggestions[0].dueAt = '2026-12-24T09:00:00.000Z';

    await withServer({ provider: stubProvider(withDue) }, async ({ request }) => {
      const res = await request('/api/brain-dump', {
        method: 'POST',
        body: { text: 'wrap presents before christmas eve' },
      });
      assert.equal(res.json.suggestions[0].dueAt, '2026-12-24T09:00:00.000Z');
    });

    const bogus = sampleSuggestionsPayload();
    bogus.suggestions[0].dueAt = 'sometime soon';
    await withServer({ provider: stubProvider(bogus) }, async ({ request }) => {
      const res = await request('/api/brain-dump', {
        method: 'POST',
        body: { text: 'wrap presents' },
      });
      assert.equal(res.status, 503, 'an unparseable due date is unusable output');
      assert.equal(res.json.code, 'AI_UNAVAILABLE');
    });
  });

  for (const [name, body] of [
    ['missing text', {}],
    ['text under 3 characters', { text: 'ab' }],
    ['whitespace-only text', { text: '   ' }],
    ['text over 5000 characters', { text: 'x'.repeat(5001) }],
    ['a non-string context', { text: 'valid text', context: 7 }],
  ]) {
    it(`rejects ${name} with a coded 400`, async () => {
      const provider = stubProvider(sampleSuggestionsPayload());
      await withServer({ provider }, async ({ request }) => {
        const res = await request('/api/brain-dump', { method: 'POST', body });
        assert.equal(res.status, 400);
        assert.equal(res.json.code, 'INVALID_INPUT');
        assert.equal(provider.callCount, 0);
      });
    });
  }

  it('reports 503 when no provider is configured', async () => {
    await withServer({}, async ({ request }) => {
      const res = await request('/api/brain-dump', {
        method: 'POST',
        body: { text: 'anything at all' },
      });
      assert.equal(res.status, 503);
      assert.equal(res.json.code, 'AI_UNAVAILABLE');
      assert.equal(res.json.retryable, false);
    });
  });

  it('uses a rate-limit bucket separate from /api/plan', async () => {
    const provider = stubProvider(samplePlanPayload(), sampleSuggestionsPayload());
    await withServer(
      { provider, planRateLimit: { max: 1, windowMs: 60_000 } },
      async ({ request }) => {
        assert.equal(
          (await request('/api/plan', { method: 'POST', body: { goal: 'Run a 10K' } })).status,
          200,
        );
        assert.equal(
          (await request('/api/plan', { method: 'POST', body: { goal: 'Run a 10K' } })).status,
          429,
          'the plan bucket is now spent',
        );

        // The brain-dump bucket is untouched by that.
        const brainDump = await request('/api/brain-dump', {
          method: 'POST',
          body: { text: 'a fresh brain dump' },
        });
        assert.notEqual(brainDump.status, 429);
      },
    );
  });
});
