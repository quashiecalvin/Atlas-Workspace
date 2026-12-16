import { emptyDocument, migrateDocument } from '../migrate.js';
import { PROVISIONING_LOCK, SCHEMA } from './schema.js';

export { SCHEMA };

/** Raised when a mutation would push the document past its size cap. */
export class DocumentTooLargeError extends Error {
  constructor(bytes, limit) {
    super(`Workspace document would be ${bytes} bytes, over the ${limit} byte limit`);
    this.name = 'DocumentTooLargeError';
  }
}

/** Raised when a new workspace would exceed the provisioning cap. */
export class WorkspaceLimitError extends Error {
  constructor(limit) {
    super(`Refusing to provision a new workspace: the limit of ${limit} is reached`);
    this.name = 'WorkspaceLimitError';
  }
}

/**
 * Postgres persistence for one workspace.
 *
 * A workspace is one JSONB row. `load` never inserts — an unknown token reads
 * as an empty document, so a GET can never provision storage. The row is
 * created on the first write only.
 *
 * Every mutation runs in a transaction that takes a row lock before reading, so
 * concurrent writers serialize instead of clobbering each other. Provisioning
 * additionally takes a transaction-scoped advisory lock before counting, so two
 * concurrent first-writes cannot both pass the cap check and overshoot it.
 */
export class PgAdapter {
  #pool;
  #workspaceId;
  #maxBytes;
  #maxWorkspaces;
  #provisioned = false;

  constructor({ pool, workspaceId, maxBytes, maxWorkspaces }) {
    this.#pool = pool;
    this.#workspaceId = workspaceId;
    this.#maxBytes = maxBytes;
    this.#maxWorkspaces = maxWorkspaces;
  }

  get workspaceId() {
    return this.#workspaceId;
  }

  /** True once a row is known to exist for this workspace. */
  get provisioned() {
    return this.#provisioned;
  }

  /** Reads the workspace, or an unpersisted empty document when it is new. */
  async load() {
    const { rows } = await this.#pool.query(
      `select document from ${SCHEMA}.workspaces where id = $1`,
      [this.#workspaceId],
    );
    if (rows.length === 0) {
      this.#provisioned = false;
      return emptyDocument();
    }
    this.#provisioned = true;
    return migrateDocument(rows[0].document).document;
  }

  /**
   * @returns {Promise<{result: unknown, document: object}>}
   */
  async transact(mutator) {
    const client = await this.#pool.connect();
    try {
      await client.query('begin');

      let locked = await client.query(
        `select document from ${SCHEMA}.workspaces where id = $1 for update`,
        [this.#workspaceId],
      );

      if (locked.rows.length === 0) {
        // Serialize provisioning across connections: without this, two
        // concurrent first-writes could both see count < max and both insert.
        await client.query('select pg_advisory_xact_lock($1, $2)', PROVISIONING_LOCK);

        // Re-read under the lock: another transaction may have created the row
        // between the first select and acquiring the lock.
        locked = await client.query(
          `select document from ${SCHEMA}.workspaces where id = $1 for update`,
          [this.#workspaceId],
        );

        if (locked.rows.length === 0) {
          if (Number.isFinite(this.#maxWorkspaces)) {
            const { rows } = await client.query(
              `select count(*)::int as count from ${SCHEMA}.workspaces`,
            );
            if (rows[0].count >= this.#maxWorkspaces) {
              throw new WorkspaceLimitError(this.#maxWorkspaces);
            }
          }
          await client.query(
            `insert into ${SCHEMA}.workspaces (id, document) values ($1, $2)`,
            [this.#workspaceId, JSON.stringify(emptyDocument())],
          );
          locked = await client.query(
            `select document from ${SCHEMA}.workspaces where id = $1 for update`,
            [this.#workspaceId],
          );
        }
      }

      const document = migrateDocument(locked.rows[0].document).document;
      const result = mutator(document);

      const serialized = JSON.stringify(document);
      const bytes = Buffer.byteLength(serialized, 'utf8');
      if (bytes > this.#maxBytes) {
        throw new DocumentTooLargeError(bytes, this.#maxBytes);
      }

      await client.query(
        `update ${SCHEMA}.workspaces set document = $2, updated_at = now() where id = $1`,
        [this.#workspaceId, serialized],
      );
      await client.query('commit');
      this.#provisioned = true;

      return { result, document };
    } catch (err) {
      await client.query('rollback').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async close() {
    // The pool is owned by the backend, not by one workspace adapter.
  }
}
