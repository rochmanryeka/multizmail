import { z } from 'zod';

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
  name: z.string().trim().max(200).optional(),
  address: z.string().trim().email(),
});

// --- Outbound Provider Config Schemas ---

export const smtpProviderConfigSchema = z.object({
  providerType: z.literal('smtp'),
  host: z.string().trim().min(1),
  port: z.number().int().min(1).max(65535),
  secure: z.boolean().default(false),
  user: z.string().trim().min(1),
  pass: z.string().min(1),
  dkimSelector: z.string().trim().min(1).max(64).default('default'),
});

export const resendProviderConfigSchema = z.object({
  providerType: z.literal('resend'),
  apiKey: z.string().trim().min(1),
  dkimSelector: z.string().trim().min(1).max(64).default('resend'),
});

export const brevoProviderConfigSchema = z.object({
  providerType: z.literal('brevo'),
  apiKey: z.string().trim().min(1),
  dkimSelector: z.string().trim().min(1).max(64).default('mail'),
});

export const smtp2goProviderConfigSchema = z.object({
  providerType: z.literal('smtp2go'),
  apiKey: z.string().trim().min(1),
  dkimSelector: z.string().trim().min(1).max(64).default('s1'),
});

const FORBIDDEN_AUTH_HEADERS = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'cookie',
  'origin',
  'referer',
]);

function isPrivateOrLocalHost(rawHostname: string): boolean {
  const host = rawHostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '::'
  ) {
    return true;
  }

  // IPv4 literal checks (RFC 1918, loopback, link-local / cloud metadata, CGNAT)
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }

  // IPv6 private/link-local/mapped literals
  if (host.includes(':')) {
    if (
      host.startsWith('fc') ||
      host.startsWith('fd') ||
      host.startsWith('fe80') ||
      host.startsWith('::ffff:')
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

export const customHttpProviderConfigSchema = z.object({
  providerType: z.literal('custom_http'),
  endpointUrl: z
    .string()
    .trim()
    .url('Endpoint URL must be a valid https:// URL')
    .superRefine((val, ctx) => {
      const check = validateSafeHttpsUrl(val);
      if (!check.ok) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: check.reason });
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
    .refine((val) => !/[\r\n]/.test(val), 'API key cannot contain newlines'),
  payloadFormat: z.enum(['standard', 'brevo', 'smtp2go', 'resend']).default('standard'),
  dkimSelector: z.string().trim().min(1).max(64).default('default'),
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
  businessId: z.string().min(1),
  identityId: z.string().min(1),
  threadId: z.string().min(1).nullable().optional(),
  replyToMessageId: z.string().min(1).nullable().optional(),
  mode: draftModeSchema.default('new'),
  to: z.array(emailAddressSchema).default([]),
  cc: z.array(emailAddressSchema).default([]),
  bcc: z.array(emailAddressSchema).default([]),
  subject: z.string().max(998).default(''),
  bodyHtml: z.string().max(2_000_000).default(''),
  bodyText: z.string().max(1_000_000).default(''),
});

export const sendEmailRequestSchema = z.object({
  draftId: z.string().min(1).optional(),
  businessId: z.string().min(1),
  identityId: z.string().min(1),
  threadId: z.string().min(1).optional(),
  replyToMessageId: z.string().min(1).optional(),
  to: z.array(emailAddressSchema).min(1, 'At least one recipient is required'),
  cc: z.array(emailAddressSchema).default([]),
  bcc: z.array(emailAddressSchema).default([]),
  subject: z.string().max(998).default('(No Subject)'),
  bodyHtml: z.string().max(2_000_000).default(''),
  bodyText: z.string().max(1_000_000).default(''),
  attachmentIds: z.array(z.string().min(1)).default([]),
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
