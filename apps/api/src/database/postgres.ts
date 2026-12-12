import { Pool, type QueryResult, type QueryResultRow } from 'pg';
import { isVerifiedAuthenticatedUser, type VerifiedAuthenticatedUser } from '../trusted-identity.js';

export interface AuthenticatedPostgresTransactionOptions {
  schemaName?: string;
}

export interface PostgresTransactionClient {
  query<Row extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[]
  ): Promise<QueryResult<Row>>;
}

interface PostgresTransactionContext {
  businessId: string;
  branchId: string;
  userId: string;
  schemaName: string;
}

const activeTransactionClients = new WeakSet<object>();
const transactionContexts = new WeakMap<object, PostgresTransactionContext>();

export function assertAuthenticatedPostgresTransactionClient(
  client: PostgresTransactionClient,
  user: VerifiedAuthenticatedUser,
  branchId: string,
  schemaName = 'public'
): void {
  if (!activeTransactionClients.has(client as object)) {
    throw new Error('The PostgreSQL transaction client is not active.');
  }
  const context = transactionContexts.get(client as object);
  if (
    !context ||
    context.businessId !== user.businessId ||
    context.branchId !== branchId ||
    context.userId !== user.id ||
    context.schemaName !== schemaName
  ) {
    throw new Error('The PostgreSQL transaction client does not match the repository identity and branch.');
  }
}

function validateSecurityContext(context: { businessId: string; branchId: string; userId: string; schemaName?: string }): void {
  for (const [name, value] of Object.entries(context)) {
    if (typeof value !== 'string' || value.trim() === '' || value !== value.trim()) {
      throw new Error(`A valid ${name} is required for a tenant-scoped transaction.`);
    }
  }
}

export interface PostgresPoolOptions {
  sslMode?: 'disable' | 'prefer' | 'require';
  caCertificate?: string;
  searchPath?: string;
}

export function createPostgresPool(
  connectionString: string,
  options: PostgresPoolOptions = {}
): Pool {
  const parsed = new URL(connectionString);
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error('The PostgreSQL connection string must use the postgres:// or postgresql:// scheme.');
  }

  return new Pool({
    connectionString,
    max: 10,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
    application_name: 'biasharaone-api',
    ...(options.searchPath
      ? { options: `-c search_path=${options.searchPath}` }
      : {}),
    ...(options.sslMode === 'require'
      ? {
          ssl: {
            rejectUnauthorized: true,
            ...(options.caCertificate ? { ca: options.caCertificate } : {})
          }
        }
      : options.sslMode === 'disable'
        ? { ssl: false }
        : {})
  });
}

export function createPostgresRuntimePool(
  connectionString = process.env.POSTGRES_RUNTIME_URL,
  options: PostgresPoolOptions = {}
): Pool {
  if (!connectionString) {
    throw new Error('POSTGRES_RUNTIME_URL is required before creating the PostgreSQL runtime pool.');
  }
  const sslMode = process.env.POSTGRES_SSL_MODE;
  if (sslMode !== undefined && !['disable', 'prefer', 'require'].includes(sslMode)) {
    throw new Error('POSTGRES_SSL_MODE must be disable, prefer or require.');
  }
  return createPostgresPool(connectionString, {
    ...options,
    ...(sslMode !== undefined ? { sslMode: sslMode as 'disable' | 'prefer' | 'require' } : {}),
    ...(process.env.POSTGRES_CA_CERT ? { caCertificate: process.env.POSTGRES_CA_CERT } : {})
  });
}

function firstSqlKeyword(statement: string): string | undefined {
  let index = 0;
  while (index < statement.length) {
    if (/\s/.test(statement[index] ?? '')) {
      index += 1;
      continue;
    }
    if (statement.startsWith('--', index)) {
      const newline = statement.indexOf('\n', index + 2);
      index = newline < 0 ? statement.length : newline + 1;
      continue;
    }
    if (statement.startsWith('/*', index)) {
      let depth = 1;
      index += 2;
      while (index < statement.length && depth > 0) {
        if (statement.startsWith('/*', index)) {
          depth += 1;
          index += 2;
        } else if (statement.startsWith('*/', index)) {
          depth -= 1;
          index += 2;
        } else {
          index += 1;
        }
      }
      continue;
    }
    return statement.slice(index).match(/^[a-zA-Z]+/)?.[0]?.toUpperCase();
  }
  return undefined;
}

function assertNoTransactionControl(statement: string): void {
  const keyword = firstSqlKeyword(statement);
  if (
    keyword &&
    [
      'BEGIN', 'START', 'COMMIT', 'END', 'ROLLBACK', 'ABORT', 'SAVEPOINT',
      'RELEASE', 'PREPARE', 'SET', 'RESET', 'DISCARD'
    ].includes(keyword)
  ) {
    throw new Error('Tenant transaction callbacks cannot control transaction or session state.');
  }
}

function assertSingleSqlStatement(statement: string): void {
  let index = 0;
  let blockCommentDepth = 0;
  let dollarQuote = '';
  let escapeString = false;
  let state: 'code' | 'single' | 'double' | 'line' | 'block' | 'dollar' = 'code';

  while (index < statement.length) {
    const current = statement[index] ?? '';
    const next = statement[index + 1] ?? '';

    if (state === 'line') {
      if (current === '\n') state = 'code';
      index += 1;
      continue;
    }
    if (state === 'block') {
      if (current === '/' && next === '*') {
        blockCommentDepth += 1;
        index += 2;
      } else if (current === '*' && next === '/') {
        blockCommentDepth -= 1;
        index += 2;
        if (blockCommentDepth === 0) state = 'code';
      } else {
        index += 1;
      }
      continue;
    }
    if (state === 'single' || state === 'double') {
      const delimiter = state === 'single' ? "'" : '"';
      if (current === delimiter && next === delimiter) {
        index += 2;
      } else if (state === 'single' && escapeString && current === '\\' && next) {
        index += 2;
      } else if (current === delimiter) {
        state = 'code';
        escapeString = false;
        index += 1;
      } else {
        index += 1;
      }
      continue;
    }
    if (state === 'dollar') {
      if (statement.startsWith(dollarQuote, index)) {
        index += dollarQuote.length;
        state = 'code';
      } else {
        index += 1;
      }
      continue;
    }

    if (current === '-' && next === '-') {
      state = 'line';
      index += 2;
    } else if (current === '/' && next === '*') {
      state = 'block';
      blockCommentDepth = 1;
      index += 2;
    } else if (current === "'") {
      state = 'single';
      const previous = statement[index - 1] ?? '';
      const beforePrevious = statement[index - 2] ?? '';
      escapeString = /[eE]/.test(previous) && !/[a-zA-Z0-9_$]/.test(beforePrevious);
      index += 1;
    } else if (current === '"') {
      state = 'double';
      index += 1;
    } else if (current === '$') {
      const tag = statement.slice(index).match(/^\$(?:[a-zA-Z_][a-zA-Z_0-9]*)?\$/)?.[0];
      if (tag) {
        dollarQuote = tag;
        state = 'dollar';
        index += tag.length;
      } else {
        index += 1;
      }
    } else if (current === ';') {
      throw new Error('Tenant transaction callbacks may issue only one SQL statement.');
    } else {
      index += 1;
    }
  }
}

export async function withPostgresTransaction<T>(
  pool: Pool,
  operation: (client: PostgresTransactionClient) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  let destroyClient = false;
  let transactionClient: PostgresTransactionClient | undefined;
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL standard_conforming_strings = on');
    const scopedClient: PostgresTransactionClient = {
      query: async <Row extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]) => {
        if (!activeTransactionClients.has(scopedClient)) {
          throw new Error('The PostgreSQL transaction client is no longer active.');
        }
        assertNoTransactionControl(text);
        assertSingleSqlStatement(text);
        return client.query<Row>(text, values);
      }
    };
    transactionClient = scopedClient;
    activeTransactionClients.add(scopedClient);
    const result = await operation(scopedClient);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      destroyClient = true;
      throw new AggregateError(
        [error, rollbackError],
        'The PostgreSQL transaction failed and its rollback also failed.'
      );
    }
    throw error;
  } finally {
    if (transactionClient) {
      activeTransactionClients.delete(transactionClient);
      transactionContexts.delete(transactionClient);
    }
    client.release(destroyClient);
  }
}

async function withPostgresBusinessTransaction<T>(
  pool: Pool,
  context: { businessId: string; branchId: string; userId: string; schemaName?: string },
  operation: (client: PostgresTransactionClient) => Promise<T>
): Promise<T> {
  validateSecurityContext(context);

  return withPostgresTransaction(pool, async client => {
    const schemaName = context.schemaName ?? 'public';
    if (!/^[_a-zA-Z][_a-zA-Z0-9]*$/.test(schemaName)) {
      throw new Error('Invalid PostgreSQL schema name.');
    }
    await client.query(
      `SELECT "${schemaName}".set_biasharaone_context($1, $2, $3)`,
      [context.businessId, context.branchId, context.userId]
    );
    transactionContexts.set(client, {
      businessId: context.businessId,
      branchId: context.branchId,
      userId: context.userId,
      schemaName
    });
    const result = await operation(client);
    const guard = await client.query<{ business_id: string; branch_id: string; user_id: string }>(`
      SELECT
        current_setting('app.business_id', true) AS business_id,
        current_setting('app.branch_id', true) AS branch_id,
        current_setting('app.user_id', true) AS user_id
    `);
    const effective = guard.rows[0];
    if (
      !effective ||
      effective.business_id !== context.businessId ||
      effective.branch_id !== context.branchId ||
      effective.user_id !== context.userId
    ) {
      throw new Error('PostgreSQL tenant context changed or expired before transaction commit.');
    }
    return result;
  });
}

export async function withAuthenticatedPostgresBusinessTransaction<T>(
  pool: Pool,
  authenticatedUser: VerifiedAuthenticatedUser,
  branchId: string,
  operation: (client: PostgresTransactionClient) => Promise<T>,
  options: AuthenticatedPostgresTransactionOptions = {}
): Promise<T> {
  if (
    !isVerifiedAuthenticatedUser(authenticatedUser) ||
    typeof authenticatedUser.id !== 'string' ||
    typeof authenticatedUser.businessId !== 'string' ||
    !Array.isArray(authenticatedUser.branchIds) ||
    !authenticatedUser.branchIds.includes(branchId)
  ) {
    throw new Error('A verified user with access to the selected branch is required.');
  }

  return withPostgresBusinessTransaction(pool, {
    businessId: authenticatedUser.businessId,
    branchId,
    userId: authenticatedUser.id,
    ...(options.schemaName === undefined ? {} : { schemaName: options.schemaName })
  }, operation);
}
