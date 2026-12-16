import { useEffect, useMemo, useRef, useState } from 'react';
import DOMPurify from 'dompurify';
import { ShieldAlert } from 'lucide-react';
import type { AttachmentDTO } from '@multibiz/shared';

interface SandboxedEmailFrameProps {
  html: string;
  text: string;
  attachments: AttachmentDTO[];
  darkMode: boolean;
}

export function sanitizeEmailHtml(
  rawHtml: string,
  attachments: AttachmentDTO[],
  allowRemoteImages: boolean,
): { safeHtml: string; blockedRemoteCount: number } {
  const cidMap = new Map<string, string>();
  for (const att of attachments) {
    if (att.contentId) {
      cidMap.set(att.contentId.toLowerCase(), att.downloadUrl);
    }
  }

  let blockedRemoteCount = 0;

  // Sanitize strictly with DOMPurify first
  const clean = DOMPurify.sanitize(rawHtml, {
    FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'meta', 'base'],
    FORBID_ATTR: ['onerror', 'onload', 'onclick', 'onmouseover', 'onfocus', 'formaction'],
    ALLOW_DATA_ATTR: false,
  });

  // Parse sanitized DOM to resolve cid: and optionally block remote http/https images
  const parser = new DOMParser();
  const doc = parser.parseFromString(clean, 'text/html');

  const images = doc.querySelectorAll('img');
  images.forEach((img) => {
    const src = (img.getAttribute('src') ?? '').trim();
    if (src.toLowerCase().startsWith('cid:')) {
      const cid = src.slice(4).replace(/^<|>$/g, '').toLowerCase();
      const localUrl = cidMap.get(cid);
      if (localUrl) {
        img.setAttribute('src', localUrl);
      } else {
        img.removeAttribute('src');
      }
      return;
    }

    if (/^https?:\/\//i.test(src) || src.startsWith('//')) {
      if (!allowRemoteImages) {
        blockedRemoteCount += 1;
        img.setAttribute('data-blocked-src', src);
        img.removeAttribute('src');
        img.setAttribute('alt', img.getAttribute('alt') || '[Remote image blocked]');
        img.setAttribute(
          'style',
          'display:inline-block;padding:2px 6px;border:1px dashed #9ca3af;font-size:11px;color:#6b7280;',
        );
      }
    }
  });

  // Ensure all links open safely in a new tab with noopener noreferrer
  doc.querySelectorAll('a').forEach((a) => {
    const href = (a.getAttribute('href') ?? '').trim();
    if (/^javascript:/i.test(href) || /^vbscript:/i.test(href)) {
      a.removeAttribute('href');
    } else {
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
    }
  });

  return {
    safeHtml: doc.body.innerHTML,
    blockedRemoteCount,
  };
}

export function SandboxedEmailFrame({
  html,
  text,
  attachments,
  darkMode,
}: SandboxedEmailFrameProps) {
  const [allowRemote, setAllowRemote] = useState(false);
  const [frameHeight, setFrameHeight] = useState(240);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  const hasHtml = html.trim().length > 0;

  const { safeHtml, blockedRemoteCount } = useMemo(() => {
    if (!hasHtml) return { safeHtml: '', blockedRemoteCount: 0 };
    return sanitizeEmailHtml(html, attachments, allowRemote);
  }, [hasHtml, html, attachments, allowRemote]);

  const srcDoc = useMemo(() => {
    const bg = darkMode ? '#18181b' : '#ffffff';
    const fg = darkMode ? '#e4e4e7' : '#111827';
    const linkColor = darkMode ? '#60a5fa' : '#2563eb';
    const csp = allowRemote
      ? "default-src 'none'; img-src http: https: data: 'self'; style-src 'unsafe-inline';"
      : "default-src 'none'; img-src data: 'self'; style-src 'unsafe-inline';";

    return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="${csp}" />
<style>
  html, body {
    margin: 0;
    padding: 0;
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
  }, [safeHtml, darkMode, allowRemote]);

  useEffect(() => {
    // Estimate height cleanly without allow-same-origin/allow-scripts on sandbox
    const lines = Math.max(6, Math.ceil((safeHtml.length || text.length) / 95));
    setFrameHeight(Math.min(900, Math.max(160, lines * 22)));
  }, [safeHtml, text]);

  if (!hasHtml) {
    return (
      <pre className="whitespace-pre-wrap font-sans text-[14px] leading-relaxed text-[var(--ink-primary)]">
        {text || '(Empty message)'}
      </pre>
    );
  }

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

      <iframe
        ref={iframeRef}
        title="Email message content"
        srcDoc={srcDoc}
        sandbox="allow-popups allow-popups-to-escape-sandbox"
        style={{ height: `${frameHeight}px` }}
        className="w-full rounded border-0 bg-transparent"
      />
    </div>
  );
}
