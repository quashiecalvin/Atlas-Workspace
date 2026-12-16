import { randomUUID } from 'node:crypto';

/**
 * Versioned document shape and legacy migration.
 *
 * v1 on disk was a bare top-level array of tasks. v2 is a document holding
 * every collection. Migration preserves each existing task's id, title,
 * completion value and timestamps exactly, fills in only missing fields, and
 * never invents history: an imported task gets no completedAt, no focus
 * sessions and no activity events, because v1 never recorded them.
 */

export const CURRENT_VERSION = 2;

export const COLLECTIONS = Object.freeze([
  'tasks',
  'goals',
  'projects',
  'dailyPlans',
  'focusSessions',
  'activityEvents',
  // Added after v2 shipped. A v2 file written before reminders existed simply
  // has no such key, and defaults to []. That is why the version stays 2: a
  // bump would make every existing file unsupported and fail closed.
  'reminders',
]);

/** Additive task fields. actualFocusSeconds is deliberately absent: it is
 *  derived from focus sessions at read time, never persisted. */
export const TASK_DEFAULTS = Object.freeze({
  description: '',
  priority: 'medium',
  durationMinutes: null,
  dueAt: null,
  dependsOn: [],
  goalId: null,
  projectId: null,
  completedAt: null,
  postponedCount: 0,
  // scheduledDate is the local calendar day the user intends to work on this,
  // distinct from the dueAt deadline. Stored verbatim and never converted.
  scheduledDate: null,
  reminderAt: null,
});

/** Raised when the file exists but cannot be safely migrated. The store fails
 *  closed on this: nothing is overwritten. */
export class UnsupportedDocumentError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UnsupportedDocumentError';
  }
}

export function emptyDocument() {
  return {
    version: CURRENT_VERSION,
    tasks: [],
    goals: [],
    projects: [],
    dailyPlans: [],
    focusSessions: [],
    activityEvents: [],
    reminders: [],
  };
}

function requireObject(raw, label) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new UnsupportedDocumentError(`${label} is not an object`);
  }
  return raw;
}

function asArray(raw, label) {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    throw new UnsupportedDocumentError(`${label} must be an array`);
  }
  return raw;
}

/**
 * Normalizes one task, preserving identity and history verbatim.
 * @param {unknown} raw
 * @param {number} index position, used only in error messages
 */
export function normalizeTask(raw, index) {
  const task = requireObject(raw, `tasks[${index}]`);

  const createdAt =
    typeof task.createdAt === 'string' ? task.createdAt : new Date().toISOString();

  return {
    // Identity and history: taken exactly as found.
    id: typeof task.id === 'string' && task.id !== '' ? task.id : randomUUID(),
    title: typeof task.title === 'string' ? task.title : '',
    completed: task.completed === true,
    createdAt,
    updatedAt: typeof task.updatedAt === 'string' ? task.updatedAt : createdAt,

    // Additive fields: defaults only where absent. completedAt is NOT inferred
    // from `completed` — v1 never recorded when a task was finished.
    description: typeof task.description === 'string' ? task.description : TASK_DEFAULTS.description,
    priority: typeof task.priority === 'string' ? task.priority : TASK_DEFAULTS.priority,
    durationMinutes: Number.isInteger(task.durationMinutes) ? task.durationMinutes : null,
    dueAt: typeof task.dueAt === 'string' ? task.dueAt : null,
    dependsOn: Array.isArray(task.dependsOn)
      ? task.dependsOn.filter((id) => typeof id === 'string')
      : [],
    goalId: typeof task.goalId === 'string' ? task.goalId : null,
    projectId: typeof task.projectId === 'string' ? task.projectId : null,
    completedAt: typeof task.completedAt === 'string' ? task.completedAt : null,
    postponedCount: Number.isInteger(task.postponedCount) ? task.postponedCount : 0,
    scheduledDate: isLocalDate(task.scheduledDate) ? task.scheduledDate : null,
    reminderAt: typeof task.reminderAt === 'string' ? task.reminderAt : null,
  };
}

/** A real calendar day in YYYY-MM-DD form; rejects 2026-02-30 and friends. */
export function isLocalDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

/** Records in the newer collections are already written by this server, so they
 *  are passed through with only a shape check. */
function normalizeRecord(raw, label, index) {
  return requireObject(raw, `${label}[${index}]`);
}

/**
 * @param {unknown} parsed the parsed JSON file contents
 * @returns {{document: object, migratedFromLegacy: boolean}}
 * @throws {UnsupportedDocumentError} when the file must not be overwritten
 */
export function migrateDocument(parsed) {
  // v1: a bare array of tasks.
  if (Array.isArray(parsed)) {
    return {
      document: { ...emptyDocument(), tasks: parsed.map(normalizeTask) },
      migratedFromLegacy: true,
    };
  }

  if (parsed === null || typeof parsed !== 'object') {
    throw new UnsupportedDocumentError('storage must contain a JSON array or a versioned object');
  }

  if (parsed.version !== CURRENT_VERSION) {
    throw new UnsupportedDocumentError(
      `unsupported storage version ${JSON.stringify(parsed.version)} (expected ${CURRENT_VERSION})`,
    );
  }

  const document = emptyDocument();
  document.tasks = asArray(parsed.tasks, 'tasks').map(normalizeTask);
  for (const collection of COLLECTIONS) {
    if (collection === 'tasks') continue;
    document[collection] = asArray(parsed[collection], collection).map((raw, index) =>
      normalizeRecord(raw, collection, index),
    );
  }

  return { document, migratedFromLegacy: false };
}
