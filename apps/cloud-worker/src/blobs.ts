import type { StorageMode } from '@multibiz/shared';
import type { CloudEnv } from './types.js';

// 375,000 raw bytes is an exact multiple of 3 -> 500,000 base64 chars (well below D1 1MB row limit)
const RAW_CHUNK_BYTES = 375_000;
const SUB_SLICE_BYTES = 16_384;
export const MAX_D1_BLOB_BYTES = 5 * 1024 * 1024;
export const MAX_R2_BLOB_BYTES = 25 * 1024 * 1024;

export function resolveStorageMode(env: CloudEnv): StorageMode {
  if (env.STORAGE_MODE === 'r2' && env.MAIL_BUCKET) {
    return 'r2';
  }
  return 'd1_only';
}

export function encodeBytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += SUB_SLICE_BYTES) {
    const slice = bytes.subarray(offset, Math.min(offset + SUB_SLICE_BYTES, bytes.length));
    for (let i = 0; i < slice.length; i++) {
      binary += String.fromCharCode(slice[i] ?? 0);
    }
  }
  return btoa(binary);
}

export function decodeBase64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export async function putBlob(
  env: CloudEnv,
  blobKey: string,
  bytes: Uint8Array,
  contentType: string,
): Promise<StorageMode> {
  const mode = resolveStorageMode(env);

  if (mode === 'r2') {
    if (bytes.byteLength > MAX_R2_BLOB_BYTES) {
      throw new Error(`Blob exceeds R2 limit (${MAX_R2_BLOB_BYTES} bytes)`);
    }
    await env.MAIL_BUCKET!.put(blobKey, bytes, {
      httpMetadata: { contentType },
    });
    return 'r2';
  }

  if (bytes.byteLength > MAX_D1_BLOB_BYTES) {
    throw new Error(
      `File (${(bytes.byteLength / (1024 * 1024)).toFixed(1)} MB) exceeds free d1_only limit (5 MB). Enable R2 for larger files.`,
    );
  }

  const statements: D1PreparedStatement[] = [];
  if (bytes.byteLength === 0) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO blob_chunks (blob_key, chunk_index, data_base64) VALUES (?, 0, '')`,
      ).bind(blobKey),
    );
  } else {
    let idx = 0;
    for (let offset = 0; offset < bytes.byteLength; offset += RAW_CHUNK_BYTES) {
      const slice = bytes.subarray(offset, Math.min(offset + RAW_CHUNK_BYTES, bytes.byteLength));
      statements.push(
        env.DB.prepare(
          `INSERT INTO blob_chunks (blob_key, chunk_index, data_base64) VALUES (?, ?, ?)`,
        ).bind(blobKey, idx, encodeBytesToBase64(slice)),
      );
      idx += 1;
    }
  }

  await env.DB.batch(statements);
  return 'd1_only';
}

export async function getBlob(
  env: CloudEnv,
  blobKey: string,
  storageMode: StorageMode,
): Promise<Uint8Array | null> {
  if (storageMode === 'r2') {
    if (!env.MAIL_BUCKET) return null;
    const obj = await env.MAIL_BUCKET.get(blobKey);
    if (!obj) return null;
    return new Uint8Array(await obj.arrayBuffer());
  }

  const rows = await env.DB.prepare(
    `SELECT data_base64 FROM blob_chunks WHERE blob_key = ? ORDER BY chunk_index ASC`,
  )
    .bind(blobKey)
    .all<{ data_base64: string }>();

  const list = rows.results ?? [];
  if (list.length === 0) return null;

  const parts = list.map((r) => decodeBase64ToBytes(r.data_base64));
  const totalLen = parts.reduce((sum, p) => sum + p.byteLength, 0);
  const combined = new Uint8Array(totalLen);
  let offset = 0;
  for (const p of parts) {
    combined.set(p, offset);
    offset += p.byteLength;
  }
  return combined;
}

export async function deleteBlob(
  env: CloudEnv,
  blobKey: string,
  storageMode: StorageMode,
): Promise<void> {
  if (storageMode === 'r2' && env.MAIL_BUCKET) {
    await env.MAIL_BUCKET.delete(blobKey);
    return;
  }
  await env.DB.prepare(`DELETE FROM blob_chunks WHERE blob_key = ?`).bind(blobKey).run();
}
