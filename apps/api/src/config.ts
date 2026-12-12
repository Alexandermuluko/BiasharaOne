import dotenv from 'dotenv';
dotenv.config({ path: '../../.env' });
import { z } from 'zod';

const optionalEnvironmentString = <T extends z.ZodType>(schema: T) =>
  z.preprocess(value => value === '' ? undefined : value, schema.optional());

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_HOST: z.string().default('127.0.0.1'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4310),
  BIASHARAONE_EDITION: z.enum(['local', 'cloud']).default('local'),
  POSTGRES_RUNTIME_URL: z.string().min(1),
  POSTGRES_MIGRATION_URL: optionalEnvironmentString(z.string()),
  POSTGRES_BACKUP_URL: optionalEnvironmentString(z.string()),
  POSTGRES_EXPECTED_DATABASE: z.string().trim().min(1).optional(),
  POSTGRES_SSL_MODE: z.enum(['disable', 'prefer', 'require']).default('prefer'),
  POSTGRES_CA_CERT: optionalEnvironmentString(z.string()),
  POSTGRES_SCHEMA: z.string().regex(/^[_a-zA-Z][_a-zA-Z0-9]*$/).default('public'),
  IDENTITY_INVITATION_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(72),
  IDENTITY_RECOVERY_TTL_MINUTES: z.coerce.number().int().min(5).max(1440).default(60),
  EMAIL_PROVIDER_URL: optionalEnvironmentString(z.string().url()),
  EMAIL_PROVIDER_API_KEY: optionalEnvironmentString(z.string().min(1)),
  EMAIL_FROM: optionalEnvironmentString(z.string().email()),
  CORS_ORIGINS: z.string().default('http://localhost:5173')
});

export function validatePostgresRuntimeConfiguration(input: {
  edition: 'local' | 'cloud';
  runtimeUrl: string;
  sslMode: 'disable' | 'prefer' | 'require';
}): void {
  const url = new URL(input.runtimeUrl);
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    throw new Error('POSTGRES_RUNTIME_URL must use postgres:// or postgresql://.');
  }
  if (input.edition === 'cloud' && input.sslMode !== 'require') {
    throw new Error('POSTGRES_SSL_MODE=require is required for the Cloud PostgreSQL edition.');
  }
  if (input.edition === 'local' && url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') {
    throw new Error('BiasharaOne Local must use a loopback PostgreSQL runtime URL.');
  }
}

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  throw new Error(`Invalid API configuration: ${parsed.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; ')}`);
}

validatePostgresRuntimeConfiguration({
  edition: parsed.data.BIASHARAONE_EDITION,
  runtimeUrl: parsed.data.POSTGRES_RUNTIME_URL,
  sslMode: parsed.data.POSTGRES_SSL_MODE
});

export const config = {
  ...parsed.data,
  corsOrigins: parsed.data.CORS_ORIGINS.split(',').map(value => value.trim()).filter(Boolean)
};
