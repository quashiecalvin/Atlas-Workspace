import { authorization } from './workspace.js';

const API_ROOT = import.meta.env.VITE_API_URL || 'http://127.0.0.1:3001';
const API = `${API_ROOT}/api`;

const isolated = import.meta.env.PROD || import.meta.env.VITE_ISOLATED === 'true';
const pending = new Set();

async function request(path, options = {}) {
  const write = options.method && options.method !== 'GET';
  const key = write && JSON.stringify([options.method, path, options.body]);
  if (pending.has(key)) throw new Error('Already saving this change. Please wait.');
  if (write) pending.add(key);
  try {
    const headers = options.body ? { 'Content-Type': 'application/json' } : {};
    if (isolated) headers.Authorization = await authorization();
    let response, body;
    try {
      response = await fetch(API + path, {
        ...options, headers, redirect: 'error', credentials: 'omit', cache: 'no-store',
        signal: AbortSignal.timeout(90000)
      });
      if (response.status === 204) return null;
      body = await response.json();
      if (!body || typeof body !== 'object') throw new Error();
    } catch {
      throw new Error(write
        ? 'Atlas lost the connection. Reload to check whether your change was saved before trying again.'
        : 'Atlas could not connect. Check your connection and try again.');
    }
    if (!response.ok) {
      const error = new Error(body.error || 'Atlas could not complete the request. Please try again.');
      Object.assign(error, { status: response.status, code: body.code,
        retryable: body.retryable, currentRevision: body.currentRevision });
      throw error;
    }
    return body;
  } finally {
    if (write) pending.delete(key);
  }
}

const json = (method, value) => ({ method, body: JSON.stringify(value) });
export const api = {
  root: API,
  request,
  getWorkspace: () => request('/workspace'),
  getTasks: () => request('/tasks'),
  createTask: (task) => request('/tasks', json('POST', task)),
  bulkCreateTasks: (tasks) => request('/tasks/bulk', json('POST', { tasks })),
  getReminders: (status, dueBefore) => request(`/reminders?${new URLSearchParams({ ...(status ? { status } : {}), ...(dueBefore ? { dueBefore } : {}) })}`),
  updateReminder: (id, action, extra = {}) => request(`/reminders/${id}`, json('PATCH', { action, ...extra })),
  updateTask: (id, patch) => request(`/tasks/${id}`, json('PATCH', patch)),
  deleteTask: (id) => request(`/tasks/${id}`, { method: 'DELETE' }),
  createGoal: (goal) => request('/goals', json('POST', goal)),
  patchGoal: (id, patch) => request(`/goals/${id}`, json('PATCH', patch)),
  createProject: (project) => request('/projects', json('POST', project)),
  brainDump: (text, context) => request('/brain-dump', json('POST', { text, context })),
  decomposeGoal: (goal, context) => request('/plan', json('POST', { goal, context })),
  proposeDay: (input) => request('/daily-plans/propose', json('POST', input)),
  saveDay: (date, proposal, expectedRevision) => request(`/daily-plans/${date}`, json('PUT', { proposal, expectedRevision })),
  getFocusSessions: (from, to) => request(`/focus-sessions?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
  startFocus: (session) => request('/focus-sessions', json('POST', session)),
  updateFocus: (id, action, at) => request(`/focus-sessions/${id}`, json('PATCH', { action, ...(at ? { at } : {}) })),
  getInsights: (from, to, timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone) => request(`/insights?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&timeZone=${encodeURIComponent(timeZone)}`),
};

export function localDateNow() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export function dayRange(days = 30) {
  const to = new Date();
  const from = new Date(to.getTime() - days * 86400000);
  return { from: from.toISOString(), to: to.toISOString() };
}
