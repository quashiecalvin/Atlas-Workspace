import { createHash } from 'node:crypto';

import { ApiError, ProviderError, aiError, aiTimeout, aiUnavailable } from './errors.js';
import { validatePlanTasks } from './validatePlan.js';
import { validateSuggestions } from './validateSuggestions.js';

export const DEFAULT_TIMEOUT_MS = 30_000;

/** Below this much remaining budget a retry cannot realistically finish. */
const RETRY_MIN_REMAINING_MS = 1_000;

/**
 * Shared orchestration for every AI-backed endpoint: one whole-request
 * deadline, an optional single retry when provider output fails validation,
 * server-side validation, and mapping of every failure onto the contract's
 * status codes.
 *
 * Goal and brain-dump text are never logged — only a length and a short digest,
 * so repeat requests can be correlated without storing what was written.
 *
 * @param {object} deps
 * @param {{generatePlan?: Function, generateSuggestions?: Function, name?: string}|null} deps.provider
 * @param {number} [deps.timeoutMs] whole-request budget
 * @param {boolean} [deps.retryOnInvalidOutput]
 */
function createRunner({
  provider,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  retryOnInvalidOutput = true,
  logger = console,
  quota = null,
}) {
  const maxAttempts = retryOnInvalidOutput ? 2 : 1;

  /**
   * @param {object} call
   * @param {string} call.method provider method to invoke
   * @param {object} call.payload arguments for that method
   * @param {(raw: unknown) => {ok: boolean, reason?: string}} call.validate
   * @param {string} call.digestOf the user text to digest for logging
   * @param {string} call.label short name used in log lines
   */
  return async function run({ method, payload, validate, digestOf, label }) {
    if (!provider) {
      // An operator has to act, so this is explicitly not retryable.
      throw aiUnavailable('The planning provider is not configured on the server.', false);
    }

    const trace = {
      length: digestOf.length,
      digest: createHash('sha256').update(digestOf).digest('hex').slice(0, 8),
      provider: provider.name ?? 'unknown',
    };

    const controller = new AbortController();
    const startedAt = Date.now();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    try {
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        // Charged per ATTEMPT, so a retry after unusable output costs quota
        // too — otherwise provoking retries would double the real spend.
        if (quota) {
          const allowed = await quota.consume({
            workspaceId: payload.workspaceId ?? 'local',
            ipHash: payload.ipHash ?? 'unknown',
          });
          if (!allowed.ok) {
            logger.warn(
              `[${label}] ${allowed.scope} quota exhausted (limit ${allowed.limit}, resets ${allowed.resetAt})`,
            );
            throw quotaExceeded(allowed);
          }
        }

        let raw;
        try {
          raw = await provider[method]({ ...payload, signal: controller.signal });
        } catch (err) {
          throw mapProviderError(err, { timedOut, logger, trace, label });
        }

        const result = validate(raw);
        if (result.ok) {
          logger.info?.(
            `[${label}] ok in ${Date.now() - startedAt}ms (attempt ${attempt}, ${
              trace.digest
            }, ${trace.length} chars)`,
          );
          return result;
        }

        logger.warn(
          `[${label}] provider output rejected on attempt ${attempt}/${maxAttempts} (${trace.digest}): ${result.reason}`,
        );

        const remaining = timeoutMs - (Date.now() - startedAt);
        if (attempt < maxAttempts && remaining <= RETRY_MIN_REMAINING_MS) {
          logger.warn(
            `[${label}] skipping retry for ${trace.digest}: only ${remaining}ms of budget left`,
          );
          break;
        }
      }

      // Validation failed every attempt. Transient in character, so the client
      // may usefully retry — but never a fabricated result.
      throw aiUnavailable(
        'The planning provider returned an unusable response. Please try again.',
        true,
      );
    } finally {
      clearTimeout(timer);
    }
  };
}

/**
 * POST /api/plan — goal decomposition into an ordered plan.
 */
export function createPlanService(deps) {
  const run = createRunner(deps);
  return {
    get available() {
      return Boolean(deps.provider);
    },
    async generatePlan({ goal, context, workspaceId, ipHash }) {
      const result = await run({
        method: 'generatePlan',
        payload: { goal, context, workspaceId, ipHash },
        validate: validatePlanTasks,
        digestOf: goal,
        label: 'plan',
      });
      return { goal, tasks: result.tasks };
    },
  };
}

/**
 * POST /api/brain-dump — unstructured text into reviewable suggestions.
 * Reuses the same provider, deadline, retry and validation machinery.
 */
export function createBrainDumpService(deps) {
  const run = createRunner(deps);
  return {
    get available() {
      return Boolean(deps.provider);
    },
    async generateSuggestions({ text, context, workspaceId, ipHash }) {
      const result = await run({
        method: 'generateSuggestions',
        payload: { text, context, workspaceId, ipHash },
        validate: validateSuggestions,
        digestOf: text,
        label: 'brain-dump',
      });
      return { suggestions: result.suggestions };
    },
  };
}

/**
 * A spent quota is throttling, so it reuses the contract's RATE_LIMITED code
 * and carries Retry-After pointing at the window reset.
 */
function quotaExceeded({ scope, limit: cap, resetAt }) {
  const seconds = Math.max(1, Math.ceil((Date.parse(resetAt) - Date.now()) / 1000));
  const error = new ApiError(
    429,
    'RATE_LIMITED',
    scope === 'global'
      ? 'This deployment has reached its shared AI usage limit. Please try again later.'
      : `The ${scope} AI usage limit of ${cap} has been reached. Please try again later.`,
    { headers: { 'Retry-After': String(seconds) } },
  );
  error.quotaScope = scope;
  return error;
}

function mapProviderError(err, { timedOut, logger, trace, label }) {
  if (err?.name === 'AbortError' || timedOut) {
    logger.warn(`[${label}] provider timed out (${trace.digest})`);
    return aiTimeout();
  }

  if (err instanceof ProviderError) {
    switch (err.kind) {
      case 'auth':
      case 'config':
        // Operator must act; retrying changes nothing.
        logger.error(`[${label}] provider ${err.kind} failure: ${err.message}`);
        return aiUnavailable(
          'The planning provider is not correctly configured on the server.',
          false,
        );
      case 'outage':
        logger.warn(`[${label}] provider outage: ${err.message}`);
        return aiUnavailable(
          'The planning provider is temporarily unavailable. Please try again.',
          true,
        );
      case 'output':
        logger.warn(`[${label}] unusable provider response: ${err.message}`);
        return aiUnavailable(
          'The planning provider returned an unusable response. Please try again.',
          true,
        );
      default:
        break;
    }
  }

  logger.error(`[${label}] unexpected failure:`, err);
  return aiError();
}
