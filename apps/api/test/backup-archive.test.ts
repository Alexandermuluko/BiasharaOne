import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { createEncryptedBackupArchive, openVerifiedBackupDump, verifyEncryptedBackupArchive, type LocalPostgresBackupManifest } from '../src/database/backup-archive.js';

const directories: string[] = [];

async function createTemporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), 'biasharaone-backup-archive-test-'));
  directories.push(directory);
  return directory;
}

const manifest: LocalPostgresBackupManifest = {
  format: 'biasharaone-postgres-backup',
  formatVersion: 1,
  createdAt: '2026-12-13T00:00:00.000Z',
  sourceDatabase: 'biashara_local',
  postgresVersion: '18.7',
  schema: 'public',
  migrationCount: 28,
  migrationHead: '0028_password_recovery_enumeration_protection'
};

afterEach(async () => {
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

describe('encrypted PostgreSQL backup archive', () => {
  it('encrypts the dump, authenticates it, and returns its manifest and original dump', async () => {
    const directory = await createTemporaryDirectory();
    const destination = path.join(directory, 'backup.b1pg');
    const dump = Buffer.from('synthetic PostgreSQL custom archive');
    await createEncryptedBackupArchive(Readable.from([dump]), destination, 'a-long-backup-passphrase', manifest);

    const encrypted = await readFile(destination);
    expect(encrypted.includes(dump)).toBe(false);
    await expect(verifyEncryptedBackupArchive(destination, 'a-long-backup-passphrase')).resolves.toEqual(manifest);

    let restoredManifest: LocalPostgresBackupManifest | undefined;
    const decoded = await openVerifiedBackupDump(destination, 'a-long-backup-passphrase', value => {
      restoredManifest = value;
    });
    const chunks: Buffer[] = [];
    for await (const chunk of decoded) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    expect(Buffer.concat(chunks)).toEqual(dump);
    expect(restoredManifest).toEqual(manifest);
  });

  it('rejects a wrong passphrase and any modified archive bytes', async () => {
    const directory = await createTemporaryDirectory();
    const destination = path.join(directory, 'backup.b1pg');
    await createEncryptedBackupArchive(Readable.from([Buffer.from('dump data')]), destination, 'a-long-backup-passphrase', manifest);

    await expect(verifyEncryptedBackupArchive(destination, 'a-different-backup-passphrase'))
      .rejects.toThrow(/authenticate|decrypt|unsupported state/i);

    const encrypted = await readFile(destination);
    encrypted[Math.floor(encrypted.length / 2)] = (encrypted[Math.floor(encrypted.length / 2)] ?? 0) ^ 1;
    await writeFile(destination, encrypted);
    await expect(verifyEncryptedBackupArchive(destination, 'a-long-backup-passphrase'))
      .rejects.toThrow(/checksum/i);
  });

  it('refuses to overwrite an existing backup file', async () => {
    const directory = await createTemporaryDirectory();
    const destination = path.join(directory, 'backup.b1pg');
    await writeFile(destination, 'existing content');

    await expect(createEncryptedBackupArchive(
      Readable.from([Buffer.from('dump data')]),
      destination,
      'a-long-backup-passphrase',
      manifest
    )).rejects.toMatchObject({ code: 'EEXIST' });
    await expect(readFile(destination, 'utf8')).resolves.toBe('existing content');
  });

  it('rejects short passphrases before creating an archive', async () => {
    const directory = await createTemporaryDirectory();
    await expect(createEncryptedBackupArchive(
      Readable.from([Buffer.from('dump data')]),
      path.join(directory, 'backup.b1pg'),
      'short',
      manifest
    )).rejects.toThrow('at least 12 characters');
  });
});
