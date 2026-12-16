/**
 * Connection-string hardening.
 *
 * TLS must not be weakenable through the URL. In production a connection string
 * carrying `sslmode=disable|allow|prefer`, or `ssl=false`, is rejected at boot
 * rather than quietly downgraded — `prefer` is included because it silently
 * falls back to plaintext when the server declines TLS, which is exactly the
 * failure an attacker would induce.
 */

const WEAK_SSL_MODES = new Set(['disable', 'allow', 'prefer']);

export class InsecureConnectionError extends Error {
  constructor(message) {
    super(message);
    this.name = 'InsecureConnectionError';
  }
}

/**
 * @param {string} databaseUrl
 * @param {{production: boolean}} options
 * @returns {{connectionString: string, ssl: object|false, host: string|null}}
 */
export function resolveConnection(databaseUrl, { production }) {
  let url;
  try {
    url = new URL(databaseUrl);
  } catch {
    throw new InsecureConnectionError('DATABASE_URL is not a valid URL');
  }

  if (!['postgres:', 'postgresql:'].includes(url.protocol)) {
    throw new InsecureConnectionError(
      `DATABASE_URL must use postgres:// or postgresql:// (saw ${url.protocol}//)`,
    );
  }

  const sslmode = url.searchParams.get('sslmode')?.toLowerCase() ?? null;
  const sslParam = url.searchParams.get('ssl')?.toLowerCase() ?? null;
  const localhost = ['localhost', '127.0.0.1', '::1', ''].includes(url.hostname);

  if (production) {
    if (sslmode && WEAK_SSL_MODES.has(sslmode)) {
      throw new InsecureConnectionError(
        `DATABASE_URL sets sslmode=${sslmode}, which permits an unencrypted connection. Use sslmode=require or verify-full.`,
      );
    }
    if (sslParam === 'false' || sslParam === '0') {
      throw new InsecureConnectionError('DATABASE_URL sets ssl=false, which disables TLS.');
    }
    if (localhost) {
      throw new InsecureConnectionError(
        'DATABASE_URL points at localhost in production; expected a managed database host.',
      );
    }
  }

  // TLS off is permitted only for a local, non-production database.
  const ssl = production || !localhost ? { rejectUnauthorized: true } : false;

  // Strip the knobs so the driver cannot re-derive a weaker setting from them;
  // the explicit `ssl` object above is the single source of truth.
  url.searchParams.delete('sslmode');
  url.searchParams.delete('ssl');

  return { connectionString: url.toString(), ssl, host: url.hostname || null };
}
