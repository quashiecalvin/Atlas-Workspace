import { Router } from 'express';

import { invalidInput } from '../plan/errors.js';
import {
  validateGoalCreate,
  validateGoalUpdate,
  validateProjectCreate,
  validateProjectUpdate,
} from '../validation.js';

/**
 * Goals and projects share one shape, so they share one router. Deletion is
 * expressed as `status: "archived"` — there is no DELETE and no cascade, so
 * archiving a goal never removes its projects or tasks.
 *
 * @param {object} deps
 * @param {import('../storage/document.js').TaskStore} deps.store
 * @param {'goals'|'projects'} deps.collection
 * @param {'goal'|'project'} deps.singular
 * @param {boolean} deps.withGoalId
 */
function createEntityRouter({ collection, singular, withGoalId, validateCreate, validateUpdate }) {
  const router = Router();

  router.get('/', (req, res) => {
    res.status(200).json({ [collection]: req.store.collection(collection) });
  });

  router.post('/', async (req, res, next) => {
    const parsed = validateCreate(req.body);
    if (parsed.error) return next(invalidInput(parsed.error));

    if (withGoalId && parsed.value.goalId) {
      const goals = req.store.collection('goals');
      if (!goals.some((goal) => goal.id === parsed.value.goalId)) {
        return next(invalidInput(`"goalId" does not match an existing goal`));
      }
    }

    const created = await req.store.mutate((document, { now, id }) => {
      const entity = {
        id: id(),
        ...(withGoalId ? { goalId: parsed.value.goalId ?? null } : {}),
        title: parsed.value.title,
        description: parsed.value.description ?? '',
        status: parsed.value.status ?? 'active',
        createdAt: now,
        updatedAt: now,
        completedAt: parsed.value.status === 'completed' ? now : null,
      };
      document[collection].push(entity);
      return entity;
    });

    return res.status(201).json({ [singular]: created });
  });

  router.patch('/:id', async (req, res, next) => {
    const parsed = validateUpdate(req.body);
    if (parsed.error) return next(invalidInput(parsed.error));

    if (withGoalId && parsed.value.goalId) {
      const goals = req.store.collection('goals');
      if (!goals.some((goal) => goal.id === parsed.value.goalId)) {
        return next(invalidInput(`"goalId" does not match an existing goal`));
      }
    }

    const updated = await req.store.mutate((document, { now }) => {
      const entity = document[collection].find((item) => item.id === req.params.id);
      if (!entity) return null;

      if (Object.hasOwn(parsed.value, 'title')) entity.title = parsed.value.title;
      if (Object.hasOwn(parsed.value, 'description')) {
        entity.description = parsed.value.description;
      }
      if (withGoalId && Object.hasOwn(parsed.value, 'goalId')) {
        entity.goalId = parsed.value.goalId;
      }
      if (Object.hasOwn(parsed.value, 'status') && parsed.value.status !== entity.status) {
        entity.status = parsed.value.status;
        entity.completedAt = parsed.value.status === 'completed' ? now : null;
      }
      entity.updatedAt = now;
      return entity;
    });

    if (!updated) {
      return res.status(404).json({ error: `${singular} not found`, code: 'NOT_FOUND' });
    }
    return res.status(200).json({ [singular]: updated });
  });

  return router;
}

export const createGoalsRouter = () =>
  createEntityRouter({
    collection: 'goals',
    singular: 'goal',
    withGoalId: false,
    validateCreate: validateGoalCreate,
    validateUpdate: validateGoalUpdate,
  });

export const createProjectsRouter = () =>
  createEntityRouter({
    collection: 'projects',
    singular: 'project',
    withGoalId: true,
    validateCreate: validateProjectCreate,
    validateUpdate: validateProjectUpdate,
  });
