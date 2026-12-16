import { describe, expect, it } from 'vitest';
import { buildOutboundEmail } from '../outbound/mime-builder.js';

describe('RFC 5322 Outbound MIME Builder', () => {
  it('generates domain-matched Message-ID, multipart/alternative (text + html), and reply threading headers', async () => {
    const built = await buildOutboundEmail({
      senderDomain: 'zavidigital.com',
      from: { name: 'Rochman Founder', address: 'founder@zavidigital.com' },
      replyTo: 'founder@zavidigital.com',
      to: [{ name: 'Budi Client', address: 'budi@client.com' }],
      subject: 'Proposal Website Q4',
      bodyHtml: '<p>Halo <strong>Budi</strong>, terima kasih atas brief-nya.</p>',
      bodyText: '',
      inReplyTo: '<orig-1@client.com>',
      references: ['<root-0@client.com>'],
    });

    expect(built.messageId).toMatch(/^<[0-9a-f-]+@zavidigital\.com>$/);
    expect(built.subject).toBe('Re: Proposal Website Q4');
    expect(built.text).toContain('Halo Budi');
    expect(built.references).toEqual(['<root-0@client.com>', '<orig-1@client.com>']);

    const emlString = built.rawEml.toString('utf8');
    expect(emlString).toContain(`Message-ID: ${built.messageId}`);
    expect(emlString).toContain('In-Reply-To: <orig-1@client.com>');
    expect(emlString).toContain('References: <root-0@client.com> <orig-1@client.com>');
    expect(emlString).toContain('multipart/alternative');
    expect(emlString).toContain('Content-Type: text/plain');
    expect(emlString).toContain('Content-Type: text/html');
    expect(emlString).not.toContain('@localhost');
  });

  it('does not duplicate Re: prefix on reply subjects', async () => {
    const built = await buildOutboundEmail({
      senderDomain: 'bisnisb.id',
      from: { name: 'Support', address: 'support@bisnisb.id' },
      to: [{ address: 'user@example.com' }],
      subject: 'Re: Re: Ticket #42',
      bodyHtml: '<p>Solved!</p>',
      bodyText: 'Solved!',
      inReplyTo: '<ticket-42@example.com>',
    });

    expect(built.subject).toBe('Re: Ticket #42');
  });
});
