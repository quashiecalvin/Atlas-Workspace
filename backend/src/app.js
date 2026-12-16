import cors from 'cors';
import express from 'express';

import { createAuthMiddleware } from './middleware/auth.js';
import { createRateLimiter } from './middleware/rateLimit.js';
import { ApiError } from './plan/errors.js';
import { createBrainDumpService, createPlanService } from './plan/service.js';
import { createBrainDumpRouter } from './routes/brainDump.js';
import { createDailyPlansRouter } from './routes/dailyPlans.js';
import { createGoalsRouter, createProjectsRouter } from './routes/entities.js';
import { createFocusSessionsRouter } from './routes/focusSessions.js';
import { createPlanRouter } from './routes/plan.js';
import { createRemindersRouter } from './routes/reminders.js';
import { createTasksRouter } from './routes/tasks.js';
import { createInsightsRouter, createWorkspaceRouter } from './routes/workspace.js';
import { DocumentTooLargeError, WorkspaceLimitError } from './storage/pgAdapter.js';

/** Vite dev server (5173) and `vite preview` (4173), on both loopback names. */
export const DEFAULT_CORS_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
];

const AI_BODY_LIMIT = '16kb';
const DEFAULT_BODY_LIMIT = '100kb';

/** Endpoints that get the tighter body cap and the coded INVALID_INPUT shape. */
const AI_PATHS = ['/api/plan', '/api/brain-dump'];

/**
 * Builds the Express app.
 *
 * @param {object} deps
 * @param {{openWorkspace: Function, quota: object}} deps.storage initialized backend
 * @param {string[] | string} [deps.corsOrigin] allowed origins, or '*'
 * @param {{generatePlan: Function}} [deps.planService]
 * @param {{generateSuggestions: Function}} [deps.brainDumpService]
 * @param {{max: number, windowMs: number}} [deps.planRateLimit]
 * @param {boolean} [deps.authRequired] production forces this on
 * @returns {import('express').Express}
 */
export function createApp({
  storage,
  corsOrigin = DEFAULT_CORS_ORIGINS,
  planService,
  brainDumpService,
  planRateLimit = { max: 10, windowMs: 15 * 60 * 1000 },
  authRequired = false,
  trustProxyHops = 0,
  provisioningLimit = Infinity,
}) {
  if (!storage) throw new Error('createApp requires a storage backend');

  // With no provider wired in, the AI endpoints report 503 rather than 404.
  const plans = planService ?? createPlanService({ provider: null });
  const brainDumps = brainDumpService ?? createBrainDumpService({ provider: null });

  const app = express();
  app.disable('x-powered-by');

  // Off by default. Trusting X-Forwarded-For when nothing in front of the app
  // sets it would let a client spoof its own IP and sidestep per-IP quotas.
  app.set('trust proxy', trustProxyHops);

  app.use(
    cors({
      origin: corsOrigin === '*' ? true : corsOrigin,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      // Authorization carries the workspace token.
      allowedHeaders: ['Content-Type', 'Authorization'],
      maxAge: 600,
    }),
  );

  // Workspace data is per-caller and must never be cached by a browser or an
  // intermediary.
  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Vary', 'Origin, Authorization');
    next();
  });

  // The AI endpoints cap bodies at 16 KB. These scoped parsers must run before
  // the global one: body-parser marks the request as parsed, so whichever runs
  // first decides the limit. Other endpoints keep the original 100 KB.
  for (const path of AI_PATHS) {
    app.use(path, express.json({ limit: AI_BODY_LIMIT }));
  }
  app.use(express.json({ limit: DEFAULT_BODY_LIMIT }));

  // Malformed or oversized bodies are client errors, not 500s.
  app.use((err, req, res, next) => {
    const coded = AI_PATHS.includes(req.path);
    if (err && (err.type === 'entity.parse.failed' || err instanceof SyntaxError)) {
      const error = 'Request body must be valid JSON';
      return coded
        ? res.status(400).json({ error, code: 'INVALID_INPUT' })
        : res.status(400).json({ error });
    }
    if (err && err.type === 'entity.too.large') {
      return coded
        ? res
            .status(400)
            .json({ error: `Request body must be at most ${AI_BODY_LIMIT}`, code: 'INVALID_INPUT' })
        : res.status(413).json({ error: 'Request body is too large' });
    }
    return next(err);
  });

  // GET /api/health -> 200 { status: 'ok' }. Deliberately before auth: it is
  // the one route a load balancer can reach without a token.
  app.get('/api/health', (req, res) => {
    res.status(200).json({ status: 'ok' });
  });

  // Everything below requires a workspace token and runs against that
  // workspace's store only.
  app.use(createAuthMiddleware({ storage, required: authRequired, provisioningLimit }));

  // Each AI endpoint gets its own in-memory burst bucket; the persistent
  // per-workspace / per-IP / global quotas are enforced inside the service.
  app.use('/api/plan', createRateLimiter(planRateLimit), createPlanRouter({ planService: plans }));
  app.use(
    '/api/brain-dump',
    createRateLimiter(planRateLimit),
    createBrainDumpRouter({ brainDumpService: brainDumps }),
  );

  app.use('/api/tasks', createTasksRouter());
  app.use('/api/goals', createGoalsRouter());
  app.use('/api/projects', createProjectsRouter());
  app.use('/api/daily-plans', createDailyPlansRouter());
  app.use('/api/focus-sessions', createFocusSessionsRouter());
  app.use('/api/reminders', createRemindersRouter());
  app.use('/api/insights', createInsightsRouter());
  app.use('/api/workspace', createWorkspaceRouter());

  app.use((req, res) => {
    res.status(404).json({ error: `Cannot ${req.method} ${req.path}` });
  });

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);

    if (err instanceof ApiError) {
      if (err.headers) {
        for (const [name, value] of Object.entries(err.headers)) {
          res.setHeader(name, value);
        }
      }
      return res.status(err.status).json(err.toBody());
    }

    // Storage guard rails, surfaced as client errors rather than 500s.
    if (err instanceof DocumentTooLargeError) {
      return res.status(413).json({
        error: 'This workspace has reached its storage limit.',
        code: 'WORKSPACE_FULL',
      });
    }
    if (err instanceof WorkspaceLimitError) {
      return res.status(503).json({
        error: 'This deployment is not accepting new workspaces.',
        code: 'WORKSPACE_LIMIT_REACHED',
      });
    }

    console.error('Unhandled request error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}
