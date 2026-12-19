import path from 'node:path';
import { config as loadDotenv } from 'dotenv';
import { z } from 'zod';

// Load .env from monorepo root or current working directory
loadDotenv({ path: path.resolve(process.cwd(), '.env') });
loadDotenv({ path: path.resolve(process.cwd(), '../../.env') });

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  HOST: z.string().trim().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4310),
  DATA_DIR: z.string().trim().min(1).default('./data'),
  APP_MASTER_KEY: z
    .string()
    .trim()
    .regex(/^[0-9a-fA-F]{64}$/, 'APP_MASTER_KEY must be a 64-character hex string (32 bytes)'),
  EDGE_WORKER_URL: z.string().trim().url().optional().or(z.literal('')),
  EDGE_SYNC_TOKEN: z.string().trim().optional().default(''),
  EDGE_WEBHOOK_SECRET: z.string().trim().optional().default(''),
  LOCAL_AUTH_TOKEN: z.string().trim().optional().default(''),
  MAIL_DOMAIN: z.string().trim().optional().default(''),
  MAIL_NAME: z.string().trim().optional().default(''),
  MAIL_DEFAULT_EMAIL: z.string().trim().optional().default(''),
  SYNC_INTERVAL_MS: z.coerce.number().int().min(5000).default(45000),
  MAX_OUTBOUND_ATTACHMENT_MB: z.coerce.number().min(1).max(25).default(15),
});

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

export type AppConfig = Omit<z.infer<typeof envSchema>, 'EDGE_WORKER_URL'> & {
  EDGE_WORKER_URL: string | null;
  DATA_DIR_ABS: string;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.parse(env);
  if (!LOOPBACK_HOSTS.has(parsed.HOST.toLowerCase()) && !parsed.LOCAL_AUTH_TOKEN) {
    throw new Error(
      `Refusing to bind unauthenticated local server to non-loopback host "${parsed.HOST}". Set HOST=127.0.0.1 or configure LOCAL_AUTH_TOKEN.`,
    );
  }
  const edgeUrl =
    parsed.EDGE_WORKER_URL && parsed.EDGE_WORKER_URL.length > 0
      ? parsed.EDGE_WORKER_URL.replace(/\/+$/, '')
      : null;

  return {
    ...parsed,
    EDGE_WORKER_URL: edgeUrl,
    DATA_DIR_ABS: path.resolve(process.cwd(), parsed.DATA_DIR),
  };
}
