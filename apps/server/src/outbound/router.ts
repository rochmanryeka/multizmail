import { decryptJson } from '../crypto/vault.js';
import type { DbClient } from '../db/client.js';
import type { BuiltOutboundEmail } from './mime-builder.js';
import { sendViaBrevo, verifyBrevo } from './providers/brevo.js';
import { sendViaCustomHttp, verifyCustomHttp } from './providers/custom-http.js';
import { sendViaResend, verifyResend } from './providers/resend.js';
import { sendViaSmtp, verifySmtp } from './providers/smtp.js';
import { sendViaSmtp2go, verifySmtp2go } from './providers/smtp2go.js';
import type {
  DecryptedProviderConfig,
  OutboundTransport,
  ProviderSendResult,
} from './providers/types.js';

export const defaultOutboundTransport: OutboundTransport = {
  async send(config, email) {
    switch (config.providerType) {
      case 'smtp':
        return sendViaSmtp(config, email);
      case 'resend':
        return sendViaResend(config, email);
      case 'brevo':
        return sendViaBrevo(config, email);
      case 'smtp2go':
        return sendViaSmtp2go(config, email);
      case 'custom_http':
        return sendViaCustomHttp(config, email);
    }
  },
  async verify(config) {
    switch (config.providerType) {
      case 'smtp':
        return verifySmtp(config);
      case 'resend':
        return verifyResend(config);
      case 'brevo':
        return verifyBrevo(config);
      case 'smtp2go':
        return verifySmtp2go(config);
      case 'custom_http':
        return verifyCustomHttp(config);
    }
  },
};

export class OutboundRouter {
  private readonly db: DbClient;
  private readonly masterKeyHex: string;
  private readonly transport: OutboundTransport;

  constructor(options: {
    db: DbClient;
    masterKeyHex: string;
    transport?: OutboundTransport;
  }) {
    this.db = options.db;
    this.masterKeyHex = options.masterKeyHex;
    this.transport = options.transport ?? defaultOutboundTransport;
  }

  getDecryptedProvider(businessId: string): DecryptedProviderConfig {
    const row = this.db
      .prepare(
        `SELECT provider_type, encrypted_config, iv, auth_tag
         FROM outbound_providers
         WHERE business_id = ?`,
      )
      .get(businessId) as
      | {
          provider_type: string;
          encrypted_config: string;
          iv: string;
          auth_tag: string;
        }
      | undefined;

    if (!row) {
      throw new Error('No outbound provider configured for this business');
    }

    return decryptJson<DecryptedProviderConfig>(
      row.encrypted_config,
      row.iv,
      row.auth_tag,
      this.masterKeyHex,
    );
  }

  async sendForBusiness(
    businessId: string,
    email: BuiltOutboundEmail,
  ): Promise<ProviderSendResult> {
    const config = this.getDecryptedProvider(businessId);
    return this.transport.send(config, email);
  }

  async verifyForBusiness(businessId: string): Promise<{ ok: boolean; message: string }> {
    const config = this.getDecryptedProvider(businessId);
    const result = await this.transport.verify(config);
    if (result.ok) {
      this.db
        .prepare(
          `UPDATE outbound_providers
           SET is_verified = 1, last_tested_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
           WHERE business_id = ?`,
        )
        .run(businessId);
    }
    return result;
  }
}
