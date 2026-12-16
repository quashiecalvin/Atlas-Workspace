/**
 * Request body and query validation.
 *
 * Each validator returns `{ value }` on success or `{ error }` with a
 * human-readable message. Task endpoints send it as `{ error }`; the newer
 * endpoints send it as `{ error, code: 'INVALID_INPUT' }`.
 */

import { isLocalDate } from './migrate.js';

const MAX_TITLE_LENGTH = 500;
const MAX_DESCRIPTION_LENGTH = 2000;
const MAX_DURATION_MINUTES = 1440;
const GOAL_MIN_LENGTH = 3;
const GOAL_MAX_LENGTH = 1000;
const CONTEXT_MAX_LENGTH = 2000;
const BRAIN_DUMP_MIN_LENGTH = 3;
const BRAIN_DUMP_MAX_LENGTH = 5000;
const MAX_BULK_TASKS = 50;
const MAX_CLIENT_REF_LENGTH = 64;
const MAX_ENTITY_TITLE_LENGTH = 200;

export const TASK_PRIORITIES = Object.freeze(['low', 'medium', 'high']);
export const ENTITY_STATUSES = Object.freeze(['active', 'archived', 'completed']);
export const FOCUS_MODES = Object.freeze(['focus', 'short-break', 'long-break', 'countdown']);
export const FOCUS_STATUSES = Object.freeze(['running', 'paused', 'completed', 'abandoned']);
export const FOCUS_ACTIONS = Object.freeze(['pause', 'resume', 'complete', 'reset']);
export const ENERGY_LEVELS = Object.freeze(['low', 'medium', 'high']);

export const REMINDER_STATUSES = Object.freeze([
  'pending',
  'delivered',
  'read',
  'snoozed',
  'dismissed',
]);
export const REMINDER_ACTIONS = Object.freeze(['claim', 'read', 'snooze', 'dismiss']);

const MAX_SNOOZE_MINUTES = 7 * 24 * 60;

const LOCAL_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const START_TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

// ---------------------------------------------------------------------------
// Primitives
// ---------------------------------------------------------------------------

function asObject(body) {
  if (body === undefined || body === null) return {};
  if (typeof body !== 'object' || Array.isArray(body)) return null;
  return body;
}

const fail = (error) => ({ error });

function trimmedString(raw, name, { min = 1, max, allowEmpty = false } = {}) {
  if (typeof raw !== 'string') return fail(`"${name}" must be a string`);
  const value = raw.trim();
  if (value === '' && !allowEmpty) return fail(`"${name}" must not be empty`);
  if (value !== '' && value.length < min) {
    return fail(`"${name}" must be at least ${min} characters`);
  }
  if (max !== undefined && value.length > max) {
    return fail(`"${name}" must be at most ${max} characters`);
  }
  return { value };
}

/** An ISO-8601 instant. Rejects date-only strings, which are ambiguous here. */
function isoInstant(raw, name) {
  if (typeof raw !== 'string') return fail(`"${name}" must be an ISO-8601 string`);
  const parsed = Date.parse(raw);
  if (Number.isNaN(parsed)) return fail(`"${name}" is not a valid ISO-8601 instant`);
  if (!raw.includes('T')) return fail(`"${name}" must include a time component`);
  return { value: new Date(parsed).toISOString() };
}

function boundedInt(raw, name, { min, max }) {
  if (!Number.isInteger(raw)) return fail(`"${name}" must be an integer`);
  if (raw < min || raw > max) return fail(`"${name}" must be between ${min} and ${max}`);
  return { value: raw };
}

function oneOf(raw, name, allowed) {
  if (!allowed.includes(raw)) {
    return fail(`"${name}" must be one of ${allowed.join(', ')}`);
  }
  return { value: raw };
}

/** A nullable id reference: a non-empty string, or null to clear it. */
function nullableId(raw, name) {
  if (raw === null) return { value: null };
  const result = trimmedString(raw, name, { max: MAX_CLIENT_REF_LENGTH });
  return result.error ? result : { value: result.value };
}

function stringArray(raw, name, { max = MAX_BULK_TASKS } = {}) {
  if (!Array.isArray(raw)) return fail(`"${name}" must be an array`);
  if (raw.length > max) return fail(`"${name}" must have at most ${max} entries`);
  const value = [];
  for (const entry of raw) {
    if (typeof entry !== 'string' || entry.trim() === '') {
      return fail(`"${name}" must contain only non-empty strings`);
    }
    value.push(entry.trim());
  }
  if (new Set(value).size !== value.length) return fail(`"${name}" must not contain duplicates`);
  return { value };
}

// ---------------------------------------------------------------------------
// Shared task field handling
// ---------------------------------------------------------------------------

/**
 * Validates the optional, additive task fields shared by create, patch and
 * bulk create. Writes accepted values into `target`.
 *
 * @returns {{error: string}|null} null when every present field is valid
 */
function collectTaskFields(obj, target, { allowCompleted = true } = {}) {
  if (Object.hasOwn(obj, 'description')) {
    const result = trimmedString(obj.description, 'description', {
      max: MAX_DESCRIPTION_LENGTH,
      allowEmpty: true,
    });
    if (result.error) return result;
    target.description = result.value;
  }

  if (Object.hasOwn(obj, 'priority')) {
    const result = oneOf(obj.priority, 'priority', TASK_PRIORITIES);
    if (result.error) return result;
    target.priority = result.value;
  }

  if (Object.hasOwn(obj, 'durationMinutes')) {
    if (obj.durationMinutes === null) {
      target.durationMinutes = null;
    } else {
      const result = boundedInt(obj.durationMinutes, 'durationMinutes', {
        min: 1,
        max: MAX_DURATION_MINUTES,
      });
      if (result.error) return result;
      target.durationMinutes = result.value;
    }
  }

  if (Object.hasOwn(obj, 'dueAt')) {
    if (obj.dueAt === null) {
      target.dueAt = null;
    } else {
      const result = isoInstant(obj.dueAt, 'dueAt');
      if (result.error) return result;
      target.dueAt = result.value;
    }
  }

  if (Object.hasOwn(obj, 'dependsOn')) {
    const result = stringArray(obj.dependsOn, 'dependsOn');
    if (result.error) return result;
    target.dependsOn = result.value;
  }

  for (const field of ['goalId', 'projectId']) {
    if (!Object.hasOwn(obj, field)) continue;
    const result = nullableId(obj[field], field);
    if (result.error) return result;
    target[field] = result.value;
  }

  if (Object.hasOwn(obj, 'scheduledDate')) {
    if (obj.scheduledDate === null) {
      target.scheduledDate = null;
    } else {
      if (!isLocalDate(obj.scheduledDate)) {
        return fail('"scheduledDate" must be a real YYYY-MM-DD calendar date');
      }
      target.scheduledDate = obj.scheduledDate;
    }
  }

  if (Object.hasOwn(obj, 'reminderAt')) {
    if (obj.reminderAt === null) {
      target.reminderAt = null;
    } else {
      const result = isoInstant(obj.reminderAt, 'reminderAt');
      if (result.error) return result;
      target.reminderAt = result.value;
    }
  }

  if (allowCompleted && Object.hasOwn(obj, 'completed')) {
    if (typeof obj.completed !== 'boolean') return fail('"completed" must be a boolean');
    target.completed = obj.completed;
  }

  return null;
}

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

/**
 * POST /api/tasks — requires `title`; every additive field is optional.
 */
export function validateCreate(body) {
  const obj = asObject(body);
  if (obj === null) return fail('Request body must be a JSON object');

  if (!Object.hasOwn(obj, 'title')) return fail('"title" is required');
  const title = trimmedString(obj.title, 'title', { max: MAX_TITLE_LENGTH });
  if (title.error) return title;

  const value = { title: title.value };
  const invalid = collectTaskFields(obj, value);
  if (invalid) return invalid;

  return { value };
}

/**
 * PATCH /api/tasks/:id — every field optional, but at least one updatable
 * field must be present so the request has something to apply.
 */
export function validateUpdate(body) {
  const obj = asObject(body);
  if (obj === null) return fail('Request body must be a JSON object');

  const value = {};

  if (Object.hasOwn(obj, 'title')) {
    const title = trimmedString(obj.title, 'title', { max: MAX_TITLE_LENGTH });
    if (title.error) return title;
    value.title = title.value;
  }

  const invalid = collectTaskFields(obj, value);
  if (invalid) return invalid;

  if (Object.hasOwn(obj, 'postpone')) {
    if (obj.postpone !== true) {
      return fail('"postpone" may only be true');
    }
    value.postpone = true;
  }

  if (Object.keys(value).length === 0) {
    return fail(
      'Provide at least one of title, completed, description, priority, durationMinutes, dueAt, dependsOn, goalId, projectId or postpone',
    );
  }

  return { value };
}

/**
 * POST /api/tasks/bulk — confirmed creation of reviewed proposals.
 *
 * `clientRef` is optional and unique within the batch; a `dependsOn` entry may
 * name either a clientRef in this batch or an existing task id. Reference
 * resolution happens in the store, which validates the whole graph before
 * writing anything.
 */
export function validateBulkCreate(body) {
  const obj = asObject(body);
  if (obj === null) return fail('Request body must be a JSON object');

  if (!Array.isArray(obj.tasks)) return fail('"tasks" must be an array');
  if (obj.tasks.length === 0) return fail('"tasks" must not be empty');
  if (obj.tasks.length > MAX_BULK_TASKS) {
    return fail(`"tasks" must have at most ${MAX_BULK_TASKS} entries`);
  }

  const seenRefs = new Set();
  const value = [];

  for (const [index, raw] of obj.tasks.entries()) {
    const item = asObject(raw);
    if (item === null || raw === undefined) {
      return fail(`tasks[${index}] must be an object`);
    }

    if (!Object.hasOwn(item, 'title')) return fail(`tasks[${index}]."title" is required`);
    const title = trimmedString(item.title, `tasks[${index}].title`, { max: MAX_TITLE_LENGTH });
    if (title.error) return title;

    const entry = { title: title.value };

    if (Object.hasOwn(item, 'clientRef')) {
      const ref = trimmedString(item.clientRef, `tasks[${index}].clientRef`, {
        max: MAX_CLIENT_REF_LENGTH,
      });
      if (ref.error) return ref;
      if (seenRefs.has(ref.value)) {
        return fail(`tasks[${index}].clientRef "${ref.value}" is duplicated`);
      }
      seenRefs.add(ref.value);
      entry.clientRef = ref.value;
    }

    const invalid = collectTaskFields(item, entry, { allowCompleted: false });
    if (invalid) return fail(invalid.error.replace(/^"/, `tasks[${index}]."`));

    value.push(entry);
  }

  return { value };
}

// ---------------------------------------------------------------------------
// AI endpoints
// ---------------------------------------------------------------------------

/** POST /api/plan — goal decomposition. */
export function validatePlanRequest(body) {
  const obj = asObject(body);
  if (obj === null) return fail('Request body must be a JSON object');

  if (!Object.hasOwn(obj, 'goal')) return fail('"goal" is required');
  const goal = trimmedString(obj.goal, 'goal', { min: GOAL_MIN_LENGTH, max: GOAL_MAX_LENGTH });
  if (goal.error) return goal;

  const value = { goal: goal.value };

  if (Object.hasOwn(obj, 'context') && obj.context !== null && obj.context !== undefined) {
    const context = trimmedString(obj.context, 'context', {
      max: CONTEXT_MAX_LENGTH,
      allowEmpty: true,
    });
    if (context.error) return context;
    if (context.value !== '') value.context = context.value;
  }

  return { value };
}

/** POST /api/brain-dump — unstructured text to reviewable suggestions. */
export function validateBrainDumpRequest(body) {
  const obj = asObject(body);
  if (obj === null) return fail('Request body must be a JSON object');

  if (!Object.hasOwn(obj, 'text')) return fail('"text" is required');
  const text = trimmedString(obj.text, 'text', {
    min: BRAIN_DUMP_MIN_LENGTH,
    max: BRAIN_DUMP_MAX_LENGTH,
  });
  if (text.error) return text;

  const value = { text: text.value };

  if (Object.hasOwn(obj, 'context') && obj.context !== null && obj.context !== undefined) {
    const context = trimmedString(obj.context, 'context', {
      max: CONTEXT_MAX_LENGTH,
      allowEmpty: true,
    });
    if (context.error) return context;
    if (context.value !== '') value.context = context.value;
  }

  return { value };
}

// ---------------------------------------------------------------------------
// Goals and projects
// ---------------------------------------------------------------------------

function validateEntityBody(body, { requireTitle, withGoalId }) {
  const obj = asObject(body);
  if (obj === null) return fail('Request body must be a JSON object');

  const value = {};

  if (requireTitle && !Object.hasOwn(obj, 'title')) return fail('"title" is required');
  if (Object.hasOwn(obj, 'title')) {
    const title = trimmedString(obj.title, 'title', { max: MAX_ENTITY_TITLE_LENGTH });
    if (title.error) return title;
    value.title = title.value;
  }

  if (Object.hasOwn(obj, 'description')) {
    const description = trimmedString(obj.description, 'description', {
      max: MAX_DESCRIPTION_LENGTH,
      allowEmpty: true,
    });
    if (description.error) return description;
    value.description = description.value;
  }

  if (Object.hasOwn(obj, 'status')) {
    const status = oneOf(obj.status, 'status', ENTITY_STATUSES);
    if (status.error) return status;
    value.status = status.value;
  }

  if (withGoalId && Object.hasOwn(obj, 'goalId')) {
    const goalId = nullableId(obj.goalId, 'goalId');
    if (goalId.error) return goalId;
    value.goalId = goalId.value;
  }

  if (!requireTitle && Object.keys(value).length === 0) {
    return fail(
      withGoalId
        ? 'Provide at least one of title, description, status or goalId'
        : 'Provide at least one of title, description or status',
    );
  }

  return { value };
}

export const validateGoalCreate = (body) =>
  validateEntityBody(body, { requireTitle: true, withGoalId: false });
export const validateGoalUpdate = (body) =>
  validateEntityBody(body, { requireTitle: false, withGoalId: false });
export const validateProjectCreate = (body) =>
  validateEntityBody(body, { requireTitle: true, withGoalId: true });
export const validateProjectUpdate = (body) =>
  validateEntityBody(body, { requireTitle: false, withGoalId: true });

// ---------------------------------------------------------------------------
// Daily plans
// ---------------------------------------------------------------------------

/** POST /api/daily-plans/propose — deterministic, ephemeral. */
export function validateProposeRequest(body) {
  const obj = asObject(body);
  if (obj === null) return fail('Request body must be a JSON object');

  for (const field of ['localDate', 'timeZone', 'availableMinutes', 'startTime']) {
    if (!Object.hasOwn(obj, field)) return fail(`"${field}" is required`);
  }

  if (typeof obj.localDate !== 'string' || !LOCAL_DATE_PATTERN.test(obj.localDate)) {
    return fail('"localDate" must be a YYYY-MM-DD date');
  }
  const timeZone = trimmedString(obj.timeZone, 'timeZone', { max: 64 });
  if (timeZone.error) return timeZone;
  if (!isKnownTimeZone(timeZone.value)) {
    return fail('"timeZone" must be a valid IANA time zone');
  }

  const availableMinutes = boundedInt(obj.availableMinutes, 'availableMinutes', {
    min: 1,
    max: MAX_DURATION_MINUTES,
  });
  if (availableMinutes.error) return availableMinutes;

  if (typeof obj.startTime !== 'string' || !START_TIME_PATTERN.test(obj.startTime)) {
    return fail('"startTime" must be a HH:MM time');
  }

  const value = {
    localDate: obj.localDate,
    timeZone: timeZone.value,
    availableMinutes: availableMinutes.value,
    startTime: obj.startTime,
    breakMinutes: 0,
    energyLevel: 'medium',
  };

  if (Object.hasOwn(obj, 'breakMinutes')) {
    const breakMinutes = boundedInt(obj.breakMinutes, 'breakMinutes', { min: 0, max: 120 });
    if (breakMinutes.error) return breakMinutes;
    value.breakMinutes = breakMinutes.value;
  }

  if (Object.hasOwn(obj, 'energyLevel')) {
    const energyLevel = oneOf(obj.energyLevel, 'energyLevel', ENERGY_LEVELS);
    if (energyLevel.error) return energyLevel;
    value.energyLevel = energyLevel.value;
  }

  if (Object.hasOwn(obj, 'existingPlanId') && obj.existingPlanId !== null) {
    const existingPlanId = trimmedString(obj.existingPlanId, 'existingPlanId', { max: 64 });
    if (existingPlanId.error) return existingPlanId;
    value.existingPlanId = existingPlanId.value;
  }

  return { value };
}

/**
 * PUT /api/daily-plans/:localDate — confirmed save of a reviewed proposal.
 * `expectedRevision` 0 creates; any other value must match the stored revision.
 */
export function validatePlanSave(body) {
  const obj = asObject(body);
  if (obj === null) return fail('Request body must be a JSON object');

  if (!Object.hasOwn(obj, 'expectedRevision')) return fail('"expectedRevision" is required');
  const expectedRevision = boundedInt(obj.expectedRevision, 'expectedRevision', {
    min: 0,
    max: Number.MAX_SAFE_INTEGER,
  });
  if (expectedRevision.error) return expectedRevision;

  const proposal = asObject(obj.proposal);
  if (proposal === null || !Object.hasOwn(obj, 'proposal')) {
    return fail('"proposal" must be an object');
  }

  const required = ['availableMinutes', 'startTime', 'items'];
  for (const field of required) {
    if (!Object.hasOwn(proposal, field)) return fail(`"proposal.${field}" is required`);
  }
  if (!Array.isArray(proposal.items)) return fail('"proposal.items" must be an array');

  const items = [];
  for (const [index, raw] of proposal.items.entries()) {
    const item = asObject(raw);
    if (item === null) return fail(`proposal.items[${index}] must be an object`);

    const taskId = trimmedString(item.taskId, `proposal.items[${index}].taskId`, { max: 64 });
    if (taskId.error) return taskId;

    const startAt = isoInstant(item.startAt, `proposal.items[${index}].startAt`);
    if (startAt.error) return startAt;
    const endAt = isoInstant(item.endAt, `proposal.items[${index}].endAt`);
    if (endAt.error) return endAt;
    if (Date.parse(endAt.value) <= Date.parse(startAt.value)) {
      return fail(`proposal.items[${index}].endAt must be after startAt`);
    }

    const order = boundedInt(item.order, `proposal.items[${index}].order`, { min: 1, max: 500 });
    if (order.error) return order;

    items.push({ taskId: taskId.value, startAt: startAt.value, endAt: endAt.value, order: order.value });
  }

  const availableMinutes = boundedInt(proposal.availableMinutes, 'proposal.availableMinutes', {
    min: 1,
    max: MAX_DURATION_MINUTES,
  });
  if (availableMinutes.error) return availableMinutes;

  if (typeof proposal.startTime !== 'string' || !START_TIME_PATTERN.test(proposal.startTime)) {
    return fail('"proposal.startTime" must be a HH:MM time');
  }

  const value = {
    expectedRevision: expectedRevision.value,
    proposal: {
      availableMinutes: availableMinutes.value,
      startTime: proposal.startTime,
      breakMinutes: 0,
      energyLevel: 'medium',
      timeZone: null,
      items,
    },
  };

  if (Object.hasOwn(proposal, 'breakMinutes')) {
    const breakMinutes = boundedInt(proposal.breakMinutes, 'proposal.breakMinutes', {
      min: 0,
      max: 120,
    });
    if (breakMinutes.error) return breakMinutes;
    value.proposal.breakMinutes = breakMinutes.value;
  }
  if (Object.hasOwn(proposal, 'energyLevel')) {
    const energyLevel = oneOf(proposal.energyLevel, 'proposal.energyLevel', ENERGY_LEVELS);
    if (energyLevel.error) return energyLevel;
    value.proposal.energyLevel = energyLevel.value;
  }
  if (Object.hasOwn(proposal, 'timeZone') && proposal.timeZone !== null) {
    const timeZone = trimmedString(proposal.timeZone, 'proposal.timeZone', { max: 64 });
    if (timeZone.error) return timeZone;
    if (!isKnownTimeZone(timeZone.value)) {
      return fail('"proposal.timeZone" must be a valid IANA time zone');
    }
    value.proposal.timeZone = timeZone.value;
  }

  return { value };
}

/** Validates a `:localDate` path parameter. */
export function validateLocalDateParam(raw) {
  if (typeof raw !== 'string' || !LOCAL_DATE_PATTERN.test(raw)) {
    return fail('localDate must be a YYYY-MM-DD date');
  }
  return { value: raw };
}

// ---------------------------------------------------------------------------
// Focus sessions
// ---------------------------------------------------------------------------

export function validateFocusSessionCreate(body) {
  const obj = asObject(body);
  if (obj === null) return fail('Request body must be a JSON object');

  if (!Object.hasOwn(obj, 'mode')) return fail('"mode" is required');
  const mode = oneOf(obj.mode, 'mode', FOCUS_MODES);
  if (mode.error) return mode;

  if (!Object.hasOwn(obj, 'plannedSeconds')) return fail('"plannedSeconds" is required');
  const plannedSeconds = boundedInt(obj.plannedSeconds, 'plannedSeconds', {
    min: 1,
    max: 86_400,
  });
  if (plannedSeconds.error) return plannedSeconds;

  const value = {
    mode: mode.value,
    plannedSeconds: plannedSeconds.value,
    taskId: null,
    ambientSound: 'off',
  };

  if (Object.hasOwn(obj, 'taskId')) {
    const taskId = nullableId(obj.taskId, 'taskId');
    if (taskId.error) return taskId;
    value.taskId = taskId.value;
  }

  if (Object.hasOwn(obj, 'ambientSound')) {
    const sound = trimmedString(obj.ambientSound, 'ambientSound', { max: 32 });
    if (sound.error) return sound;
    if (!SLUG_PATTERN.test(sound.value)) {
      return fail('"ambientSound" must be a lowercase slug such as "off" or "brown-noise"');
    }
    value.ambientSound = sound.value;
  }

  if (Object.hasOwn(obj, 'startedAt')) {
    const startedAt = isoInstant(obj.startedAt, 'startedAt');
    if (startedAt.error) return startedAt;
    value.startedAt = startedAt.value;
  }

  return { value };
}

export function validateFocusSessionPatch(body) {
  const obj = asObject(body);
  if (obj === null) return fail('Request body must be a JSON object');

  if (!Object.hasOwn(obj, 'action')) return fail('"action" is required');
  const action = oneOf(obj.action, 'action', FOCUS_ACTIONS);
  if (action.error) return action;

  const value = { action: action.value };

  if (Object.hasOwn(obj, 'at')) {
    const at = isoInstant(obj.at, 'at');
    if (at.error) return at;
    value.at = at.value;
  }

  return { value };
}

// ---------------------------------------------------------------------------
// Date ranges
// ---------------------------------------------------------------------------

/**
 * `from` and `to` query parameters: ISO-8601 instants, `from` inclusive and
 * `to` exclusive. Both are optional; an absent bound is unbounded.
 */
export function validateRangeQuery(query) {
  const value = { from: null, to: null };

  for (const field of ['from', 'to']) {
    const raw = query?.[field];
    if (raw === undefined || raw === '') continue;
    if (typeof raw !== 'string') return fail(`"${field}" must be a single ISO-8601 string`);
    const parsed = isoInstant(raw, field);
    if (parsed.error) return parsed;
    value[field] = parsed.value;
  }

  if (value.from && value.to && Date.parse(value.to) <= Date.parse(value.from)) {
    return fail('"to" must be after "from"');
  }

  return { value };
}

// ---------------------------------------------------------------------------
// Reminders
// ---------------------------------------------------------------------------

/** PATCH /api/reminders/:id { action, at?, snoozeMinutes? } */
export function validateReminderPatch(body) {
  const obj = asObject(body);
  if (obj === null) return fail('Request body must be a JSON object');

  if (!Object.hasOwn(obj, 'action')) return fail('"action" is required');
  const action = oneOf(obj.action, 'action', REMINDER_ACTIONS);
  if (action.error) return action;

  const value = { action: action.value };

  if (Object.hasOwn(obj, 'at')) {
    const at = isoInstant(obj.at, 'at');
    if (at.error) return at;
    value.at = at.value;
  }

  if (action.value === 'snooze') {
    if (!Object.hasOwn(obj, 'snoozeMinutes')) {
      return fail('"snoozeMinutes" is required when snoozing');
    }
    const snoozeMinutes = boundedInt(obj.snoozeMinutes, 'snoozeMinutes', {
      min: 1,
      max: MAX_SNOOZE_MINUTES,
    });
    if (snoozeMinutes.error) return snoozeMinutes;
    value.snoozeMinutes = snoozeMinutes.value;
  } else if (Object.hasOwn(obj, 'snoozeMinutes')) {
    return fail('"snoozeMinutes" is only valid with action "snooze"');
  }

  return { value };
}

/** GET /api/reminders?status=&dueBefore= */
export function validateReminderQuery(query) {
  const value = { status: null, dueBefore: null };

  const status = query?.status;
  if (status !== undefined && status !== '') {
    const parsed = oneOf(status, 'status', REMINDER_STATUSES);
    if (parsed.error) return parsed;
    value.status = parsed.value;
  }

  const dueBefore = query?.dueBefore;
  if (dueBefore !== undefined && dueBefore !== '') {
    const parsed = isoInstant(dueBefore, 'dueBefore');
    if (parsed.error) return parsed;
    value.dueBefore = parsed.value;
  }

  return { value };
}

function isKnownTimeZone(timeZone) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}
