import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 16;

/** Derive a 32-byte key from any string via SHA-256. */
function deriveKey(key: string): Buffer {
  return createHash('sha256').update(key).digest();
}

/** Encrypt plaintext with AES-256-GCM. Returns `iv:tag:ciphertext` in hex. */
export function encrypt(plaintext: string, key: string): string {
  const keyBuffer = deriveKey(key);
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, keyBuffer, iv);

  let encrypted = cipher.update(plaintext, 'utf8', 'hex');
  encrypted += cipher.final('hex');

  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted}`;
}

/** Decrypt `iv:tag:ciphertext` hex string with AES-256-GCM. */
export function decrypt(encryptedText: string, key: string): string {
  const [ivHex, tagHex, ciphertext] = encryptedText.split(':');
  const keyBuffer = deriveKey(key);
  const iv = Buffer.from(ivHex, 'hex');
  const tag = Buffer.from(tagHex, 'hex');
  const decipher = createDecipheriv(ALGORITHM, keyBuffer, iv);
  decipher.setAuthTag(tag);

  let decrypted = decipher.update(ciphertext, 'hex', 'utf8');
  decrypted += decipher.final('utf8');
  return decrypted;
}
