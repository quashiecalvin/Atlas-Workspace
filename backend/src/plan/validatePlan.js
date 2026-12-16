/**
 * Server-side validation of provider output.
 *
 * Nothing reaches the client that has not passed through here. The function
 * never throws and never repairs plan *content* — it either accepts the plan
 * (normalizing only the `order` index) or reports why it was rejected, and the
 * caller turns that into a retry or a 503. A rejected plan is never partially
 * returned.
 *
 * @returns {{ok: true, tasks: PlanTask[]} | {ok: false, reason: string}}
 */

import { isLocalDate } from '../migrate.js';

const PRIORITIES = new Set(['low', 'medium', 'high']);
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

export const LIMITS = Object.freeze({
  MIN_TASKS: 3,
  MAX_TASKS: 12,
  MAX_ID: 64,
  MAX_TITLE: 200,
  MAX_DESCRIPTION: 2000,
  MIN_DURATION: 1,
  MAX_DURATION: 1440,
});

const REQUIRED_FIELDS = [
  'id',
  'title',
  'description',
  'durationMinutes',
  'priority',
  'order',
  'dependsOn',
];

/** Optional scheduling hints. Absent is fine; present must be valid or null. */
const SCHEDULING_FIELDS = ['scheduledDate', 'reminderAt'];

const reject = (reason) => ({ ok: false, reason });

export function validatePlanTasks(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return reject('response was not a JSON object');
  }
  if (!Array.isArray(raw.tasks)) {
    return reject('"tasks" was missing or not an array');
  }

  const { tasks } = raw;
  if (tasks.length < LIMITS.MIN_TASKS || tasks.length > LIMITS.MAX_TASKS) {
    return reject(
      `expected ${LIMITS.MIN_TASKS}-${LIMITS.MAX_TASKS} tasks, received ${tasks.length}`,
    );
  }

  const normalized = [];
  const seenIds = new Set();
  const seenOrders = new Set();

  for (const [index, task] of tasks.entries()) {
    const at = `task[${index}]`;

    if (task === null || typeof task !== 'object' || Array.isArray(task)) {
      return reject(`${at} was not an object`);
    }
    for (const field of REQUIRED_FIELDS) {
      if (!Object.hasOwn(task, field)) return reject(`${at} is missing "${field}"`);
    }

    // id
    if (typeof task.id !== 'string') return reject(`${at}.id was not a string`);
    const id = task.id.trim();
    if (id === '' || id.length > LIMITS.MAX_ID || !ID_PATTERN.test(id)) {
      return reject(`${at}.id is not a valid identifier`);
    }
    if (seenIds.has(id)) return reject(`${at}.id "${id}" is duplicated`);
    seenIds.add(id);

    // title
    if (typeof task.title !== 'string') return reject(`${at}.title was not a string`);
    const title = task.title.trim();
    if (title === '') return reject(`${at}.title was empty`);
    if (title.length > LIMITS.MAX_TITLE) {
      return reject(`${at}.title exceeded ${LIMITS.MAX_TITLE} characters`);
    }

    // description — required, but may legitimately be an empty string
    if (typeof task.description !== 'string') {
      return reject(`${at}.description was not a string`);
    }
    const description = task.description.trim();
    if (description.length > LIMITS.MAX_DESCRIPTION) {
      return reject(`${at}.description exceeded ${LIMITS.MAX_DESCRIPTION} characters`);
    }

    // durationMinutes
    if (!Number.isInteger(task.durationMinutes)) {
      return reject(`${at}.durationMinutes was not an integer`);
    }
    if (
      task.durationMinutes < LIMITS.MIN_DURATION ||
      task.durationMinutes > LIMITS.MAX_DURATION
    ) {
      return reject(
        `${at}.durationMinutes must be between ${LIMITS.MIN_DURATION} and ${LIMITS.MAX_DURATION}`,
      );
    }

    // priority
    if (!PRIORITIES.has(task.priority)) {
      return reject(`${at}.priority "${task.priority}" is not low|medium|high`);
    }

    // order — unique positive integer; renumbered to 1..N below
    if (!Number.isInteger(task.order) || task.order < 1) {
      return reject(`${at}.order was not a positive integer`);
    }
    if (seenOrders.has(task.order)) return reject(`${at}.order ${task.order} is duplicated`);
    seenOrders.add(task.order);

    // dependsOn — contents checked once every id is known
    if (!Array.isArray(task.dependsOn)) {
      return reject(`${at}.dependsOn was not an array`);
    }
    if (task.dependsOn.some((dep) => typeof dep !== 'string')) {
      return reject(`${at}.dependsOn contained a non-string entry`);
    }
    const dependsOn = task.dependsOn.map((dep) => dep.trim());
    if (new Set(dependsOn).size !== dependsOn.length) {
      return reject(`${at}.dependsOn contained duplicates`);
    }

    const scheduling = validateSchedulingFields(task, at);
    if (scheduling.reason) return reject(scheduling.reason);

    normalized.push({
      id,
      title,
      description,
      durationMinutes: task.durationMinutes,
      priority: task.priority,
      order: task.order,
      dependsOn,
      ...scheduling.value,
    });
  }

  // Sort by the provider's order, then renumber to a contiguous 1..N. This only
  // reindexes; it never reorders relative to what the provider asked for, and
  // dependencies are by id, so they are unaffected.
  normalized.sort((a, b) => a.order - b.order);
  const positionById = new Map();
  normalized.forEach((task, index) => {
    task.order = index + 1;
    positionById.set(task.id, task.order);
  });

  // Dependencies must reference an in-plan task, never the task itself, and
  // only a strictly earlier one. That also makes cycles impossible by
  // construction, so the plan is guaranteed acyclic.
  for (const task of normalized) {
    for (const dep of task.dependsOn) {
      if (!positionById.has(dep)) {
        return reject(`task "${task.id}" depends on unknown task "${dep}"`);
      }
      if (dep === task.id) {
        return reject(`task "${task.id}" depends on itself`);
      }
      if (positionById.get(dep) >= task.order) {
        return reject(
          `task "${task.id}" (order ${task.order}) depends on "${dep}" (order ${positionById.get(
            dep,
          )}), which is not earlier`,
        );
      }
    }
  }

  return { ok: true, tasks: normalized };
}

/**
 * Validates provider-supplied scheduling hints.
 *
 * Both fields are always returned, defaulting to null, so the shape is
 * predictable. A date the provider invented in the wrong format, or a reminder
 * already in the past, is unusable output rather than something to silently
 * discard — the caller turns that into a retry and then a 503.
 *
 * @returns {{value: object} | {reason: string}}
 */
export function validateSchedulingFields(source, at) {
  const value = { scheduledDate: null, reminderAt: null };

  if (source.scheduledDate !== undefined && source.scheduledDate !== null && source.scheduledDate !== '') {
    if (!isLocalDate(source.scheduledDate)) {
      return { reason: `${at}.scheduledDate is not a real YYYY-MM-DD date` };
    }
    value.scheduledDate = source.scheduledDate;
  }

  if (source.reminderAt !== undefined && source.reminderAt !== null && source.reminderAt !== '') {
    if (typeof source.reminderAt !== 'string') {
      return { reason: `${at}.reminderAt was not a string or null` };
    }
    const parsed = Date.parse(source.reminderAt);
    if (Number.isNaN(parsed)) {
      return { reason: `${at}.reminderAt is not a valid ISO-8601 instant` };
    }
    if (parsed < Date.now()) {
      return { reason: `${at}.reminderAt is in the past` };
    }
    value.reminderAt = new Date(parsed).toISOString();
  }

  return { value };
}

/**
 * @typedef {object} PlanTask
 * @property {string} id
 * @property {string} title
 * @property {string} description
 * @property {number} durationMinutes
 * @property {'low'|'medium'|'high'} priority
 * @property {number} order
 * @property {string[]} dependsOn
 */
