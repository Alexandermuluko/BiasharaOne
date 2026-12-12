import { createCipheriv, createHash, createDecipheriv, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { link, open, stat, unlink } from 'node:fs/promises';
import { Readable, type Writable } from 'node:stream';
import { finished } from 'node:stream/promises';
import { dirname, join } from 'node:path';

const magic = Buffer.from('B1PGBAK1');
const saltLength = 16;
const nonceLength = 12;
const tagLength = 16;
const checksumLength = 32;
const headerLength = magic.length + saltLength + nonceLength;
const maxManifestLength = 64 * 1024;
const scryptOptions = { N: 32_768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export interface LocalPostgresBackupManifest {
  format: 'biasharaone-postgres-backup';
  formatVersion: 1;
  createdAt: string;
  sourceDatabase: string;
  postgresVersion: string;
  schema: string;
  migrationCount: number;
  migrationHead: string;
}

function deriveKey(passphrase: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(passphrase, salt, 32, scryptOptions, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

function validateManifest(value: unknown): LocalPostgresBackupManifest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('The backup manifest is invalid.');
  }
  const manifest = value as Partial<LocalPostgresBackupManifest>;
  if (
    manifest.format !== 'biasharaone-postgres-backup' ||
    manifest.formatVersion !== 1 ||
    typeof manifest.createdAt !== 'string' ||
    Number.isNaN(Date.parse(manifest.createdAt)) ||
    typeof manifest.sourceDatabase !== 'string' ||
    manifest.sourceDatabase.length === 0 ||
    typeof manifest.postgresVersion !== 'string' ||
    manifest.postgresVersion.length === 0 ||
    typeof manifest.schema !== 'string' ||
    !/^[_a-zA-Z][_a-zA-Z0-9]*$/.test(manifest.schema) ||
    !Number.isSafeInteger(manifest.migrationCount) ||
    (manifest.migrationCount ?? 0) < 1 ||
    typeof manifest.migrationHead !== 'string' ||
    manifest.migrationHead.length === 0
  ) {
    throw new Error('The backup manifest is invalid.');
  }
  return manifest as LocalPostgresBackupManifest;
}

async function writeChunk(
  output: Writable,
  chunk: Buffer
): Promise<void> {
  if (output.write(chunk)) return;
  await new Promise<void>((resolve, reject) => {
    const onDrain = () => {
      output.removeListener('error', onError);
      resolve();
    };
    const onError = (error: Error) => {
      output.removeListener('drain', onDrain);
      reject(error);
    };
    output.once('drain', onDrain);
    output.once('error', onError);
  });
}

export async function createEncryptedBackupArchive(
  dump: Readable,
  destination: string,
  passphrase: string,
  inputManifest: LocalPostgresBackupManifest,
  validateDump?: () => Promise<void>
): Promise<void> {
  if (passphrase.length < 12) throw new Error('Use a backup passphrase with at least 12 characters.');
  const manifest = validateManifest(inputManifest);
  const manifestBytes = Buffer.from(JSON.stringify(manifest), 'utf8');
  if (manifestBytes.length > maxManifestLength) throw new Error('The backup manifest is too large.');

  const salt = randomBytes(saltLength);
  const nonce = randomBytes(nonceLength);
  const key = await deriveKey(passphrase, salt);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  const header = Buffer.concat([magic, salt, nonce]);
  const prefix = Buffer.allocUnsafe(4 + manifestBytes.length);
  prefix.writeUInt32BE(manifestBytes.length, 0);
  manifestBytes.copy(prefix, 4);
  const encryptedPrefix = cipher.update(prefix);
  const checksum = createHash('sha256');
  checksum.update(header);
  checksum.update(encryptedPrefix);

  const temporaryPath = join(dirname(destination), `.${randomUUID()}.backup.tmp`);
  const output = createWriteStream(temporaryPath, { flags: 'wx', mode: 0o600 });
  const outputFinished = finished(output);
  try {
    await writeChunk(output, header);
    await writeChunk(output, encryptedPrefix);
    for await (const chunk of dump.pipe(cipher)) {
      const encryptedChunk = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      checksum.update(encryptedChunk);
      await writeChunk(output, encryptedChunk);
    }
    await validateDump?.();

    const tag = cipher.getAuthTag();
    checksum.update(tag);
    await writeChunk(output, tag);
    await writeChunk(output, checksum.digest());
    output.end();
    await outputFinished;
    await link(temporaryPath, destination);
  } catch (error) {
    output.destroy();
    await outputFinished.catch(() => undefined);
    throw error;
  } finally {
    key.fill(0);
    await unlink(temporaryPath).catch(error => {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    });
  }
}

async function readArchiveParts(filePath: string): Promise<{
  size: number;
  salt: Buffer;
  nonce: Buffer;
  tag: Buffer;
  checksum: Buffer;
}> {
  const fileStat = await stat(filePath);
  if (fileStat.size <= headerLength + tagLength + checksumLength) {
    throw new Error('The backup archive is incomplete.');
  }
  const file = await open(filePath, 'r');
  try {
    const header = Buffer.alloc(headerLength);
    const footer = Buffer.alloc(tagLength + checksumLength);
    const headerRead = await file.read(header, 0, header.length, 0);
    const footerRead = await file.read(footer, 0, footer.length, fileStat.size - footer.length);
    if (headerRead.bytesRead !== header.length || footerRead.bytesRead !== footer.length) {
      throw new Error('The backup archive is incomplete.');
    }
    if (!header.subarray(0, magic.length).equals(magic)) {
      throw new Error('The file is not a supported BiasharaOne PostgreSQL backup.');
    }
    return {
      size: fileStat.size,
      salt: header.subarray(magic.length, magic.length + saltLength),
      nonce: header.subarray(magic.length + saltLength),
      tag: footer.subarray(0, tagLength),
      checksum: footer.subarray(tagLength)
    };
  } finally {
    await file.close();
  }
}

async function verifyArchiveChecksum(filePath: string, parts: Awaited<ReturnType<typeof readArchiveParts>>): Promise<void> {
  const checksum = createHash('sha256');
  for await (const chunk of createReadStream(filePath, {
    start: 0,
    end: parts.size - checksumLength - 1
  })) {
    checksum.update(chunk);
  }
  const actual = checksum.digest();
  if (!timingSafeEqual(actual, parts.checksum)) {
    throw new Error('The backup checksum is invalid; the archive may be incomplete or damaged.');
  }
}

async function* decryptedDumpChunks(
  filePath: string,
  passphrase: string,
  parts: Awaited<ReturnType<typeof readArchiveParts>>,
  onManifest: (manifest: LocalPostgresBackupManifest) => void
): AsyncGenerator<Buffer> {
  const key = await deriveKey(passphrase, parts.salt);
  const decipher = createDecipheriv('aes-256-gcm', key, parts.nonce);
  decipher.setAuthTag(parts.tag);
  let pending = Buffer.alloc(0);
  let manifestLength: number | undefined;
  let manifestParsed = false;
  try {
    const encryptedEnd = parts.size - checksumLength - tagLength - 1;
    for await (const chunkValue of createReadStream(filePath, {
      start: headerLength,
      end: encryptedEnd
    }).pipe(decipher)) {
      const chunk = Buffer.isBuffer(chunkValue) ? chunkValue : Buffer.from(chunkValue);
      if (manifestParsed) {
        yield chunk;
        continue;
      }

      pending = Buffer.concat([pending, chunk]);
      if (manifestLength === undefined && pending.length >= 4) {
        manifestLength = pending.readUInt32BE(0);
        if (manifestLength < 2 || manifestLength > maxManifestLength) {
          throw new Error('The backup manifest length is invalid.');
        }
      }
      if (manifestLength !== undefined && pending.length >= manifestLength + 4) {
        let value: unknown;
        try {
          value = JSON.parse(pending.subarray(4, manifestLength + 4).toString('utf8'));
        } catch {
          throw new Error('The backup manifest is invalid JSON.');
        }
        onManifest(validateManifest(value));
        manifestParsed = true;
        const remaining = pending.subarray(manifestLength + 4);
        if (remaining.length > 0) yield remaining;
        pending = Buffer.alloc(0);
      }
    }
    if (!manifestParsed) throw new Error('The backup manifest is missing or incomplete.');
  } finally {
    key.fill(0);
  }
}

export async function verifyEncryptedBackupArchive(
  filePath: string,
  passphrase: string
): Promise<LocalPostgresBackupManifest> {
  if (passphrase.length < 12) throw new Error('Use a backup passphrase with at least 12 characters.');
  const parts = await readArchiveParts(filePath);
  await verifyArchiveChecksum(filePath, parts);
  let manifest: LocalPostgresBackupManifest | undefined;
  for await (const _chunk of decryptedDumpChunks(filePath, passphrase, parts, value => {
    manifest = value;
  })) {
    continue;
  }
  if (!manifest) throw new Error('The backup manifest is missing.');
  return manifest;
}

export async function openVerifiedBackupDump(
  filePath: string,
  passphrase: string,
  onManifest: (manifest: LocalPostgresBackupManifest) => void
): Promise<Readable> {
  const parts = await readArchiveParts(filePath);
  await verifyArchiveChecksum(filePath, parts);
  return Readable.from(decryptedDumpChunks(filePath, passphrase, parts, onManifest));
}
