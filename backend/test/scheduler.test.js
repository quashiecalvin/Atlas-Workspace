import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  DEFAULT_TASK_MINUTES,
  ENERGY_CAPACITY,
  LOW_ENERGY_TASK_CAP_MINUTES,
  UNSCHEDULED_REASONS,
  proposeDailyPlan,
  zonedTimeToInstant,
} from '../src/scheduler.js';

let counter = 0;
function task(overrides = {}) {
  counter += 1;
  return {
    id: overrides.id ?? `task-${counter}`,
    title: overrides.title ?? `Task ${counter}`,
    completed: false,
    createdAt: overrides.createdAt ?? `2026-12-01T00:00:${String(counter).padStart(2, '0')}.000Z`,
    updatedAt: '2026-12-01T00:00:00.000Z',
    description: '',
    priority: 'medium',
    durationMinutes: null,
    dueAt: null,
    dependsOn: [],
    goalId: null,
    projectId: null,
    completedAt: null,
    postponedCount: 0,
    ...overrides,
  };
}

const baseInput = {
  localDate: '2026-12-16',
  timeZone: 'UTC',
  availableMinutes: 240,
  startTime: '09:00',
  breakMinutes: 0,
  energyLevel: 'high',
};

const propose = (tasks, overrides = {}) =>
  proposeDailyPlan({ tasks, ...baseInput, ...overrides });

const reasonFor = (unscheduled, id) => unscheduled.find((entry) => entry.taskId === id)?.reason;

describe('proposeDailyPlan — determinism and purity', () => {
  it('returns an identical proposal for identical input', () => {
    const tasks = [
      task({ id: 'a', durationMinutes: 30 }),
      task({ id: 'b', durationMinutes: 45, priority: 'high' }),
      task({ id: 'c', durationMinutes: 15, dueAt: '2026-12-16T18:00:00.000Z' }),
    ];

    const first = propose(tasks);
    const second = propose(tasks);
    assert.deepEqual(first, second);
  });

  it('does not mutate the tasks it is given', () => {
    const tasks = [task({ id: 'a', durationMinutes: 30 })];
    const before = structuredClone(tasks);
    propose(tasks);
    assert.deepEqual(tasks, before);
  });

  it('echoes the planning inputs and assigns contiguous 1..N order', () => {
    const tasks = [task({ durationMinutes: 30 }), task({ durationMinutes: 30 })];
    const { proposal } = propose(tasks);

    assert.equal(proposal.localDate, '2026-12-16');
    assert.equal(proposal.timeZone, 'UTC');
    assert.equal(proposal.availableMinutes, 240);
    assert.equal(proposal.startTime, '09:00');
    assert.deepEqual(
      proposal.items.map((item) => item.order),
      [1, 2],
    );
  });
});

describe('proposeDailyPlan — eligibility', () => {
  it('ignores completed tasks entirely', () => {
    const done = task({ id: 'done', completed: true });
    const open = task({ id: 'open' });
    const { proposal, unscheduled } = propose([done, open]);

    assert.deepEqual(
      proposal.items.map((item) => item.taskId),
      ['open'],
    );
    assert.equal(unscheduled.length, 0, 'a completed task is not reported as unscheduled');
  });

  it('blocks a task whose dependency is still open', () => {
    const blocker = task({ id: 'blocker' });
    const blocked = task({ id: 'blocked', dependsOn: ['blocker'] });
    const { proposal, unscheduled } = propose([blocker, blocked]);

    assert.deepEqual(
      proposal.items.map((item) => item.taskId),
      ['blocker'],
    );
    assert.equal(reasonFor(unscheduled, 'blocked'), UNSCHEDULED_REASONS.BLOCKED);
  });

  it('schedules a task whose dependency is already completed', () => {
    const done = task({ id: 'done', completed: true });
    const ready = task({ id: 'ready', dependsOn: ['done'] });
    const { proposal, unscheduled } = propose([done, ready]);

    assert.deepEqual(
      proposal.items.map((item) => item.taskId),
      ['ready'],
    );
    assert.equal(unscheduled.length, 0);
  });

  it('blocks a task with any unmet dependency, even if others are met', () => {
    const done = task({ id: 'done', completed: true });
    const open = task({ id: 'open' });
    const blocked = task({ id: 'blocked', dependsOn: ['done', 'open'] });
    const { unscheduled } = propose([done, open, blocked]);

    assert.equal(reasonFor(unscheduled, 'blocked'), UNSCHEDULED_REASONS.BLOCKED);
  });
});

describe('proposeDailyPlan — ordering', () => {
  it('puts work due today or overdue first', () => {
    const later = task({ id: 'later', priority: 'high', durationMinutes: 30 });
    const dueToday = task({
      id: 'due-today',
      priority: 'low',
      durationMinutes: 30,
      dueAt: '2026-12-16T20:00:00.000Z',
    });
    const overdue = task({
      id: 'overdue',
      priority: 'low',
      durationMinutes: 30,
      dueAt: '2026-12-10T09:00:00.000Z',
    });

    const { proposal } = propose([later, dueToday, overdue]);
    assert.deepEqual(proposal.items.map((item) => item.taskId), [
      'overdue',
      'due-today',
      'later',
    ]);
  });

  it('orders by priority once urgency ties', () => {
    const low = task({ id: 'low', priority: 'low', durationMinutes: 30 });
    const high = task({ id: 'high', priority: 'high', durationMinutes: 30 });
    const medium = task({ id: 'medium', priority: 'medium', durationMinutes: 30 });

    const { proposal } = propose([low, high, medium]);
    assert.deepEqual(proposal.items.map((item) => item.taskId), ['high', 'medium', 'low']);
  });

  it('prefers shorter work on a low-energy day and longer on a high-energy day', () => {
    const short = task({ id: 'short', durationMinutes: 15 });
    const long = task({ id: 'long', durationMinutes: 45 });

    const high = propose([short, long], { energyLevel: 'high' });
    assert.deepEqual(high.proposal.items.map((i) => i.taskId), ['long', 'short']);

    const low = propose([short, long], { energyLevel: 'low', availableMinutes: 240 });
    assert.deepEqual(low.proposal.items.map((i) => i.taskId), ['short', 'long']);
  });

  it('breaks remaining ties by creation time then id', () => {
    const older = task({ id: 'b', durationMinutes: 30, createdAt: '2026-12-01T00:00:00.000Z' });
    const newer = task({ id: 'a', durationMinutes: 30, createdAt: '2026-12-02T00:00:00.000Z' });

    const { proposal } = propose([newer, older]);
    assert.deepEqual(proposal.items.map((i) => i.taskId), ['b', 'a']);
  });
});

describe('proposeDailyPlan — capacity and time', () => {
  it('treats a task with no estimate as the default duration', () => {
    const { proposal } = propose([task({ id: 'a' })]);
    const [item] = proposal.items;
    const minutes = (Date.parse(item.endAt) - Date.parse(item.startAt)) / 60_000;
    assert.equal(minutes, DEFAULT_TASK_MINUTES);
  });

  it('starts at the requested local time in the requested zone', () => {
    const { proposal } = propose([task({ durationMinutes: 30 })], {
      timeZone: 'Europe/Berlin',
      startTime: '09:00',
    });
    // 09:00 Berlin in December is UTC+1, so 08:00Z.
    assert.equal(proposal.items[0].startAt, '2026-12-16T08:00:00.000Z');
  });

  it('fills to the energy-adjusted capacity and reports the rest', () => {
    const tasks = Array.from({ length: 6 }, (unused, i) =>
      task({ id: `t${i}`, durationMinutes: 60 }),
    );
    const { proposal, unscheduled } = propose(tasks, {
      availableMinutes: 240,
      energyLevel: 'medium',
    });

    // 240 * 0.85 = 204 minutes of capacity, so three 60-minute tasks fit.
    const capacity = Math.floor(240 * ENERGY_CAPACITY.medium);
    assert.equal(proposal.items.length, Math.floor(capacity / 60));
    assert.equal(unscheduled.length, 6 - proposal.items.length);
    for (const entry of unscheduled) {
      assert.equal(entry.reason, UNSCHEDULED_REASONS.NO_TIME);
    }
  });

  it('skips work that is too long for a low-energy day', () => {
    const long = task({ id: 'long', durationMinutes: LOW_ENERGY_TASK_CAP_MINUTES + 1 });
    const short = task({ id: 'short', durationMinutes: 20 });

    const { proposal, unscheduled } = propose([long, short], { energyLevel: 'low' });
    assert.deepEqual(proposal.items.map((i) => i.taskId), ['short']);
    assert.equal(reasonFor(unscheduled, 'long'), UNSCHEDULED_REASONS.TOO_LONG);
  });

  it('inserts breaks between tasks but not before the first', () => {
    const tasks = [
      task({ id: 'a', durationMinutes: 30 }),
      task({ id: 'b', durationMinutes: 30 }),
    ];
    const { proposal } = propose(tasks, { breakMinutes: 15 });

    assert.equal(proposal.items[0].startAt, '2026-12-16T09:00:00.000Z');
    assert.equal(proposal.items[0].endAt, '2026-12-16T09:30:00.000Z');
    // 15-minute break, so the second task starts at 09:45 rather than 09:30.
    assert.equal(proposal.items[1].startAt, '2026-12-16T09:45:00.000Z');
    assert.equal(proposal.items[1].endAt, '2026-12-16T10:15:00.000Z');
  });

  it('counts break time against capacity', () => {
    const tasks = [
      task({ id: 'a', durationMinutes: 50 }),
      task({ id: 'b', durationMinutes: 50 }),
    ];
    // 50 + 20 + 50 = 120 > 110, so only the first fits.
    const { proposal, unscheduled } = propose(tasks, {
      availableMinutes: 110,
      breakMinutes: 20,
      energyLevel: 'high',
    });

    assert.equal(proposal.items.length, 1);
    assert.equal(reasonFor(unscheduled, 'b'), UNSCHEDULED_REASONS.NO_TIME);
  });

  it('never overlaps two scheduled items', () => {
    const tasks = Array.from({ length: 5 }, (unused, i) =>
      task({ id: `t${i}`, durationMinutes: 20 }),
    );
    const { proposal } = propose(tasks, { breakMinutes: 5 });

    for (let i = 1; i < proposal.items.length; i += 1) {
      assert.ok(
        Date.parse(proposal.items[i].startAt) >= Date.parse(proposal.items[i - 1].endAt),
        'items must not overlap',
      );
    }
  });

  it('returns an empty plan rather than failing when nothing is eligible', () => {
    const { proposal, unscheduled } = propose([task({ completed: true })]);
    assert.deepEqual(proposal.items, []);
    assert.deepEqual(unscheduled, []);
  });
});

describe('zonedTimeToInstant', () => {
  it('resolves a wall-clock time to the right UTC instant', () => {
    assert.equal(zonedTimeToInstant('2026-12-16', '09:00', 'UTC'), '2026-12-16T09:00:00.000Z');
    assert.equal(
      zonedTimeToInstant('2026-12-16', '09:00', 'Europe/Berlin'),
      '2026-12-16T08:00:00.000Z',
    );
    assert.equal(
      zonedTimeToInstant('2026-07-16', '09:00', 'Europe/Berlin'),
      '2026-07-16T07:00:00.000Z',
    );
  });

  it('handles a day that crosses a DST transition', () => {
    // Clocks go forward in Europe/Berlin on 2026-03-29; 09:00 local is 07:00Z.
    assert.equal(
      zonedTimeToInstant('2026-03-29', '09:00', 'Europe/Berlin'),
      '2026-03-29T07:00:00.000Z',
    );
  });
});
