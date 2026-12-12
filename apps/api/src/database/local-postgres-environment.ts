import dotenv from 'dotenv';
import { fileURLToPath } from 'node:url';

export function loadLocalPostgresEnvironment(moduleUrl: string): void {
  dotenv.config({ path: fileURLToPath(new URL('../../../../.env', moduleUrl)) });
}

export function requireLocalPostgresUrls(environment: NodeJS.ProcessEnv = process.env): {
  migrationUrl: string;
  runtimeUrl: string;
} {
  const migrationUrl = environment.POSTGRES_MIGRATION_URL;
  const runtimeUrl = environment.POSTGRES_RUNTIME_URL;
  if (!migrationUrl) throw new Error('POSTGRES_MIGRATION_URL is required for PostgreSQL Local initialization.');
  if (!runtimeUrl) throw new Error('POSTGRES_RUNTIME_URL is required for PostgreSQL Local initialization.');
  return { migrationUrl, runtimeUrl };
}
