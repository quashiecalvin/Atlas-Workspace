/**
 * Focus session state machine.
 *
 * Elapsed time is always derived from persisted timestamps, never from client
 * tick counts, so a backgrounded or throttled tab catches up exactly. The
 * client sends an action and optionally when it happened; the server decides
 * what that means and recomputes `elapsedSeconds` itself.
 *
 * `transitions` is additive to the contract's listed fields and is what makes
 * the timestamp arithmetic auditable after the fact.
 */

/** How far ahead of server time a client timestamp may be, for clock skew. */
const MAX_CLOCK_SKEW_MS = 60_000;

const reject = (reason) => ({ ok: false, reason });

/**
 * @param {object} input validated creation fields
 * @param {{now: string, id: string}} context
 */
export function createSession(input, { now, id }) {
  const startedAt = input.startedAt ?? now;
  return {
    id,
    taskId: input.taskId ?? null,
    mode: input.mode,
    plannedSeconds: input.plannedSeconds,
    startedAt,
    endedAt: null,
    elapsedSeconds: 0,
    status: 'running',
    ambientSound: input.ambientSound ?? 'off',
    createdAt: now,
    transitions: [{ type: 'start', at: startedAt }],
  };
}

/** Sums the intervals during which the session was actually running. */
export function computeElapsedSeconds(session, upTo) {
  let total = 0;
  let runningSince = null;

  for (const transition of session.transitions) {
    const at = Date.parse(transition.at);
    if (transition.type === 'start' || transition.type === 'resume') {
      runningSince = at;
    } else if (runningSince !== null) {
      total += at - runningSince;
      runningSince = null;
    }
  }

  if (runningSince !== null) {
    total += Math.max(0, Date.parse(upTo) - runningSince);
  }

  return Math.max(0, Math.round(total / 1000));
}

/**
 * Applies pause / resume / complete / reset with validated timestamps.
 *
 * @param {object} session mutated in place on success
 * @param {{action: string, at?: string}} patch
 * @param {{now: string}} context
 * @returns {{ok: true, session: object} | {ok: false, reason: string}}
 */
export function applyAction(session, { action, at }, { now }) {
  if (session.status === 'completed' || session.status === 'abandoned') {
    return reject(`session is already ${session.status}`);
  }

  const occurredAt = at ?? now;
  const occurredMs = Date.parse(occurredAt);

  if (occurredMs > Date.parse(now) + MAX_CLOCK_SKEW_MS) {
    return reject('"at" is too far in the future');
  }
  const lastAt = Date.parse(session.transitions.at(-1).at);
  if (occurredMs < lastAt) {
    return reject('"at" is before the previous transition');
  }

  switch (action) {
    case 'pause':
      if (session.status !== 'running') return reject('only a running session can be paused');
      session.transitions.push({ type: 'pause', at: occurredAt });
      session.status = 'paused';
      break;

    case 'resume':
      if (session.status !== 'paused') return reject('only a paused session can be resumed');
      session.transitions.push({ type: 'resume', at: occurredAt });
      session.status = 'running';
      break;

    case 'complete':
      session.transitions.push({ type: 'complete', at: occurredAt });
      session.status = 'completed';
      session.endedAt = occurredAt;
      break;

    case 'reset':
      // A reset ends the session without completing it, so the history keeps an
      // honest record. Starting over is a new session.
      session.transitions.push({ type: 'reset', at: occurredAt });
      session.status = 'abandoned';
      session.endedAt = occurredAt;
      break;

    default:
      return reject(`unknown action "${action}"`);
  }

  session.elapsedSeconds = computeElapsedSeconds(session, session.endedAt ?? now);
  return { ok: true, session };
}

/**
 * Sessions overlapping [from, to), `from` inclusive and `to` exclusive,
 * matched on when the session started.
 */
export function filterSessionsByRange(sessions, { from, to }) {
  return sessions.filter((session) => {
    const startedAt = Date.parse(session.startedAt);
    if (from && startedAt < Date.parse(from)) return false;
    if (to && startedAt >= Date.parse(to)) return false;
    return true;
  });
}

/**
 * Total focus seconds per task, derived from sessions rather than trusted from
 * a client. Used to expose `actualFocusSeconds` without persisting it.
 */
export function focusSecondsByTask(sessions, now) {
  const totals = new Map();
  for (const session of sessions) {
    if (!session.taskId) continue;
    const elapsed =
      session.status === 'running' || session.status === 'paused'
        ? computeElapsedSeconds(session, now)
        : session.elapsedSeconds;
    totals.set(session.taskId, (totals.get(session.taskId) ?? 0) + elapsed);
  }
  return totals;
}
