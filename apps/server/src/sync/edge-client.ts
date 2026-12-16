import type {
  EdgeAckResponse,
  EdgePendingResponse,
  StorageMode,
} from '@multibiz/shared';

export interface EdgeHealthResponse {
  ok: boolean;
  storageMode: StorageMode;
  timestamp: string;
}

export interface EdgeClient {
  isConfigured(): boolean;
  checkHealth(): Promise<EdgeHealthResponse>;
  fetchPending(limit?: number): Promise<EdgePendingResponse>;
  downloadRawEml(edgeId: string): Promise<Buffer>;
  ackEmails(edgeIds: string[]): Promise<EdgeAckResponse>;
}

export class HttpEdgeClient implements EdgeClient {
  private readonly baseUrl: string | null;
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;

  constructor(
    baseUrl: string | null,
    token: string,
    fetchImpl: typeof fetch = fetch,
  ) {
    this.baseUrl = baseUrl ? baseUrl.replace(/\/+$/, '') : null;
    this.token = token;
    this.fetchImpl = fetchImpl;
  }

  isConfigured(): boolean {
    return Boolean(this.baseUrl && this.token);
  }

  private assertConfigured(): string {
    if (!this.baseUrl || !this.token) {
      throw new Error('Edge Worker URL or EDGE_SYNC_TOKEN is not configured');
    }
    return this.baseUrl;
  }

  async checkHealth(): Promise<EdgeHealthResponse> {
    const base = this.assertConfigured();
    const res = await this.fetchImpl(`${base}/api/edge/health`, {
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      throw new Error(`Edge health check failed with HTTP ${res.status}`);
    }
    return (await res.json()) as EdgeHealthResponse;
  }

  async fetchPending(limit = 25): Promise<EdgePendingResponse> {
    const base = this.assertConfigured();
    const res = await this.fetchImpl(`${base}/api/edge/pending?limit=${limit}`, {
      headers: { Authorization: `Bearer ${this.token}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      throw new Error(`Edge fetchPending failed with HTTP ${res.status}`);
    }
    return (await res.json()) as EdgePendingResponse;
  }

  async downloadRawEml(edgeId: string): Promise<Buffer> {
    const base = this.assertConfigured();
    const res = await this.fetchImpl(
      `${base}/api/edge/raw/${encodeURIComponent(edgeId)}`,
      {
        headers: { Authorization: `Bearer ${this.token}` },
        signal: AbortSignal.timeout(60_000),
      },
    );
    if (!res.ok) {
      throw new Error(`Edge downloadRawEml(${edgeId}) failed with HTTP ${res.status}`);
    }
    const buf = await res.arrayBuffer();
    return Buffer.from(buf);
  }

  async ackEmails(edgeIds: string[]): Promise<EdgeAckResponse> {
    if (edgeIds.length === 0) {
      return { purged: [], missing: [] };
    }
    const base = this.assertConfigured();
    const res = await this.fetchImpl(`${base}/api/edge/ack`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ edgeIds }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      throw new Error(`Edge ackEmails failed with HTTP ${res.status}`);
    }
    return (await res.json()) as EdgeAckResponse;
  }
}
