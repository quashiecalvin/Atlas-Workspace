import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { DEFAULT_GEMINI_MODEL } from './ai/gemini.js';
import { DEFAULT_CORS_ORIGINS } from './app.js';
import { DEFAULT_TIMEOUT_MS } from './plan/service.js';

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const DEFAULT_RATE_LIMIT_MAX = 10;
const DEFAULT_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const DEFAULT_QUOTA_WINDOW_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MAX_DOCUMENT_BYTES = 1024 * 1024;

/** Bounded, so a misconfiguration cannot trust an arbitrary chain. */
function trustedHops(raw) {
  if (raw === undefined || raw.trim() === '') return 0;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 3) {
    throw new Error(`Invalid TRUST_PROXY_HOPS: ${raw} (expected an integer from 0 to 3)`);
  }
  return parsed;
}

function positiveInt(raw, fallback, name) {
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`Invalid ${name}: ${raw} (expected a positive integer)`);
  }
  return parsed;
}

/** `0` or `unlimited` disables a cap; anything else must be a positive integer. */
function limit(raw, fallback, name) {
  if (raw === undefined || raw.trim() === '') return fallback;
  if (['0', 'unlimited', 'none'].includes(raw.trim().toLowerCase())) return Infinity;
  return positiveInt(raw, fallback, name);
}

/**
 * Reads configuration from the environment.
 *
 * Production is strict and fails fast: no DATABASE_URL, no PUBLIC_ORIGIN, or a
 * provider other than Gemini refuses to boot. Nothing degrades silently to the
 * JSON store. A missing GEMINI_API_KEY is NOT fatal — the server boots and the
 * AI endpoints report 503.
 */
export function loadConfig(env = process.env) {
  const production = env.NODE_ENV === 'production';

  const port = Number.parseInt(env.PORT ?? '3001', 10);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid PORT: ${env.PORT}`);
  }

  const databaseUrl = env.DATABASE_URL?.trim() || '';
  if (production && !databaseUrl) {
    throw new Error(
      'DATABASE_URL is required in production. There is no JSON fallback; refusing to start.',
    );
  }

  // Resolved against the backend directory, not the shell's cwd. Local only:
  // when DATABASE_URL is set, the JSON store is not used at all.
  const dataFile = path.resolve(backendRoot, env.DATA_FILE ?? 'data/tasks.json');

  let publicOrigin = env.PUBLIC_ORIGIN?.trim() || '';
  if (production && !publicOrigin) {
    throw new Error(
      'PUBLIC_ORIGIN is required in production: the exact browser origin allowed by CORS.',
    );
  }
  if (production) {
    let parsed;
    try {
      parsed = new URL(publicOrigin);
    } catch {
      throw new Error(`PUBLIC_ORIGIN must be an absolute URL (saw "${publicOrigin}")`);
    }
    if (parsed.protocol !== 'https:') {
      throw new Error(
        `PUBLIC_ORIGIN must be https in production (saw "${parsed.protocol}//"). ` +
          'A bearer token must never travel over plaintext.',
      );
    }
    if (parsed.pathname !== '/' || parsed.search || parsed.hash) {
      throw new Error(
        `PUBLIC_ORIGIN must be a bare origin with no path, query or fragment (saw "${publicOrigin}")`,
      );
    }
    // Normalize to the exact origin the browser will send.
    publicOrigin = parsed.origin;
  }

  let corsOrigin;
  if (production) {
    corsOrigin = [publicOrigin];
  } else {
    const configured = env.CORS_ORIGIN?.trim();
    if (configured === '*') {
      corsOrigin = '*';
    } else if (configured) {
      corsOrigin = configured
        .split(',')
        .map((origin) => origin.trim())
        .filter(Boolean);
    } else {
      corsOrigin = DEFAULT_CORS_ORIGINS;
    }
  }

  const aiProvider = env.AI_PROVIDER?.trim() || 'gemini';
  if (production && aiProvider !== 'gemini') {
    throw new Error(
      `AI_PROVIDER must be "gemini" in production (saw "${aiProvider}"). There is no paid fallback.`,
    );
  }

  return {
    production,
    port,
    // Loopback by default: there is no public auth story beyond the workspace
    // token, so the server must not be reachable off-host unless HOST says so.
    host: env.HOST?.trim() || '127.0.0.1',
    publicOrigin: publicOrigin || null,
    corsOrigin,

    // Storage
    databaseUrl,
    dataFile,
    databasePoolMax: positiveInt(env.DATABASE_POOL_MAX, 10, 'DATABASE_POOL_MAX'),
    maxDocumentBytes: positiveInt(
      env.MAX_DOCUMENT_BYTES,
      DEFAULT_MAX_DOCUMENT_BYTES,
      'MAX_DOCUMENT_BYTES',
    ),
    maxWorkspaces: limit(env.MAX_WORKSPACES, 1000, 'MAX_WORKSPACES'),
    maxNewWorkspacesPerIp: limit(
      env.MAX_NEW_WORKSPACES_PER_IP,
      20,
      'MAX_NEW_WORKSPACES_PER_IP',
    ),

    // Auth is forced whenever real storage is configured: a Postgres-backed
    // workspace is meaningless without the token that identifies it. It stays
    // optional only for the single-workspace local JSON store.
    authRequired:
      production || Boolean(databaseUrl) || env.AUTH_REQUIRED?.trim() === 'true',

    // Hops of trusted reverse proxy in front of the app, for req.ip. Default 0
    // (off): trusting X-Forwarded-For when nothing sets it lets a client spoof
    // its own IP and sidestep per-IP quotas. Render/Heroku-style hosting needs 1.
    trustProxyHops: trustedHops(env.TRUST_PROXY_HOPS),

    // AI / planning
    aiProvider,
    geminiApiKey: env.GEMINI_API_KEY?.trim() || '',
    geminiModel: env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL,
    openaiApiKey: production ? '' : env.OPENAI_API_KEY?.trim() || '',
    openaiModel: env.OPENAI_MODEL?.trim() || 'gpt-4o-mini',
    aiTimeoutMs: positiveInt(env.AI_TIMEOUT_MS, DEFAULT_TIMEOUT_MS, 'AI_TIMEOUT_MS'),

    // Persistent AI quotas, counted per provider attempt (retries included).
    aiQuota: {
      workspace: limit(env.AI_QUOTA_WORKSPACE, 50, 'AI_QUOTA_WORKSPACE'),
      ip: limit(env.AI_QUOTA_IP, 100, 'AI_QUOTA_IP'),
      global: limit(env.AI_QUOTA_GLOBAL, 500, 'AI_QUOTA_GLOBAL'),
    },
    aiQuotaWindowMs: positiveInt(
      env.AI_QUOTA_WINDOW_MS,
      DEFAULT_QUOTA_WINDOW_MS,
      'AI_QUOTA_WINDOW_MS',
    ),

    // In-memory burst limiter, separate from the persistent quotas above.
    planRateLimit: {
      max: positiveInt(env.PLAN_RATE_LIMIT_MAX, DEFAULT_RATE_LIMIT_MAX, 'PLAN_RATE_LIMIT_MAX'),
      windowMs: positiveInt(
        env.PLAN_RATE_LIMIT_WINDOW_MS,
        DEFAULT_RATE_LIMIT_WINDOW_MS,
        'PLAN_RATE_LIMIT_WINDOW_MS',
      ),
    },
  };
}
