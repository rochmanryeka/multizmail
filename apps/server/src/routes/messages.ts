import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import type { AuthResults, OriginalMessageDTO } from '@multibiz/shared';
import type { DbClient } from '../db/client.js';
import { sanitizeFilename } from '../sync/mime-ingest.js';

function isPathInsideBase(baseDir: string, targetPath: string): boolean {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(targetPath);
  return (
    resolvedTarget === resolvedBase ||
    resolvedTarget.startsWith(resolvedBase + path.sep)
  );
}

export function createMessageRoutes(options: { db: DbClient; dataDir: string }): Hono {
  const app = new Hono();
  const { db, dataDir } = options;

  app.get('/messages/:id/original', (c) => {
    const id = c.req.param('id');
    const row = db
      .prepare(`SELECT id, raw_eml_path, auth_results_json, headers_json FROM messages WHERE id = ?`)
      .get(id) as
      | {
          id: string;
          raw_eml_path: string | null;
          auth_results_json: string;
          headers_json: string;
        }
      | undefined;

    if (!row) {
      return c.json({ error: 'NOT_FOUND' }, 404);
    }

    let rawEml = '';
    if (row.raw_eml_path) {
      const absPath = path.resolve(dataDir, row.raw_eml_path);
      if (isPathInsideBase(dataDir, absPath) && fs.existsSync(absPath)) {
        rawEml = fs.readFileSync(absPath, 'utf8');
      }
    }

    let authResults: AuthResults = { spf: 'unknown', dkim: 'unknown', dmarc: 'unknown' };
    try {
      authResults = JSON.parse(row.auth_results_json) as AuthResults;
    } catch {
      // keep default
    }

    let headers: Record<string, string | string[]> = {};
    try {
      headers = JSON.parse(row.headers_json) as Record<string, string | string[]>;
    } catch {
      // keep default
    }

    const dto: OriginalMessageDTO = {
      messageId: row.id,
      rawEml,
      authResults,
      headers,
    };

    return c.json(dto);
  });

  app.get('/attachments/:id/download', (c) => {
    const id = c.req.param('id');
    const row = db
      .prepare(`SELECT id, filename, mime_type, storage_path, is_inline FROM attachments WHERE id = ?`)
      .get(id) as
      | {
          id: string;
          filename: string;
          mime_type: string;
          storage_path: string;
          is_inline: number;
        }
      | undefined;

    if (!row) {
      return c.json({ error: 'NOT_FOUND' }, 404);
    }

    const absPath = path.resolve(dataDir, row.storage_path);
    if (!isPathInsideBase(dataDir, absPath)) {
      return c.json({ error: 'FORBIDDEN' }, 403);
    }
    if (!fs.existsSync(absPath)) {
      return c.json({ error: 'NOT_FOUND' }, 404);
    }

    const bytes = fs.readFileSync(absPath);
    const safeName = sanitizeFilename(row.filename);
    const normalizedMime = (row.mime_type || '').split(';')[0]?.trim().toLowerCase() ?? '';
    const safeInlineTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
    const isSafeInline = row.is_inline === 1 && safeInlineTypes.has(normalizedMime);
    const disposition = isSafeInline
      ? `inline; filename="${safeName}"`
      : `attachment; filename="${safeName}"`;

    return new Response(bytes, {
      status: 200,
      headers: {
        'content-type': isSafeInline ? normalizedMime : 'application/octet-stream',
        'content-disposition': disposition,
        'content-security-policy': "default-src 'none'; sandbox",
        'x-content-type-options': 'nosniff',
        'cache-control': 'private, max-age=3600',
      },
    });
  });

  return app;
}
