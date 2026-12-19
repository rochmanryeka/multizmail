import type { CustomHttpPayloadFormat, StorageMode } from '@zvmail/shared';

export const SYSTEM_UNASSIGNED_BUSINESS_ID = 'biz_system_unassigned';

export interface CloudEnv {
  DB: D1Database;
  ASSETS?: Fetcher;
  MAIL_BUCKET?: R2Bucket;
  STORAGE_MODE?: StorageMode;
  MAX_OUTBOUND_ATTACHMENT_MB?: string;
  /** Optional single-domain bootstrap configuration */
  MAIL_DOMAIN?: string;
  MAIL_NAME?: string;
  MAIL_DEFAULT_EMAIL?: string;
  APP_MASTER_KEY: string;
  ADMIN_PASSWORD: string;
  SESSION_SECRET?: string;
}

export interface IncomingEmailMessage {
  readonly from: string;
  readonly to: string;
  readonly headers: Headers;
  readonly raw: ReadableStream<Uint8Array>;
  readonly rawSize?: number;
  setReject(reason: string): void;
}

export type DecryptedCloudProviderConfig =
  | { providerType: 'resend'; apiKey: string }
  | { providerType: 'brevo'; apiKey: string }
  | { providerType: 'smtp2go'; apiKey: string }
  | {
      providerType: 'custom_http';
      endpointUrl: string;
      authHeaderName: string;
      authHeaderPrefix: string;
      apiKey: string;
      payloadFormat: CustomHttpPayloadFormat;
    }
  | {
      providerType: 'smtp';
      host: string;
      port: number;
      secure: boolean;
      user: string;
      pass: string;
    };
