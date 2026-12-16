import type { SseEventType } from '@multibiz/shared';

export interface SseClient {
  id: string;
  send: (event: SseEventType, data: unknown) => void;
}

export class SseHub {
  private readonly clients = new Map<string, SseClient>();

  addClient(client: SseClient): void {
    this.clients.set(client.id, client);
  }

  removeClient(id: string): void {
    this.clients.delete(id);
  }

  broadcast(event: SseEventType, data: unknown): void {
    for (const [id, client] of this.clients.entries()) {
      try {
        client.send(event, data);
      } catch {
        this.clients.delete(id);
      }
    }
  }

  get clientCount(): number {
    return this.clients.size;
  }
}
