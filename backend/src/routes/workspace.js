import { Router } from 'express';

import { buildInsights } from '../insights.js';
import { invalidInput } from '../plan/errors.js';
import { validateRangeQuery } from '../validation.js';

/**
 * GET /api/insights?from=&to= — aggregates only what actually happened.
 * @param {{ store: import('../storage/document.js').TaskStore }} deps
 */
export function createInsightsRouter() {
  const router = Router();

  router.get('/', (req, res, next) => {
    const range = validateRangeQuery(req.query);
    if (range.error) return next(invalidInput(range.error));

    const timeZone = typeof req.query.timeZone === 'string' ? req.query.timeZone : 'UTC';
    const document = req.store.snapshot();

    const insights = buildInsights({
      tasks: document.tasks,
      activityEvents: document.activityEvents,
      focusSessions: document.focusSessions,
      dailyPlans: document.dailyPlans,
      range: range.value,
      now: new Date().toISOString(),
      timeZone,
    });

    return res.status(200).json(insights);
  });

  return router;
}

/**
 * GET /api/workspace — everything the goal map and navigation need, in one
 * read, without changing the legacy endpoints.
 *
 * @param {{ store: import('../storage/document.js').TaskStore }} deps
 */
export function createWorkspaceRouter() {
  const router = Router();

  router.get('/', (req, res) => {
    res.status(200).json({
      goals: req.store.collection('goals'),
      projects: req.store.collection('projects'),
      tasks: req.store.list(),
      dailyPlans: req.store.collection('dailyPlans'),
    });
  });

  return router;
}
