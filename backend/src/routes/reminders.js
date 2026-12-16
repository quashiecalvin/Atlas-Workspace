import { Router } from 'express';

import { invalidInput } from '../plan/errors.js';
import { applyReminderAction, filterReminders } from '../reminders.js';
import { validateReminderPatch, validateReminderQuery } from '../validation.js';

/**
 * Reminders are created and cancelled by setting `reminderAt` on a task, so
 * there is no POST or DELETE here — only reading them and acting on them.
 *
 * @param {{ store: import('../storage/document.js').TaskStore }} deps
 */
export function createRemindersRouter() {
  const router = Router();

  // GET /api/reminders?status=&dueBefore= -> 200 { reminders }
  // Never mutates, so polling it is free.
  router.get('/', (req, res, next) => {
    const query = validateReminderQuery(req.query);
    if (query.error) return next(invalidInput(query.error));

    return res
      .status(200)
      .json({ reminders: filterReminders(req.store.collection('reminders'), query.value) });
  });

  // PATCH /api/reminders/:id { action, at?, snoozeMinutes? }
  //   -> 200 { reminder, claimed? } | 400 | 404
  router.patch('/:id', async (req, res, next) => {
    const parsed = validateReminderPatch(req.body);
    if (parsed.error) return next(invalidInput(parsed.error));

    const outcome = await req.store.mutate((document, { now }) => {
      const reminder = document.reminders.find((item) => item.id === req.params.id);
      if (!reminder) return { missing: true };

      const result = applyReminderAction(reminder, parsed.value, { now });
      if (!result.ok) return { rejected: result.reason };
      return { reminder: result.reminder, claimed: result.claimed };
    });

    if (outcome.missing) {
      return res.status(404).json({ error: 'Reminder not found', code: 'NOT_FOUND' });
    }
    if (outcome.rejected) {
      return next(invalidInput(outcome.rejected));
    }

    // `claimed` is present only for action: 'claim', where it tells the caller
    // whether it is the one that should raise a notification.
    const body = { reminder: outcome.reminder };
    if (outcome.claimed !== undefined) body.claimed = outcome.claimed;
    return res.status(200).json(body);
  });

  return router;
}
