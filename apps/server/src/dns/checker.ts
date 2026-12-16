import dns from 'node:dns/promises';
import { dkimSelectorSchema, type DnsCheckResult } from '@multibiz/shared';

export interface DnsResolverLike {
  resolveMx(hostname: string): Promise<Array<{ exchange: string; priority: number }>>;
  resolveTxt(hostname: string): Promise<string[][]>;
}

export async function checkDomainDns(
  domain: string,
  dkimSelector = 'default',
  resolver: DnsResolverLike = dns,
): Promise<DnsCheckResult> {
  const cleanDomain = domain.trim().toLowerCase();
  const checkedAt = new Date().toISOString();
  let score = 0;

  // 1. MX Check
  let mx: DnsCheckResult['mx'];
  try {
    const mxRecords = await resolver.resolveMx(cleanDomain);
    const formatted = mxRecords
      .sort((a, b) => a.priority - b.priority)
      .map((r) => `${r.priority} ${r.exchange}`);
    const hasCloudflareMx = mxRecords.some((r) =>
      r.exchange.toLowerCase().includes('mx.cloudflare.net'),
    );
    if (hasCloudflareMx) {
      score += 25;
      mx = {
        status: 'pass',
        records: formatted,
        message: 'Cloudflare Email Routing MX records detected.',
      };
    } else if (formatted.length > 0) {
      score += 10;
      mx = {
        status: 'warn',
        records: formatted,
        message:
          'MX records exist, but do not point to mx.cloudflare.net. Inbound Cloudflare Email Routing may not receive mail.',
      };
    } else {
      mx = {
        status: 'fail',
        records: [],
        message: 'No MX records found. Enable Cloudflare Email Routing for this domain.',
      };
    }
  } catch {
    mx = {
      status: 'fail',
      records: [],
      message: 'Unable to resolve MX records. Add Cloudflare Email Routing MX records.',
    };
  }

  // 2. SPF Check (must have EXACTLY 1 v=spf1 TXT record)
  let spf: DnsCheckResult['spf'];
  try {
    const txtRows = await resolver.resolveTxt(cleanDomain);
    const spfRecords = txtRows
      .map((parts) => parts.join(''))
      .filter((txt) => txt.trim().toLowerCase().startsWith('v=spf1'));

    if (spfRecords.length === 1) {
      score += 25;
      spf = {
        status: 'pass',
        records: spfRecords,
        message: 'Single valid SPF record found.',
      };
    } else if (spfRecords.length > 1) {
      spf = {
        status: 'fail',
        records: spfRecords,
        message:
          'Multiple v=spf1 records detected! This causes SPF PermError. Merge them into a single TXT record.',
      };
    } else {
      spf = {
        status: 'fail',
        records: [],
        message:
          'No SPF record found. Add a single TXT record (e.g. "v=spf1 include:_spf.mx.cloudflare.net ~all").',
      };
    }
  } catch {
    spf = {
      status: 'fail',
      records: [],
      message: 'Unable to resolve root TXT records for SPF.',
    };
  }

  // 3. DMARC Check
  let dmarc: DnsCheckResult['dmarc'];
  try {
    const dmarcRows = await resolver.resolveTxt(`_dmarc.${cleanDomain}`);
    const dmarcRecord =
      dmarcRows
        .map((parts) => parts.join(''))
        .find((txt) => txt.trim().toUpperCase().startsWith('V=DMARC1')) ?? null;

    if (dmarcRecord) {
      if (/p=(quarantine|reject)/i.test(dmarcRecord)) {
        score += 25;
        dmarc = {
          status: 'pass',
          record: dmarcRecord,
          message: 'DMARC policy is enforced (quarantine/reject).',
        };
      } else {
        score += 18;
        dmarc = {
          status: 'warn',
          record: dmarcRecord,
          message:
            'DMARC is in monitoring mode (p=none). Upgrade to p=quarantine after 7 days of warm-up.',
        };
      }
    } else {
      dmarc = {
        status: 'fail',
        record: null,
        message: `No DMARC record at _dmarc.${cleanDomain}. Add "v=DMARC1; p=quarantine; pct=100; adkim=r; aspf=r".`,
      };
    }
  } catch {
    dmarc = {
      status: 'fail',
      record: null,
      message: `No DMARC TXT record found at _dmarc.${cleanDomain}.`,
    };
  }

  // 4. DKIM Check
  const parsedSelector = dkimSelectorSchema.safeParse(dkimSelector.trim() || 'default');
  const selector = parsedSelector.success ? parsedSelector.data : 'default';
  let dkim: DnsCheckResult['dkim'];
  try {
    const dkimRows = await resolver.resolveTxt(`${selector}._domainkey.${cleanDomain}`);
    const dkimRecord =
      dkimRows
        .map((parts) => parts.join(''))
        .find((txt) => txt.toLowerCase().includes('v=dkim1') || txt.toLowerCase().includes('p=')) ??
      null;

    if (dkimRecord) {
      score += 25;
      dkim = {
        status: 'pass',
        selector,
        record: dkimRecord,
        message: `DKIM key found for selector "${selector}".`,
      };
    } else {
      dkim = {
        status: 'fail',
        selector,
        record: null,
        message: `No valid DKIM key found at ${selector}._domainkey.${cleanDomain}.`,
      };
    }
  } catch {
    dkim = {
      status: 'fail',
      selector,
      record: null,
      message: `Could not resolve ${selector}._domainkey.${cleanDomain}. Verify your relay DKIM selector (DNS Only in Cloudflare).`,
    };
  }

  return {
    domain: cleanDomain,
    checkedAt,
    score,
    mx,
    spf,
    dmarc,
    dkim,
  };
}
