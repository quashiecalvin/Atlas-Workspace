import { randomUUID } from 'node:crypto';

import { focusSecondsByTask } from '../focus.js';
import { TASK_DEFAULTS } from '../migrate.js';
import {
  dismissReminderForTask,
  removeRemindersForTask,
  syncReminderForTask,
} from '../reminders.js';

/**
 * Domain logic over one workspace document.
 *
 * Persistence is injected as an adapter, so the JSON file and Postgres backends
 * share this code exactly. That is deliberate: the route and domain layers
 * behave identically whichever store is configured, so there is one behaviour
 * to reason about rather than two.
 *
 * Reads are synchronous and served from the document loaded for this request,
 * giving a consistent view. Writes go through `mutate`, which the adapter runs
 * against a freshly locked copy — so a mutation never applies to stale state.
 */
export class DocumentStore {
  constructor(adapter) {
    this._adapter = adapter;
    this._document = null;
  }

  async init() {
    this._document = await this._adapter.load();
    return this;
  }

  /** False when this workspace has no stored row yet (Postgres only). */
  get isNew() {
    return this._adapter.provisioned === false;
  }

  get version() {
    this._assertReady();
    return this._document.version;
  }

  _assertReady() {
    if (!this._document) {
      throw new Error('TaskStore.init() must be awaited before use');
    }
  }

  /** A deep copy of the whole document. */
  snapshot() {
    this._assertReady();
    return structuredClone(this._document);
  }

  /** A deep copy of one collection. */
  collection(name) {
    this._assertReady();
    return structuredClone(this._document[name] ?? []);
  }

  /**
   * Applies a mutation atomically and persists it.
   *
   * The mutator receives the authoritative document — for Postgres, the row as
   * locked inside the transaction — and may return a value, which is
   * deep-copied and returned once the write has landed.
   *
   * @template T
   * @param {(document: object, helpers: {now: string, id: () => string}) => T} mutator
   * @returns {Promise<T>}
   */
  async mutate(mutator) {
    this._assertReady();
    const { result, document } = await this._adapter.transact((live) =>
      mutator(live, { now: new Date().toISOString(), id: randomUUID }),
    );
    this._document = document;
    return structuredClone(result);
  }

  // ---------------------------------------------------------------------
  // Tasks
  // ---------------------------------------------------------------------

  /**
   * Adds `actualFocusSeconds`, derived from focus sessions on the way out.
   * It is never persisted, so it cannot drift from the sessions it summarizes.
   */
  _withDerived(task) {
    const totals = focusSecondsByTask(this._document.focusSessions, new Date().toISOString());
    return { ...task, actualFocusSeconds: totals.get(task.id) ?? 0 };
  }

  /** @returns {object[]} every task, newest-created first */
  list() {
    this._assertReady();
    // Array#sort is stable, so reversing first makes insertion order the
    // tiebreaker for tasks sharing a createdAt (same millisecond).
    const ordered = this._document.tasks
      .slice()
      .reverse()
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
    return structuredClone(ordered).map((task) => this._withDerived(task));
  }

  findTask(id) {
    this._assertReady();
    const task = this._document.tasks.find((t) => t.id === id);
    return task ? this._withDerived(structuredClone(task)) : null;
  }

  hasTask(id) {
    this._assertReady();
    return this._document.tasks.some((t) => t.id === id);
  }

  /**
   * @param {string|object} input a bare title (legacy call style) or a field set
   * @returns {Promise<object>} the created task
   */
  async create(input) {
    const fields = typeof input === 'string' ? { title: input } : input;
    const task = await this.mutate((document, { now, id }) => {
      const created = buildTask(fields, { now, id: id() });
      document.tasks.push(created);
      appendEvent(document, { taskId: created.id, type: 'task.created', now, id: id() });
      syncReminderForTask(document, created, { now, id });
      return created;
    });
    return this._withDerived(task);
  }

  /**
   * @param {string} id
   * @param {object} patch validated fields; `postpone: true` bumps postponedCount
   * @returns {Promise<object|null>} the updated task, or null when absent
   */
  async update(id, patch) {
    const task = await this.mutate((document, helpers) => {
      const found = document.tasks.find((t) => t.id === id);
      if (!found) return null;
      applyTaskPatch(document, found, patch, helpers);
      return found;
    });
    return task ? this._withDerived(task) : null;
  }

  /** @returns {Promise<boolean>} true when a task was removed */
  async remove(id) {
    return this.mutate((document) => {
      const index = document.tasks.findIndex((t) => t.id === id);
      if (index === -1) return false;
      document.tasks.splice(index, 1);
      // No orphan reminders for a task that no longer exists.
      removeRemindersForTask(document, id);
      return true;
    });
  }

  /**
   * Creates many tasks in one atomic write, resolving `dependsOn` entries that
   * reference a `clientRef` in the same batch to the newly minted UUIDs.
   *
   * Every reference is validated before anything is written, so a bad graph
   * leaves storage untouched.
   *
   * @param {Array<object>} items validated shapes, each optionally carrying clientRef
   * @returns {Promise<{ok: true, tasks: object[]} | {ok: false, reason: string}>}
   */
  async createTasksBulk(items) {
    this._assertReady();

    const existingIds = new Set(this._document.tasks.map((t) => t.id));

    // Pre-assign ids so in-batch references can be resolved before the write.
    const assigned = items.map((item) => ({ item, id: randomUUID() }));

    const refToId = new Map();
    for (const { item, id } of assigned) {
      if (item.clientRef === undefined) continue;
      if (refToId.has(item.clientRef)) {
        return { ok: false, reason: `duplicate clientRef "${item.clientRef}"` };
      }
      refToId.set(item.clientRef, id);
    }

    const resolved = [];
    for (const [index, { item, id }] of assigned.entries()) {
      const dependsOn = [];
      for (const ref of item.dependsOn ?? []) {
        if (refToId.has(ref)) {
          const target = refToId.get(ref);
          if (target === id) {
            return { ok: false, reason: `tasks[${index}] depends on itself` };
          }
          dependsOn.push(target);
          continue;
        }
        if (existingIds.has(ref)) {
          dependsOn.push(ref);
          continue;
        }
        return {
          ok: false,
          reason: `tasks[${index}] depends on "${ref}", which is neither a clientRef in this batch nor an existing task id`,
        };
      }
      if (new Set(dependsOn).size !== dependsOn.length) {
        return { ok: false, reason: `tasks[${index}].dependsOn contains duplicates` };
      }
      resolved.push({ item, id, dependsOn });
    }

    const tasks = await this.mutate((document, { now, id: nextId }) => {
      const created = [];
      for (const { item, id, dependsOn } of resolved) {
        const { clientRef, ...fields } = item;
        const task = buildTask({ ...fields, dependsOn }, { now, id });
        document.tasks.push(task);
        appendEvent(document, { taskId: task.id, type: 'task.created', now, id: nextId() });
        syncReminderForTask(document, task, { now, id: nextId });
        created.push(task);
      }
      return created;
    });

    return { ok: true, tasks: tasks.map((task) => this._withDerived(task)) };
  }
}

/** Builds a task with every v2 field present. */
export function buildTask(fields, { now, id }) {
  return {
    id,
    title: fields.title,
    completed: fields.completed === true,
    createdAt: now,
    updatedAt: now,
    description: fields.description ?? TASK_DEFAULTS.description,
    priority: fields.priority ?? TASK_DEFAULTS.priority,
    durationMinutes: fields.durationMinutes ?? null,
    dueAt: fields.dueAt ?? null,
    dependsOn: fields.dependsOn ?? [],
    goalId: fields.goalId ?? null,
    projectId: fields.projectId ?? null,
    completedAt: fields.completed === true ? now : null,
    postponedCount: 0,
    scheduledDate: fields.scheduledDate ?? null,
    reminderAt: fields.reminderAt ?? null,
  };
}

const TRACKED_EDIT_FIELDS = [
  'title',
  'description',
  'priority',
  'durationMinutes',
  'dependsOn',
  'goalId',
  'projectId',
  'reminderAt',
];

/** Applies a patch in place and appends the events it implies. */
function applyTaskPatch(document, task, patch, { now, id }) {
  const event = (type, metadata) =>
    appendEvent(document, { taskId: task.id, type, now, id: id(), metadata });

  if (Object.hasOwn(patch, 'completed') && patch.completed !== task.completed) {
    task.completed = patch.completed;
    if (patch.completed) {
      task.completedAt = now;
      event('task.completed');
      // Reminding about finished work is noise. Reopening does not resurrect it.
      dismissReminderForTask(document, task.id, { now, reason: 'task_completed' });
    } else {
      task.completedAt = null;
      event('task.reopened');
    }
  }

  if (patch.postpone === true) {
    task.postponedCount += 1;
    event('task.postponed', { postponedCount: task.postponedCount });
  }

  if (Object.hasOwn(patch, 'dueAt') && patch.dueAt !== task.dueAt) {
    const from = task.dueAt;
    task.dueAt = patch.dueAt;
    event('task.rescheduled', { field: 'dueAt', from, to: patch.dueAt });
  }

  // Moving the intended work day is a reschedule too. Reusing the existing
  // event type with a `field` discriminator keeps the event enum unchanged.
  if (Object.hasOwn(patch, 'scheduledDate') && patch.scheduledDate !== task.scheduledDate) {
    const from = task.scheduledDate;
    task.scheduledDate = patch.scheduledDate;
    event('task.rescheduled', { field: 'scheduledDate', from, to: patch.scheduledDate });
  }

  const edited = [];
  for (const field of TRACKED_EDIT_FIELDS) {
    if (!Object.hasOwn(patch, field)) continue;
    const next = patch[field];
    const changed =
      field === 'dependsOn'
        ? JSON.stringify(next) !== JSON.stringify(task[field])
        : next !== task[field];
    if (!changed) continue;
    task[field] = next;
    edited.push(field);
  }
  if (edited.length > 0) event('task.edited', { fields: edited });

  // Runs last, so it sees the task's final reminderAt.
  syncReminderForTask(document, task, { now, id });

  task.updatedAt = now;
}

function appendEvent(document, { taskId, type, now, id, metadata }) {
  document.activityEvents.push({
    id,
    taskId,
    type,
    occurredAt: now,
    metadata: metadata ?? {},
  });
}
