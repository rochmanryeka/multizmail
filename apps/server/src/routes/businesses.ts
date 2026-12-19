import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import {
  createBusinessSchema,
  createIdentityInputSchema,
  domainSchema,
  emailAddressSchema,
  escapeHtmlText,
  testProviderSchema,
  updateBusinessSchema,
  updateIdentityInputSchema,
  upsertProviderSchema,
  type BusinessDTO,
  type IdentityDTO,
  type OutboundProviderSummaryDTO,
  type ProviderType,
  type UpsertProviderInput,
} from '@zvmail/shared';
import { decryptJson, encryptJson } from '../crypto/vault.js';
import type { DbClient } from '../db/client.js';
import { buildOutboundEmail } from '../outbound/mime-builder.js';
import type { DecryptedProviderConfig } from '../outbound/providers/types.js';
import type { OutboundRouter } from '../outbound/router.js';

function slugify(name: string): string {
  const s = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return s.length >= 2 ? s : `biz-${crypto.randomBytes(2).toString('hex')}`;
}

async function readJsonBody(
  req: Request,
): Promise<{ ok: true; data: unknown } | { ok: false }> {
  try {
    return { ok: true, data: await req.json() };
  } catch {
    return { ok: false };
  }
}

function summarizeProvider(
  row: {
    id: string;
    provider_type: ProviderType;
    encrypted_config: string;
    iv: string;
    auth_tag: string;
    dkim_selector: string | null;
    is_verified: number;
    last_tested_at: string | null;
  },
  masterKeyHex: string,
): OutboundProviderSummaryDTO {
  let summaryLabel: string = row.provider_type.toUpperCase();
  try {
    const cfg = decryptJson<DecryptedProviderConfig>(
      row.encrypted_config,
      row.iv,
      row.auth_tag,
      masterKeyHex,
    );
    if (cfg.providerType === 'smtp') {
      summaryLabel = `${cfg.host}:${cfg.port} (${cfg.user})`;
    } else if (cfg.providerType === 'resend') {
      summaryLabel = `Resend API (${cfg.apiKey.slice(0, 5)}••••)`;
    } else if (cfg.providerType === 'brevo') {
      summaryLabel = `Brevo API (${cfg.apiKey.slice(0, 5)}••••)`;
    } else if (cfg.providerType === 'smtp2go') {
      summaryLabel = `SMTP2GO API (${cfg.apiKey.slice(0, 5)}••••)`;
    } else if (cfg.providerType === 'custom_http') {
      summaryLabel = `Custom HTTP (${new URL(cfg.endpointUrl).host})`;
    }
  } catch {
    summaryLabel = `${row.provider_type.toUpperCase()} (encrypted)`;
  }

  return {
    id: row.id,
    providerType: row.provider_type,
    dkimSelector: row.dkim_selector ?? 'default',
    isVerified: row.is_verified === 1,
    lastTestedAt: row.last_tested_at,
    summaryLabel,
  };
}

function saveEncryptedProvider(
  db: DbClient,
  businessId: string,
  input: UpsertProviderInput,
  masterKeyHex: string,
): OutboundProviderSummaryDTO {
  let secretObj: DecryptedProviderConfig;
  if (input.providerType === 'smtp') {
    secretObj = {
      providerType: 'smtp',
      host: input.host,
      port: input.port,
      secure: input.secure,
      user: input.user,
      pass: input.pass,
    };
  } else if (input.providerType === 'resend') {
    secretObj = {
      providerType: 'resend',
      apiKey: input.apiKey,
    };
  } else if (input.providerType === 'brevo') {
    secretObj = {
      providerType: 'brevo',
      apiKey: input.apiKey,
    };
  } else if (input.providerType === 'smtp2go') {
    secretObj = {
      providerType: 'smtp2go',
      apiKey: input.apiKey,
    };
  } else {
    secretObj = {
      providerType: 'custom_http',
      endpointUrl: input.endpointUrl,
      authHeaderName: input.authHeaderName,
      authHeaderPrefix: input.authHeaderPrefix,
      apiKey: input.apiKey,
      payloadFormat: input.payloadFormat,
    };
  }

  const blob = encryptJson(secretObj, masterKeyHex);
  const existing = db
    .prepare(`SELECT id FROM outbound_providers WHERE business_id = ?`)
    .get(businessId) as { id: string } | undefined;

  const id = existing?.id ?? `prov_${crypto.randomUUID()}`;

  if (existing) {
    db.prepare(
      `UPDATE outbound_providers
       SET provider_type = ?, encrypted_config = ?, iv = ?, auth_tag = ?,
           dkim_selector = ?, is_verified = 0,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE id = ?`,
    ).run(
      input.providerType,
      blob.encryptedConfig,
      blob.iv,
      blob.authTag,
      input.dkimSelector,
      id,
    );
  } else {
    db.prepare(
      `INSERT INTO outbound_providers (
        id, business_id, provider_type, encrypted_config, iv, auth_tag, dkim_selector
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      businessId,
      input.providerType,
      blob.encryptedConfig,
      blob.iv,
      blob.authTag,
      input.dkimSelector,
    );
  }

  const saved = db
    .prepare(`SELECT * FROM outbound_providers WHERE id = ?`)
    .get(id) as {
    id: string;
    provider_type: ProviderType;
    encrypted_config: string;
    iv: string;
    auth_tag: string;
    dkim_selector: string | null;
    is_verified: number;
    last_tested_at: string | null;
  };

  return summarizeProvider(saved, masterKeyHex);
}

export interface SingleDomainSeed {
  domain?: string;
  name?: string;
  defaultEmail?: string;
}

export function ensureConfiguredDomainSqlite(db: DbClient, seed?: SingleDomainSeed): void {
  const rawDomain = seed?.domain?.trim().toLowerCase();
  if (!rawDomain) return;

  const domainParsed = domainSchema.safeParse(rawDomain);
  if (!domainParsed.success) return;
  const domain = domainParsed.data;

  const existing = db.prepare(`SELECT id FROM businesses WHERE is_system = 0 LIMIT 1`).get() as
    | { id: string }
    | undefined;
  if (existing) return;

  const name = seed?.name?.trim() || domain;
  const slug = slugify(name);
  const bizId = 'biz_primary';

  const rawEmail = seed?.defaultEmail?.trim().toLowerCase() || `hello@${domain}`;
  const emailParsed = emailAddressSchema.safeParse({ address: rawEmail });
  const defaultEmail = emailParsed.success
    ? emailParsed.data.address.toLowerCase()
    : `hello@${domain}`;

  db.transaction(() => {
    db.prepare(
      `INSERT OR IGNORE INTO businesses (id, name, slug, domain, color, is_active, is_system)
       VALUES (?, ?, ?, ?, '#2563EB', 1, 0)`,
    ).run(bizId, name, slug, domain);

    db.prepare(
      `INSERT OR IGNORE INTO identities (
        id, business_id, email, display_name, reply_to,
        signature_html, signature_text, is_default
      ) VALUES (?, ?, ?, ?, NULL, '', '', 1)`,
    ).run('id_primary', bizId, defaultEmail, name);
  })();
}

export function createBusinessRoutes(options: {
  db: DbClient;
  dataDir?: string;
  masterKeyHex: string;
  outboundRouter: OutboundRouter;
  domainSeed?: SingleDomainSeed;
}): Hono {
  const app = new Hono();
  const { db, dataDir, masterKeyHex, outboundRouter, domainSeed } = options;

  function loadAllBusinesses(): BusinessDTO[] {
    ensureConfiguredDomainSqlite(db, domainSeed);
    const bizRows = db
      .prepare(
        `SELECT b.*,
          COALESCE((SELECT SUM(t.unread_count) FROM threads t WHERE t.business_id = b.id AND t.folder = 'inbox'), 0) AS unread_count
         FROM businesses b
         ORDER BY b.is_system ASC, b.created_at ASC`,
      )
      .all() as Array<{
      id: string;
      name: string;
      slug: string;
      domain: string;
      color: string;
      is_active: number;
      is_system: number;
      unread_count: number;
    }>;

    const idRows = db
      .prepare(`SELECT * FROM identities ORDER BY is_default DESC, created_at ASC`)
      .all() as Array<{
      id: string;
      business_id: string;
      email: string;
      display_name: string;
      reply_to: string | null;
      signature_html: string;
      signature_text: string;
      is_default: number;
    }>;

    const provRows = db.prepare(`SELECT * FROM outbound_providers`).all() as Array<{
      id: string;
      business_id: string;
      provider_type: ProviderType;
      encrypted_config: string;
      iv: string;
      auth_tag: string;
      dkim_selector: string | null;
      is_verified: number;
      last_tested_at: string | null;
    }>;

    const idsByBiz = new Map<string, IdentityDTO[]>();
    for (const r of idRows) {
      const list = idsByBiz.get(r.business_id) ?? [];
      list.push({
        id: r.id,
        businessId: r.business_id,
        email: r.email,
        displayName: r.display_name,
        replyTo: r.reply_to,
        signatureHtml: r.signature_html,
        signatureText: r.signature_text,
        isDefault: r.is_default === 1,
      });
      idsByBiz.set(r.business_id, list);
    }

    const provByBiz = new Map<string, OutboundProviderSummaryDTO>();
    for (const p of provRows) {
      provByBiz.set(p.business_id, summarizeProvider(p, masterKeyHex));
    }

    return bizRows.map((b) => ({
      id: b.id,
      name: b.name,
      slug: b.slug,
      domain: b.domain,
      color: b.color,
      isActive: b.is_active === 1,
      isSystem: b.is_system === 1,
      unreadCount: b.unread_count,
      identities: idsByBiz.get(b.id) ?? [],
      provider: provByBiz.get(b.id) ?? null,
    }));
  }

  app.get('/domain', (c) => {
    const items = loadAllBusinesses();
    const domain = items.find((b) => !b.isSystem) ?? null;
    return c.json({ domain });
  });

  app.put('/domain', async (c) => {
    const raw = await readJsonBody(c.req.raw);
    if (!raw.ok) return c.json({ error: 'INVALID_JSON' }, 400);

    ensureConfiguredDomainSqlite(db, domainSeed);
    const existing = db
      .prepare(
        `SELECT id, name, domain, color, is_active FROM businesses WHERE is_system = 0 ORDER BY created_at ASC LIMIT 1`,
      )
      .get() as
      | { id: string; name: string; domain: string; color: string; is_active: number }
      | undefined;

    if (existing) {
      const parsed = updateBusinessSchema.safeParse(raw.data);
      if (!parsed.success) {
        return c.json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() }, 400);
      }
      const d = parsed.data;
      try {
        db.prepare(
          `UPDATE businesses
           SET name = ?, domain = ?, color = ?, is_active = ?,
               updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
           WHERE id = ?`,
        ).run(
          d.name ?? existing.name,
          d.domain ?? existing.domain,
          d.color ?? existing.color,
          d.isActive !== undefined ? (d.isActive ? 1 : 0) : existing.is_active,
          existing.id,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Database error';
        if (msg.includes('UNIQUE')) {
          return c.json({ error: 'CONFLICT', message: 'Domain already exists' }, 409);
        }
        return c.json({ error: 'INTERNAL_ERROR', message: 'Failed to update domain' }, 500);
      }
      const updated = loadAllBusinesses().find((b) => b.id === existing.id) ?? null;
      return c.json({ domain: updated });
    }

    const parsed = createBusinessSchema.safeParse(raw.data);
    if (!parsed.success) {
      return c.json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() }, 400);
    }

    const data = parsed.data;
    const bizId = `biz_${crypto.randomUUID()}`;
    const slug = data.slug ?? slugify(data.name);

    try {
      db.transaction(() => {
        db.prepare(
          `INSERT INTO businesses (id, name, slug, domain, color, is_active, is_system)
           VALUES (?, ?, ?, ?, ?, 1, 0)`,
        ).run(bizId, data.name, slug, data.domain, data.color);

        if (data.defaultIdentity) {
          const idId = `id_${crypto.randomUUID()}`;
          db.prepare(
            `INSERT INTO identities (
              id, business_id, email, display_name, reply_to,
              signature_html, signature_text, is_default
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
          ).run(
            idId,
            bizId,
            data.defaultIdentity.email,
            data.defaultIdentity.displayName,
            data.defaultIdentity.replyTo ?? null,
            data.defaultIdentity.signatureHtml,
            data.defaultIdentity.signatureText,
          );
        }

        if (data.provider) {
          saveEncryptedProvider(db, bizId, data.provider, masterKeyHex);
        }
      })();
      const created = loadAllBusinesses().find((b) => b.id === bizId) ?? null;
      return c.json({ domain: created }, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Database error';
      if (msg.includes('UNIQUE')) {
        return c.json({ error: 'CONFLICT', message: 'Slug, domain, or email already exists' }, 409);
      }
      return c.json({ error: 'INTERNAL_ERROR', message: 'Failed to configure domain' }, 500);
    }
  });

  app.get('/businesses', (c) => {
    return c.json({ items: loadAllBusinesses() });
  });

  app.post('/businesses', async (c) => {
    ensureConfiguredDomainSqlite(db, domainSeed);
    const existingPrimary = db
      .prepare(`SELECT id FROM businesses WHERE is_system = 0 LIMIT 1`)
      .get() as { id: string } | undefined;
    if (existingPrimary) {
      return c.json(
        {
          error: 'SINGLE_DOMAIN_ONLY',
          message: 'zvmail supports a single domain. Update your existing domain configuration instead.',
        },
        409,
      );
    }

    const raw = await readJsonBody(c.req.raw);
    if (!raw.ok) return c.json({ error: 'INVALID_JSON' }, 400);
    const parsed = createBusinessSchema.safeParse(raw.data);
    if (!parsed.success) {
      return c.json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() }, 400);
    }

    const data = parsed.data;
    const bizId = `biz_${crypto.randomUUID()}`;
    const slug = data.slug ?? slugify(data.name);

    try {
      const tx = db.transaction(() => {
        db.prepare(
          `INSERT INTO businesses (id, name, slug, domain, color, is_active, is_system)
           VALUES (?, ?, ?, ?, ?, 1, 0)`,
        ).run(bizId, data.name, slug, data.domain, data.color);

        const identities: IdentityDTO[] = [];
        if (data.defaultIdentity) {
          const idId = `id_${crypto.randomUUID()}`;
          db.prepare(
            `INSERT INTO identities (
              id, business_id, email, display_name, reply_to,
              signature_html, signature_text, is_default
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
          ).run(
            idId,
            bizId,
            data.defaultIdentity.email,
            data.defaultIdentity.displayName,
            data.defaultIdentity.replyTo ?? null,
            data.defaultIdentity.signatureHtml,
            data.defaultIdentity.signatureText,
          );
          identities.push({
            id: idId,
            businessId: bizId,
            email: data.defaultIdentity.email,
            displayName: data.defaultIdentity.displayName,
            replyTo: data.defaultIdentity.replyTo ?? null,
            signatureHtml: data.defaultIdentity.signatureHtml,
            signatureText: data.defaultIdentity.signatureText,
            isDefault: true,
          });
        }

        const provider = data.provider
          ? saveEncryptedProvider(db, bizId, data.provider, masterKeyHex)
          : null;

        return { identities, provider };
      });

      const created = tx();
      const dto: BusinessDTO = {
        id: bizId,
        name: data.name,
        slug,
        domain: data.domain,
        color: data.color,
        isActive: true,
        isSystem: false,
        unreadCount: 0,
        identities: created.identities,
        provider: created.provider,
      };
      return c.json(dto, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Database error';
      if (msg.includes('UNIQUE')) {
        return c.json({ error: 'CONFLICT', message: 'Business slug, domain, or email already exists' }, 409);
      }
      console.error('[businesses POST error]', msg);
      return c.json({ error: 'INTERNAL_ERROR', message: 'Failed to create business' }, 500);
    }
  });

  app.patch('/businesses/:id', async (c) => {
    const id = c.req.param('id');
    const raw = await readJsonBody(c.req.raw);
    if (!raw.ok) return c.json({ error: 'INVALID_JSON' }, 400);
    const parsed = updateBusinessSchema.safeParse(raw.data);
    if (!parsed.success) {
      return c.json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() }, 400);
    }

    const existing = db.prepare(`SELECT * FROM businesses WHERE id = ?`).get(id) as
      | { id: string; name: string; domain: string; color: string; is_active: number }
      | undefined;
    if (!existing) {
      return c.json({ error: 'NOT_FOUND' }, 404);
    }

    const d = parsed.data;
    db.prepare(
      `UPDATE businesses
       SET name = ?, domain = ?, color = ?, is_active = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE id = ?`,
    ).run(
      d.name ?? existing.name,
      d.domain ?? existing.domain,
      d.color ?? existing.color,
      d.isActive !== undefined ? (d.isActive ? 1 : 0) : existing.is_active,
      id,
    );

    return c.json({ ok: true, id });
  });

  app.delete('/businesses/:id', (c) => {
    const id = c.req.param('id');
    if (c.req.query('confirm') !== 'true') {
      return c.json({ error: 'CONFIRMATION_REQUIRED', message: 'Pass ?confirm=true to delete business' }, 400);
    }

    const biz = db.prepare(`SELECT id, is_system FROM businesses WHERE id = ?`).get(id) as
      | { id: string; is_system: number }
      | undefined;
    if (!biz) return c.json({ error: 'NOT_FOUND' }, 404);
    if (biz.is_system === 1) {
      return c.json({ error: 'FORBIDDEN', message: 'Cannot delete system business' }, 403);
    }

    const filesToDelete: string[] = [];
    if (dataDir) {
      const emlRows = db
        .prepare(`SELECT raw_eml_path FROM messages WHERE business_id = ? AND raw_eml_path IS NOT NULL`)
        .all(id) as Array<{ raw_eml_path: string }>;
      const attRows = db
        .prepare(
          `SELECT a.storage_path
           FROM attachments a
           LEFT JOIN messages m ON m.id = a.message_id
           LEFT JOIN drafts d ON d.id = a.draft_id
           WHERE m.business_id = ? OR d.business_id = ?`,
        )
        .all(id, id) as Array<{ storage_path: string }>;
      for (const r of emlRows) filesToDelete.push(r.raw_eml_path);
      for (const a of attRows) filesToDelete.push(a.storage_path);
    }

    db.prepare(`DELETE FROM businesses WHERE id = ?`).run(id);

    if (dataDir && filesToDelete.length > 0) {
      const resolvedBase = path.resolve(dataDir);
      for (const rel of filesToDelete) {
        const absPath = path.resolve(dataDir, rel);
        if (absPath.startsWith(resolvedBase + path.sep)) {
          try {
            fs.rmSync(absPath, { force: true });
          } catch {
            // ignore missing file
          }
        }
      }
    }

    return c.json({ ok: true, deletedId: id });
  });

  // --- Identities ---

  app.post('/businesses/:id/identities', async (c) => {
    const businessId = c.req.param('id');
    const biz = db.prepare(`SELECT id FROM businesses WHERE id = ?`).get(businessId);
    if (!biz) return c.json({ error: 'NOT_FOUND' }, 404);

    const raw = await readJsonBody(c.req.raw);
    if (!raw.ok) return c.json({ error: 'INVALID_JSON' }, 400);
    const parsed = createIdentityInputSchema.safeParse(raw.data);
    if (!parsed.success) {
      return c.json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() }, 400);
    }

    const d = parsed.data;
    const id = `id_${crypto.randomUUID()}`;

    try {
      const tx = db.transaction(() => {
        if (d.isDefault) {
          db.prepare(`UPDATE identities SET is_default = 0 WHERE business_id = ?`).run(businessId);
        }
        db.prepare(
          `INSERT INTO identities (
            id, business_id, email, display_name, reply_to,
            signature_html, signature_text, is_default
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          id,
          businessId,
          d.email,
          d.displayName,
          d.replyTo ?? null,
          d.signatureHtml,
          d.signatureText,
          d.isDefault ? 1 : 0,
        );
      });
      tx();

      const dto: IdentityDTO = {
        id,
        businessId,
        email: d.email,
        displayName: d.displayName,
        replyTo: d.replyTo ?? null,
        signatureHtml: d.signatureHtml,
        signatureText: d.signatureText,
        isDefault: d.isDefault,
      };
      return c.json(dto, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Database error';
      if (msg.includes('UNIQUE')) {
        return c.json({ error: 'CONFLICT', message: 'Identity email already exists' }, 409);
      }
      console.error('[identities POST error]', msg);
      return c.json({ error: 'INTERNAL_ERROR', message: 'Failed to create identity' }, 500);
    }
  });

  app.patch('/identities/:id', async (c) => {
    const id = c.req.param('id');
    const existing = db.prepare(`SELECT * FROM identities WHERE id = ?`).get(id) as
      | {
          id: string;
          business_id: string;
          display_name: string;
          reply_to: string | null;
          signature_html: string;
          signature_text: string;
          is_default: number;
        }
      | undefined;
    if (!existing) return c.json({ error: 'NOT_FOUND' }, 404);

    const raw = await readJsonBody(c.req.raw);
    if (!raw.ok) return c.json({ error: 'INVALID_JSON' }, 400);
    const parsed = updateIdentityInputSchema.safeParse(raw.data);
    if (!parsed.success) {
      return c.json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() }, 400);
    }

    const d = parsed.data;
    const tx = db.transaction(() => {
      if (d.isDefault) {
        db.prepare(`UPDATE identities SET is_default = 0 WHERE business_id = ?`).run(
          existing.business_id,
        );
      }
      db.prepare(
        `UPDATE identities
         SET display_name = ?, reply_to = ?, signature_html = ?, signature_text = ?,
             is_default = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ?`,
      ).run(
        d.displayName ?? existing.display_name,
        d.replyTo !== undefined ? d.replyTo : existing.reply_to,
        d.signatureHtml ?? existing.signature_html,
        d.signatureText ?? existing.signature_text,
        d.isDefault !== undefined ? (d.isDefault ? 1 : 0) : existing.is_default,
        id,
      );
    });
    tx();

    return c.json({ ok: true, id });
  });

  app.delete('/identities/:id', (c) => {
    const id = c.req.param('id');
    const res = db.prepare(`DELETE FROM identities WHERE id = ?`).run(id);
    if (res.changes === 0) return c.json({ error: 'NOT_FOUND' }, 404);
    return c.json({ ok: true, deletedId: id });
  });

  // --- Outbound Providers ---

  app.put('/businesses/:id/provider', async (c) => {
    const businessId = c.req.param('id');
    const biz = db.prepare(`SELECT id FROM businesses WHERE id = ?`).get(businessId);
    if (!biz) return c.json({ error: 'NOT_FOUND' }, 404);

    const raw = await readJsonBody(c.req.raw);
    if (!raw.ok) return c.json({ error: 'INVALID_JSON' }, 400);
    const parsed = upsertProviderSchema.safeParse(raw.data);
    if (!parsed.success) {
      return c.json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() }, 400);
    }

    const summary = saveEncryptedProvider(db, businessId, parsed.data, masterKeyHex);
    return c.json(summary);
  });

  app.post('/businesses/:id/provider/test', async (c) => {
    const businessId = c.req.param('id');
    const biz = db.prepare(`SELECT id, name, domain FROM businesses WHERE id = ?`).get(businessId) as
      | { id: string; name: string; domain: string }
      | undefined;
    if (!biz) return c.json({ error: 'NOT_FOUND' }, 404);

    let body: unknown = {};
    try {
      body = await c.req.json();
    } catch {
      body = {};
    }
    const parsed = testProviderSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() }, 400);
    }

    try {
      const verifyRes = await outboundRouter.verifyForBusiness(businessId);

      if (parsed.data.testEmail) {
        const defaultIdentity = db
          .prepare(
            `SELECT email, display_name, reply_to FROM identities
             WHERE business_id = ? ORDER BY is_default DESC LIMIT 1`,
          )
          .get(businessId) as
          | { email: string; display_name: string; reply_to: string | null }
          | undefined;

        const fromAddr = defaultIdentity
          ? { name: defaultIdentity.display_name, address: defaultIdentity.email }
          : { name: biz.name, address: `noreply@${biz.domain}` };

        const built = await buildOutboundEmail({
          senderDomain: biz.domain,
          from: fromAddr,
          replyTo: defaultIdentity?.reply_to ?? null,
          to: [{ address: parsed.data.testEmail }],
          subject: `zvmail Webmail Test — ${biz.name}`,
          bodyHtml: `<p>Hello! This is an anti-spam deliverability test email from <strong>${escapeHtmlText(biz.name)}</strong> (${escapeHtmlText(biz.domain)}).</p>`,
          bodyText: `Hello! This is an anti-spam deliverability test email from ${biz.name} (${biz.domain}).`,
        });

        const sent = await outboundRouter.sendForBusiness(businessId, built);
        return c.json({
          ok: true,
          message: `${verifyRes.message}. Test email sent to ${parsed.data.testEmail}.`,
          providerMessageId: sent.providerMessageId,
        });
      }

      return c.json(verifyRes);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Provider test failed';
      return c.json({ ok: false, error: 'PROVIDER_TEST_FAILED', message: msg }, 400);
    }
  });

  return app;
}
