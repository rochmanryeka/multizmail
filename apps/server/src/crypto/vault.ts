import crypto from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH_BYTES = 12;
const KEY_LENGTH_BYTES = 32;

export interface EncryptedBlob {
  encryptedConfig: string;
  iv: string;
  authTag: string;
}

function parseMasterKey(masterKeyHex: string): Buffer {
  if (!/^[0-9a-fA-F]{64}$/.test(masterKeyHex)) {
    throw new Error('APP_MASTER_KEY must be a valid 64-character hex string (32 bytes)');
  }
  const key = Buffer.from(masterKeyHex, 'hex');
  if (key.length !== KEY_LENGTH_BYTES) {
    throw new Error('Invalid master key length');
  }
  return key;
}

export function encryptJson<T>(obj: T, masterKeyHex: string): EncryptedBlob {
  const key = parseMasterKey(masterKeyHex);
  const iv = crypto.randomBytes(IV_LENGTH_BYTES);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);

  const plaintext = JSON.stringify(obj);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return {
    encryptedConfig: encrypted.toString('base64'),
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
  };
}

export function decryptJson<T>(
  encryptedConfig: string,
  ivBase64: string,
  authTagBase64: string,
  masterKeyHex: string,
): T {
  const key = parseMasterKey(masterKeyHex);
  const iv = Buffer.from(ivBase64, 'base64');
  const authTag = Buffer.from(authTagBase64, 'base64');
  const ciphertext = Buffer.from(encryptedConfig, 'base64');

  if (iv.length !== IV_LENGTH_BYTES) {
    throw new Error('Invalid IV length for AES-256-GCM');
  }
  if (authTag.length !== 16) {
    throw new Error('Invalid authTag length for AES-256-GCM');
  }

  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);

  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return JSON.parse(decrypted.toString('utf8')) as T;
}
