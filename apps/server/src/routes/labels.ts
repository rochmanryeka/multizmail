import crypto from 'node:crypto';
import { Hono } from 'hono';
import {
  createLabelSchema,
  escapeLikePattern,
  updateLabelSchema,
  type ContactDTO,
  type LabelDTO,
} from '@multibiz/shared';
import type { DbClient } from '../db/client.js';

export function createLabelAndContactRoutes(db: DbClient): Hono {
  const app = new Hono();

  app.get('/labels', (c) => {
    const businessId = c.req.query('businessId')?.trim();
    const rows = (
      businessId
        ? db
            .prepare(
              `SELECT id, business_id, name, color FROM labels
               WHERE business_id IS NULL OR business_id = ?
               ORDER BY name ASC`,
            )
            .all(businessId)
        : db.prepare(`SELECT id, business_id, name, color FROM labels ORDER BY name ASC`).all()
    ) as Array<{ id: string; business_id: string | null; name: string; color: string }>;

    const items: LabelDTO[] = rows.map((r) => ({
      id: r.id,
      businessId: r.business_id,
      name: r.name,
      color: r.color,
    }));
    return c.json({ items });
  });

  app.post('/labels', async (c) => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json({ error: 'INVALID_JSON' }, 400);
    }
    const parsed = createLabelSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() }, 400);
    }

    const id = `lbl_${crypto.randomUUID()}`;
    const d = parsed.data;
    db.prepare(
      `INSERT INTO labels (id, business_id, name, color) VALUES (?, ?, ?, ?)`,
    ).run(id, d.businessId ?? null, d.name, d.color);

    const dto: LabelDTO = {
      id,
      businessId: d.businessId ?? null,
      name: d.name,
      color: d.color,
    };
    return c.json(dto, 201);
  });

  app.patch('/labels/:id', async (c) => {
    const id = c.req.param('id');
    const existing = db
      .prepare(`SELECT id, name, color FROM labels WHERE id = ?`)
      .get(id) as { id: string; name: string; color: string } | undefined;
    if (!existing) return c.json({ error: 'NOT_FOUND' }, 404);

    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json({ error: 'INVALID_JSON' }, 400);
    }
    const parsed = updateLabelSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() }, 400);
    }

    db.prepare(`UPDATE labels SET name = ?, color = ? WHERE id = ?`).run(
      parsed.data.name ?? existing.name,
      parsed.data.color ?? existing.color,
      id,
    );
    return c.json({ ok: true, id });
  });

  app.delete('/labels/:id', (c) => {
    const id = c.req.param('id');
    const res = db.prepare(`DELETE FROM labels WHERE id = ?`).run(id);
    if (res.changes === 0) return c.json({ error: 'NOT_FOUND' }, 404);
    return c.json({ ok: true, deletedId: id });
  });

  app.get('/contacts', (c) => {
    const q = (c.req.query('q')?.trim().toLowerCase() || '').slice(0, 120);
    const businessId = c.req.query('businessId')?.trim() || '';

    const where: string[] = [];
    const params: unknown[] = [];

    if (businessId) {
      where.push('(business_id = ? OR business_id IS NULL)');
      params.push(businessId);
    }
    if (q) {
      where.push("(LOWER(email) LIKE ? ESCAPE '\\' OR LOWER(name) LIKE ? ESCAPE '\\')");
      const pat = `%${escapeLikePattern(q)}%`;
      params.push(pat, pat);
    }

    const whereClause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const rows = db
      .prepare(
        `SELECT id, business_id, email, name, interaction_count, last_interacted_at
         FROM contacts
         ${whereClause}
         ORDER BY interaction_count DESC, last_interacted_at DESC
         LIMIT 50`,
      )
      .all(...params) as Array<{
      id: string;
      business_id: string | null;
      email: string;
      name: string;
      interaction_count: number;
      last_interacted_at: string;
    }>;

    const byEmail = new Map<string, ContactDTO>();
    for (const r of rows) {
      const key = r.email.trim().toLowerCase();
      const prev = byEmail.get(key);
      if (!prev) {
        byEmail.set(key, {
          id: r.id,
          businessId: r.business_id,
          email: key,
          name: r.name,
          interactionCount: r.interaction_count,
          lastInteractedAt: r.last_interacted_at,
        });
      } else {
        prev.interactionCount += r.interaction_count;
        if (!prev.name && r.name) prev.name = r.name;
        if (r.last_interacted_at > prev.lastInteractedAt) {
          prev.lastInteractedAt = r.last_interacted_at;
        }
      }
    }
    const items = [...byEmail.values()].slice(0, 20);
    return c.json({ items });
  });

  return app;
}
