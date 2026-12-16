const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const SESSION_COOKIE_NAME = 'mbz_session';
export const HOST_SESSION_COOKIE_NAME = '__Host-mbz_session';
const SESSION_TTL_SEC = 7 * 24 * 60 * 60; // 7 days

function hexToBytes(hex: string): Uint8Array {
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error('APP_MASTER_KEY must be a 64-character hex string (32 bytes)');
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const step = 16_384;
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, Math.min(i + step, bytes.length));
    for (let j = 0; j < slice.length; j++) {
      binary += String.fromCharCode(slice[j] ?? 0);
    }
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += (bytes[i] ?? 0).toString(16).padStart(2, '0');
  }
  return hex;
}

export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

async function importAesKey(masterKeyHex: string): Promise<CryptoKey> {
  const keyBytes = hexToBytes(masterKeyHex);
  return crypto.subtle.importKey('raw', toArrayBuffer(keyBytes), { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt',
  ]);
}

export interface EncryptedVaultBlob {
  encryptedConfig: string;
  iv: string;
  authTag: string;
}

/**
 * Web Crypto AES-256-GCM encryption compatible with the database schema
 * (separates ciphertext and 16-byte GCM authentication tag).
 */
export async function encryptJson<T>(
  obj: T,
  masterKeyHex: string,
): Promise<EncryptedVaultBlob> {
  const key = await importAesKey(masterKeyHex);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = encoder.encode(JSON.stringify(obj));

  const encryptedBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv), tagLength: 128 },
    key,
    toArrayBuffer(plaintext),
  );
  const full = new Uint8Array(encryptedBuf);
  const ciphertext = full.subarray(0, full.length - 16);
  const authTag = full.subarray(full.length - 16);

  return {
    encryptedConfig: bytesToBase64(ciphertext),
    iv: bytesToBase64(iv),
    authTag: bytesToBase64(authTag),
  };
}

export async function decryptJson<T>(
  encryptedConfig: string,
  ivBase64: string,
  authTagBase64: string,
  masterKeyHex: string,
): Promise<T> {
  const key = await importAesKey(masterKeyHex);
  const iv = base64ToBytes(ivBase64);
  const ciphertext = base64ToBytes(encryptedConfig);
  const authTag = base64ToBytes(authTagBase64);

  const combined = new Uint8Array(ciphertext.length + authTag.length);
  combined.set(ciphertext, 0);
  combined.set(authTag, ciphertext.length);

  const decryptedBuf = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv), tagLength: 128 },
    key,
    toArrayBuffer(combined),
  );
  return JSON.parse(decoder.decode(decryptedBuf)) as T;
}

export async function verifyAdminPassword(
  candidate: string,
  expected: string,
): Promise<boolean> {
  if (!expected || !candidate) return false;
  const [h1, h2] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(candidate)),
    crypto.subtle.digest('SHA-256', encoder.encode(expected)),
  ]);
  return timingSafeEqual(new Uint8Array(h1), new Uint8Array(h2));
}

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(message));
  return bytesToHex(new Uint8Array(sig));
}

/**
 * Domain-separated key derivation so APP_MASTER_KEY (AES-256-GCM) is never
 * reused directly as an HMAC session signing key when SESSION_SECRET is unset.
 * Also mixes in ADMIN_PASSWORD so rotating the admin password immediately
 * invalidates all previously issued session cookies.
 */
export async function deriveSessionSigningKey(
  explicitSessionSecret: string | undefined,
  masterKey: string | undefined,
  adminPassword?: string | undefined,
): Promise<string> {
  const baseSecret = explicitSessionSecret?.trim() || masterKey?.trim() || '';
  if (!baseSecret) return '';
  const pwPart = adminPassword ? `:${await hmacSha256Hex(baseSecret, `pw:${adminPassword}`)}` : '';
  return hmacSha256Hex(baseSecret, `zmail:session-signing-key:v2${pwPart}`);
}

export async function hashClientIp(ip: string, secret: string): Promise<string> {
  return hmacSha256Hex(secret || 'zmail-ip-salt', `ip:${ip.trim().toLowerCase()}`);
}

export interface CreatedSession {
  token: string;
  sessionId: string;
  expiresAt: number;
}

export interface VerifiedSession {
  valid: boolean;
  sessionId?: string;
  expiresAt?: number;
}

export async function createSessionToken(
  secret: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<CreatedSession> {
  const expiresAt = nowSec + SESSION_TTL_SEC;
  const sessionId = bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
  const payload = `${expiresAt}.${sessionId}`;
  const sig = await hmacSha256Hex(secret, payload);
  return {
    token: `${payload}.${sig}`,
    sessionId,
    expiresAt,
  };
}

export async function verifySessionToken(
  token: string | undefined,
  secret: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<VerifiedSession> {
  if (!token || !secret) return { valid: false };
  const parts = token.split('.');
  if (parts.length !== 3) return { valid: false };
  const [expStr, sessionId, providedSig] = parts;
  if (!expStr || !sessionId || !providedSig) return { valid: false };

  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < nowSec) return { valid: false };

  const expectedSig = await hmacSha256Hex(secret, `${expStr}.${sessionId}`);
  const valid = timingSafeEqual(encoder.encode(providedSig), encoder.encode(expectedSig));
  if (!valid) return { valid: false };
  return { valid: true, sessionId, expiresAt: exp };
}

export function getCookieValue(cookieHeader: string | undefined, name: string): string | undefined {
  if (!cookieHeader) return undefined;
  const parts = cookieHeader.split(';');
  for (const p of parts) {
    const idx = p.indexOf('=');
    if (idx === -1) continue;
    const k = p.slice(0, idx).trim();
    if (k === name) {
      return decodeURIComponent(p.slice(idx + 1).trim());
    }
  }
  return undefined;
}
