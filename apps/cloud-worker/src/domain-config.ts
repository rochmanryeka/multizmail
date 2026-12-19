import { domainSchema, emailAddressSchema } from '@zvmail/shared';
import type { CloudEnv } from './types.js';

function slugifyDomain(name: string): string {
  const s = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return s.length >= 2 ? s : 'primary';
}

/**
 * Auto-provisions the single configured domain from Cloudflare Worker env vars
 * (`MAIL_DOMAIN`, optional `MAIL_NAME`, optional `MAIL_DEFAULT_EMAIL`) if no
 * non-system domain exists in D1 yet. Idempotent and safe to call on startup/requests.
 */
export async function ensureConfiguredDomainD1(env: CloudEnv): Promise<void> {
  const rawDomain = env.MAIL_DOMAIN?.trim().toLowerCase();
  if (!rawDomain) return;

  const domainParsed = domainSchema.safeParse(rawDomain);
  if (!domainParsed.success) return;
  const domain = domainParsed.data;

  const existing = await env.DB.prepare(
    `SELECT id FROM businesses WHERE is_system = 0 LIMIT 1`,
  ).first<{ id: string }>();
  if (existing) return;

  const name = env.MAIL_NAME?.trim() || domain;
  const slug = slugifyDomain(name);
  const bizId = 'biz_primary';

  await env.DB.prepare(
    `INSERT OR IGNORE INTO businesses (id, name, slug, domain, color, is_active, is_system)
     VALUES (?, ?, ?, ?, '#2563EB', 1, 0)`,
  )
    .bind(bizId, name, slug, domain)
    .run();

  const rawEmail = env.MAIL_DEFAULT_EMAIL?.trim().toLowerCase() || `hello@${domain}`;
  const emailParsed = emailAddressSchema.safeParse({ address: rawEmail });
  const defaultEmail = emailParsed.success ? emailParsed.data.address.toLowerCase() : `hello@${domain}`;

  await env.DB.prepare(
    `INSERT OR IGNORE INTO identities (
      id, business_id, email, display_name, reply_to,
      signature_html, signature_text, is_default
    ) VALUES (?, ?, ?, ?, NULL, '', '', 1)`,
  )
    .bind('id_primary', bizId, defaultEmail, name)
    .run();
}
