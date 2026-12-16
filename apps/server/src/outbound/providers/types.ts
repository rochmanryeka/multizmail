import type { CustomHttpPayloadFormat } from '@multibiz/shared';
import type { BuiltOutboundEmail } from '../mime-builder.js';

export interface SmtpProviderConfig {
  providerType: 'smtp';
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
}

export interface ResendProviderConfig {
  providerType: 'resend';
  apiKey: string;
}

export interface BrevoProviderConfig {
  providerType: 'brevo';
  apiKey: string;
}

export interface Smtp2goProviderConfig {
  providerType: 'smtp2go';
  apiKey: string;
}

export interface CustomHttpProviderConfig {
  providerType: 'custom_http';
  endpointUrl: string;
  authHeaderName: string;
  authHeaderPrefix: string;
  apiKey: string;
  payloadFormat: CustomHttpPayloadFormat;
}

export type DecryptedProviderConfig =
  | SmtpProviderConfig
  | ResendProviderConfig
  | BrevoProviderConfig
  | Smtp2goProviderConfig
  | CustomHttpProviderConfig;

export interface ProviderSendResult {
  providerMessageId: string;
}

export interface OutboundTransport {
  send(
    config: DecryptedProviderConfig,
    email: BuiltOutboundEmail,
  ): Promise<ProviderSendResult>;
  verify(config: DecryptedProviderConfig): Promise<{ ok: boolean; message: string }>;
}
