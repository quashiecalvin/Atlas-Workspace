import { Router } from 'express';

import { invalidInput } from '../plan/errors.js';
import { validateBrainDumpRequest } from '../validation.js';

/**
 * POST /api/brain-dump { text, context? } -> 200 { suggestions }
 *
 * Returns proposals only. Nothing is persisted here: tasks are created solely
 * by an explicit, user-confirmed POST /api/tasks/bulk.
 *
 * @param {{ brainDumpService: { generateSuggestions: Function } }} deps
 */
export function createBrainDumpRouter({ brainDumpService }) {
  const router = Router();

  router.post('/', async (req, res, next) => {
    const parsed = validateBrainDumpRequest(req.body);
    if (parsed.error) {
      return next(invalidInput(parsed.error));
    }

    const { suggestions } = await brainDumpService.generateSuggestions({
      ...parsed.value,
      workspaceId: req.workspaceId,
      ipHash: req.ipHash,
    });
    return res.status(200).json({ suggestions });
  });

  return router;
}
