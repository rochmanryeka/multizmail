import { dkimSelectorSchema, type DnsCheckResult } from '@multibiz/shared';

interface DohAnswer {
  name: string;
  type: number;
  data: string;
}

interface DohResponse {
  Status: number;
  Answer?: DohAnswer[];
}

async function queryDoh(
  name: string,
  type: 'MX' | 'TXT',
  fetchImpl: typeof fetch = fetch,
): Promise<string[]> {
  const url = `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=${type}`;
  const res = await fetchImpl(url, {
    headers: { Accept: 'application/dns-json' },
  });
  if (!res.ok) return [];
  const json = (await res.json()) as DohResponse;
  if (!json.Answer) return [];
  return json.Answer.map((a) => a.data.replace(/^"|"$/g, '').replace(/"\s+"/g, ''));
}

export async function checkDomainDnsCloud(
  domain: string,
  dkimSelector = 'default',
  fetchImpl: typeof fetch = fetch,
): Promise<DnsCheckResult> {
  const cleanDomain = domain.trim().toLowerCase();
  const checkedAt = new Date().toISOString();
  let score = 0;

  // 1. MX
  const mxRecords = await queryDoh(cleanDomain, 'MX', fetchImpl);
  let mx: DnsCheckResult['mx'];
  if (mxRecords.some((r) => r.toLowerCase().includes('mx.cloudflare.net'))) {
    score += 25;
    mx = {
      status: 'pass',
      records: mxRecords,
      message: 'Cloudflare Email Routing MX records detected.',
    };
  } else if (mxRecords.length > 0) {
    score += 10;
    mx = {
      status: 'warn',
      records: mxRecords,
      message: 'MX records exist, but do not point to mx.cloudflare.net.',
    };
  } else {
    mx = {
      status: 'fail',
      records: [],
      message: 'No MX records found. Enable Cloudflare Email Routing for this domain.',
    };
  }

  // 2. SPF (exact single v=spf1 record)
  const txtRecords = await queryDoh(cleanDomain, 'TXT', fetchImpl);
  const spfRecords = txtRecords.filter((t) => t.trim().toLowerCase().startsWith('v=spf1'));
  let spf: DnsCheckResult['spf'];
  if (spfRecords.length === 1) {
    score += 25;
    spf = { status: 'pass', records: spfRecords, message: 'Single valid SPF record found.' };
  } else if (spfRecords.length > 1) {
    spf = {
      status: 'fail',
      records: spfRecords,
      message: 'Multiple v=spf1 records detected! Merge them into a single TXT record.',
    };
  } else {
    spf = {
      status: 'fail',
      records: [],
      message: 'No SPF record found. Add a single TXT record with your relay include.',
    };
  }

  // 3. DMARC
  const dmarcTxts = await queryDoh(`_dmarc.${cleanDomain}`, 'TXT', fetchImpl);
  const dmarcRecord =
    dmarcTxts.find((t) => t.trim().toUpperCase().startsWith('V=DMARC1')) ?? null;
  let dmarc: DnsCheckResult['dmarc'];
  if (dmarcRecord) {
    if (/p=(quarantine|reject)/i.test(dmarcRecord)) {
      score += 25;
      dmarc = { status: 'pass', record: dmarcRecord, message: 'DMARC policy enforced.' };
    } else {
      score += 18;
      dmarc = {
        status: 'warn',
        record: dmarcRecord,
        message: 'DMARC is in monitoring mode (p=none). Upgrade to p=quarantine after warm-up.',
      };
    }
  } else {
    dmarc = {
      status: 'fail',
      record: null,
      message: `No DMARC TXT record found at _dmarc.${cleanDomain}.`,
    };
  }

  // 4. DKIM
  const parsedSelector = dkimSelectorSchema.safeParse(dkimSelector.trim() || 'default');
  const selector = parsedSelector.success ? parsedSelector.data : 'default';
  const dkimTxts = await queryDoh(`${selector}._domainkey.${cleanDomain}`, 'TXT', fetchImpl);
  const dkimRecord =
    dkimTxts.find((t) => t.toLowerCase().includes('v=dkim1') || t.toLowerCase().includes('p=')) ??
    null;
  let dkim: DnsCheckResult['dkim'];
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
      message: `No DKIM key found at ${selector}._domainkey.${cleanDomain}.`,
    };
  }

  return { domain: cleanDomain, checkedAt, score, mx, spf, dmarc, dkim };
}
