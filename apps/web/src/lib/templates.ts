import DOMPurify from 'dompurify';

export interface ReplyTemplate {
  id: string;
  title: string;
  businessId: string | null;
  subject: string;
  bodyHtml: string;
  bodyText: string;
  updatedAt: string;
}

const STORAGE_KEY = 'zvmail-reply-templates-v1';
const LEGACY_STORAGE_KEY = 'multibiz-reply-templates-v1';

export function sanitizeTemplateHtml(raw: string): string {
  if (!raw.trim()) return '';
  return DOMPurify.sanitize(raw, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: [
      'script',
      'iframe',
      'object',
      'embed',
      'form',
      'input',
      'button',
      'meta',
      'base',
      'style',
      'link',
      'svg',
      'math',
    ],
    FORBID_ATTR: [
      'onerror',
      'onload',
      'onclick',
      'onmouseover',
      'onfocus',
      'formaction',
      'xlink:href',
    ],
    ALLOW_DATA_ATTR: false,
  });
}

export function stripSignatureBlock(html: string): string {
  return html.replace(/<div data-multibiz-sig="1">[\s\S]*?<\/div>/gi, '').trim();
}

export function loadReplyTemplates(): ReplyTemplate[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY) ?? localStorage.getItem(LEGACY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: ReplyTemplate[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      if (typeof rec.id !== 'string' || typeof rec.title !== 'string') continue;
      out.push({
        id: rec.id,
        title: rec.title.slice(0, 120),
        businessId: typeof rec.businessId === 'string' ? rec.businessId : null,
        subject: typeof rec.subject === 'string' ? rec.subject.slice(0, 300) : '',
        bodyHtml: typeof rec.bodyHtml === 'string' ? sanitizeTemplateHtml(rec.bodyHtml) : '',
        bodyText: typeof rec.bodyText === 'string' ? rec.bodyText : '',
        updatedAt:
          typeof rec.updatedAt === 'string' ? rec.updatedAt : new Date().toISOString(),
      });
    }
    return out;
  } catch {
    return [];
  }
}

export function saveReplyTemplates(templates: ReplyTemplate[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(templates));
  } catch {
    // ignore storage quota errors
  }
}

export function createReplyTemplate(
  input: Omit<ReplyTemplate, 'id' | 'updatedAt'>,
): ReplyTemplate[] {
  const existing = loadReplyTemplates();
  const created: ReplyTemplate = {
    id: `tpl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    title: input.title.trim().slice(0, 120),
    businessId: input.businessId,
    subject: input.subject.trim().slice(0, 300),
    bodyHtml: sanitizeTemplateHtml(input.bodyHtml),
    bodyText: input.bodyText,
    updatedAt: new Date().toISOString(),
  };
  const next = [created, ...existing];
  saveReplyTemplates(next);
  return next;
}

export function updateReplyTemplate(
  id: string,
  patch: Partial<Omit<ReplyTemplate, 'id' | 'updatedAt'>>,
): ReplyTemplate[] {
  const existing = loadReplyTemplates();
  const next = existing.map((t) => {
    if (t.id !== id) return t;
    return {
      ...t,
      ...(patch.title !== undefined ? { title: patch.title.trim().slice(0, 120) } : {}),
      ...(patch.businessId !== undefined ? { businessId: patch.businessId } : {}),
      ...(patch.subject !== undefined ? { subject: patch.subject.trim().slice(0, 300) } : {}),
      ...(patch.bodyHtml !== undefined ? { bodyHtml: sanitizeTemplateHtml(patch.bodyHtml) } : {}),
      ...(patch.bodyText !== undefined ? { bodyText: patch.bodyText } : {}),
      updatedAt: new Date().toISOString(),
    };
  });
  saveReplyTemplates(next);
  return next;
}

export function deleteReplyTemplate(id: string): ReplyTemplate[] {
  const existing = loadReplyTemplates();
  const next = existing.filter((t) => t.id !== id);
  saveReplyTemplates(next);
  return next;
}
