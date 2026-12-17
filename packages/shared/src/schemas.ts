import { z } from 'zod';
import type { AuthResults, AuthVerdict } from './types.js';

export const hexColorSchema = z
  .string()
  .regex(/^#[0-9A-Fa-f]{6}$/, 'Color must be a 6-digit hex code (e.g. #2563EB)');

export const domainSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    /^(?!-)[a-z0-9-]+(\.[a-z0-9-]+)+$/,
    'Must be a valid domain name (e.g. example.com)',
  );

export const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(2)
  .max(48)
  .regex(/^[a-z0-9-]+$/, 'Slug may only contain lowercase letters, digits, and hyphens');

export const emailAddressSchema = z.object({
  name: z
    .string()
    .trim()
    .max(200)
    .transform((v) => stripHeaderCrlf(v))
    .optional(),
  address: z.string().trim().email(),
});

export const dkimSelectorSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(
    /^[a-zA-Z0-9_-]{1,63}(\.[a-zA-Z0-9_-]{1,63})?$/,
    'DKIM selector may only contain letters, digits, underscores, hyphens, and dots',
  );

export function stripHeaderCrlf(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

export function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

const VALID_MIME_TYPE_RE = /^[a-z0-9!#$&^_.+-]{1,64}\/[a-z0-9!#$&^_.+-]{1,64}$/;

/**
 * Normalizes and validates an attachment MIME type (strips parameters & CRLF)
 * so untrusted Content-Type values can never inject MIME headers.
 */
export function sanitizeMimeType(raw: string | undefined | null): string {
  const base = stripHeaderCrlf(String(raw ?? ''))
    .split(';')[0]
    ?.trim()
    .toLowerCase();
  if (base && VALID_MIME_TYPE_RE.test(base)) {
    return base;
  }
  return 'application/octet-stream';
}

// --- Outbound Provider Config Schemas ---

const FORBIDDEN_AUTH_HEADERS = new Set([
  'host',
  'content-length',
  'content-type',
  'transfer-encoding',
  'connection',
  'cookie',
  'origin',
  'referer',
]);

function canonicalizeHostname(rawHostname: string): string | null {
  const trimmed = rawHostname.trim().toLowerCase().replace(/\.+$/, '');
  if (!trimmed) return null;
  // Reject whitespace or control characters in hostnames
  if (/[\s\x00-\x1f\x7f]/.test(trimmed)) return null;
  const bracketed =
    trimmed.includes(':') && !trimmed.startsWith('[') ? `[${trimmed}]` : trimmed;
  try {
    const parsed = new URL(`http://${bracketed}`);
    // Reject if rawHostname smuggled a port, path, userinfo, or query
    if (
      parsed.port !== '' ||
      parsed.pathname !== '/' ||
      parsed.username !== '' ||
      parsed.password !== '' ||
      parsed.search !== '' ||
      parsed.hash !== ''
    ) {
      return null;
    }
    return parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  } catch {
    return null;
  }
}

export function isPrivateOrLocalHost(rawHostname: string): boolean {
  // Canonicalize via URL parser so numeric/hex/octal/shorthand IPv4 (2130706433, 0x7f.0.0.1,
  // 127.1, 0177.0.0.1) and alternative IPv6 notations (0::1, ::0:1, 0:0:0:0:0:ffff:7f00:1)
  // are normalized before checking. Reject unparseable hostnames fail-closed.
  const host = canonicalizeHostname(rawHostname);
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localdomain') ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '::'
  ) {
    return true;
  }

  // IPv4 literal checks (RFC 1918, loopback, link-local / cloud metadata, CGNAT, benchmarking, multicast, reserved)
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    const c = Number(ipv4[3]);
    const d = Number(ipv4[4]);
    if (a > 255 || b > 255 || c > 255 || d > 255) return true;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 192 && b === 0 && c === 0) return true; // RFC 6890 IETF protocol assignments
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a >= 224) return true; // Multicast (224.0.0.0/4) & reserved/broadcast (240.0.0.0/4)
    return false;
  }

  // IPv6 private/link-local/site-local/multicast/discard/documentation/NAT64/6to4/Teredo/mapped/compatible literals
  if (host.includes(':')) {
    const normalizedV6 = host.replace(/^0+:0+:0+:0+:0+:/, '::');
    if (
      host === '0:0:0:0:0:0:0:1' ||
      host === '0:0:0:0:0:0:0:0' ||
      /^f[cd][0-9a-f]{0,2}:/.test(host) || // ULA fc00::/7
      /^fe[89abcdef][0-9a-f]:/.test(host) || // Link-local fe80::/10 & deprecated site-local fec0::/10
      /^ff[0-9a-f]{0,2}:/.test(host) || // Multicast ff00::/8
      host.startsWith('100::') || // RFC 6666 Discard-Only 100::/64
      host.startsWith('100:0:0:0:') ||
      host.startsWith('2001:db8:') || // RFC 3849 Documentation 2001:db8::/32
      host.startsWith('64:ff9b:') || // NAT64 well-known / local-use prefix
      host.startsWith('2002:') || // 6to4 deprecated tunnel (can embed private IPv4)
      host.startsWith('2001:0:') || // Teredo tunnel
      host.startsWith('2001::') || // Teredo tunnel shorthand
      host.startsWith('::ffff:') ||
      normalizedV6.startsWith('::ffff:') ||
      /^::[0-9a-f]{1,4}(?::[0-9a-f]{1,4})?$/.test(host) || // Deprecated IPv4-compatible ::/96 (canonicalized by URL parser, e.g. ::7f00:1)
      /^::\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
    ) {
      return true;
    }
  }

  return false;
}

export function validateSafeHttpsUrl(rawUrl: string): { ok: true; url: URL } | { ok: false; reason: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: 'Endpoint URL must be a valid https:// URL' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, reason: 'Endpoint URL must use https:// (plaintext http:// is blocked)' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'Endpoint URL must not embed credentials' };
  }
  if (isPrivateOrLocalHost(parsed.hostname)) {
    return { ok: false, reason: 'Private, loopback, and local network hosts are not allowed' };
  }
  return { ok: true, url: parsed };
}

export const smtpProviderConfigSchema = z.object({
  providerType: z.literal('smtp'),
  host: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .refine((h) => !isPrivateOrLocalHost(h), 'Private, loopback, and local SMTP hosts are not allowed'),
  port: z
    .number()
    .int()
    .min(1)
    .max(65535)
    .refine((p) => p !== 25, 'Direct port 25 SMTP is blocked; use submission port 587 or 465'),
  secure: z.boolean().default(false),
  user: z.string().trim().min(1).max(320),
  pass: z.string().min(1).max(1000),
  dkimSelector: dkimSelectorSchema.default('default'),
});

export const resendProviderConfigSchema = z.object({
  providerType: z.literal('resend'),
  apiKey: z.string().trim().min(1).max(512).refine((v) => !/[\r\n]/.test(v), 'API key cannot contain newlines'),
  dkimSelector: dkimSelectorSchema.default('resend'),
});

export const brevoProviderConfigSchema = z.object({
  providerType: z.literal('brevo'),
  apiKey: z.string().trim().min(1).max(512).refine((v) => !/[\r\n]/.test(v), 'API key cannot contain newlines'),
  dkimSelector: dkimSelectorSchema.default('mail'),
});

export const smtp2goProviderConfigSchema = z.object({
  providerType: z.literal('smtp2go'),
  apiKey: z.string().trim().min(1).max(512).refine((v) => !/[\r\n]/.test(v), 'API key cannot contain newlines'),
  dkimSelector: dkimSelectorSchema.default('s1'),
});

export const customHttpProviderConfigSchema = z.object({
  providerType: z.literal('custom_http'),
  endpointUrl: z
    .string()
    .trim()
    .url('Endpoint URL must be a valid https:// URL')
    .superRefine((val, ctx) => {
      const check = validateSafeHttpsUrl(val);
      if (!check.ok) {
        ctx.addIssue({ code: 'custom', message: check.reason });
      }
    }),
  authHeaderName: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[A-Za-z0-9-]+$/, 'Auth header name may only contain letters, digits, and hyphens')
    .refine(
      (name) => !FORBIDDEN_AUTH_HEADERS.has(name.toLowerCase()),
      'Forbidden HTTP header name',
    )
    .default('Authorization'),
  authHeaderPrefix: z
    .string()
    .max(40)
    .refine((val) => !/[\r\n]/.test(val), 'Header prefix cannot contain newlines')
    .default('Bearer '),
  apiKey: z
    .string()
    .trim()
    .min(1)
    .max(512)
    .refine((val) => !/[\r\n]/.test(val), 'API key cannot contain newlines'),
  payloadFormat: z.enum(['standard', 'brevo', 'smtp2go', 'resend']).default('standard'),
  dkimSelector: dkimSelectorSchema.default('default'),
});

export const upsertProviderSchema = z.discriminatedUnion('providerType', [
  smtpProviderConfigSchema,
  resendProviderConfigSchema,
  brevoProviderConfigSchema,
  smtp2goProviderConfigSchema,
  customHttpProviderConfigSchema,
]);

export type UpsertProviderInput = z.infer<typeof upsertProviderSchema>;

export const testProviderSchema = z.object({
  testEmail: z.string().trim().email().optional(),
});

// --- Business & Identity Schemas ---

export const createIdentityInputSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  displayName: z.string().trim().min(1).max(120),
  replyTo: z.string().trim().email().nullable().optional(),
  signatureHtml: z.string().max(20000).default(''),
  signatureText: z.string().max(10000).default(''),
  isDefault: z.boolean().default(false),
});

export const updateIdentityInputSchema = z.object({
  displayName: z.string().trim().min(1).max(120).optional(),
  replyTo: z.string().trim().email().nullable().optional(),
  signatureHtml: z.string().max(20000).optional(),
  signatureText: z.string().max(10000).optional(),
  isDefault: z.boolean().optional(),
});

export const createBusinessSchema = z.object({
  name: z.string().trim().min(1).max(100),
  slug: slugSchema.optional(),
  domain: domainSchema,
  color: hexColorSchema.default('#2563EB'),
  defaultIdentity: createIdentityInputSchema.optional(),
  provider: upsertProviderSchema.optional(),
});

export const updateBusinessSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  domain: domainSchema.optional(),
  color: hexColorSchema.optional(),
  isActive: z.boolean().optional(),
});

// --- Thread & Bulk Action Schemas ---

export const bulkThreadActionSchema = z.enum([
  'read',
  'unread',
  'star',
  'unstar',
  'archive',
  'inbox',
  'trash',
  'spam',
  'delete_forever',
  'add_label',
  'remove_label',
]);

export const bulkThreadRequestSchema = z
  .object({
    threadIds: z.array(z.string().min(1)).min(1).max(200),
    action: bulkThreadActionSchema,
    labelId: z.string().min(1).optional(),
  })
  .refine(
    (data) =>
      (data.action !== 'add_label' && data.action !== 'remove_label') ||
      Boolean(data.labelId),
    {
      message: 'labelId is required for add_label and remove_label actions',
      path: ['labelId'],
    },
  );

// --- Draft & Send Schemas ---

export const draftModeSchema = z.enum(['new', 'reply', 'reply_all', 'forward']);

export const upsertDraftSchema = z.object({
  businessId: z.string().min(1).max(128),
  identityId: z.string().min(1).max(128),
  threadId: z.string().min(1).max(128).nullable().optional(),
  replyToMessageId: z.string().min(1).max(128).nullable().optional(),
  mode: draftModeSchema.default('new'),
  to: z.array(emailAddressSchema).max(100).default([]),
  cc: z.array(emailAddressSchema).max(100).default([]),
  bcc: z.array(emailAddressSchema).max(100).default([]),
  subject: z.string().max(998).default('').transform(stripHeaderCrlf),
  bodyHtml: z.string().max(2_000_000).default(''),
  bodyText: z.string().max(1_000_000).default(''),
});

export const sendEmailRequestSchema = z.object({
  draftId: z.string().min(1).max(128).optional(),
  businessId: z.string().min(1).max(128),
  identityId: z.string().min(1).max(128),
  threadId: z.string().min(1).max(128).optional(),
  replyToMessageId: z.string().min(1).max(128).optional(),
  to: z.array(emailAddressSchema).min(1, 'At least one recipient is required').max(100),
  cc: z.array(emailAddressSchema).max(100).default([]),
  bcc: z.array(emailAddressSchema).max(100).default([]),
  subject: z
    .string()
    .max(998)
    .default('(No Subject)')
    .transform((s) => stripHeaderCrlf(s) || '(No Subject)'),
  bodyHtml: z.string().max(2_000_000).default(''),
  bodyText: z.string().max(1_000_000).default(''),
  attachmentIds: z.array(z.string().min(1).max(128)).max(25).default([]),
  immediate: z.boolean().default(false),
});

// --- Label Schemas ---

export const createLabelSchema = z.object({
  businessId: z.string().min(1).nullable().optional(),
  name: z.string().trim().min(1).max(60),
  color: hexColorSchema.default('#64748B'),
});

export const updateLabelSchema = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  color: hexColorSchema.optional(),
});

// --- Edge Webhook Schema ---

export const edgePushWebhookSchema = z.object({
  event: z.literal('mail.received'),
  edgeId: z.string().min(1),
  recipientDomain: z.string().min(1),
  timestamp: z.number().int().positive(),
});

export const edgeAckRequestSchema = z.object({
  edgeIds: z.array(z.string().min(1)).max(100),
});

// --- Google Drive Archive Sync Schema ---

export function validateGoogleAppsScriptUrl(
  rawUrl: string,
): { ok: true; url: URL } | { ok: false; reason: string } {
  const safe = validateSafeHttpsUrl(rawUrl);
  if (!safe.ok) return safe;
  if (safe.url.port !== '') {
    return {
      ok: false,
      reason: 'Google Apps Script Web App URL must use the default HTTPS port (443)',
    };
  }
  if (safe.url.hostname.toLowerCase() !== 'script.google.com') {
    return {
      ok: false,
      reason: 'Google Apps Script Web App URL must be hosted on https://script.google.com',
    };
  }
  if (!/^\/macros\/(?:u\/\d+\/)?s\/[A-Za-z0-9_-]+\/exec$/.test(safe.url.pathname)) {
    return {
      ok: false,
      reason: 'URL must end with /macros/s/<deployment-id>/exec',
    };
  }
  return { ok: true, url: safe.url };
}

export const upsertDriveSyncConfigSchema = z.object({
  enabled: z.boolean().default(true),
  webhookUrl: z
    .string()
    .trim()
    .url('Google Apps Script Web App URL must be a valid https:// URL')
    .superRefine((val, ctx) => {
      const check = validateGoogleAppsScriptUrl(val);
      if (!check.ok) {
        ctx.addIssue({ code: 'custom', message: check.reason });
      }
    }),
  secretToken: z
    .string()
    .trim()
    .min(16, 'Shared secret must be at least 16 characters')
    .max(256)
    .refine((v) => !/[\r\n]/.test(v), 'Secret cannot contain newlines')
    .optional(),
  rootFolderName: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[^/\\:*?"<>|]+$/, 'Folder name cannot contain path characters')
    .default('MultiZmail Archive'),
  syncInbound: z.boolean().default(true),
  syncOutbound: z.boolean().default(true),
});

export function validateGoogleDriveFolderUrl(
  rawUrl: string | null | undefined,
): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const safe = validateSafeHttpsUrl(rawUrl.trim());
  if (!safe.ok) return null;
  if (safe.url.port !== '') return null;
  if (safe.url.hostname.toLowerCase() !== 'drive.google.com') {
    return null;
  }
  return safe.url.toString();
}

// --- Hardened RFC 8601 Authentication-Results Parser ---

const VALID_AUTH_VERDICTS = new Set<AuthVerdict>([
  'pass',
  'fail',
  'softfail',
  'neutral',
  'none',
  'unknown',
]);

function isTrustedAuthServId(authServId: string): boolean {
  const id = authServId.trim().toLowerCase().replace(/\.$/, '');
  return (
    id === 'mx.cloudflare.net' ||
    id === 'cloudflare.net' ||
    id.endsWith('.mx.cloudflare.net') ||
    id.endsWith('.cloudflare.net') ||
    id === 'cloudflare'
  );
}

/**
 * Strips nested RFC 5322 comments `(a (b) c)` and replaces double-quoted strings `"..."`
 * with empty quotes so forged values inside comments or quoted parameters cannot spoof verdicts.
 */
function stripRfc5322CommentsAndQuotes(input: string): string {
  let out = '';
  let commentDepth = 0;
  let inQuotes = false;
  let escaped = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (inQuotes) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inQuotes = false;
        out += '""';
      }
      continue;
    }
    if (commentDepth > 0) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '(') {
        commentDepth += 1;
      } else if (ch === ')') {
        commentDepth -= 1;
        if (commentDepth === 0) out += ' ';
      }
      continue;
    }
    if (ch === '(') {
      commentDepth = 1;
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      continue;
    }
    out += ch;
  }
  return out;
}

function parseSingleTrustedAuthHeader(hdr: string): AuthResults | null {
  const cleaned = stripRfc5322CommentsAndQuotes(hdr);
  const semiIdx = cleaned.indexOf(';');
  if (semiIdx <= 0) return null;

  const authServId = cleaned.slice(0, semiIdx).trim();
  if (!isTrustedAuthServId(authServId)) {
    return null;
  }

  const result: AuthResults = {
    spf: 'unknown',
    dkim: 'unknown',
    dmarc: 'unknown',
    rawHeader: hdr,
  };

  // Split by `;` into RFC 8601 resinfo clauses. If Fetch Headers.get() ever concatenated
  // a second untrusted Authentication-Results header via `, other.host; ...`, stop before it.
  const body = cleaned.slice(semiIdx + 1);
  const rawClauses = body.split(';');

  for (const rawClause of rawClauses) {
    // Detect comma-concatenated header boundary (e.g. "spf=fail, attacker.example")
    const commaIdx = rawClause.indexOf(',');
    const clause = (commaIdx !== -1 ? rawClause.slice(0, commaIdx) : rawClause).trim();
    const match = /^(spf|dkim|dmarc)\s*=\s*([a-zA-Z]+)(?:$|\s)/i.exec(clause);
    if (match) {
      const method = match[1]!.toLowerCase() as 'spf' | 'dkim' | 'dmarc';
      const verdict = match[2]!.toLowerCase() as AuthVerdict;
      if (result[method] === 'unknown' && VALID_AUTH_VERDICTS.has(verdict)) {
        result[method] = verdict;
      }
    }
    if (commaIdx !== -1) {
      // Anything after a comma could be a concatenated untrusted header — stop immediately
      break;
    }
  }

  return result;
}

/**
 * Parses ONLY the topmost Authentication-Results header (never scans lower untrusted headers).
 */
export function parseTrustedAuthenticationResults(
  rawHeader: string | string[] | undefined,
): AuthResults {
  const topHeader = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  if (!topHeader) {
    return { spf: 'unknown', dkim: 'unknown', dmarc: 'unknown' };
  }
  return (
    parseSingleTrustedAuthHeader(topHeader) ?? {
      spf: 'unknown',
      dkim: 'unknown',
      dmarc: 'unknown',
    }
  );
}

/**
 * Sanitizes an untrusted AuthResults object (e.g. from external backup JSON)
 * so only strict RFC 8601 verdict values are persisted.
 */
export function sanitizeAuthResults(raw: unknown): AuthResults {
  const fallback: AuthResults = { spf: 'unknown', dkim: 'unknown', dmarc: 'unknown' };
  if (!raw || typeof raw !== 'object') return fallback;
  const obj = raw as Record<string, unknown>;
  const pick = (val: unknown): AuthVerdict => {
    if (typeof val !== 'string') return 'unknown';
    const lower = val.trim().toLowerCase() as AuthVerdict;
    return VALID_AUTH_VERDICTS.has(lower) ? lower : 'unknown';
  };
  const out: AuthResults = {
    spf: pick(obj.spf),
    dkim: pick(obj.dkim),
    dmarc: pick(obj.dmarc),
  };
  if (typeof obj.rawHeader === 'string' && obj.rawHeader.trim()) {
    out.rawHeader = stripHeaderCrlf(obj.rawHeader).slice(0, 2048);
  }
  return out;
}

function isInternalCloudflareReceivedHop(value: string): boolean {
  const lower = stripRfc5322CommentsAndQuotes(value).toLowerCase();
  return (
    /\bby\s+(?:[a-z0-9-]+\.)*cloudflare\.net\b/.test(lower) &&
    /\bfrom\s+(?:[a-z0-9-]+\.)*cloudflare\.net\b/.test(lower)
  );
}

/**
 * Extracts RFC 8601 Authentication-Results strictly from headers positioned ABOVE the
 * first external Received boundary (including Cloudflare's own ingress Received hop from an
 * external sender) so sender-forged Authentication-Results headers can never be trusted.
 */
export function extractTrustedAuthenticationResults(
  orderedHeaders: Array<{ key: string; value: string }> | undefined,
): AuthResults {
  if (!orderedHeaders || orderedHeaders.length === 0) {
    return { spf: 'unknown', dkim: 'unknown', dmarc: 'unknown' };
  }

  for (const h of orderedHeaders) {
    const key = h.key.toLowerCase();
    if (key === 'received') {
      if (!isInternalCloudflareReceivedHop(h.value)) {
        // Reached external sender ingress boundary — any Authentication-Results below is untrusted
        break;
      }
      continue;
    }
    if (key === 'authentication-results') {
      const parsed = parseSingleTrustedAuthHeader(h.value);
      if (parsed) return parsed;
    }
  }

  return { spf: 'unknown', dkim: 'unknown', dmarc: 'unknown' };
}

export type UpsertDriveSyncConfigInput = z.infer<typeof upsertDriveSyncConfigSchema>;
