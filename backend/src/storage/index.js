import pg from 'pg';

import { FileQuotaStore, PgQuotaStore } from '../quota.js';
import { resolveConnection } from './connection.js';
import { DocumentStore } from './document.js';
import { FileAdapter } from './fileAdapter.js';
import { PgAdapter } from './pgAdapter.js';
import {
  assertPrivilegesAcceptable,
  ensureSchema,
  verifySchemaPrivileges,
} from './schema.js';

/** The single workspace the local JSON store serves. */
export const LOCAL_WORKSPACE_ID = 'local';

/**
 * Chooses a storage backend. Production always gets Postgres; there is no JSON
 * fallback, and `loadConfig` refuses to boot without DATABASE_URL.
 *
 * Both backends expose the same surface:
 *   kind, openWorkspace(id), quota, close()
 */
export async function createStorage(config) {
  return config.databaseUrl ? createPostgresStorage(config) : createJsonStorage(config);
}

async function createJsonStorage(config) {
  const adapter = new FileAdapter(config.dataFile);
  const store = new DocumentStore(adapter);
  await store.init();

  const quota = new FileQuotaStore({
    file: `${config.dataFile}.ai-quota.json`,
    limits: config.aiQuota,
    windowMs: config.aiQuotaWindowMs,
  });

  return {
    kind: 'json',
    describe: () => `JSON file ${adapter.file}`,
    backupPath: adapter.backupPath,
    version: store.version,
    quota,
    // Single-workspace by design: the local file keeps working unchanged, so
    // every token maps to the same document. Isolation is a Postgres property.
    async openWorkspace() {
      return store;
    },
    async close() {
      await adapter.close();
      await quota.close();
    },
  };
}

async function createPostgresStorage(config) {
  // Throws if the URL could permit an unencrypted connection in production.
  const { connectionString, ssl, host } = resolveConnection(config.databaseUrl, {
    production: config.production,
  });

  const pool = new pg.Pool({
    connectionString,
    ssl,
    max: config.databasePoolMax,
    application_name: 'atlas-backend',
  });

  // Creates only what is missing, so a least-privilege role owning a
  // pre-created schema needs no CREATE grant.
  const { created, revoked } = await ensureSchema(pool);

  // Then verify what those roles can ACTUALLY do, rather than trusting that the
  // revoke above succeeded. A pre-locked schema owned by another role passes
  // here even though its revoke failed — that is the point. Verification that
  // cannot complete throws, so production never assumes privacy it has not
  // confirmed.
  let privileges;
  try {
    privileges = await verifySchemaPrivileges(pool);
  } catch (err) {
    await pool.end().catch(() => {});
    throw err;
  }

  try {
    assertPrivilegesAcceptable({ privileges, production: config.production });
  } catch (err) {
    await pool.end().catch(() => {});
    throw err;
  }

  const quota = new PgQuotaStore({
    pool,
    limits: config.aiQuota,
    windowMs: config.aiQuotaWindowMs,
  });

  return {
    kind: 'postgres',
    schemaCreated: created,
    publicAccessRevoked: revoked,
    privilegesVerified: privileges.ok,
    rolesChecked: privileges.rolesChecked,
    describe: () =>
      `Postgres ${host ?? 'unknown host'} (schema "atlas", TLS ${ssl ? 'verified' : 'off'})`,
    version: null,
    quota,
    pool,
    /**
     * Loads one workspace. A read of an unknown workspace returns an empty
     * document and inserts nothing — a GET can never provision storage.
     */
    async openWorkspace(workspaceId) {
      const store = new DocumentStore(
        new PgAdapter({
          pool,
          workspaceId,
          maxBytes: config.maxDocumentBytes,
          maxWorkspaces: config.maxWorkspaces,
        }),
      );
      await store.init();
      return store;
    },
    async close() {
      await quota.close();
      await pool.end();
    },
  };
}
