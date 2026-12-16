import { Router } from 'express';

import { invalidInput } from '../plan/errors.js';
import { validatePlanRequest } from '../validation.js';

/**
 * @param {{ planService: { generatePlan: Function } }} deps
 * @returns {import('express').Router}
 */
export function createPlanRouter({ planService }) {
  const router = Router();

  // POST /api/plan { goal, context? } -> 200 { goal, tasks } | 400 | 429 | 503 | 504 | 500
  router.post('/', async (req, res, next) => {
    const parsed = validatePlanRequest(req.body);
    if (parsed.error) {
      return next(invalidInput(parsed.error));
    }

    // Express 5 forwards a rejected promise to the error handler, which renders
    // ApiError instances as { error, code }.
    const plan = await planService.generatePlan({
      ...parsed.value,
      workspaceId: req.workspaceId,
      ipHash: req.ipHash,
    });
    return res.status(200).json(plan);
  });

  return router;
}
