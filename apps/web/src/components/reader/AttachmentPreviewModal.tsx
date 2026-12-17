import { useEffect, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  Loader2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { AttachmentDTO } from '@multibiz/shared';
import { formatBytes } from '../../lib/format.js';

const PREVIEWABLE_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/gif',
  'image/webp',
]);

export function getAttachmentPreviewKind(att: AttachmentDTO): 'image' | 'pdf' | null {
  const mime = (att.mimeType || '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (PREVIEWABLE_IMAGE_MIMES.has(mime)) return 'image';
  if (mime === 'application/pdf') return 'pdf';
  const lower = att.filename.toLowerCase();
  if (/\.(png|jpe?g|gif|webp)$/.test(lower)) return 'image';
  if (lower.endsWith('.pdf')) return 'pdf';
  return null;
}

interface AttachmentPreviewModalProps {
  attachments: AttachmentDTO[];
  activeIndex: number;
  onChangeIndex: (index: number) => void;
  onClose: () => void;
}

export function AttachmentPreviewModal({
  attachments,
  activeIndex,
  onChangeIndex,
  onClose,
}: AttachmentPreviewModalProps) {
  const active = attachments[activeIndex];
  const kind = active ? getAttachmentPreviewKind(active) : null;

  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [zoomed, setZoomed] = useState(false);

  const hasPrev = activeIndex > 0;
  const hasNext = activeIndex < attachments.length - 1;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowLeft' && hasPrev) {
        e.preventDefault();
        onChangeIndex(activeIndex - 1);
      } else if (e.key === 'ArrowRight' && hasNext) {
        e.preventDefault();
        onChangeIndex(activeIndex + 1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeIndex, hasPrev, hasNext, onChangeIndex, onClose]);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    let createdUrl: string | null = null;
    setLoading(true);
    setError(null);
    setBlobUrl(null);
    setZoomed(false);

    void (async () => {
      try {
        const res = await fetch(active.downloadUrl, { credentials: 'same-origin' });
        if (!res.ok) throw new Error(`Failed to load preview (${res.status})`);
        const rawBlob = await res.blob();
        const safeMime =
          kind === 'pdf'
            ? 'application/pdf'
            : PREVIEWABLE_IMAGE_MIMES.has(active.mimeType.toLowerCase())
              ? active.mimeType
              : rawBlob.type || 'application/octet-stream';
        const typedBlob = new Blob([rawBlob], { type: safeMime });
        createdUrl = URL.createObjectURL(typedBlob);
        if (!cancelled) {
          setBlobUrl(createdUrl);
        } else {
          URL.revokeObjectURL(createdUrl);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to preview attachment');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [active, kind]);

  if (!active) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Preview ${active.filename}`}
      className="fixed inset-0 z-[60] flex flex-col bg-black/80 backdrop-blur-[2px]"
      onClick={onClose}
    >
      {/* Top toolbar */}
      <div
        className="flex h-14 shrink-0 items-center justify-between border-b border-white/10 bg-zinc-950/90 px-4 text-zinc-100"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <FileText className="h-4 w-4 shrink-0 text-zinc-400" />
          <span className="truncate text-[14px] font-medium">{active.filename}</span>
          <span className="shrink-0 tabular-nums text-[12px] text-zinc-400">
            {formatBytes(active.sizeBytes)}
          </span>
          {attachments.length > 1 && (
            <span className="shrink-0 rounded-full bg-white/10 px-2 py-0.5 tabular-nums text-[11px] text-zinc-300">
              {activeIndex + 1} / {attachments.length}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {kind === 'image' && blobUrl && (
            <button
              type="button"
              onClick={() => setZoomed((v) => !v)}
              className="flex h-9 w-9 items-center justify-center rounded-full text-zinc-300 hover:bg-white/10 hover:text-white cursor-pointer"
              title={zoomed ? 'Fit to screen' : 'Zoom in'}
            >
              {zoomed ? <ZoomOut className="h-4 w-4" /> : <ZoomIn className="h-4 w-4" />}
            </button>
          )}
          <a
            href={active.downloadUrl}
            download={active.filename}
            className="inline-flex h-9 items-center gap-1.5 rounded-full bg-white/10 px-3.5 text-[12px] font-medium text-white hover:bg-white/20"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Download</span>
          </a>
          <button
            type="button"
            onClick={onClose}
            className="flex h-9 w-9 items-center justify-center rounded-full text-zinc-300 hover:bg-white/10 hover:text-white cursor-pointer"
            title="Close (Esc)"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Main preview canvas */}
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-auto p-6">
        {hasPrev && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onChangeIndex(activeIndex - 1);
            }}
            className="fixed left-4 top-1/2 z-10 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-zinc-900/80 text-white shadow-lg ring-1 ring-white/15 hover:bg-zinc-800 cursor-pointer"
            title="Previous (←)"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
        )}

        <div
          className="flex max-h-full max-w-full items-center justify-center"
          onClick={(e) => e.stopPropagation()}
        >
          {loading ? (
            <div className="flex items-center gap-2 text-[13px] text-zinc-300">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>Loading preview...</span>
            </div>
          ) : error || !blobUrl ? (
            <div className="rounded-xl border border-white/15 bg-zinc-900 px-6 py-5 text-center text-[13px] text-zinc-300">
              <p>{error ?? 'Preview not available for this file type.'}</p>
              <a
                href={active.downloadUrl}
                download={active.filename}
                className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] px-4 py-1.5 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)]"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Download file</span>
              </a>
            </div>
          ) : kind === 'image' ? (
            <img
              src={blobUrl}
              alt={active.filename}
              onClick={() => setZoomed((v) => !v)}
              className={`rounded-lg shadow-2xl transition-transform ${
                zoomed
                  ? 'max-w-none cursor-zoom-out'
                  : 'max-h-[calc(100vh-110px)] max-w-[calc(100vw-120px)] cursor-zoom-in object-contain'
              }`}
            />
          ) : kind === 'pdf' ? (
            <iframe
              src={blobUrl}
              title={active.filename}
              className="h-[calc(100vh-100px)] w-[min(960px,calc(100vw-110px))] rounded-lg border border-white/15 bg-white shadow-2xl"
            />
          ) : null}
        </div>

        {hasNext && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onChangeIndex(activeIndex + 1);
            }}
            className="fixed right-4 top-1/2 z-10 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-zinc-900/80 text-white shadow-lg ring-1 ring-white/15 hover:bg-zinc-800 cursor-pointer"
            title="Next (→)"
          >
            <ChevronRight className="h-5 w-5" />
          </button>
        )}
      </div>
    </div>
  );
}
