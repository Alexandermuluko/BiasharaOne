import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';
import { config } from './config.js';
import { createApp } from './app.js';
import { PostgresAuthService } from './postgres-auth-service.js';
import { createPostgresRuntimePool } from './database/postgres.js';
import { verifyPostgresRuntimeReadiness } from './database/readiness.js';
import { createPostgresRequestRepositoryFactory } from './postgres-repositories.js';
import { createEmailDeliveryProvider } from './email-delivery.js';
import { PostgresIdentityWorkflowService } from './postgres-identity-workflow-service.js';
import { closePoolSafely, createManagedShutdown } from './runtime-lifecycle.js';

async function startPostgresRuntime(): Promise<void> {
  if (!config.POSTGRES_RUNTIME_URL) {
    throw new Error('POSTGRES_RUNTIME_URL is required.');
  }
  const sslPoolOptions = {
    sslMode: config.POSTGRES_SSL_MODE,
    searchPath: config.POSTGRES_SCHEMA,
    ...(config.POSTGRES_CA_CERT ? { caCertificate: config.POSTGRES_CA_CERT } : {})
  };
  let runtimePool: Pool | undefined;
  try {
    runtimePool = createPostgresRuntimePool(config.POSTGRES_RUNTIME_URL, sslPoolOptions);
    await verifyPostgresRuntimeReadiness(
      runtimePool,
      {
        ...(config.POSTGRES_EXPECTED_DATABASE ? { expectedDatabase: config.POSTGRES_EXPECTED_DATABASE } : {}),
        migrationDirectory: fileURLToPath(new URL('../migrations/', import.meta.url)),
        schemaName: config.POSTGRES_SCHEMA
      }
    );

    let databaseConnected = true;
    runtimePool.on('error', error => {
      console.error('PostgreSQL runtime pool encountered an unexpected connection error.', {
        message: error.message
      });
      databaseConnected = false;
    });
    const auth = new PostgresAuthService(runtimePool, config.POSTGRES_SCHEMA);
    const identityWorkflows = new PostgresIdentityWorkflowService(
      runtimePool,
      createEmailDeliveryProvider({
        nodeEnv: config.NODE_ENV,
        ...(config.EMAIL_PROVIDER_URL ? { endpoint: config.EMAIL_PROVIDER_URL } : {}),
        ...(config.EMAIL_PROVIDER_API_KEY ? { apiKey: config.EMAIL_PROVIDER_API_KEY } : {}),
        ...(config.EMAIL_FROM ? { from: config.EMAIL_FROM } : {})
      }),
      {
        schemaName: config.POSTGRES_SCHEMA,
        rateLimitSecret: config.POSTGRES_RUNTIME_URL,
        invitationTtlHours: config.IDENTITY_INVITATION_TTL_HOURS,
        recoveryTtlMinutes: config.IDENTITY_RECOVERY_TTL_MINUTES
      }
    );
    const repositoriesForRequest = createPostgresRequestRepositoryFactory(runtimePool, config.POSTGRES_SCHEMA);
    const app = createApp({
      auth,
      identityWorkflows,
      postgresRepositoriesForRequest: repositoriesForRequest,
      databaseStatus: () => databaseConnected ? 'connected' : 'disconnected',
      corsOrigins: config.corsOrigins
    });
    const server = app.listen(config.API_PORT, config.API_HOST, () => {
      console.log(`BiasharaOne API listening on http://${config.API_HOST}:${config.API_PORT} (provider=postgresql, edition=${config.BIASHARAONE_EDITION})`);
    });
    const lifecycle = createManagedShutdown(
      server,
      () => runtimePool ? closePoolSafely(runtimePool) : Promise.resolve(),
      { timeoutMs: 10_000 }
    );
    const shutdown = (signal: string) => { void lifecycle.close(signal); };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  } catch (error) {
    if (runtimePool) await runtimePool.end().catch(() => undefined);
    throw error;
  }
}

export async function main(): Promise<void> {
  await startPostgresRuntime();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error('Unable to start the BiasharaOne API.');
    console.error(error instanceof Error ? error.message : 'Unknown startup error.');
    process.exitCode = 1;
  });
}
