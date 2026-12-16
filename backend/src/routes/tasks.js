import { Router } from 'express';

import { invalidInput } from '../plan/errors.js';
import { validateBulkCreate, validateCreate, validateUpdate } from '../validation.js';

/**
 * @param {{ store: import('../storage/document.js').TaskStore }} deps
 * @returns {import('express').Router}
 */
export function createTasksRouter() {
  const router = Router();

  // GET /api/tasks -> 200 { tasks: Task[] }, newest-created first
  router.get('/', (req, res) => {
    res.status(200).json({ tasks: req.store.list() });
  });

  // POST /api/tasks/bulk { tasks: [...] } -> 201 { tasks } | 400 { error, code }
  // Declared before /:id-free POST so the literal path wins.
  router.post('/bulk', async (req, res, next) => {
    const parsed = validateBulkCreate(req.body);
    if (parsed.error) {
      return next(invalidInput(parsed.error));
    }

    // Reference integrity needs stored state, so the store validates the whole
    // graph and writes once, or writes nothing at all.
    const result = await req.store.createTasksBulk(parsed.value);
    if (!result.ok) {
      return next(invalidInput(result.reason));
    }
    return res.status(201).json({ tasks: result.tasks });
  });

  // POST /api/tasks { title, ...optional } -> 201 { task } | 400 { error }
  router.post('/', async (req, res) => {
    const result = validateCreate(req.body);
    if (result.error) {
      return res.status(400).json({ error: result.error });
    }
    const task = await req.store.create(result.value);
    res.status(201).json({ task });
  });

  // PATCH /api/tasks/:id -> 200 { task } | 400 | 404
  router.patch('/:id', async (req, res) => {
    const result = validateUpdate(req.body);
    if (result.error) {
      return res.status(400).json({ error: result.error });
    }
    const task = await req.store.update(req.params.id, result.value);
    if (!task) {
      return res.status(404).json({ error: 'Task not found' });
    }
    res.status(200).json({ task });
  });

  // DELETE /api/tasks/:id -> 204 | 404 { error }
  router.delete('/:id', async (req, res) => {
    const removed = await req.store.remove(req.params.id);
    if (!removed) {
      return res.status(404).json({ error: 'Task not found' });
    }
    res.status(204).end();
  });

  return router;
}
