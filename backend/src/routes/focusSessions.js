import { Router } from 'express';

import { applyAction, createSession, filterSessionsByRange } from '../focus.js';
import { invalidInput } from '../plan/errors.js';
import {
  validateFocusSessionCreate,
  validateFocusSessionPatch,
  validateRangeQuery,
} from '../validation.js';

/**
 * @param {{ store: import('../storage/document.js').TaskStore }} deps
 */
export function createFocusSessionsRouter() {
  const router = Router();

  // GET /api/focus-sessions?from=&to= -> 200 { sessions }
  router.get('/', (req, res, next) => {
    const range = validateRangeQuery(req.query);
    if (range.error) return next(invalidInput(range.error));

    const sessions = filterSessionsByRange(req.store.collection('focusSessions'), range.value).sort(
      (a, b) => (a.startedAt < b.startedAt ? 1 : a.startedAt > b.startedAt ? -1 : 0),
    );

    return res.status(200).json({ sessions });
  });

  // POST /api/focus-sessions -> 201 { session }
  router.post('/', async (req, res, next) => {
    const parsed = validateFocusSessionCreate(req.body);
    if (parsed.error) return next(invalidInput(parsed.error));

    if (parsed.value.taskId && !req.store.hasTask(parsed.value.taskId)) {
      return next(invalidInput('"taskId" does not match an existing task'));
    }

    const session = await req.store.mutate((document, { now, id }) => {
      const created = createSession(parsed.value, { now, id: id() });
      document.focusSessions.push(created);
      return created;
    });

    return res.status(201).json({ session });
  });

  // PATCH /api/focus-sessions/:id { action, at? } -> 200 { session } | 400 | 404
  router.patch('/:id', async (req, res, next) => {
    const parsed = validateFocusSessionPatch(req.body);
    if (parsed.error) return next(invalidInput(parsed.error));

    const outcome = await req.store.mutate((document, { now }) => {
      const session = document.focusSessions.find((item) => item.id === req.params.id);
      if (!session) return { missing: true };

      const result = applyAction(session, parsed.value, { now });
      if (!result.ok) return { rejected: result.reason };
      return { session: result.session };
    });

    if (outcome.missing) {
      return res.status(404).json({ error: 'Focus session not found', code: 'NOT_FOUND' });
    }
    if (outcome.rejected) {
      return next(invalidInput(outcome.rejected));
    }
    return res.status(200).json({ session: outcome.session });
  });

  return router;
}
