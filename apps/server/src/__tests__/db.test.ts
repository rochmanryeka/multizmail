import { afterEach, describe, expect, it } from 'vitest';
import { createDbClient, SYSTEM_UNASSIGNED_BUSINESS_ID, type DbClient } from '../db/client.js';

describe('Local SQLite DB & FTS5', () => {
  let db: DbClient | null = null;

  afterEach(() => {
    db?.close();
    db = null;
  });

  it('runs migrations, enables foreign keys, and seeds system unassigned business', () => {
    db = createDbClient(':memory:');
    const fk = db.pragma('foreign_keys', { simple: true });
    expect(fk).toBe(1);

    const row = db
      .prepare('SELECT id, slug, is_system FROM businesses WHERE id = ?')
      .get(SYSTEM_UNASSIGNED_BUSINESS_ID) as
      | { id: string; slug: string; is_system: number }
      | undefined;

    expect(row).toEqual({
      id: SYSTEM_UNASSIGNED_BUSINESS_ID,
      slug: 'unassigned',
      is_system: 1,
    });
  });

  it('automatically indexes inserted messages into messages_fts and removes on delete', () => {
    db = createDbClient(':memory:');

    db.prepare(
      `INSERT INTO businesses (id, name, slug, domain, color)
       VALUES ('biz_1', 'Zavi Digital', 'zavi', 'zavidigital.com', '#2563EB')`,
    ).run();

    db.prepare(
      `INSERT INTO threads (id, business_id, subject, normalized_subject, snippet, last_message_at)
       VALUES ('thr_1', 'biz_1', 'Invoice Q4 Website', 'invoice q4 website', 'Please find attached', '2026-12-15T08:00:00.000Z')`,
    ).run();

    db.prepare(
      `INSERT INTO messages (
        id, thread_id, business_id, direction, from_name, from_address,
        to_json, subject, snippet, body_text, sent_at
      ) VALUES (
        'msg_1', 'thr_1', 'biz_1', 'inbound', 'Budi Santoso', 'budi@client.com',
        '[{"address":"sales@zavidigital.com"}]', 'Invoice Q4 Website',
        'Please find attached', 'Halo tim Zavi, berikut invoice proyek Q4.',
        '2026-12-15T08:00:00.000Z'
      )`,
    ).run();

    const hits = db
      .prepare(`SELECT message_id, thread_id FROM messages_fts WHERE messages_fts MATCH ?`)
      .all('invoice') as Array<{ message_id: string; thread_id: string }>;

    expect(hits).toEqual([{ message_id: 'msg_1', thread_id: 'thr_1' }]);

    db.prepare(`DELETE FROM messages WHERE id = 'msg_1'`).run();
    const afterDelete = db
      .prepare(`SELECT message_id FROM messages_fts WHERE messages_fts MATCH ?`)
      .all('invoice');
    expect(afterDelete).toHaveLength(0);
  });
});
