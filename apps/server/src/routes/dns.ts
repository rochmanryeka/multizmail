import { Hono } from 'hono';
import type { DbClient } from '../db/client.js';
import { checkDomainDns, type DnsResolverLike } from '../dns/checker.js';

export function createDnsRoutes(options: {
  db: DbClient;
  resolver?: DnsResolverLike;
}): Hono {
  const app = new Hono();
  const { db, resolver } = options;

  app.get('/businesses/:id/dns-check', async (c) => {
    const id = c.req.param('id');
    const biz = db
      .prepare(
        `SELECT b.domain, p.dkim_selector
         FROM businesses b
         LEFT JOIN outbound_providers p ON p.business_id = b.id
         WHERE b.id = ?`,
      )
      .get(id) as { domain: string; dkim_selector: string | null } | undefined;

    if (!biz) {
      return c.json({ error: 'NOT_FOUND' }, 404);
    }

    const selector =
      c.req.query('dkimSelector')?.trim() || biz.dkim_selector || 'default';

    const result = await checkDomainDns(biz.domain, selector, resolver);
    return c.json(result);
  });

  return app;
}
