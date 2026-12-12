import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

export const PASSWORD_KEY_LENGTH = 64;
export const PASSWORD_SALT_BYTES = 16;
export const PASSWORD_SCRYPT_OPTIONS = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export function derivePassword(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, PASSWORD_KEY_LENGTH, PASSWORD_SCRYPT_OPTIONS, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(PASSWORD_SALT_BYTES);
  const key = await derivePassword(password, salt);
  return `scrypt$${PASSWORD_SCRYPT_OPTIONS.N}$${PASSWORD_SCRYPT_OPTIONS.r}$${PASSWORD_SCRYPT_OPTIONS.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  const [algorithm, n, r, p, saltValue, keyValue] = encoded.split('$');
  if (
    algorithm !== 'scrypt' ||
    Number(n) !== PASSWORD_SCRYPT_OPTIONS.N ||
    Number(r) !== PASSWORD_SCRYPT_OPTIONS.r ||
    Number(p) !== PASSWORD_SCRYPT_OPTIONS.p ||
    !saltValue ||
    !keyValue
  ) return false;

  const salt = Buffer.from(saltValue, 'base64');
  const expectedKey = Buffer.from(keyValue, 'base64');
  if (salt.length !== PASSWORD_SALT_BYTES || expectedKey.length !== PASSWORD_KEY_LENGTH) return false;
  const actualKey = await derivePassword(password, salt);
  return timingSafeEqual(actualKey, expectedKey);
}
