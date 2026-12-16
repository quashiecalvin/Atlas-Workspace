import { createHash } from 'node:crypto';

import { ApiError } from '../plan/errors.js';

/** A browser-generated token: 64 lowercase hex characters. */
const TOKEN_PATTERN = /^[0-9a-f]{64}$/;

/** Paths that are reachable without a token. */
const PUBLIC_PATHS = new Set(['/api/health']);

/** Methods that can cause a workspace row to be created. */
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const unauthorized = (message) => new ApiError(401, 'UNAUTHORIZED', message);

/** The workspace id is the hash — the token itself is never stored or logged. */
export function workspaceIdForToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

/** IPs are hashed before they are used as a quota key, so no raw IP is stored. */
export function hashIp(ip) {
  return createHash('sha256').update(String(ip ?? 'unknown')).digest('hex').slice(0, 32);
}

/**
 * Requires `Authorization: Bearer <64 lowercase hex>` on every route except
 * `GET /api/health` and CORS preflight, resolves the caller's workspace, and
 * attaches a store scoped to it.
 *
 * The token is a bearer credential: it is hashed immediately, never persisted,
 * and never written to a log line.
 *
 * @param {object} deps
 * @param {{openWorkspace: Function}} deps.storage
 * @param {boolean} deps.required when false, an absent token falls back to the
 *   local single workspace — local development only, never production.
 */
export function createAuthMiddleware({ storage, required, provisioningLimit = Infinity }) {
  return async function authenticate(req, res, next) {
    if (req.method === 'OPTIONS' || PUBLIC_PATHS.has(req.path)) return next();

    const header = req.get('authorization') ?? '';
    const match = /^Bearer\s+(\S+)$/i.exec(header.trim());

    if (!match) {
      if (!required) {
        req.workspaceId = 'local';
        req.store = await storage.openWorkspace('local');
        return next();
      }
      return next(
        unauthorized('Authorization: Bearer <64 hex characters> is required'),
      );
    }

    const token = match[1];
    if (!TOKEN_PATTERN.test(token)) {
      // Deliberately does not echo the value back.
      return next(unauthorized('Bearer token must be 64 lowercase hexadecimal characters'));
    }

    req.workspaceId = workspaceIdForToken(token);
    req.ipHash = hashIp(req.ip);
    req.store = await storage.openWorkspace(req.workspaceId);

    // Bound workspace creation: a caller that mints fresh tokens could
    // otherwise provision unlimited storage. Only a request that would actually
    // create a row is charged, so reads stay free and never provision.
    if (req.store.isNew && MUTATING_METHODS.has(req.method) && storage.quota) {
      const allowed = await storage.quota.consumeProvisioning({
        ipHash: req.ipHash,
        limit: provisioningLimit,
      });
      if (!allowed.ok) {
        const seconds = Math.max(1, Math.ceil((Date.parse(allowed.resetAt) - Date.now()) / 1000));
        return next(
          new ApiError(
            429,
            'RATE_LIMITED',
            'Too many new workspaces from this address. Please try again later.',
            { headers: { 'Retry-After': String(seconds) } },
          ),
        );
      }
    }

    return next();
  };
}
