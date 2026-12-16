/**
 * Error model for POST /api/plan.
 *
 * `ApiError` carries the exact `{error, code}` envelope the Atlas Phase 1
 * contract specifies, plus the optional additive `retryable` hint.
 * `ProviderError` is internal: the provider layer raises it, and the plan
 * service maps each `kind` onto the contract's status codes.
 */

export class ApiError extends Error {
  /**
   * @param {number} status HTTP status
   * @param {string} code contract error code
   * @param {string} message human-readable, safe to show a user
   * @param {{ retryable?: boolean, headers?: Record<string, string> }} [options]
   */
  constructor(status, code, message, options = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    if (typeof options.retryable === 'boolean') this.retryable = options.retryable;
    if (options.headers) this.headers = options.headers;
  }

  /** @returns {{error: string, code: string, retryable?: boolean}} */
  toBody() {
    const body = { error: this.message, code: this.code };
    if (typeof this.retryable === 'boolean') body.retryable = this.retryable;
    return body;
  }
}

export const invalidInput = (message) => new ApiError(400, 'INVALID_INPUT', message);

export const rateLimited = (message, headers) =>
  new ApiError(429, 'RATE_LIMITED', message, { headers });

export const aiTimeout = (message = 'The planning provider did not respond in time.') =>
  new ApiError(504, 'AI_TIMEOUT', message);

/**
 * @param {string} message
 * @param {boolean} retryable false when an operator must act (missing or
 *   rejected credentials, misconfiguration); true for transient failures.
 */
export const aiUnavailable = (message, retryable) =>
  new ApiError(503, 'AI_UNAVAILABLE', message, { retryable });

export const aiError = (message = 'Unexpected error while generating the plan.') =>
  new ApiError(500, 'AI_ERROR', message);

/** Internal provider-layer failure. */
export class ProviderError extends Error {
  /**
   * @param {'auth'|'config'|'outage'|'output'} kind
   *   auth   — credentials missing or rejected (operator must act)
   *   config — the request was refused as malformed/unsupported (e.g. bad model)
   *   outage — provider unreachable, throttled, or returned 5xx (transient)
   *   output — provider responded but the payload was unusable
   * @param {string} message
   * @param {{ cause?: unknown }} [options]
   */
  constructor(kind, message, options = {}) {
    super(message, options);
    this.name = 'ProviderError';
    this.kind = kind;
  }
}
