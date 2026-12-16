import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

export type DbClient = Database.Database;

export const SYSTEM_UNASSIGNED_BUSINESS_ID = 'biz_system_unassigned';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function resolveInitMigrationSql(): string {
  const candidates = [
    path.resolve(__dirname, 'migrations', '0001_init.sql'),
    path.resolve(__dirname, '../../src/db/migrations/0001_init.sql'),
    path.resolve(process.cwd(), 'schemas/local-sqlite.sql'),
    path.resolve(process.cwd(), '../../schemas/local-sqlite.sql'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return fs.readFileSync(candidate, 'utf8');
    }
  }
  throw new Error(`Could not locate SQLite init migration SQL. Checked: ${candidates.join(', ')}`);
}

export function createDbClient(dbPath: string): DbClient {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');

  const initSql = resolveInitMigrationSql();
  db.exec(initSql);

  // Seed system unassigned / catch-all business for unregistered inbound domains
  db.prepare(
    `INSERT OR IGNORE INTO businesses (id, name, slug, domain, color, is_active, is_system)
     VALUES (?, ?, ?, ?, ?, 1, 1)`,
  ).run(
    SYSTEM_UNASSIGNED_BUSINESS_ID,
    'Unassigned / Catch-All',
    'unassigned',
    'unassigned.local',
    '#64748B',
  );

  return db;
}
