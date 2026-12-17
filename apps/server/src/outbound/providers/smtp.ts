import dns from 'node:dns/promises';
import nodemailer from 'nodemailer';
import { isPrivateOrLocalHost } from '@multibiz/shared';
import { formatEmailAddress, type BuiltOutboundEmail } from '../mime-builder.js';
import type { ProviderSendResult, SmtpProviderConfig } from './types.js';

async function resolvePublicSmtpHost(host: string): Promise<string> {
  if (isPrivateOrLocalHost(host)) {
    throw new Error('Blocked SMTP host: private, loopback, or local addresses are not allowed');
  }
  const records = await dns.lookup(host, { all: true });
  if (records.length === 0) {
    throw new Error('Could not resolve SMTP hostname');
  }
  for (const rec of records) {
    if (isPrivateOrLocalHost(rec.address)) {
      throw new Error('Blocked SMTP host: hostname resolves to a private or loopback IP');
    }
  }
  return records[0]!.address;
}

function createSmtpTransporter(config: SmtpProviderConfig, pinnedIp: string) {
  const isImplicitTls = config.secure || config.port === 465;
  return nodemailer.createTransport({
    // Pin TCP connection to the already-validated public IP to prevent DNS rebinding TOCTOU,
    // while keeping TLS SNI + certificate hostname verification bound to config.host.
    host: pinnedIp,
    port: config.port,
    secure: isImplicitTls,
    // Enforce STARTTLS on submission ports (e.g. 587) to prevent MITM plaintext downgrade
    requireTLS: !isImplicitTls,
    tls: {
      servername: config.host,
      rejectUnauthorized: true,
    },
    auth: {
      user: config.user,
      pass: config.pass,
    },
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  });
}

export async function sendViaSmtp(
  config: SmtpProviderConfig,
  email: BuiltOutboundEmail,
): Promise<ProviderSendResult> {
  const pinnedIp = await resolvePublicSmtpHost(config.host);
  const transporter = createSmtpTransporter(config, pinnedIp);
  const info = await transporter.sendMail({
    from: email.fromFormatted,
    replyTo: email.replyTo,
    to: email.to.map(formatEmailAddress),
    cc: email.cc.length > 0 ? email.cc.map(formatEmailAddress) : undefined,
    bcc: email.bcc.length > 0 ? email.bcc.map(formatEmailAddress) : undefined,
    subject: email.subject,
    text: email.text,
    html: email.html,
    messageId: email.messageId,
    inReplyTo: email.inReplyTo,
    references: email.references.length > 0 ? email.references.join(' ') : undefined,
    attachments: email.attachments.map((a) => ({
      filename: a.filename,
      contentType: a.contentType,
      content: a.content,
    })),
  });

  return {
    providerMessageId: info.messageId || email.messageId,
  };
}

export async function verifySmtp(
  config: SmtpProviderConfig,
): Promise<{ ok: boolean; message: string }> {
  const pinnedIp = await resolvePublicSmtpHost(config.host);
  const transporter = createSmtpTransporter(config, pinnedIp);
  await transporter.verify();
  return { ok: true, message: `SMTP connection verified (${config.host}:${config.port})` };
}
