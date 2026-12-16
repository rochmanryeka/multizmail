import nodemailer from 'nodemailer';
import { formatEmailAddress, type BuiltOutboundEmail } from '../mime-builder.js';
import type { ProviderSendResult, SmtpProviderConfig } from './types.js';

function createSmtpTransporter(config: SmtpProviderConfig) {
  return nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure || config.port === 465,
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
  const transporter = createSmtpTransporter(config);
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
  const transporter = createSmtpTransporter(config);
  await transporter.verify();
  return { ok: true, message: `SMTP connection verified (${config.host}:${config.port})` };
}
