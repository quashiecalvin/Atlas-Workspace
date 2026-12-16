import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { validatePlanTasks } from '../src/plan/validatePlan.js';
import { samplePlanPayload } from './helpers.js';

/** Replaces one field on one task of an otherwise valid payload. */
function withTaskField(index, field, value) {
  const payload = samplePlanPayload();
  payload.tasks[index][field] = value;
  return payload;
}

function expectRejected(payload, pattern) {
  const result = validatePlanTasks(payload);
  assert.equal(result.ok, false, 'expected the payload to be rejected');
  assert.equal(typeof result.reason, 'string');
  if (pattern) assert.match(result.reason, pattern);
  return result;
}

describe('validatePlanTasks — accepts valid output', () => {
  it('accepts a well-formed plan and returns exactly the contract fields', () => {
    const result = validatePlanTasks(samplePlanPayload());
    assert.equal(result.ok, true);
    assert.equal(result.tasks.length, 3);

    for (const task of result.tasks) {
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
  });

  it('accepts an empty description', () => {
    const result = validatePlanTasks(withTaskField(0, 'description', ''));
    assert.equal(result.ok, true);
    assert.equal(result.tasks[0].description, '');
  });

  it('accepts the boundary task counts of 3 and 12', () => {
    for (const count of [3, 12]) {
      const tasks = Array.from({ length: count }, (unused, i) => ({
        id: `step-${i + 1}`,
        title: `Task ${i + 1}`,
        description: '',
        durationMinutes: 15,
        priority: 'low',
        order: i + 1,
        dependsOn: [],
      }));
      const result = validatePlanTasks({ tasks });
      assert.equal(result.ok, true, `count ${count} should be accepted`);
      assert.equal(result.tasks.length, count);
    }
  });

  it('accepts the duration boundaries of 1 and 1440', () => {
    for (const duration of [1, 1440]) {
      const result = validatePlanTasks(withTaskField(0, 'durationMinutes', duration));
      assert.equal(result.ok, true, `duration ${duration} should be accepted`);
    }
  });

  it('trims titles and descriptions', () => {
    const payload = samplePlanPayload();
    payload.tasks[0].title = '  Padded title  ';
    payload.tasks[0].description = '  padded body  ';
    const result = validatePlanTasks(payload);
    assert.equal(result.ok, true);
    assert.equal(result.tasks[0].title, 'Padded title');
    assert.equal(result.tasks[0].description, 'padded body');
  });
});

describe('validatePlanTasks — ordering', () => {
  it('sorts by order and returns a contiguous 1..N', () => {
    const payload = samplePlanPayload();
    // Provider emits them shuffled, with a gap.
    payload.tasks[0].order = 5;
    payload.tasks[1].order = 9;
    payload.tasks[2].order = 20;
    payload.tasks.reverse();

    const result = validatePlanTasks(payload);
    assert.equal(result.ok, true);
    assert.deepEqual(
      result.tasks.map((t) => t.order),
      [1, 2, 3],
    );
    assert.deepEqual(
      result.tasks.map((t) => t.id),
      ['step-1', 'step-2', 'step-3'],
    );
  });

  it('rejects a duplicated order', () => {
    expectRejected(withTaskField(1, 'order', 1), /order 1 is duplicated/);
  });

  it('rejects a non-integer or non-positive order', () => {
    expectRejected(withTaskField(0, 'order', 0), /positive integer/);
    expectRejected(withTaskField(0, 'order', 1.5), /positive integer/);
    expectRejected(withTaskField(0, 'order', '1'), /positive integer/);
  });
});

describe('validatePlanTasks — dependencies', () => {
  it('rejects a dependency on an unknown id', () => {
    expectRejected(withTaskField(1, 'dependsOn', ['nope']), /unknown task "nope"/);
  });

  it('rejects a self-dependency', () => {
    expectRejected(withTaskField(1, 'dependsOn', ['step-2']), /not earlier|depends on itself/);
  });

  it('rejects a forward dependency', () => {
    expectRejected(withTaskField(0, 'dependsOn', ['step-3']), /not earlier/);
  });

  it('rejects duplicate dependencies', () => {
    expectRejected(withTaskField(2, 'dependsOn', ['step-1', 'step-1']), /duplicates/);
  });

  it('rejects a two-task cycle, which strict lower-order ordering makes impossible', () => {
    const payload = samplePlanPayload();
    payload.tasks[0].dependsOn = ['step-2'];
    payload.tasks[1].dependsOn = ['step-1'];
    expectRejected(payload, /not earlier/);
  });

  it('rejects a non-array or non-string dependsOn', () => {
    expectRejected(withTaskField(0, 'dependsOn', 'step-1'), /not an array/);
    expectRejected(withTaskField(0, 'dependsOn', [1]), /non-string/);
  });
});

describe('validatePlanTasks — rejects malformed output', () => {
  for (const [name, payload, pattern] of [
    ['a non-object response', 'nope', /not a JSON object/],
    ['a null response', null, /not a JSON object/],
    ['an array response', [], /not a JSON object/],
    ['a missing tasks array', {}, /"tasks" was missing/],
    ['a non-array tasks field', { tasks: {} }, /"tasks" was missing/],
  ]) {
    it(`rejects ${name}`, () => expectRejected(payload, pattern));
  }

  it('rejects too few and too many tasks', () => {
    const one = samplePlanPayload();
    one.tasks = one.tasks.slice(0, 2);
    expectRejected(one, /expected 3-12 tasks, received 2/);

    const many = samplePlanPayload();
    many.tasks = Array.from({ length: 13 }, (unused, i) => ({
      id: `step-${i + 1}`,
      title: `Task ${i + 1}`,
      description: '',
      durationMinutes: 10,
      priority: 'low',
      order: i + 1,
      dependsOn: [],
    }));
    expectRejected(many, /expected 3-12 tasks, received 13/);
  });

  it('rejects a task that is not an object', () => {
    const payload = samplePlanPayload();
    payload.tasks[1] = 'nope';
    expectRejected(payload, /task\[1\] was not an object/);
  });

  it('rejects a task missing any required field', () => {
    for (const field of [
      'id',
      'title',
      'description',
      'durationMinutes',
      'priority',
      'order',
      'dependsOn',
    ]) {
      const payload = samplePlanPayload();
      delete payload.tasks[0][field];
      expectRejected(payload, new RegExp(`missing "${field}"`));
    }
  });

  it('rejects invalid ids', () => {
    expectRejected(withTaskField(0, 'id', ''), /not a valid identifier/);
    expectRejected(withTaskField(0, 'id', '-leading'), /not a valid identifier/);
    expectRejected(withTaskField(0, 'id', 'has space'), /not a valid identifier/);
    expectRejected(withTaskField(0, 'id', 'a'.repeat(65)), /not a valid identifier/);
    expectRejected(withTaskField(0, 'id', 7), /not a string/);
  });

  it('rejects a duplicated id', () => {
    expectRejected(withTaskField(1, 'id', 'step-1'), /is duplicated/);
  });

  it('rejects an empty or oversized title', () => {
    expectRejected(withTaskField(0, 'title', '   '), /title was empty/);
    expectRejected(withTaskField(0, 'title', 'x'.repeat(201)), /exceeded 200 characters/);
    expectRejected(withTaskField(0, 'title', 5), /not a string/);
  });

  it('rejects an oversized or non-string description', () => {
    expectRejected(withTaskField(0, 'description', 'x'.repeat(2001)), /exceeded 2000/);
    expectRejected(withTaskField(0, 'description', null), /not a string/);
  });

  it('rejects out-of-range or non-integer durations', () => {
    expectRejected(withTaskField(0, 'durationMinutes', 0), /between 1 and 1440/);
    expectRejected(withTaskField(0, 'durationMinutes', 1441), /between 1 and 1440/);
    expectRejected(withTaskField(0, 'durationMinutes', 30.5), /not an integer/);
    expectRejected(withTaskField(0, 'durationMinutes', '30'), /not an integer/);
  });

  it('rejects an unknown priority', () => {
    expectRejected(withTaskField(0, 'priority', 'urgent'), /is not low\|medium\|high/);
    expectRejected(withTaskField(0, 'priority', 'High'), /is not low\|medium\|high/);
  });

  it('never returns a partial plan when one task is bad', () => {
    const result = validatePlanTasks(withTaskField(2, 'priority', 'urgent'));
    assert.equal(result.ok, false);
    assert.equal(result.tasks, undefined);
  });
});
