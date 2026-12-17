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

function expandIpv6Hextets(raw: string): string[] | null {
  const ip = raw.trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0] ?? '';
  if (!ip.includes(':')) return null;

  // Handle embedded IPv4 suffix (e.g. ::ffff:192.0.2.1)
  let work = ip;
  const lastColon = work.lastIndexOf(':');
  const tail = work.slice(lastColon + 1);
  if (tail.includes('.')) {
    const octets = tail.split('.').map((n) => Number(n));
    if (
      octets.length !== 4 ||
      octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
    ) {
      return null;
    }
    const hi = ((octets[0]! << 8) | octets[1]!).toString(16);
    const lo = ((octets[2]! << 8) | octets[3]!).toString(16);
    work = `${work.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const halves = work.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  if (halves.length === 1 && left.length !== 8) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 0) return null;

  const full = [
    ...left,
    ...(halves.length === 2 ? Array<string>(missing).fill('0') : []),
    ...right,
  ];
  if (full.length !== 8 || full.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) {
    return null;
  }
  return full.map((g) => g.padStart(4, '0'));
}

/**
 * Normalizes client IPs for rate limiting:
 * - IPv6 addresses are masked to their /64 prefix so attackers rotating host IDs
 *   within a residential/VPS /64 allocation cannot bypass per-IP login lockouts.
 * - IPv4-mapped IPv6 addresses (::ffff:a.b.c.d) are normalized to IPv4.
 */
export function normalizeClientIp(ip: string): string {
  const cleaned = ip.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!cleaned) return 'unknown';
  if (!cleaned.includes(':')) {
    return cleaned;
  }
  const hextets = expandIpv6Hextets(cleaned);
  if (!hextets) {
    return cleaned;
  }
  // Unwrap IPv4-mapped IPv6 ::ffff:0:0/96 back to dotted IPv4
  if (
    hextets[0] === '0000' &&
    hextets[1] === '0000' &&
    hextets[2] === '0000' &&
    hextets[3] === '0000' &&
    hextets[4] === '0000' &&
    hextets[5] === 'ffff'
  ) {
    const hi = parseInt(hextets[6]!, 16);
    const lo = parseInt(hextets[7]!, 16);
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  }
  return `${hextets[0]}:${hextets[1]}:${hextets[2]}:${hextets[3]}::/64`;
}

export async function hashClientIp(ip: string, secret: string): Promise<string> {
  return hmacSha256Hex(secret || 'zmail-ip-salt', `ip:${normalizeClientIp(ip)}`);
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
      const rawVal = p.slice(idx + 1).trim();
      try {
        return decodeURIComponent(rawVal);
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}
