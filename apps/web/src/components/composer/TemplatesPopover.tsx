import { useEffect, useMemo, useRef, useState } from 'react';
import { Bookmark, Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import { escapeHtmlText } from '@multibiz/shared';
import {
  createReplyTemplate,
  deleteReplyTemplate,
  loadReplyTemplates,
  stripSignatureBlock,
  updateReplyTemplate,
  type ReplyTemplate,
} from '../../lib/templates.js';

interface TemplatesPopoverProps {
  businessId: string;
  businessName: string;
  currentSubject: string;
  currentBodyHtml: string;
  currentBodyText: string;
  onInsert: (template: ReplyTemplate) => void;
}

export function TemplatesPopover({
  businessId,
  businessName,
  currentSubject,
  currentBodyHtml,
  currentBodyText,
  onInsert,
}: TemplatesPopoverProps) {
  const [open, setOpen] = useState(false);
  const [templates, setTemplates] = useState<ReplyTemplate[]>(() => loadReplyTemplates());
  const [search, setSearch] = useState('');
  const [mode, setMode] = useState<'list' | 'form'>('list');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [subject, setSubject] = useState('');
  const [bodyText, setBodyText] = useState('');
  const [scopedToBiz, setScopedToBiz] = useState(true);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setTemplates(loadReplyTemplates());
    const onDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
        setMode('list');
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        setMode('list');
      }
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const visibleTemplates = useMemo(() => {
    const q = search.trim().toLowerCase();
    return templates
      .filter((t) => t.businessId === null || t.businessId === businessId)
      .filter(
        (t) =>
          !q ||
          t.title.toLowerCase().includes(q) ||
          t.subject.toLowerCase().includes(q) ||
          t.bodyText.toLowerCase().includes(q),
      );
  }, [templates, businessId, search]);

  const startSaveCurrentDraft = () => {
    const cleanHtml = stripSignatureBlock(currentBodyHtml);
    const parser = new DOMParser();
    const doc = parser.parseFromString(cleanHtml, 'text/html');
    const extractedText = (doc.body.textContent ?? '').trim() || currentBodyText.trim();
    setEditingId(null);
    setTitle(currentSubject.trim() || '');
    setSubject(currentSubject.trim());
    setBodyText(extractedText);
    setScopedToBiz(true);
    setMode('form');
  };

  const startNewBlank = () => {
    setEditingId(null);
    setTitle('');
    setSubject('');
    setBodyText('');
    setScopedToBiz(true);
    setMode('form');
  };

  const startEdit = (tpl: ReplyTemplate) => {
    setEditingId(tpl.id);
    setTitle(tpl.title);
    setSubject(tpl.subject);
    setBodyText(tpl.bodyText);
    setScopedToBiz(tpl.businessId !== null);
    setMode('form');
  };

  const handleSaveForm = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !bodyText.trim()) return;
    const htmlFromText = bodyText
      .trim()
      .split(/\n{2,}/)
      .map((para) => `<p>${escapeHtmlText(para).replace(/\n/g, '<br/>')}</p>`)
      .join('');

    const next = editingId
      ? updateReplyTemplate(editingId, {
          title: title.trim(),
          subject: subject.trim(),
          bodyHtml: htmlFromText,
          bodyText: bodyText.trim(),
          businessId: scopedToBiz ? businessId : null,
        })
      : createReplyTemplate({
          title: title.trim(),
          subject: subject.trim(),
          bodyHtml: htmlFromText,
          bodyText: bodyText.trim(),
          businessId: scopedToBiz ? businessId : null,
        });

    setTemplates(next);
    setMode('list');
    setEditingId(null);
  };

  const handleDelete = (id: string) => {
    setTemplates(deleteReplyTemplate(id));
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => {
          setOpen((v) => !v);
          setMode('list');
        }}
        className={`rounded-md p-2 transition-colors cursor-pointer ${
          open
            ? 'bg-[var(--surface-elevated)] text-[var(--accent)]'
            : 'text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)]'
        }`}
        title="Reply templates"
        aria-label="Reply templates"
        aria-expanded={open}
      >
        <Bookmark className="h-4 w-4" />
      </button>

      {open && (
        <div className="absolute bottom-full left-0 z-50 mb-2 w-[320px] max-w-[calc(100vw-32px)] overflow-hidden rounded-xl border border-[var(--hairline)] bg-[var(--surface-canvas)] shadow-2xl">
          <div className="flex items-center justify-between border-b border-[var(--hairline)] bg-[var(--surface-sidebar)] px-3 py-2">
            <span className="text-[12px] font-semibold text-[var(--ink-primary)]">
              {mode === 'form'
                ? editingId
                  ? 'Edit Template'
                  : 'Save Reply Template'
                : 'Reply Templates'}
            </span>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                setMode('list');
              }}
              className="rounded p-0.5 text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {mode === 'list' ? (
            <>
              <div className="border-b border-[var(--hairline)] p-2">
                <div className="flex items-center gap-1.5 rounded-lg border border-[var(--hairline)] bg-[var(--surface-sidebar)] px-2 py-1">
                  <Search className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Filter templates..."
                    className="min-w-0 flex-1 bg-transparent text-[12px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
                    autoFocus
                  />
                </div>
              </div>

              <div className="max-h-56 divide-y divide-[var(--hairline)] overflow-y-auto">
                {visibleTemplates.length === 0 ? (
                  <div className="px-3 py-5 text-center text-[12px] text-[var(--ink-muted)]">
                    No saved templates yet for this workspace.
                  </div>
                ) : (
                  visibleTemplates.map((tpl) => (
                    <div
                      key={tpl.id}
                      className="group flex items-start justify-between gap-2 px-3 py-2 hover:bg-[var(--surface-elevated)]/60"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onInsert(tpl);
                          setOpen(false);
                        }}
                        className="min-w-0 flex-1 text-left cursor-pointer"
                      >
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-[12px] font-medium text-[var(--ink-primary)]">
                            {tpl.title}
                          </span>
                          <span className="shrink-0 rounded bg-[var(--surface-elevated)] px-1.5 py-0.5 text-[9px] font-medium text-[var(--ink-muted)]">
                            {tpl.businessId ? businessName : 'All'}
                          </span>
                        </div>
                        <p className="mt-0.5 truncate text-[11px] text-[var(--ink-muted)]">
                          {tpl.bodyText}
                        </p>
                      </button>

                      <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                        <button
                          type="button"
                          onClick={() => startEdit(tpl)}
                          title="Edit template"
                          className="rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-canvas)] hover:text-[var(--ink-primary)] cursor-pointer"
                        >
                          <Pencil className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(tpl.id)}
                          title="Delete template"
                          className="rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-canvas)] hover:text-red-500 cursor-pointer"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>

              <div className="flex items-center justify-between gap-2 border-t border-[var(--hairline)] bg-[var(--surface-sidebar)] px-2.5 py-2">
                <button
                  type="button"
                  onClick={startSaveCurrentDraft}
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-[var(--accent)] hover:bg-[var(--surface-elevated)] cursor-pointer"
                >
                  <Plus className="h-3 w-3" />
                  <span>Save current draft</span>
                </button>
                <button
                  type="button"
                  onClick={startNewBlank}
                  className="rounded-md px-2 py-1 text-[11px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-elevated)] cursor-pointer"
                >
                  New blank
                </button>
              </div>
            </>
          ) : (
            <form onSubmit={handleSaveForm} className="space-y-2.5 p-3 text-[12px]">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[var(--ink-muted)]">
                  Template Name
                </label>
                <input
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g. Invoice Follow-up"
                  autoFocus
                  className="h-8 w-full rounded-md border border-[var(--hairline)] bg-[var(--surface-sidebar)] px-2 text-[12px] text-[var(--ink-primary)] outline-none focus:border-[var(--accent)]"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[var(--ink-muted)]">
                  Default Subject (optional)
                </label>
                <input
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  placeholder="Fills empty subject on insert"
                  className="h-8 w-full rounded-md border border-[var(--hairline)] bg-[var(--surface-sidebar)] px-2 text-[12px] text-[var(--ink-primary)] outline-none focus:border-[var(--accent)]"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[var(--ink-muted)]">
                  Template Body
                </label>
                <textarea
                  required
                  rows={4}
                  value={bodyText}
                  onChange={(e) => setBodyText(e.target.value)}
                  placeholder="Hi there,&#10;&#10;Thank you for reaching out..."
                  className="w-full rounded-md border border-[var(--hairline)] bg-[var(--surface-sidebar)] p-2 text-[12px] text-[var(--ink-primary)] outline-none focus:border-[var(--accent)]"
                />
              </div>
              <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--ink-secondary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={scopedToBiz}
                  onChange={(e) => setScopedToBiz(e.target.checked)}
                  className="h-3.5 w-3.5 accent-[var(--accent)]"
                />
                <span>Only for {businessName}</span>
              </label>

              <div className="flex items-center justify-end gap-1.5 pt-1">
                <button
                  type="button"
                  onClick={() => setMode('list')}
                  className="rounded-md border border-[var(--hairline)] px-2.5 py-1 text-[11px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-elevated)] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-md bg-[var(--accent)] px-3 py-1 text-[11px] font-medium text-white hover:bg-[var(--accent-hover)] cursor-pointer"
                >
                  Save
                </button>
              </div>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
