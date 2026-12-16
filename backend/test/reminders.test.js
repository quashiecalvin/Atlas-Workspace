import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { UNSCHEDULED_REASONS, proposeDailyPlan } from '../src/scheduler.js';
import { createTask, samplePlanPayload, startTestServer, stubProvider } from './helpers.js';

async function withServer(options, run) {
  const server = await startTestServer(options);
  try {
    return await run(server);
  } finally {
    await server.close();
  }
}

/** Reminder instants must be in the past to be claimable. */
const past = (minutesAgo) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const future = (minutesAhead) => new Date(Date.now() + minutesAhead * 60_000).toISOString();

/** Creates a task carrying a reminder and returns [task, reminder]. */
async function taskWithReminder(request, reminderAt, overrides = {}) {
  const created = await request('/api/tasks', {
    method: 'POST',
    body: { title: 'Remind me', reminderAt, ...overrides },
  });
  assert.equal(created.status, 201, created.text);
  const reminders = (await request('/api/reminders')).json.reminders;
  return [created.json.task, reminders.find((r) => r.taskId === created.json.task.id)];
}

// ---------------------------------------------------------------------------
// Task fields
// ---------------------------------------------------------------------------

describe('scheduledDate and reminderAt on tasks', () => {
  it('defaults both to null', async () => {
    await withServer({}, async ({ request }) => {
      const task = await createTask(request, 'plain');
      assert.equal(task.scheduledDate, null);
      assert.equal(task.reminderAt, null);
    });
  });

  it('accepts both on create and on patch', async () => {
    await withServer({}, async ({ request }) => {
      const created = await request('/api/tasks', {
        method: 'POST',
        body: { title: 'Scheduled', scheduledDate: '2026-12-20', reminderAt: future(60) },
      });
      assert.equal(created.status, 201);
      assert.equal(created.json.task.scheduledDate, '2026-12-20');

      const patched = await request(`/api/tasks/${created.json.task.id}`, {
        method: 'PATCH',
        body: { scheduledDate: '2026-12-21' },
      });
      assert.equal(patched.json.task.scheduledDate, '2026-12-21');
    });
  });

  it('keeps scheduledDate independent of dueAt', async () => {
    await withServer({}, async ({ request }) => {
      const created = await request('/api/tasks', {
        method: 'POST',
        body: { title: 'Both', scheduledDate: '2026-12-20', dueAt: '2026-12-25T17:00:00.000Z' },
      });
      assert.equal(created.json.task.scheduledDate, '2026-12-20');
      assert.equal(created.json.task.dueAt, '2026-12-25T17:00:00.000Z');
    });
  });

  for (const [name, body] of [
    ['a non-calendar date', { scheduledDate: '2026-02-30' }],
    ['a wrong format', { scheduledDate: '20/12/2026' }],
    ['a date-time for scheduledDate', { scheduledDate: '2026-12-20T09:00:00.000Z' }],
    ['a non-ISO reminderAt', { reminderAt: 'tomorrow' }],
    ['a date-only reminderAt', { reminderAt: '2026-12-20' }],
  ]) {
    it(`rejects ${name}`, async () => {
      await withServer({}, async ({ request }) => {
        const task = await createTask(request);
        const res = await request(`/api/tasks/${task.id}`, { method: 'PATCH', body });
        assert.equal(res.status, 400);
      });
    });
  }

  it('emits task.rescheduled with a field discriminator', async () => {
    await withServer({}, async ({ request, store }) => {
      const task = await createTask(request, 'moves around');
      await request(`/api/tasks/${task.id}`, {
        method: 'PATCH',
        body: { scheduledDate: '2026-12-20' },
      });
      await request(`/api/tasks/${task.id}`, {
        method: 'PATCH',
        body: { dueAt: '2026-12-25T17:00:00.000Z' },
      });

      const events = store
        .collection('activityEvents')
        .filter((event) => event.type === 'task.rescheduled');

      assert.equal(events.length, 2, 'both moves are recorded under the existing event type');
      assert.deepEqual(
        events.map((event) => event.metadata.field).sort(),
        ['dueAt', 'scheduledDate'],
      );
    });
  });
});

// ---------------------------------------------------------------------------
// Reminder records
// ---------------------------------------------------------------------------

describe('reminder records', () => {
  it('creates a pending reminder when reminderAt is set', async () => {
    await withServer({}, async ({ request }) => {
      const [task, reminder] = await taskWithReminder(request, future(60));

      assert.ok(reminder, 'a reminder record exists');
      assert.equal(reminder.taskId, task.id);
      assert.equal(reminder.status, 'pending');
      assert.equal(reminder.deliveredAt, null);
      assert.equal(reminder.readAt, null);
      assert.equal(reminder.snoozeCount, 0);
      assert.equal(reminder.scheduledFor, task.reminderAt);
    });
  });

  it('removes the reminder when reminderAt is cleared', async () => {
    await withServer({}, async ({ request }) => {
      const [task] = await taskWithReminder(request, future(60));

      await request(`/api/tasks/${task.id}`, { method: 'PATCH', body: { reminderAt: null } });
      assert.deepEqual((await request('/api/reminders')).json.reminders, []);
    });
  });

  it('treats a changed reminderAt as a new reminder', async () => {
    await withServer({}, async ({ request }) => {
      const [task, reminder] = await taskWithReminder(request, past(5));

      await request(`/api/reminders/${reminder.id}`, { method: 'PATCH', body: { action: 'claim' } });
      await request(`/api/reminders/${reminder.id}`, { method: 'PATCH', body: { action: 'read' } });

      const movedTo = future(120);
      await request(`/api/tasks/${task.id}`, { method: 'PATCH', body: { reminderAt: movedTo } });

      const updated = (await request('/api/reminders')).json.reminders[0];
      assert.equal(updated.scheduledFor, movedTo);
      assert.equal(updated.status, 'pending', 'state resets, so it will be delivered again');
      assert.equal(updated.deliveredAt, null);
      assert.equal(updated.readAt, null);
    });
  });

  it('leaves the reminder alone when an unrelated field is patched', async () => {
    await withServer({}, async ({ request }) => {
      const [task, reminder] = await taskWithReminder(request, past(5));
      await request(`/api/reminders/${reminder.id}`, { method: 'PATCH', body: { action: 'claim' } });

      await request(`/api/tasks/${task.id}`, { method: 'PATCH', body: { priority: 'high' } });

      const after = (await request('/api/reminders')).json.reminders[0];
      assert.equal(after.status, 'delivered', 'an unrelated edit must not re-arm the reminder');
    });
  });

  it('dismisses the reminder when the task is completed, and does not resurrect it', async () => {
    await withServer({}, async ({ request }) => {
      const [task] = await taskWithReminder(request, past(5));

      await request(`/api/tasks/${task.id}`, { method: 'PATCH', body: { completed: true } });
      let reminder = (await request('/api/reminders')).json.reminders[0];
      assert.equal(reminder.status, 'dismissed');
      assert.equal(reminder.dismissedReason, 'task_completed');

      await request(`/api/tasks/${task.id}`, { method: 'PATCH', body: { completed: false } });
      reminder = (await request('/api/reminders')).json.reminders[0];
      assert.equal(reminder.status, 'dismissed', 'reopening does not resurrect it');
    });
  });

  it('removes the reminder when the task is deleted', async () => {
    await withServer({}, async ({ request }) => {
      const [task] = await taskWithReminder(request, future(60));
      await request(`/api/tasks/${task.id}`, { method: 'DELETE' });
      assert.deepEqual(
        (await request('/api/reminders')).json.reminders,
        [],
        'no orphan reminders',
      );
    });
  });

  it('creates reminders for bulk-created tasks', async () => {
    await withServer({}, async ({ request }) => {
      const res = await request('/api/tasks/bulk', {
        method: 'POST',
        body: {
          tasks: [
            { clientRef: 'a', title: 'With reminder', reminderAt: future(30) },
            { clientRef: 'b', title: 'Without' },
          ],
        },
      });
      assert.equal(res.status, 201);

      const reminders = (await request('/api/reminders')).json.reminders;
      assert.equal(reminders.length, 1, 'only the task that asked for one gets a reminder');
    });
  });
});

// ---------------------------------------------------------------------------
// Claim / read / snooze / dismiss
// ---------------------------------------------------------------------------

describe('reminder actions', () => {
  it('suppresses duplicates: only the first claim wins', async () => {
    await withServer({}, async ({ request }) => {
      const [, reminder] = await taskWithReminder(request, past(5));

      const first = await request(`/api/reminders/${reminder.id}`, {
        method: 'PATCH',
        body: { action: 'claim' },
      });
      const second = await request(`/api/reminders/${reminder.id}`, {
        method: 'PATCH',
        body: { action: 'claim' },
      });

      assert.equal(first.status, 200);
      assert.equal(first.json.claimed, true, 'the first caller notifies');
      assert.equal(first.json.reminder.status, 'delivered');
      assert.equal(typeof first.json.reminder.deliveredAt, 'string');

      assert.equal(second.status, 200);
      assert.equal(second.json.claimed, false, 'a second tab must not notify');
      assert.equal(
        second.json.reminder.deliveredAt,
        first.json.reminder.deliveredAt,
        'deliveredAt is set exactly once',
      );
    });
  });

  it('refuses to claim a reminder that is not due yet', async () => {
    await withServer({}, async ({ request }) => {
      const [, reminder] = await taskWithReminder(request, future(120));

      const res = await request(`/api/reminders/${reminder.id}`, {
        method: 'PATCH',
        body: { action: 'claim' },
      });
      assert.equal(res.status, 400);
      assert.match(res.json.error, /not due yet/);
    });
  });

  it('omits claimed on actions other than claim', async () => {
    await withServer({}, async ({ request }) => {
      const [, reminder] = await taskWithReminder(request, past(5));

      const read = await request(`/api/reminders/${reminder.id}`, {
        method: 'PATCH',
        body: { action: 'read' },
      });
      assert.deepEqual(Object.keys(read.json), ['reminder']);
      assert.equal(read.json.reminder.status, 'read');
      assert.equal(typeof read.json.reminder.readAt, 'string');
    });
  });

  it('snoozes to a new time and re-arms delivery', async () => {
    await withServer({}, async ({ request }) => {
      const [, reminder] = await taskWithReminder(request, past(5));
      await request(`/api/reminders/${reminder.id}`, { method: 'PATCH', body: { action: 'claim' } });

      const snoozed = await request(`/api/reminders/${reminder.id}`, {
        method: 'PATCH',
        body: { action: 'snooze', snoozeMinutes: 10 },
      });

      assert.equal(snoozed.status, 200);
      assert.equal(snoozed.json.reminder.status, 'snoozed');
      assert.equal(snoozed.json.reminder.snoozeCount, 1);
      assert.equal(typeof snoozed.json.reminder.snoozedUntil, 'string');
      assert.equal(
        snoozed.json.reminder.scheduledFor,
        snoozed.json.reminder.snoozedUntil,
        'the due time moves to the snooze target',
      );
      assert.equal(
        snoozed.json.reminder.deliveredAt,
        null,
        'cleared so the next due time can be claimed afresh',
      );

      // It is not due again yet, so it cannot be claimed early.
      const early = await request(`/api/reminders/${reminder.id}`, {
        method: 'PATCH',
        body: { action: 'claim' },
      });
      assert.equal(early.status, 400);
    });
  });

  it('counts repeated snoozes', async () => {
    await withServer({}, async ({ request }) => {
      const [, reminder] = await taskWithReminder(request, past(60));

      for (let i = 0; i < 3; i += 1) {
        await request(`/api/reminders/${reminder.id}`, {
          method: 'PATCH',
          body: { action: 'snooze', snoozeMinutes: 1, at: past(50 - i * 10) },
        });
      }

      const after = (await request('/api/reminders')).json.reminders[0];
      assert.equal(after.snoozeCount, 3);
    });
  });

  it('dismisses terminally', async () => {
    await withServer({}, async ({ request }) => {
      const [, reminder] = await taskWithReminder(request, past(5));

      const dismissed = await request(`/api/reminders/${reminder.id}`, {
        method: 'PATCH',
        body: { action: 'dismiss' },
      });
      assert.equal(dismissed.json.reminder.status, 'dismissed');

      for (const action of ['claim', 'read', 'dismiss']) {
        const res = await request(`/api/reminders/${reminder.id}`, {
          method: 'PATCH',
          body: { action },
        });
        assert.equal(res.status, 400, `${action} after dismissal must be refused`);
        assert.match(res.json.error, /already dismissed/);
      }
    });
  });

  for (const [name, body, pattern] of [
    ['a missing action', {}, /"action" is required/],
    ['an unknown action', { action: 'ignore' }, /must be one of/],
    ['snooze without minutes', { action: 'snooze' }, /required when snoozing/],
    ['snooze minutes out of range', { action: 'snooze', snoozeMinutes: 0 }, /between 1 and/],
    ['snooze minutes over a week', { action: 'snooze', snoozeMinutes: 10081 }, /between 1 and/],
    ['snoozeMinutes on another action', { action: 'read', snoozeMinutes: 5 }, /only valid with/],
  ]) {
    it(`rejects ${name}`, async () => {
      await withServer({}, async ({ request }) => {
        const [, reminder] = await taskWithReminder(request, past(5));
        const res = await request(`/api/reminders/${reminder.id}`, { method: 'PATCH', body });
        assert.equal(res.status, 400);
        assert.match(res.json.error, pattern);
      });
    });
  }

  it('404s an unknown reminder', async () => {
    await withServer({}, async ({ request }) => {
      const res = await request('/api/reminders/ghost', {
        method: 'PATCH',
        body: { action: 'claim' },
      });
      assert.equal(res.status, 404);
    });
  });
});

// ---------------------------------------------------------------------------
// Listing
// ---------------------------------------------------------------------------

describe('GET /api/reminders', () => {
  it('filters by status and due time, and never mutates', async () => {
    await withServer({}, async ({ request }) => {
      await taskWithReminder(request, past(30));
      await taskWithReminder(request, future(240));

      const all = await request('/api/reminders');
      assert.equal(all.json.reminders.length, 2);

      const due = await request(`/api/reminders?dueBefore=${encodeURIComponent(new Date().toISOString())}`);
      assert.equal(due.json.reminders.length, 1, 'only the past one is due');
      assert.equal(due.json.reminders[0].status, 'pending');

      // Polling must not deliver anything.
      await request('/api/reminders');
      await request('/api/reminders');
      const stillPending = (await request('/api/reminders')).json.reminders.every(
        (reminder) => reminder.deliveredAt === null,
      );
      assert.equal(stillPending, true, 'GET never claims');

      const byStatus = await request('/api/reminders?status=dismissed');
      assert.deepEqual(byStatus.json.reminders, []);
    });
  });

  it('returns reminders in due order', async () => {
    await withServer({}, async ({ request }) => {
      await taskWithReminder(request, past(10));
      await taskWithReminder(request, past(60));

      const { reminders } = (await request('/api/reminders')).json;
      assert.ok(
        Date.parse(reminders[0].scheduledFor) <= Date.parse(reminders[1].scheduledFor),
        'soonest first',
      );
    });
  });

  it('rejects a bad status or dueBefore', async () => {
    await withServer({}, async ({ request }) => {
      assert.equal((await request('/api/reminders?status=nope')).status, 400);
      assert.equal((await request('/api/reminders?dueBefore=whenever')).status, 400);
    });
  });
});

// ---------------------------------------------------------------------------
// Scheduler interaction
// ---------------------------------------------------------------------------

describe('scheduler and scheduledDate', () => {
  const localDate = '2026-12-16';
  const baseTask = (overrides) => ({
    id: overrides.id,
    title: overrides.id,
    completed: false,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    description: '',
    priority: 'medium',
    durationMinutes: 30,
    dueAt: null,
    dependsOn: [],
    goalId: null,
    projectId: null,
    completedAt: null,
    postponedCount: 0,
    scheduledDate: null,
    reminderAt: null,
    ...overrides,
  });

  const propose = (tasks) =>
    proposeDailyPlan({
      tasks,
      localDate,
      timeZone: 'UTC',
      availableMinutes: 480,
      startTime: '09:00',
      breakMinutes: 0,
      energyLevel: 'high',
    });

  it('ranks work scheduled for the day at the top, with due-today', () => {
    const scheduled = baseTask({ id: 'scheduled', scheduledDate: localDate, priority: 'low' });
    const unscheduledHigh = baseTask({ id: 'unscheduled-high', priority: 'high' });

    const { proposal } = propose([unscheduledHigh, scheduled]);
    assert.equal(
      proposal.items[0].taskId,
      'scheduled',
      'an explicit intent for today outranks a merely high-priority task',
    );
  });

  it('excludes work scheduled for another day', () => {
    const otherDay = baseTask({ id: 'other-day', scheduledDate: '2026-12-18' });
    const today = baseTask({ id: 'today', scheduledDate: localDate });

    const { proposal, unscheduled } = propose([otherDay, today]);
    assert.deepEqual(proposal.items.map((item) => item.taskId), ['today']);
    assert.deepEqual(unscheduled, [
      { taskId: 'other-day', reason: UNSCHEDULED_REASONS.OTHER_DAY },
    ]);
  });

  it('still schedules tasks with no scheduledDate', () => {
    const open = baseTask({ id: 'open' });
    const { proposal, unscheduled } = propose([open]);
    assert.deepEqual(proposal.items.map((item) => item.taskId), ['open']);
    assert.deepEqual(unscheduled, []);
  });

  it('reports another-day before checking dependencies', () => {
    const blocker = baseTask({ id: 'blocker' });
    const otherDay = baseTask({
      id: 'other-day',
      scheduledDate: '2026-12-18',
      dependsOn: ['blocker'],
    });

    const { unscheduled } = propose([blocker, otherDay]);
    assert.deepEqual(unscheduled, [
      { taskId: 'other-day', reason: UNSCHEDULED_REASONS.OTHER_DAY },
    ]);
  });

  it('does not let saving a plan touch scheduledDate', async () => {
    await withServer({}, async ({ request }) => {
      const created = await request('/api/tasks', {
        method: 'POST',
        body: { title: 'Planned', scheduledDate: '2026-12-16', durationMinutes: 30 },
      });
      const task = created.json.task;

      const proposed = await request('/api/daily-plans/propose', {
        method: 'POST',
        body: {
          localDate: '2026-12-16',
          timeZone: 'UTC',
          availableMinutes: 240,
          startTime: '09:00',
        },
      });
      await request('/api/daily-plans/2026-12-16', {
        method: 'PUT',
        body: { proposal: proposed.json.proposal, expectedRevision: 0 },
      });

      const after = (await request('/api/tasks')).json.tasks.find((t) => t.id === task.id);
      assert.equal(after.scheduledDate, '2026-12-16', 'unchanged by the confirmed save');
    });
  });
});

// ---------------------------------------------------------------------------
// AI output
// ---------------------------------------------------------------------------

describe('AI scheduling hints', () => {
  it('defaults both fields to null when the provider omits them', async () => {
    const provider = stubProvider(samplePlanPayload());
    await withServer({ provider }, async ({ request }) => {
      const res = await request('/api/plan', { method: 'POST', body: { goal: 'Run a 10K' } });
      assert.equal(res.status, 200);
      for (const task of res.json.tasks) {
        assert.equal(task.scheduledDate, null);
        assert.equal(task.reminderAt, null);
      }
    });
  });

  it('keeps stated hints', async () => {
    const payload = samplePlanPayload();
    payload.tasks[0].scheduledDate = '2026-12-20';
    payload.tasks[0].reminderAt = future(180);

    await withServer({ provider: stubProvider(payload) }, async ({ request }) => {
      const res = await request('/api/plan', {
        method: 'POST',
        body: { goal: 'Run a 10K starting on the 20th' },
      });
      assert.equal(res.status, 200);
      assert.equal(res.json.tasks[0].scheduledDate, '2026-12-20');
      assert.equal(typeof res.json.tasks[0].reminderAt, 'string');
    });
  });

  for (const [name, mutate] of [
    ['an impossible date', (payload) => {
      payload.tasks[0].scheduledDate = '2026-02-30';
    }],
    ['a wrongly formatted date', (payload) => {
      payload.tasks[0].scheduledDate = '20-12-2026';
    }],
    ['a reminder in the past', (payload) => {
      payload.tasks[0].reminderAt = past(60);
    }],
    ['an unparseable reminder', (payload) => {
      payload.tasks[0].reminderAt = 'next tuesday';
    }],
  ]) {
    it(`treats ${name} as unusable output`, async () => {
      const payload = samplePlanPayload();
      mutate(payload);

      await withServer({ provider: stubProvider(payload) }, async ({ request }) => {
        const res = await request('/api/plan', { method: 'POST', body: { goal: 'Run a 10K' } });
        assert.equal(res.status, 503);
        assert.equal(res.json.code, 'AI_UNAVAILABLE');
        assert.equal(res.json.tasks, undefined, 'no partial plan is returned');
      });
    });
  }

  it('carries hints through bulk create into real reminders', async () => {
    const payload = samplePlanPayload();
    payload.tasks[0].scheduledDate = '2026-12-20';
    payload.tasks[0].reminderAt = future(90);

    await withServer({ provider: stubProvider(payload) }, async ({ request }) => {
      const plan = await request('/api/plan', { method: 'POST', body: { goal: 'Run a 10K' } });

      const bulk = await request('/api/tasks/bulk', {
        method: 'POST',
        body: {
          tasks: plan.json.tasks.map((task) => ({
            clientRef: task.id,
            title: task.title,
            scheduledDate: task.scheduledDate,
            reminderAt: task.reminderAt,
            dependsOn: task.dependsOn,
          })),
        },
      });

      assert.equal(bulk.status, 201);
      const first = bulk.json.tasks.find((task) => task.title === 'Choose a training plan');
      assert.equal(first.scheduledDate, '2026-12-20');

      const reminders = (await request('/api/reminders')).json.reminders;
      assert.equal(reminders.length, 1);
      assert.equal(reminders[0].taskId, first.id);
    });
  });
});
