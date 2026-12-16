const encoder = new TextEncoder();

async function sha256Bytes(value: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return new Uint8Array(digest);
}

/**
 * Constant-time comparison of two equal-length byte arrays.
 */
function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

/**
 * Verifies `Authorization: Bearer <token>` against `expectedToken`
 * using SHA-256 hashing + constant-time byte comparison.
 */
export async function verifyBearerAuth(
  request: Request,
  expectedToken: string | undefined,
): Promise<boolean> {
  if (!expectedToken || expectedToken.length === 0) {
    return false;
  }

  const header = request.headers.get('authorization');
  if (!header) {
    return false;
  }

  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  const providedToken = match?.[1]?.trim();
  if (!providedToken) {
    return false;
  }

  const [providedHash, expectedHash] = await Promise.all([
    sha256Bytes(providedToken),
    sha256Bytes(expectedToken),
  ]);

  return timingSafeEqualBytes(providedHash, expectedHash);
}
