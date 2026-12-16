import { readFile, rename, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

import { SCHEMA } from './storage/pgAdapter.js';

/**
 * Persistent AI usage quotas at three scopes: per workspace, per IP and
 * global.
 *
 * `consume` is called once per PROVIDER ATTEMPT, so a retry after unusable
 * output costs quota too — otherwise a workspace could double its real spend
 * by reliably provoking retries.
 *
 * All three scopes are consumed in one transaction: if any is exhausted,
 * nothing is charged, so a rejected request never silently burns the other
 * budgets.
 */

export const QUOTA_SCOPES = Object.freeze(['workspace', 'ip', 'global']);

/** Start of the fixed window containing `now`. */
export function windowStart(now, windowMs) {
  return new Date(Math.floor(now / windowMs) * windowMs);
}

/** Postgres-backed quota — the production store. */
export class PgQuotaStore {
  #pool;
  #limits;
  #windowMs;

  constructor({ pool, limits, windowMs }) {
    this.#pool = pool;
    this.#limits = limits;
    this.#windowMs = windowMs;
  }

  /**
   * @param {{workspaceId: string, ipHash: string}} subject
   * @returns {Promise<{ok: true} | {ok: false, scope: string, limit: number, resetAt: string}>}
   */
  async consume({ workspaceId, ipHash }) {
    const start = windowStart(Date.now(), this.#windowMs);
    const resetAt = new Date(start.getTime() + this.#windowMs).toISOString();

    const subjects = {
      workspace: workspaceId,
      ip: ipHash,
      global: 'global',
    };

    const client = await this.#pool.connect();
    try {
      await client.query('begin');

      for (const scope of QUOTA_SCOPES) {
        const limit = this.#limits[scope];
        if (!Number.isFinite(limit)) continue;

        // The WHERE on DO UPDATE is what enforces the cap atomically: when the
        // row is already at the limit no row comes back, and nothing increments.
        const { rows } = await client.query(
          `insert into ${SCHEMA}.ai_quota_usage (scope, subject, window_start, count)
           values ($1, $2, $3, 1)
           on conflict (scope, subject, window_start)
             do update set count = ${SCHEMA}.ai_quota_usage.count + 1
             where ${SCHEMA}.ai_quota_usage.count < $4
           returning count`,
          [scope, subjects[scope], start, limit],
        );

        if (rows.length === 0) {
          await client.query('rollback');
          return { ok: false, scope, limit, resetAt };
        }
      }

      await client.query('commit');
      return { ok: true };
    } catch (err) {
      await client.query('rollback').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  /** Counts a new workspace against a per-IP provisioning budget. */
  async consumeProvisioning({ ipHash, limit }) {
    if (!Number.isFinite(limit)) return { ok: true };

    const start = windowStart(Date.now(), this.#windowMs);
    const { rows } = await this.#pool.query(
      `insert into ${SCHEMA}.provisioning_usage (subject, window_start, count)
       values ($1, $2, 1)
       on conflict (subject, window_start)
         do update set count = ${SCHEMA}.provisioning_usage.count + 1
         where ${SCHEMA}.provisioning_usage.count < $3
       returning count`,
      [ipHash, start, limit],
    );

    return rows.length === 0
      ? { ok: false, scope: 'provisioning', limit, resetAt: new Date(start.getTime() + this.#windowMs).toISOString() }
      : { ok: true };
  }

  async close() {}
}

/**
 * File-backed quota for local development. Persists across restarts, which is
 * the point of the exercise — an in-memory counter would reset on every reload
 * and prove nothing.
 */
export class FileQuotaStore {
  #file;
  #limits;
  #windowMs;
  #state = null;
  #queue = Promise.resolve();

  constructor({ file, limits, windowMs }) {
    this.#file = path.resolve(file);
    this.#limits = limits;
    this.#windowMs = windowMs;
  }

  async #read() {
    if (this.#state) return this.#state;
    try {
      this.#state = JSON.parse(await readFile(this.#file, 'utf8'));
    } catch {
      this.#state = { counts: {}, provisioning: {} };
    }
    this.#state.counts ??= {};
    this.#state.provisioning ??= {};
    return this.#state;
  }

  async #write() {
    const tmp = `${this.#file}.${randomUUID()}.tmp`;
    await writeFile(tmp, `${JSON.stringify(this.#state, null, 2)}\n`, 'utf8');
    await rename(tmp, this.#file);
  }

  /** Serialized so concurrent requests cannot lose an increment. */
  #serialize(work) {
    const next = this.#queue.then(work, work);
    this.#queue = next.then(
      () => {},
      () => {},
    );
    return next;
  }

  async consume({ workspaceId, ipHash }) {
    return this.#serialize(async () => {
      const state = await this.#read();
      const start = windowStart(Date.now(), this.#windowMs);
      const resetAt = new Date(start.getTime() + this.#windowMs).toISOString();
      const subjects = { workspace: workspaceId, ip: ipHash, global: 'global' };

      // Check every scope before charging any of them.
      for (const scope of QUOTA_SCOPES) {
        const limit = this.#limits[scope];
        if (!Number.isFinite(limit)) continue;
        const key = `${scope}:${subjects[scope]}:${start.toISOString()}`;
        if ((state.counts[key] ?? 0) >= limit) {
          return { ok: false, scope, limit, resetAt };
        }
      }

      for (const scope of QUOTA_SCOPES) {
        if (!Number.isFinite(this.#limits[scope])) continue;
        const key = `${scope}:${subjects[scope]}:${start.toISOString()}`;
        state.counts[key] = (state.counts[key] ?? 0) + 1;
      }

      await this.#write();
      return { ok: true };
    });
  }

  async consumeProvisioning() {
    // The local JSON store is single-workspace, so there is nothing to bound.
    return { ok: true };
  }

  async close() {
    await this.#queue.catch(() => {});
  }
}
