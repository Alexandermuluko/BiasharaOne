import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadLocalPostgresEnvironment, requireLocalPostgresUrls } from '../src/database/local-postgres-environment.js';

const variableNames = ['POSTGRES_MIGRATION_URL', 'POSTGRES_RUNTIME_URL'] as const;
const originalEnvironment = new Map(variableNames.map(name => [name, process.env[name]]));
const originalWorkingDirectory = process.cwd();
let temporaryRoot: string | undefined;

afterEach(async () => {
  process.chdir(originalWorkingDirectory);
  for (const name of variableNames) {
    const value = originalEnvironment.get(name);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  if (temporaryRoot) await rm(temporaryRoot, { recursive: true, force: true });
  temporaryRoot = undefined;
});

describe('local PostgreSQL initializer environment loading', () => {
  it('loads the repository-root .env before requiring database URLs, independent of cwd', async () => {
    temporaryRoot = await mkdtemp(path.join(tmpdir(), 'biasharaone-env-test-'));
    const initializerDirectory = path.join(temporaryRoot, 'apps', 'api', 'src', 'scripts');
    const unrelatedWorkingDirectory = path.join(temporaryRoot, 'unrelated');
    await mkdir(initializerDirectory, { recursive: true });
    await mkdir(unrelatedWorkingDirectory);
    await writeFile(
      path.join(temporaryRoot, '.env'),
      [
        'POSTGRES_MIGRATION_URL=postgresql://migration:dummy@localhost:55432/biashara_test',
        'POSTGRES_RUNTIME_URL=postgresql://runtime:dummy@localhost:55432/biashara_test'
      ].join('\n')
    );

    for (const name of variableNames) delete process.env[name];
    expect(() => requireLocalPostgresUrls()).toThrow('POSTGRES_MIGRATION_URL is required');

    process.chdir(unrelatedWorkingDirectory);
    loadLocalPostgresEnvironment(pathToFileURL(
      path.join(initializerDirectory, 'init-local-postgres.ts')
    ).href);

    expect(requireLocalPostgresUrls()).toEqual({
      migrationUrl: 'postgresql://migration:dummy@localhost:55432/biashara_test',
      runtimeUrl: 'postgresql://runtime:dummy@localhost:55432/biashara_test'
    });
  });
});
