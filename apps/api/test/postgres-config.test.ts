import { beforeAll, describe, expect, it } from 'vitest';
let validatePostgresRuntimeConfiguration: typeof import('../src/config.js').validatePostgresRuntimeConfiguration;
let loadedConfig: typeof import('../src/config.js').config;

beforeAll(async () => {
  process.env.POSTGRES_RUNTIME_URL = 'postgresql://runtime:secret@127.0.0.1/biashara_test';
  process.env.POSTGRES_SCHEMA = 'public';
  process.env.EMAIL_PROVIDER_URL = '';
  process.env.EMAIL_PROVIDER_API_KEY = '';
  process.env.EMAIL_FROM = '';
  ({ config: loadedConfig, validatePostgresRuntimeConfiguration } = await import('../src/config.js'));
});

describe('PostgreSQL-only runtime configuration', () => {
  it('treats blank optional email settings as unconfigured', () => {
    expect(loadedConfig.EMAIL_PROVIDER_URL).toBeUndefined();
    expect(loadedConfig.EMAIL_PROVIDER_API_KEY).toBeUndefined();
    expect(loadedConfig.EMAIL_FROM).toBeUndefined();
  });

  it('requires a PostgreSQL runtime URL', () => {
    expect(() => validatePostgresRuntimeConfiguration({
      edition: 'local',
      runtimeUrl: '',
      sslMode: 'prefer'
    })).toThrow();
  });

  it('requires TLS for Cloud PostgreSQL', () => {
    expect(() => validatePostgresRuntimeConfiguration({
      edition: 'cloud',
      runtimeUrl: 'postgresql://runtime:secret@db.example.test/biashara',
      sslMode: 'prefer'
    })).toThrow('POSTGRES_SSL_MODE=require');
  });

  it('accepts loopback Local PostgreSQL and secure Cloud PostgreSQL', () => {
    expect(() => validatePostgresRuntimeConfiguration({
      edition: 'local',
      runtimeUrl: 'postgresql://runtime:secret@127.0.0.1/biashara_local',
      sslMode: 'prefer'
    })).not.toThrow();
    expect(() => validatePostgresRuntimeConfiguration({
      edition: 'cloud',
      runtimeUrl: 'postgresql://runtime:secret@db.example.test/biashara',
      sslMode: 'require'
    })).not.toThrow();
  });

  it('rejects non-loopback Local PostgreSQL URLs', () => {
    expect(() => validatePostgresRuntimeConfiguration({
      edition: 'local',
      runtimeUrl: 'postgresql://runtime:secret@192.168.1.20/biashara_local',
      sslMode: 'prefer'
    })).toThrow('loopback');
  });
});
