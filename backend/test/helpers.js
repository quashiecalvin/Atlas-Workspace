import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createApp } from '../src/app.js';
import { createBrainDumpService, createPlanService } from '../src/plan/service.js';
import { TaskStore } from '../src/store.js';

/** Swallows service logging so test output stays readable. */
export const silentLogger = { info() {}, warn() {}, error() {} };

/**
 * Boots the API on an ephemeral port against a throwaway JSON file.
 *
 * `provider` injects a stand-in at the same seam the real provider occupies —
 * the production wiring in src/server.js only ever passes the real one, and the
 * server has no mock path. Omit it and POST /api/plan reports 503, which is
 * also how the server behaves with no credentials configured.
 *
 * @param {object} [options]
 * @param {{generatePlan: Function, name?: string}} [options.provider]
 * @param {number} [options.timeoutMs]
 * @param {boolean} [options.retryOnInvalidOutput]
 * @param {{max: number, windowMs: number}} [options.planRateLimit]
 */
export async function startTestServer(options = {}) {
  const {
    provider = null,
    timeoutMs,
    retryOnInvalidOutput,
    planRateLimit = { max: 1000, windowMs: 60_000 },
    authRequired = false,
    quota = null,
    token = null,
  } = options;

  const dir = await mkdtemp(path.join(tmpdir(), 'taskflow-test-'));
  const dataFile = path.join(dir, 'tasks.json');

  const store = await new TaskStore(dataFile).init();
  // The JSON backend is single-workspace, so every token resolves to this one
  // store — matching how local development runs.
  const storage = {
    kind: 'json',
    quota,
    async openWorkspace() {
      return store;
    },
    async close() {},
  };

  const serviceDeps = {
    provider,
    timeoutMs,
    retryOnInvalidOutput,
    logger: silentLogger,
    quota,
  };
  const app = createApp({
    storage,
    planService: createPlanService(serviceDeps),
    brainDumpService: createBrainDumpService(serviceDeps),
    planRateLimit,
    authRequired,
  });

  const server = await new Promise((resolve, reject) => {
    const s = app.listen(0, '127.0.0.1');
    s.once('listening', () => resolve(s));
    s.once('error', reject);
  });

  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  /**
   * @param {string} pathname
   * @param {{ method?: string, body?: unknown, headers?: Record<string,string>, rawBody?: string }} [requestOptions]
   */
  async function request(pathname, requestOptions = {}) {
    const { method = 'GET', body, rawBody, headers = {} } = requestOptions;
    const init = { method, headers: { ...headers } };

    // A default token lets auth-required servers be driven without every call
    // repeating it; pass `headers.Authorization` to override, or token: null.
    if (token && init.headers.Authorization === undefined) {
      init.headers.Authorization = `Bearer ${token}`;
    }

    if (rawBody !== undefined) {
      init.body = rawBody;
      init.headers['Content-Type'] ??= 'application/json';
    } else if (body !== undefined) {
      init.body = JSON.stringify(body);
      init.headers['Content-Type'] ??= 'application/json';
    }

    const res = await fetch(`${baseUrl}${pathname}`, init);
    const text = await res.text();
    let json;
    if (text !== '') {
      try {
        json = JSON.parse(text);
      } catch {
        json = undefined;
      }
    }
    return { status: res.status, headers: res.headers, text, json };
  }

  async function close() {
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }

  return { request, close, baseUrl, dataFile, store };
}

/** Creates a task through the API and returns it. */
export async function createTask(request, title = `task-${randomUUID()}`) {
  const res = await request('/api/tasks', { method: 'POST', body: { title } });
  if (res.status !== 201) {
    throw new Error(`Failed to create task: ${res.status} ${res.text}`);
  }
  return res.json.task;
}

/** A minimal valid plan payload, as a provider would return it. */
export function samplePlanPayload(overrides = {}) {
  return {
    tasks: [
      {
        id: 'step-1',
        title: 'Choose a training plan',
        description: 'Compare beginner 10K plans.',
        durationMinutes: 30,
        priority: 'high',
        order: 1,
        dependsOn: [],
      },
      {
        id: 'step-2',
        title: 'Buy running shoes',
        description: '',
        durationMinutes: 60,
        priority: 'medium',
        order: 2,
        dependsOn: ['step-1'],
      },
      {
        id: 'step-3',
        title: 'Run the first training week',
        description: 'Three easy runs.',
        durationMinutes: 180,
        priority: 'low',
        order: 3,
        dependsOn: ['step-1', 'step-2'],
      },
    ],
    ...overrides,
  };
}

/** A minimal valid brain-dump payload, as a provider would return it. */
export function sampleSuggestionsPayload(overrides = {}) {
  return {
    suggestions: [
      {
        id: 'item-1',
        title: 'Email the landlord about the boiler',
        description: 'Mention it has been out since Tuesday.',
        priority: 'high',
        durationMinutes: 10,
        dueAt: null,
      },
      {
        id: 'item-2',
        title: 'Book dentist appointment',
        description: '',
        priority: 'medium',
        durationMinutes: 15,
        dueAt: null,
      },
    ],
    ...overrides,
  };
}

/**
 * Provider stand-in that returns whatever it is given, in sequence. The same
 * queue serves generatePlan and generateSuggestions, so a single stub covers
 * either endpoint.
 */
export function stubProvider(...responses) {
  const calls = [];
  const queue = [...responses];

  async function respond(request) {
    calls.push(request);
    const next = queue.length > 1 ? queue.shift() : queue[0];
    if (typeof next === 'function') return next(request);
    return next;
  }

  return {
    name: 'stub',
    calls,
    get callCount() {
      return calls.length;
    },
    generatePlan: respond,
    generateSuggestions: respond,
  };
}
