/**
 * Insight aggregation.
 *
 * Every number here is counted from something that actually happened: an
 * activity event, a focus session, or a saved plan. Nothing is modelled,
 * smoothed or back-filled. Tasks imported from v1 contribute no history,
 * because v1 never recorded any — they are reported separately so the UI can
 * say why a trend is missing rather than implying the user did nothing.
 */

import { computeElapsedSeconds, filterSessionsByRange } from './focus.js';

export const INSIGHT_STATUS = Object.freeze({
  OK: 'ok',
  INSUFFICIENT: 'insufficient_history',
});

const COUNTED_EVENTS = Object.freeze([
  'task.created',
  'task.completed',
  'task.reopened',
  'task.postponed',
  'task.rescheduled',
  'task.edited',
]);

function inRange(timestamp, { from, to }) {
  const at = Date.parse(timestamp);
  if (Number.isNaN(at)) return false;
  if (from && at < Date.parse(from)) return false;
  if (to && at >= Date.parse(to)) return false;
  return true;
}

/** YYYY-MM-DD in the given zone, for per-day grouping. */
function localDayOf(timestamp, timeZone) {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(timestamp));
  } catch {
    return timestamp.slice(0, 10);
  }
}

/**
 * @param {object} input
 * @param {object[]} input.tasks
 * @param {object[]} input.activityEvents
 * @param {object[]} input.focusSessions
 * @param {object[]} input.dailyPlans
 * @param {{from: string|null, to: string|null}} input.range
 * @param {string} input.now
 * @param {string} [input.timeZone]
 */
export function buildInsights({
  tasks,
  activityEvents,
  focusSessions,
  dailyPlans,
  range,
  now,
  timeZone = 'UTC',
}) {
  const events = activityEvents.filter((event) => inRange(event.occurredAt, range));
  const sessions = filterSessionsByRange(focusSessions, range);
  const plans = dailyPlans.filter((plan) => inRange(plan.updatedAt ?? plan.localDate, range));

  // Legacy tasks carry no events at all; counting them here lets the UI explain
  // the gap instead of showing a misleading zero.
  const taskIdsWithHistory = new Set(activityEvents.map((event) => event.taskId));
  const tasksWithoutHistory = tasks.filter((task) => !taskIdsWithHistory.has(task.id)).length;

  if (events.length === 0 && sessions.length === 0) {
    return {
      status: INSIGHT_STATUS.INSUFFICIENT,
      range,
      reason:
        tasksWithoutHistory > 0
          ? 'No recorded activity in this range. Tasks imported from an earlier version carry no history, so trends before the upgrade are unavailable.'
          : 'No recorded activity in this range.',
      tasksWithoutHistory,
      totals: emptyTotals(),
      byDay: [],
    };
  }

  const eventCounts = Object.fromEntries(COUNTED_EVENTS.map((type) => [type, 0]));
  for (const event of events) {
    if (Object.hasOwn(eventCounts, event.type)) eventCounts[event.type] += 1;
  }

  let focusSeconds = 0;
  let sessionsCompleted = 0;
  let sessionsAbandoned = 0;
  for (const session of sessions) {
    const elapsed =
      session.status === 'running' || session.status === 'paused'
        ? computeElapsedSeconds(session, now)
        : session.elapsedSeconds;
    focusSeconds += elapsed;
    if (session.status === 'completed') sessionsCompleted += 1;
    if (session.status === 'abandoned') sessionsAbandoned += 1;
  }

  const plannedItems = plans.reduce((sum, plan) => sum + (plan.items?.length ?? 0), 0);

  const byDay = new Map();
  const dayBucket = (day) => {
    if (!byDay.has(day)) {
      byDay.set(day, { localDate: day, tasksCompleted: 0, tasksCreated: 0, focusSeconds: 0 });
    }
    return byDay.get(day);
  };
  for (const event of events) {
    const bucket = dayBucket(localDayOf(event.occurredAt, timeZone));
    if (event.type === 'task.completed') bucket.tasksCompleted += 1;
    if (event.type === 'task.created') bucket.tasksCreated += 1;
  }
  for (const session of sessions) {
    const bucket = dayBucket(localDayOf(session.startedAt, timeZone));
    bucket.focusSeconds +=
      session.status === 'running' || session.status === 'paused'
        ? computeElapsedSeconds(session, now)
        : session.elapsedSeconds;
  }

  return {
    status: INSIGHT_STATUS.OK,
    range,
    tasksWithoutHistory,
    totals: {
      tasksCreated: eventCounts['task.created'],
      tasksCompleted: eventCounts['task.completed'],
      tasksReopened: eventCounts['task.reopened'],
      tasksPostponed: eventCounts['task.postponed'],
      tasksRescheduled: eventCounts['task.rescheduled'],
      tasksEdited: eventCounts['task.edited'],
      focusSeconds,
      sessionsStarted: sessions.length,
      sessionsCompleted,
      sessionsAbandoned,
      plansSaved: plans.length,
      plannedItems,
    },
    byDay: [...byDay.values()].sort((a, b) => (a.localDate < b.localDate ? -1 : 1)),
  };
}

function emptyTotals() {
  return {
    tasksCreated: 0,
    tasksCompleted: 0,
    tasksReopened: 0,
    tasksPostponed: 0,
    tasksRescheduled: 0,
    tasksEdited: 0,
    focusSeconds: 0,
    sessionsStarted: 0,
    sessionsCompleted: 0,
    sessionsAbandoned: 0,
    plansSaved: 0,
    plannedItems: 0,
  };
}
