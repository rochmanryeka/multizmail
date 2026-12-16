import type { StorageMode } from '@multibiz/shared';
import type { EdgeQueueRow, Env } from './types.js';

export const MAX_D1_ONLY_BYTES = 5 * 1024 * 1024; // 5 MB safe limit for D1 chunking
export const MAX_R2_BYTES = 25 * 1024 * 1024; // 25 MB Cloudflare Email Routing max
// 375,000 raw bytes is an exact multiple of 3 -> encodes to exactly 500,000 base64 chars
export const RAW_CHUNK_BYTES = 375_000;
const SUB_SLICE_BYTES = 16_384;

function encodeChunkBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += SUB_SLICE_BYTES) {
    const slice = bytes.subarray(offset, Math.min(offset + SUB_SLICE_BYTES, bytes.length));
    let part = '';
    for (let i = 0; i < slice.length; i++) {
      part += String.fromCharCode(slice[i] ?? 0);
    }
    binary += part;
  }
  return btoa(binary);
}

function decodeChunkBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function resolveStorageMode(env: Env): StorageMode {
  if (env.STORAGE_MODE === 'r2' && env.MAIL_BUCKET) {
    return 'r2';
  }
  return 'd1_only';
}

export interface StoredRawLocation {
  storageMode: StorageMode;
  r2Key: string | null;
  chunks: string[];
}

/**
 * Prepares or writes raw email bytes to the configured storage backend.
 * For `r2`, writes directly to R2.
 * For `d1_only`, returns base64 chunks to be batch-inserted right after `edge_queue` row insertion
 * (so FK constraint on `edge_raw_chunks.edge_id` is satisfied).
 */
export async function storeRawEmail(
  env: Env,
  edgeId: string,
  domain: string,
  rawBytes: Uint8Array,
): Promise<StoredRawLocation> {
  const storageMode = resolveStorageMode(env);

  if (storageMode === 'r2') {
    if (rawBytes.byteLength > MAX_R2_BYTES) {
      throw new Error(`Email size ${rawBytes.byteLength} exceeds R2 limit of ${MAX_R2_BYTES} bytes`);
    }
    const r2Key = `raw/${domain}/${edgeId}.eml`;
    await env.MAIL_BUCKET!.put(r2Key, rawBytes, {
      httpMetadata: { contentType: 'message/rfc822' },
    });
    return { storageMode: 'r2', r2Key, chunks: [] };
  }

  if (rawBytes.byteLength > MAX_D1_ONLY_BYTES) {
    throw new Error(
      `Email size ${rawBytes.byteLength} exceeds d1_only limit of ${MAX_D1_ONLY_BYTES} bytes`,
    );
  }

  const chunks: string[] = [];
  if (rawBytes.byteLength === 0) {
    chunks.push('');
  } else {
    for (let offset = 0; offset < rawBytes.byteLength; offset += RAW_CHUNK_BYTES) {
      const slice = rawBytes.subarray(offset, Math.min(offset + RAW_CHUNK_BYTES, rawBytes.byteLength));
      chunks.push(encodeChunkBase64(slice));
    }
  }

  return { storageMode: 'd1_only', r2Key: null, chunks };
}

export async function insertRawChunksD1(
  env: Env,
  edgeId: string,
  chunks: string[],
): Promise<void> {
  if (chunks.length === 0) {
    return;
  }
  const statements = chunks.map((dataBase64, chunkIndex) =>
    env.EDGE_DB.prepare(
      `INSERT INTO edge_raw_chunks (edge_id, chunk_index, data_base64) VALUES (?, ?, ?)`,
    ).bind(edgeId, chunkIndex, dataBase64),
  );
  await env.EDGE_DB.batch(statements);
}

export async function readRawEmail(
  env: Env,
  row: EdgeQueueRow,
): Promise<Uint8Array | null> {
  if (row.storage_mode === 'r2') {
    if (!env.MAIL_BUCKET || !row.r2_key) {
      return null;
    }
    const obj = await env.MAIL_BUCKET.get(row.r2_key);
    if (!obj) {
      return null;
    }
    const buf = await obj.arrayBuffer();
    return new Uint8Array(buf);
  }

  const result = await env.EDGE_DB.prepare(
    `SELECT chunk_index, data_base64
     FROM edge_raw_chunks
     WHERE edge_id = ?
     ORDER BY chunk_index ASC`,
  )
    .bind(row.edge_id)
    .all<{ chunk_index: number; data_base64: string }>();

  const rows = result.results;
  if (!rows || rows.length === 0) {
    return null;
  }

  const decodedParts = rows.map((r) => decodeChunkBase64(r.data_base64));
  const totalLen = decodedParts.reduce((acc, part) => acc + part.byteLength, 0);
  const combined = new Uint8Array(totalLen);
  let offset = 0;
  for (const part of decodedParts) {
    combined.set(part, offset);
    offset += part.byteLength;
  }
  return combined;
}

export async function purgeRawEmail(env: Env, row: EdgeQueueRow): Promise<void> {
  if (row.storage_mode === 'r2' && env.MAIL_BUCKET && row.r2_key) {
    await env.MAIL_BUCKET.delete(row.r2_key);
  }
  // Explicit chunk delete as safety belt in case PRAGMA foreign_keys isn't enabled on D1 connection
  await env.EDGE_DB.batch([
    env.EDGE_DB.prepare(`DELETE FROM edge_raw_chunks WHERE edge_id = ?`).bind(row.edge_id),
    env.EDGE_DB.prepare(`DELETE FROM edge_queue WHERE edge_id = ?`).bind(row.edge_id),
  ]);
}
