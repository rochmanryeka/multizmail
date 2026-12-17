import { useEffect, useMemo, useRef, useState } from 'react';
import DOMPurify from 'dompurify';
import { Maximize2, Minimize2, Moon, ShieldAlert, Sun } from 'lucide-react';
import type { AttachmentDTO } from '@multibiz/shared';

interface SandboxedEmailFrameProps {
  html: string;
  text: string;
  attachments: AttachmentDTO[];
  darkMode: boolean;
}

const SAFE_CID_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const MAX_CID_INLINE_BYTES = 5 * 1024 * 1024;

function normalizeRemoteUrl(val: string): string {
  const trimmed = val.trim();
  if (trimmed.startsWith('//')) {
    return `https:${trimmed}`;
  }
  return trimmed;
}

function normalizeSrcset(raw: string): string {
  return raw
    .split(',')
    .map((entry) => {
      const parts = entry.trim().split(/\s+/);
      if (parts[0]?.startsWith('//')) {
        parts[0] = `https:${parts[0]}`;
      }
      return parts.join(' ');
    })
    .join(', ');
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Failed to encode inline image'));
    };
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read inline image'));
    reader.readAsDataURL(blob);
  });
}

export function sanitizeEmailHtml(
  rawHtml: string,
  attachments: AttachmentDTO[],
  allowRemoteImages: boolean,
  cidDataUrls: Record<string, string> = {},
): { safeHtml: string; blockedRemoteCount: number } {
  const cidMap = new Map<string, string>();
  for (const att of attachments) {
    if (att.contentId) {
      const key = att.contentId.replace(/^<|>$/g, '').trim().toLowerCase();
      const resolved = cidDataUrls[key];
      if (resolved) {
        cidMap.set(key, resolved);
      }
    }
  }

  let blockedRemoteCount = 0;

  // Sanitize strictly with DOMPurify using HTML-only profile (blocks SVG/MathML mXSS & <svg><image> trackers,
  // and forbids <style>/<link> to prevent UI redressing & CSS trackers)
  const clean = DOMPurify.sanitize(rawHtml, {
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
    FORBID_ATTR: ['onerror', 'onload', 'onclick', 'onmouseover', 'onfocus', 'formaction', 'xlink:href'],
    ALLOW_DATA_ATTR: false,
  });

  // Parse sanitized DOM to resolve cid: and block remote http/https images & CSS trackers
  const parser = new DOMParser();
  const doc = parser.parseFromString(clean, 'text/html');

  const isRemoteUrl = (val: string) => /^https?:\/\//i.test(val) || val.startsWith('//');

  const images = doc.querySelectorAll('img');
  images.forEach((img) => {
    const src = (img.getAttribute('src') ?? '').trim();
    const srcset = (img.getAttribute('srcset') ?? '').trim();

    if (srcset) {
      if (!allowRemoteImages) {
        blockedRemoteCount += 1;
        img.removeAttribute('srcset');
      } else {
        img.setAttribute('srcset', normalizeSrcset(srcset));
      }
    }

    if (src.toLowerCase().startsWith('cid:')) {
      const cid = src.slice(4).replace(/^<|>$/g, '').trim().toLowerCase();
      const dataUrl = cidMap.get(cid);
      if (dataUrl) {
        img.setAttribute('src', dataUrl);
      } else {
        img.removeAttribute('src');
      }
      return;
    }

    if (isRemoteUrl(src)) {
      if (!allowRemoteImages) {
        blockedRemoteCount += 1;
        img.setAttribute('data-blocked-src', src);
        img.removeAttribute('src');
        img.setAttribute('alt', img.getAttribute('alt') || '[Remote image blocked]');
        img.setAttribute(
          'style',
          'display:inline-block;padding:2px 6px;border:1px dashed #9ca3af;font-size:11px;color:#6b7280;',
        );
      } else {
        // Normalize protocol-relative URLs (about:srcdoc has no https: scheme) and suppress Referer
        img.setAttribute('src', normalizeRemoteUrl(src));
        img.setAttribute('referrerpolicy', 'no-referrer');
      }
    }
  });

  if (!allowRemoteImages) {
    // Strip remote srcset, poster, background attributes, and inline CSS url(...) tracking pixels
    doc.querySelectorAll('source[srcset]').forEach((el) => {
      blockedRemoteCount += 1;
      el.removeAttribute('srcset');
    });
    doc.querySelectorAll('video[poster]').forEach((el) => {
      const poster = (el.getAttribute('poster') ?? '').trim();
      if (isRemoteUrl(poster)) {
        blockedRemoteCount += 1;
        el.removeAttribute('poster');
      }
    });
    doc.querySelectorAll('[background]').forEach((el) => {
      const bg = (el.getAttribute('background') ?? '').trim();
      if (isRemoteUrl(bg)) {
        blockedRemoteCount += 1;
        el.removeAttribute('background');
      }
    });
    doc.querySelectorAll('[style]').forEach((el) => {
      const styleVal = el.getAttribute('style') ?? '';
      // Catch url(...), image-set(...), and CSS hex-escape obfuscation (e.g. \75rl(...))
      if (/(?:url|image-set)\s*\(|\\[0-9a-f]{1,6}/i.test(styleVal)) {
        blockedRemoteCount += 1;
        el.setAttribute(
          'style',
          styleVal
            .replace(/\\[0-9a-f]{1,6}\s?/gi, '')
            .replace(/(?:url|image-set)\s*\([^)]*\)/gi, 'none'),
        );
      }
    });
  } else {
    doc.querySelectorAll('source[srcset]').forEach((el) => {
      const ss = (el.getAttribute('srcset') ?? '').trim();
      if (ss) el.setAttribute('srcset', normalizeSrcset(ss));
    });
    doc.querySelectorAll('[background]').forEach((el) => {
      const bg = (el.getAttribute('background') ?? '').trim();
      if (bg.startsWith('//')) el.setAttribute('background', normalizeRemoteUrl(bg));
    });
    doc.querySelectorAll('video[poster]').forEach((el) => {
      const poster = (el.getAttribute('poster') ?? '').trim();
      if (poster.startsWith('//')) el.setAttribute('poster', normalizeRemoteUrl(poster));
    });
  }

  // Enforce strict URL allowlist (http/https/mailto) on all links and open safely in a new tab
  const ALLOWED_LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);
  doc.querySelectorAll('a').forEach((a) => {
    const href = (a.getAttribute('href') ?? '').trim();
    if (!href) return;
    if (href.startsWith('#')) return;
    try {
      const parsed = new URL(href);
      if (!ALLOWED_LINK_PROTOCOLS.has(parsed.protocol.toLowerCase())) {
        a.removeAttribute('href');
        return;
      }
      a.setAttribute('href', parsed.toString());
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
    } catch {
      a.removeAttribute('href');
    }
  });

  return {
    safeHtml: doc.body.innerHTML,
    blockedRemoteCount,
  };
}

function estimateFrameHeight(safeHtml: string, text: string): number {
  const plain = safeHtml
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const textLen = plain.length || text.length;
  const blockCount = (safeHtml.match(/<(?:p|div|tr|li|br|h[1-6]|blockquote)\b/gi) ?? []).length;
  const imgCount = (safeHtml.match(/<img\b/gi) ?? []).length;
  const textLines = Math.ceil(textLen / 85);
  const estimatedPx = Math.max(textLines * 22, blockCount * 24) + imgCount * 140 + 48;
  return Math.min(1400, Math.max(200, estimatedPx));
}

export function SandboxedEmailFrame({
  html,
  text,
  attachments,
  darkMode,
}: SandboxedEmailFrameProps) {
  const [allowRemote, setAllowRemote] = useState(false);
  const [cidDataUrls, setCidDataUrls] = useState<Record<string, string>>({});
  const [frameHeight, setFrameHeight] = useState(240);
  const [expandedHeight, setExpandedHeight] = useState(false);
  const [paperMode, setPaperMode] = useState<'auto' | 'light' | 'dark'>('auto');
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  const hasHtml = html.trim().length > 0;

  // Reset remote-image consent & display overrides whenever message HTML changes
  useEffect(() => {
    setAllowRemote(false);
    setExpandedHeight(false);
    setPaperMode('auto');
  }, [html]);

  // Resolve inline cid: raster images via authenticated parent fetch into data: URLs so they
  // render reliably inside the opaque-origin sandboxed srcdoc iframe (even with SameSite=Strict).
  useEffect(() => {
    if (!hasHtml) {
      setCidDataUrls({});
      return;
    }
    const inlineCandidates = attachments.filter((a) => {
      if (!a.contentId) return false;
      const mime = (a.mimeType || '').split(';')[0]?.trim().toLowerCase() ?? '';
      return SAFE_CID_IMAGE_TYPES.has(mime) && a.sizeBytes <= MAX_CID_INLINE_BYTES;
    });
    if (inlineCandidates.length === 0) {
      setCidDataUrls({});
      return;
    }

    let cancelled = false;
    void (async () => {
      const entries: Record<string, string> = {};
      await Promise.all(
        inlineCandidates.map(async (att) => {
          try {
            const res = await fetch(att.downloadUrl, { credentials: 'same-origin' });
            if (!res.ok) return;
            const blob = await res.blob();
            const mime = (att.mimeType || blob.type || '').split(';')[0]?.trim().toLowerCase() ?? '';
            if (!SAFE_CID_IMAGE_TYPES.has(mime)) return;
            const dataUrl = await blobToDataUrl(blob);
            const key = att.contentId!.replace(/^<|>$/g, '').trim().toLowerCase();
            entries[key] = dataUrl;
          } catch {
            // Skip failed inline image silently
          }
        }),
      );
      if (!cancelled) {
        setCidDataUrls(entries);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [hasHtml, attachments]);

  const { safeHtml, blockedRemoteCount } = useMemo(() => {
    if (!hasHtml) return { safeHtml: '', blockedRemoteCount: 0 };
    return sanitizeEmailHtml(html, attachments, allowRemote, cidDataUrls);
  }, [hasHtml, html, attachments, allowRemote, cidDataUrls]);

  const hasInlineColors = useMemo(
    () => /color\s*:/i.test(safeHtml) || /bgcolor\s*=/i.test(safeHtml),
    [safeHtml],
  );
  const useLightPaper =
    paperMode === 'light' ? true : paperMode === 'dark' ? false : !darkMode || hasInlineColors;

  const srcDoc = useMemo(() => {
    const bg = useLightPaper ? '#ffffff' : '#18181b';
    const fg = useLightPaper ? '#111827' : '#e4e4e7';
    const linkColor = useLightPaper ? '#2563eb' : '#60a5fa';
    const csp = allowRemote
      ? "default-src 'none'; img-src https: http: data:; style-src 'unsafe-inline';"
      : "default-src 'none'; img-src data:; style-src 'unsafe-inline';";

    return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="referrer" content="no-referrer" />
<meta http-equiv="Content-Security-Policy" content="${csp}" />
<style>
  html, body {
    margin: 0;
    padding: ${useLightPaper && darkMode ? '12px' : '0'};
    background: ${bg};
    color: ${fg};
    font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    font-size: 14px;
    line-height: 1.6;
    word-break: break-word;
  }
  a { color: ${linkColor}; }
  img { max-width: 100%; height: auto; }
  blockquote {
    margin: 0.5rem 0;
    padding-left: 0.75rem;
    border-left: 2px solid #71717a;
    opacity: 0.85;
  }
  pre { overflow-x: auto; padding: 8px; border-radius: 4px; background: rgba(127,127,127,0.12); }
</style>
</head>
<body>${safeHtml}</body>
</html>`;
  }, [safeHtml, darkMode, allowRemote, useLightPaper]);

  useEffect(() => {
    setFrameHeight(estimateFrameHeight(safeHtml, text));
  }, [safeHtml, text]);

  if (!hasHtml) {
    return (
      <pre className="whitespace-pre-wrap font-sans text-[14px] leading-relaxed text-[var(--ink-primary)]">
        {text || '(Empty message)'}
      </pre>
    );
  }

  const effectiveHeight = expandedHeight ? Math.max(frameHeight + 600, 1400) : frameHeight;
  const showControls = darkMode || frameHeight >= 460;

  return (
    <div className="space-y-2">
      {!allowRemote && blockedRemoteCount > 0 && (
        <div className="flex items-center justify-between gap-2 rounded-md border border-[var(--hairline)] bg-[var(--surface-sidebar)] px-3 py-1.5 text-[12px] text-[var(--ink-secondary)]">
          <span className="flex items-center gap-1.5">
            <ShieldAlert className="h-3.5 w-3.5 text-amber-500" />
            <span>
              Remote images ({blockedRemoteCount}) are hidden to block tracking pixels.
            </span>
          </span>
          <button
            type="button"
            onClick={() => setAllowRemote(true)}
            className="font-medium text-[var(--accent)] hover:underline cursor-pointer"
          >
            Load images
          </button>
        </div>
      )}

      {showControls && (
        <div className="flex items-center justify-end gap-1.5">
          {darkMode && (
            <button
              type="button"
              onClick={() => setPaperMode(useLightPaper ? 'dark' : 'light')}
              className="inline-flex items-center gap-1 rounded-full border border-[var(--hairline)] bg-[var(--surface-sidebar)] px-2.5 py-0.5 text-[11px] text-[var(--ink-muted)] transition-colors hover:text-[var(--ink-primary)] cursor-pointer"
              title={useLightPaper ? 'View message on dark background' : 'View message on light paper'}
            >
              {useLightPaper ? <Moon className="h-3 w-3" /> : <Sun className="h-3 w-3" />}
              <span>{useLightPaper ? 'Dark canvas' : 'Light canvas'}</span>
            </button>
          )}
          {frameHeight >= 460 && (
            <button
              type="button"
              onClick={() => setExpandedHeight((v) => !v)}
              className="inline-flex items-center gap-1 rounded-full border border-[var(--hairline)] bg-[var(--surface-sidebar)] px-2.5 py-0.5 text-[11px] text-[var(--ink-muted)] transition-colors hover:text-[var(--ink-primary)] cursor-pointer"
              title={expandedHeight ? 'Restore compact height' : 'Expand message height'}
            >
              {expandedHeight ? (
                <Minimize2 className="h-3 w-3" />
              ) : (
                <Maximize2 className="h-3 w-3" />
              )}
              <span>{expandedHeight ? 'Compact height' : 'Expand height'}</span>
            </button>
          )}
        </div>
      )}

      <iframe
        ref={iframeRef}
        title="Email message content"
        srcDoc={srcDoc}
        sandbox="allow-popups allow-popups-to-escape-sandbox"
        style={{ height: `${effectiveHeight}px` }}
        className="w-full rounded border-0 bg-transparent transition-[height] duration-150"
      />
    </div>
  );
}
