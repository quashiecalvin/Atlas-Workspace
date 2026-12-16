/**
 * Deterministic daily planner.
 *
 * A pure function: same inputs, same output, every time. It makes no AI calls,
 * performs no I/O and persists nothing — the proposal it returns is ephemeral
 * until `PUT /api/daily-plans/:localDate` saves it.
 */

/** Assumed length of a task with no estimate. */
export const DEFAULT_TASK_MINUTES = 30;

/** Longest single task scheduled on a low-energy day. */
export const LOW_ENERGY_TASK_CAP_MINUTES = 60;

/** Share of the stated available minutes actually filled, by energy level. */
export const ENERGY_CAPACITY = Object.freeze({ low: 0.6, medium: 0.85, high: 1 });

export const UNSCHEDULED_REASONS = Object.freeze({
  BLOCKED: 'blocked_by_dependency',
  NO_TIME: 'insufficient_time',
  TOO_LONG: 'too_long_for_energy_level',
  OTHER_DAY: 'scheduled_for_another_day',
});

const PRIORITY_RANK = { high: 0, medium: 1, low: 2 };

/**
 * @param {object} input
 * @param {object[]} input.tasks every task in storage
 * @param {string} input.localDate YYYY-MM-DD
 * @param {string} input.timeZone IANA zone
 * @param {number} input.availableMinutes
 * @param {string} input.startTime HH:MM, local to timeZone
 * @param {number} input.breakMinutes inserted between tasks, not after the last
 * @param {'low'|'medium'|'high'} input.energyLevel
 * @returns {{proposal: object, unscheduled: {taskId: string, reason: string}[]}}
 */
export function proposeDailyPlan({
  tasks,
  localDate,
  timeZone,
  availableMinutes,
  startTime,
  breakMinutes = 0,
  energyLevel = 'medium',
}) {
  const completedIds = new Set(tasks.filter((task) => task.completed).map((task) => task.id));
  const open = tasks.filter((task) => !task.completed);

  const unscheduled = [];
  const ready = [];

  for (const task of open) {
    // The user's own scheduling wins: work parked for a different day is not
    // pulled into this one.
    if (task.scheduledDate && task.scheduledDate !== localDate) {
      unscheduled.push({ taskId: task.id, reason: UNSCHEDULED_REASONS.OTHER_DAY });
      continue;
    }

    // Dependency readiness: every dependency must already be completed. A
    // dependency on another open task blocks this one for today.
    const blocked = (task.dependsOn ?? []).some((id) => !completedIds.has(id));
    if (blocked) {
      unscheduled.push({ taskId: task.id, reason: UNSCHEDULED_REASONS.BLOCKED });
      continue;
    }
    ready.push(task);
  }

  const capacity = Math.floor(availableMinutes * (ENERGY_CAPACITY[energyLevel] ?? 1));
  const dayEnd = endOfLocalDay(localDate, timeZone);

  const ordered = ready
    .slice()
    .sort((a, b) => compareTasks(a, b, { energyLevel, dayEnd, localDate }));

  const items = [];
  let cursor = Date.parse(zonedTimeToInstant(localDate, startTime, timeZone));
  let used = 0;

  for (const task of ordered) {
    const minutes = estimateMinutes(task);

    if (energyLevel === 'low' && minutes > LOW_ENERGY_TASK_CAP_MINUTES) {
      unscheduled.push({ taskId: task.id, reason: UNSCHEDULED_REASONS.TOO_LONG });
      continue;
    }

    const gap = items.length === 0 ? 0 : breakMinutes;
    if (used + gap + minutes > capacity) {
      unscheduled.push({ taskId: task.id, reason: UNSCHEDULED_REASONS.NO_TIME });
      continue;
    }

    cursor += gap * 60_000;
    const startAt = new Date(cursor).toISOString();
    cursor += minutes * 60_000;
    const endAt = new Date(cursor).toISOString();

    items.push({ taskId: task.id, startAt, endAt, order: items.length + 1 });
    used += gap + minutes;
  }

  return {
    proposal: {
      localDate,
      timeZone,
      availableMinutes,
      energyLevel,
      startTime,
      breakMinutes,
      items,
    },
    unscheduled,
  };
}

function estimateMinutes(task) {
  return Number.isInteger(task.durationMinutes) && task.durationMinutes > 0
    ? task.durationMinutes
    : DEFAULT_TASK_MINUTES;
}

/**
 * Total ordering, so the proposal is reproducible:
 *   1. scheduled for this day, or due today or overdue, first
 *   2. then by due date, earliest first (no due date last)
 *   3. then by priority, high first
 *   4. then by estimate — shortest first, except on a high-energy day
 *   5. then oldest first, then by id, which breaks every remaining tie
 */
function compareTasks(a, b, { energyLevel, dayEnd, localDate }) {
  const aDue = a.dueAt ? Date.parse(a.dueAt) : null;
  const bDue = b.dueAt ? Date.parse(b.dueAt) : null;

  // Being scheduled for this day is an explicit intent, so it ranks alongside
  // a deadline that lands today.
  const urgency = (task, due) =>
    task.scheduledDate === localDate || (due !== null && due <= dayEnd) ? 0 : 1;
  const aUrgent = urgency(a, aDue);
  const bUrgent = urgency(b, bDue);
  if (aUrgent !== bUrgent) return aUrgent - bUrgent;

  if (aDue !== bDue) {
    if (aDue === null) return 1;
    if (bDue === null) return -1;
    if (aDue !== bDue) return aDue - bDue;
  }

  const aPriority = PRIORITY_RANK[a.priority] ?? PRIORITY_RANK.medium;
  const bPriority = PRIORITY_RANK[b.priority] ?? PRIORITY_RANK.medium;
  if (aPriority !== bPriority) return aPriority - bPriority;

  const aMinutes = estimateMinutes(a);
  const bMinutes = estimateMinutes(b);
  if (aMinutes !== bMinutes) {
    return energyLevel === 'high' ? bMinutes - aMinutes : aMinutes - bMinutes;
  }

  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Offset of `timeZone` from UTC, in ms, at a given instant. */
function timeZoneOffsetMs(instant, timeZone) {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const parts = Object.fromEntries(
    formatter
      .formatToParts(new Date(instant))
      .filter((part) => part.type !== 'literal')
      .map((part) => [part.type, part.value]),
  );
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    parts.hour === '24' ? 0 : Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  return asUtc - instant;
}

/**
 * Converts a wall-clock date and time in `timeZone` to a UTC instant.
 * The offset is resolved twice so a DST transition on the chosen day does not
 * shift the result by an hour.
 */
export function zonedTimeToInstant(localDate, startTime, timeZone) {
  const [year, month, day] = localDate.split('-').map(Number);
  const [hour, minute] = startTime.split(':').map(Number);
  const naive = Date.UTC(year, month - 1, day, hour, minute);

  const firstOffset = timeZoneOffsetMs(naive, timeZone);
  let instant = naive - firstOffset;
  const secondOffset = timeZoneOffsetMs(instant, timeZone);
  if (secondOffset !== firstOffset) instant = naive - secondOffset;

  return new Date(instant).toISOString();
}

/** The last millisecond of `localDate` in `timeZone`, as an epoch value. */
function endOfLocalDay(localDate, timeZone) {
  return Date.parse(zonedTimeToInstant(localDate, '23:59', timeZone)) + 59_999;
}
