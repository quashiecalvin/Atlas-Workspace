/**
 * Reminder lifecycle.
 *
 * One reminder record per task that currently has a `reminderAt`. The record
 * holds everything the UI needs for unread/read, snooze, dismiss and — most
 * importantly — duplicate suppression.
 *
 * Duplicate suppression is `deliveredAt`, set exactly once by the first
 * successful `claim`. Reads never mutate, so polling is free; the tab that
 * receives `claimed: true` is the only one that should raise a notification,
 * which is what stops two tabs or a reload double-notifying.
 *
 *   pending --claim--> delivered --read--> read
 *      ^                   |                 |
 *      +----- snooze ------+--------- dismiss +--> dismissed (terminal)
 */

/** How far ahead of server time a client timestamp may be, for clock skew. */
const MAX_CLOCK_SKEW_MS = 60_000;

const reject = (reason) => ({ ok: false, reason });

/** Fresh pending reminder for a task. */
export function buildReminder({ taskId, scheduledFor }, { now, id }) {
  return {
    id,
    taskId,
    scheduledFor,
    status: 'pending',
    deliveredAt: null,
    readAt: null,
    dismissedAt: null,
    snoozedUntil: null,
    snoozeCount: 0,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Brings the reminders collection in line with a task's `reminderAt`.
 *
 * Setting a new instant is a NEW reminder: the record returns to `pending` and
 * its read/dismiss/snooze state is cleared, so it will be delivered again.
 * Clearing `reminderAt` removes the record entirely.
 *
 * @param {object} document live document
 * @param {object} task the task after the patch has been applied
 * @param {{now: string, id: () => string}} helpers
 */
export function syncReminderForTask(document, task, { now, id }) {
  const existing = document.reminders.find((reminder) => reminder.taskId === task.id);

  if (!task.reminderAt) {
    if (existing) {
      document.reminders.splice(document.reminders.indexOf(existing), 1);
    }
    return null;
  }

  if (!existing) {
    const reminder = buildReminder({ taskId: task.id, scheduledFor: task.reminderAt }, {
      now,
      id: id(),
    });
    document.reminders.push(reminder);
    return reminder;
  }

  if (existing.scheduledFor !== task.reminderAt) {
    existing.scheduledFor = task.reminderAt;
    existing.status = 'pending';
    existing.deliveredAt = null;
    existing.readAt = null;
    existing.dismissedAt = null;
    existing.snoozedUntil = null;
    existing.updatedAt = now;
  }
  return existing;
}

/**
 * Dismisses a task's live reminder. Used when a task is completed: reminding
 * someone about finished work is noise. Reopening does not resurrect it.
 */
export function dismissReminderForTask(document, taskId, { now, reason }) {
  const reminder = document.reminders.find((item) => item.taskId === taskId);
  if (!reminder || reminder.status === 'dismissed') return null;

  reminder.status = 'dismissed';
  reminder.dismissedAt = now;
  reminder.dismissedReason = reason;
  reminder.updatedAt = now;
  return reminder;
}

/** Drops a deleted task's reminder so no orphan is left behind. */
export function removeRemindersForTask(document, taskId) {
  for (let index = document.reminders.length - 1; index >= 0; index -= 1) {
    if (document.reminders[index].taskId === taskId) document.reminders.splice(index, 1);
  }
}

/**
 * Applies claim / read / snooze / dismiss.
 *
 * @param {object} reminder mutated in place on success
 * @param {{action: string, at?: string, snoozeMinutes?: number}} patch
 * @param {{now: string}} context
 * @returns {{ok: true, reminder: object, claimed?: boolean} | {ok: false, reason: string}}
 */
export function applyReminderAction(reminder, { action, at, snoozeMinutes }, { now }) {
  if (reminder.status === 'dismissed') {
    return reject('reminder is already dismissed');
  }

  const occurredAt = at ?? now;
  if (Date.parse(occurredAt) > Date.parse(now) + MAX_CLOCK_SKEW_MS) {
    return reject('"at" is too far in the future');
  }

  switch (action) {
    case 'claim': {
      // Claiming before the reminder is due would notify early.
      if (Date.parse(reminder.scheduledFor) > Date.parse(now) + MAX_CLOCK_SKEW_MS) {
        return reject('reminder is not due yet');
      }
      // Idempotent: only the first caller claims it.
      if (reminder.deliveredAt) {
        return { ok: true, reminder, claimed: false };
      }
      reminder.deliveredAt = occurredAt;
      reminder.status = 'delivered';
      reminder.updatedAt = occurredAt;
      return { ok: true, reminder, claimed: true };
    }

    case 'read':
      reminder.readAt = occurredAt;
      reminder.status = 'read';
      reminder.updatedAt = occurredAt;
      return { ok: true, reminder };

    case 'snooze': {
      const snoozedUntil = new Date(Date.parse(occurredAt) + snoozeMinutes * 60_000).toISOString();
      reminder.snoozedUntil = snoozedUntil;
      reminder.scheduledFor = snoozedUntil;
      reminder.snoozeCount += 1;
      reminder.status = 'snoozed';
      // Cleared so the next due time can be claimed afresh.
      reminder.deliveredAt = null;
      reminder.readAt = null;
      reminder.updatedAt = occurredAt;
      return { ok: true, reminder };
    }

    case 'dismiss':
      reminder.status = 'dismissed';
      reminder.dismissedAt = occurredAt;
      reminder.updatedAt = occurredAt;
      return { ok: true, reminder };

    default:
      return reject(`unknown action "${action}"`);
  }
}

/**
 * A snoozed reminder becomes due again once its target passes. Filtering is
 * always on `scheduledFor`, which snoozing moves.
 */
export function filterReminders(reminders, { status, dueBefore }) {
  return reminders
    .filter((reminder) => {
      if (status && reminder.status !== status) return false;
      if (dueBefore && Date.parse(reminder.scheduledFor) >= Date.parse(dueBefore)) return false;
      return true;
    })
    .sort((a, b) => (a.scheduledFor < b.scheduledFor ? -1 : a.scheduledFor > b.scheduledFor ? 1 : 0));
}
