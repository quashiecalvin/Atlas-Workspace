export const SCHEMA = 'atlas';

export const TABLES = Object.freeze(['workspaces', 'ai_quota_usage', 'provisioning_usage']);

/**
 * Advisory lock key for workspace provisioning. Any transaction that may insert
 * a new workspace takes this first, so the count cap cannot be raced by two
 * concurrent provisions.
 */
export const PROVISIONING_LOCK = Object.freeze([4919, 1]);

const CREATE_SCHEMA = `create schema if not exists ${SCHEMA};`;

const CREATE_TABLES = {
  workspaces: `
create table if not exists ${SCHEMA}.workspaces (
  id          text primary key,
  document    jsonb not null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);`,
  ai_quota_usage: `
create table if not exists ${SCHEMA}.ai_quota_usage (
  scope        text        not null,
  subject      text        not null,
  window_start timestamptz not null,
  count        integer     not null default 0,
  primary key (scope, subject, window_start)
);`,
  provisioning_usage: `
create table if not exists ${SCHEMA}.provisioning_usage (
  subject      text        not null,
  window_start timestamptz not null,
  count        integer     not null default 0,
  primary key (subject, window_start)
);`,
};

/**
 * Revokes every privilege from PUBLIC and from Supabase's API roles, so the
 * tables are unreachable through PostgREST. A non-owner role cannot revoke;
 * that is tolerated, because a pre-created schema is the operator's to lock
 * down and `setupSql()` prints exactly what to run.
 */
const REVOKE_SQL = `
revoke all on schema ${SCHEMA} from public;
revoke all on all tables in schema ${SCHEMA} from public;
do $$
declare
  target text;
begin
  foreach target in array array['anon', 'authenticated']
  loop
    if exists (select 1 from pg_roles where rolname = target) then
      execute format('revoke all on schema ${SCHEMA} from %I', target);
      execute format('revoke all on all tables in schema ${SCHEMA} from %I', target);
      execute format('revoke all on all sequences in schema ${SCHEMA} from %I', target);
    end if;
  end loop;
end
$$;`;

/** The DDL an operator runs by hand when the app's role is least-privilege. */
export function setupSql() {
  return [CREATE_SCHEMA, ...TABLES.map((table) => CREATE_TABLES[table]), REVOKE_SQL].join('\n');
}

/** Roles that must hold no privilege on the schema or its tables. */
export const FORBIDDEN_ROLES = Object.freeze(['public', 'anon', 'authenticated']);

const SCHEMA_PRIVILEGES = Object.freeze(['USAGE', 'CREATE']);
const TABLE_PRIVILEGES = Object.freeze([
  'SELECT',
  'INSERT',
  'UPDATE',
  'DELETE',
  'TRUNCATE',
  'REFERENCES',
  'TRIGGER',
]);

/** Raised when the schema is reachable by a role that must not reach it. */
export class SchemaExposedError extends Error {
  constructor(findings) {
    super(
      `Schema "${SCHEMA}" is reachable by roles that must have no access:\n` +
        findings.map((finding) => `  - ${finding}`).join('\n') +
        `\n\nFix it by running, as the schema owner:\n\n${setupSql()}`,
    );
    this.name = 'SchemaExposedError';
    this.findings = findings;
  }
}

/** Raised when the privilege check itself could not be completed. */
export class PrivilegeVerificationError extends Error {
  constructor(cause) {
    super(
      `Could not verify privileges on schema "${SCHEMA}": ${cause?.message ?? cause}. ` +
        'Refusing to start rather than assume the data is private.',
      { cause },
    );
    this.name = 'PrivilegeVerificationError';
  }
}

/**
 * Checks the EFFECTIVE privileges of PUBLIC, anon and authenticated — what they
 * can actually do, including anything inherited through PUBLIC or role
 * membership — rather than trusting that an earlier REVOKE succeeded.
 *
 * This is what lets a pre-locked schema owned by another role boot: the revoke
 * may well have failed, but if nothing is reachable the deployment is safe.
 *
 * @returns {Promise<{ok: boolean, findings: string[], rolesChecked: string[]}>}
 * @throws {PrivilegeVerificationError} when the check cannot be completed
 */
export async function verifySchemaPrivileges(pool) {
  try {
    const { rows: roleRows } = await pool.query(
      `select rolname from pg_roles where rolname = any($1)`,
      [FORBIDDEN_ROLES.filter((role) => role !== 'public')],
    );
    // PUBLIC is a pseudo-role: it is always present and always worth checking.
    const roles = ['public', ...roleRows.map((row) => row.rolname)];

    const findings = [];

    for (const role of roles) {
      for (const privilege of SCHEMA_PRIVILEGES) {
        const { rows } = await pool.query(
          'select has_schema_privilege($1, $2, $3) as granted',
          [role, SCHEMA, privilege],
        );
        if (rows[0].granted) findings.push(`${role} has ${privilege} on schema ${SCHEMA}`);
      }

      for (const table of TABLES) {
        const qualified = `${SCHEMA}.${table}`;
        const { rows: exists } = await pool.query('select to_regclass($1) is not null as present', [
          qualified,
        ]);
        if (!exists[0].present) continue;

        for (const privilege of TABLE_PRIVILEGES) {
          const { rows } = await pool.query(
            'select has_table_privilege($1, $2, $3) as granted',
            [role, qualified, privilege],
          );
          if (rows[0].granted) findings.push(`${role} has ${privilege} on ${qualified}`);
        }
      }
    }

    return { ok: findings.length === 0, findings, rolesChecked: roles };
  } catch (err) {
    if (err instanceof PrivilegeVerificationError) throw err;
    throw new PrivilegeVerificationError(err);
  }
}

/**
 * The fail-closed decision, kept separate so it can be asserted directly
 * rather than only through a live connection.
 *
 * Production refuses to start when anything is reachable. Development warns,
 * so a developer is told exactly what production would reject.
 *
 * @throws {SchemaExposedError}
 */
export function assertPrivilegesAcceptable({ privileges, production, logger = console }) {
  if (privileges.ok) return;

  if (production) throw new SchemaExposedError(privileges.findings);

  for (const finding of privileges.findings) logger.warn(`[db] ${finding}`);
  logger.warn(
    '[db] Schema is reachable by PUBLIC/anon/authenticated. This would refuse to boot in production.',
  );
}

/**
 * Brings the schema up to date, creating only what is missing.
 *
 * When everything already exists this issues no DDL at all, so a dedicated role
 * that owns a pre-created `atlas` schema and holds no CREATE privilege works
 * fine. If something is missing and the role cannot create it, the error says
 * precisely what to pre-create instead of failing obscurely.
 *
 * @returns {Promise<{created: string[], revoked: boolean}>}
 */
export async function ensureSchema(pool, logger = console) {
  const { rows: schemaRows } = await pool.query(
    'select to_regnamespace($1) is not null as present',
    [SCHEMA],
  );
  const schemaPresent = schemaRows[0].present;

  const { rows: tableRows } = await pool.query(
    `select table_name from information_schema.tables where table_schema = $1`,
    [SCHEMA],
  );
  const present = new Set(tableRows.map((row) => row.table_name));
  const missing = TABLES.filter((table) => !present.has(table));

  const created = [];
  try {
    if (!schemaPresent) {
      await pool.query(CREATE_SCHEMA);
      created.push(`schema ${SCHEMA}`);
    }
    for (const table of missing) {
      await pool.query(CREATE_TABLES[table]);
      created.push(`${SCHEMA}.${table}`);
    }
  } catch (err) {
    if (err.code === '42501') {
      throw new Error(
        `The database role lacks privileges to create ${
          created.length ? 'the remaining ' : ''
        }objects in schema "${SCHEMA}". Ask an administrator to run this once, then restart:\n\n${setupSql()}`,
        { cause: err },
      );
    }
    throw err;
  }

  // Best effort: only the owner can revoke, and a pre-created schema is the
  // operator's responsibility.
  let revoked = false;
  try {
    await pool.query(REVOKE_SQL);
    revoked = true;
  } catch (err) {
    logger.warn(
      `[db] Could not revoke public access on schema "${SCHEMA}" (${err.code ?? err.message}). ` +
        'Verify by hand that anon/authenticated cannot reach these tables.',
    );
  }

  return { created, revoked };
}
