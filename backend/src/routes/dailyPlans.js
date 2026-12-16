import { Router } from 'express';

import { invalidInput } from '../plan/errors.js';
import { proposeDailyPlan } from '../scheduler.js';
import {
  validateLocalDateParam,
  validatePlanSave,
  validateProposeRequest,
} from '../validation.js';

/**
 * @param {{ store: import('../storage/document.js').TaskStore }} deps
 */
export function createDailyPlansRouter() {
  const router = Router();

  // POST /api/daily-plans/propose -> 200 { proposal, unscheduled }
  // Deterministic and ephemeral: no AI call, and nothing is written.
  router.post('/propose', (req, res, next) => {
    const parsed = validateProposeRequest(req.body);
    if (parsed.error) return next(invalidInput(parsed.error));

    const { proposal, unscheduled } = proposeDailyPlan({
      tasks: req.store.collection('tasks'),
      ...parsed.value,
    });

    return res.status(200).json({ proposal, unscheduled });
  });

  // PUT /api/daily-plans/:localDate -> 200 { plan } | 400 | 409
  // One plan per localDate; expectedRevision 0 creates.
  router.put('/:localDate', async (req, res, next) => {
    const localDate = validateLocalDateParam(req.params.localDate);
    if (localDate.error) return next(invalidInput(localDate.error));

    const parsed = validatePlanSave(req.body);
    if (parsed.error) return next(invalidInput(parsed.error));

    for (const [index, item] of parsed.value.proposal.items.entries()) {
      if (!req.store.hasTask(item.taskId)) {
        return next(
          invalidInput(`proposal.items[${index}].taskId does not match an existing task`),
        );
      }
    }

    const outcome = await req.store.mutate((document, { now, id }) => {
      const existing = document.dailyPlans.find((plan) => plan.localDate === localDate.value);
      const currentRevision = existing?.revision ?? 0;

      if (parsed.value.expectedRevision !== currentRevision) {
        return { conflict: true, currentRevision };
      }

      const fields = {
        localDate: localDate.value,
        timeZone: parsed.value.proposal.timeZone ?? existing?.timeZone ?? null,
        availableMinutes: parsed.value.proposal.availableMinutes,
        energyLevel: parsed.value.proposal.energyLevel,
        startTime: parsed.value.proposal.startTime,
        breakMinutes: parsed.value.proposal.breakMinutes,
        items: parsed.value.proposal.items,
        revision: currentRevision + 1,
        updatedAt: now,
      };

      if (existing) {
        Object.assign(existing, fields);
        return { conflict: false, plan: existing };
      }

      const plan = { id: id(), ...fields };
      document.dailyPlans.push(plan);
      return { conflict: false, plan };
    });

    if (outcome.conflict) {
      // currentRevision is the actual stored revision, or 0 when no plan exists
      // for this date yet, so the client can retry with the right value.
      return res.status(409).json({
        error: 'This plan was changed elsewhere. Reload it and apply your changes again.',
        code: 'PLAN_REVISION_CONFLICT',
        currentRevision: outcome.currentRevision,
      });
    }

    return res.status(200).json({ plan: outcome.plan });
  });

  // GET /api/daily-plans/:localDate -> 200 { plan } | 404
  router.get('/:localDate', (req, res, next) => {
    const localDate = validateLocalDateParam(req.params.localDate);
    if (localDate.error) return next(invalidInput(localDate.error));

    const plan = req.store
      .collection('dailyPlans')
      .find((candidate) => candidate.localDate === localDate.value);

    if (!plan) {
      return res.status(404).json({ error: 'No saved plan for that date', code: 'NOT_FOUND' });
    }
    return res.status(200).json({ plan });
  });

  return router;
}
