import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decryptJson, encryptJson } from '../crypto/vault.js';

describe('AES-256-GCM Vault', () => {
  const masterKey = crypto.randomBytes(32).toString('hex');

  it('encrypts and decrypts an object identically', () => {
    const secret = {
      providerType: 'smtp',
      host: 'smtp.brevo.com',
      port: 587,
      user: 'founder@zavidigital.com',
      pass: 'super-secret-password-!@#',
    };

    const blob = encryptJson(secret, masterKey);
    expect(blob.encryptedConfig).not.toContain('super-secret-password');
    expect(blob.iv.length).toBeGreaterThan(0);
    expect(blob.authTag.length).toBeGreaterThan(0);

    const recovered = decryptJson<typeof secret>(
      blob.encryptedConfig,
      blob.iv,
      blob.authTag,
      masterKey,
    );
    expect(recovered).toEqual(secret);
  });

  it('uses a unique random IV per encryption', () => {
    const a = encryptJson({ apiKey: 're_123' }, masterKey);
    const b = encryptJson({ apiKey: 're_123' }, masterKey);
    expect(a.iv).not.toBe(b.iv);
    expect(a.encryptedConfig).not.toBe(b.encryptedConfig);
  });

  it('throws when authTag or iv is tampered with', () => {
    const blob = encryptJson({ apiKey: 're_secret' }, masterKey);
    const badTag = Buffer.from(blob.authTag, 'base64');
    badTag[0] = (badTag[0] ?? 0) ^ 0xff;

    expect(() =>
      decryptJson(blob.encryptedConfig, blob.iv, badTag.toString('base64'), masterKey),
    ).toThrow();

    const badIv = Buffer.from(blob.iv, 'base64');
    badIv[0] = (badIv[0] ?? 0) ^ 0xff;

    expect(() =>
      decryptJson(blob.encryptedConfig, badIv.toString('base64'), blob.authTag, masterKey),
    ).toThrow();
  });

  it('rejects invalid master keys', () => {
    expect(() => encryptJson({ a: 1 }, 'too-short')).toThrow();
  });
});
