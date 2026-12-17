import { useCallback, useEffect, useRef, useState } from 'react';
import DOMPurify from 'dompurify';
import {
  ALargeSmall,
  ChevronDown,
  Loader2,
  Maximize2,
  Minimize2,
  Minus,
  Paperclip,
  Send,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  AttachmentDTO,
  BusinessDTO,
  EmailAddress,
  SendEmailRequest,
} from '@multibiz/shared';
import { api } from '../../lib/api.js';
import { formatBytes } from '../../lib/format.js';
import { extractEmailAddresses, RecipientField } from './RecipientField.js';
import { TemplatesPopover } from './TemplatesPopover.js';
import { TipTapEditor } from './TipTapEditor.js';
import type { ReplyTemplate } from '../../lib/templates.js';

export interface ComposerInitialState {
  draftId?: string;
  businessId: string;
  identityId: string;
  originalBusinessId?: string;
  threadId?: string;
  replyToMessageId?: string;
  mode: 'new' | 'reply' | 'reply_all' | 'forward';
  to: EmailAddress[];
  cc: EmailAddress[];
  bcc: EmailAddress[];
  subject: string;
  bodyHtml: string;
  bodyText: string;
  attachments?: AttachmentDTO[];
}

interface FloatingComposerProps {
  initial: ComposerInitialState;
  businesses: BusinessDTO[];
  onClose: () => void;
  onSend: (req: SendEmailRequest, fromEmail: string, attachments: AttachmentDTO[]) => Promise<void>;
  onDraftChanged: () => void;
}

const SIG_MARKER_START = '<!--multibiz-sig-start-->';
const SIG_MARKER_END = '<!--multibiz-sig-end-->';
const MAX_TOTAL_ATTACHMENT_BYTES = 15 * 1024 * 1024;

function replaceSignatureBlock(html: string, newSigHtml: string): string {
  const cleanSig = newSigHtml.trim()
    ? DOMPurify.sanitize(newSigHtml, {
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
      })
    : '';
  const sigBlock = cleanSig
    ? `<div data-multibiz-sig="1">${SIG_MARKER_START}<br/>${cleanSig}${SIG_MARKER_END}</div>`
    : '';
  const regex = /<div data-multibiz-sig="1">[\s\S]*?<\/div>/i;
  if (regex.test(html)) {
    return html.replace(regex, sigBlock);
  }
  return sigBlock ? `${html}${sigBlock}` : html;
}

function mergeAddresses(chips: EmailAddress[], pendingText: string): EmailAddress[] {
  const extras = extractEmailAddresses(pendingText);
  if (extras.length === 0) return chips;
  const seen = new Set(chips.map((r) => r.address.toLowerCase()));
  const out = [...chips];
  for (const e of extras) {
    const addr = e.address.toLowerCase();
    if (!seen.has(addr)) {
      seen.add(addr);
      out.push(e);
    }
  }
  return out;
}

export function FloatingComposer(props: FloatingComposerProps) {
  const { initial, businesses, onClose, onSend, onDraftChanged } = props;

  const [minimized, setMinimized] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [showFormatting, setShowFormatting] = useState(true);

  const [draftId, setDraftId] = useState<string | undefined>(initial.draftId);
  const [businessId, setBusinessId] = useState(initial.businessId);
  const [identityId, setIdentityId] = useState(initial.identityId);

  const [toList, setToList] = useState<EmailAddress[]>(initial.to);
  const [toDraft, setToDraft] = useState('');
  const [ccList, setCcList] = useState<EmailAddress[]>(initial.cc);
  const [ccDraft, setCcDraft] = useState('');
  const [bccList, setBccList] = useState<EmailAddress[]>(initial.bcc);
  const [bccDraft, setBccDraft] = useState('');

  const [showCc, setShowCc] = useState(initial.cc.length > 0);
  const [showBcc, setShowBcc] = useState(initial.bcc.length > 0);
  const [subject, setSubject] = useState(initial.subject);
  const [bodyHtml, setBodyHtml] = useState(initial.bodyHtml);
  const [bodyText, setBodyText] = useState(initial.bodyText);
  const [attachments, setAttachments] = useState<AttachmentDTO[]>(initial.attachments ?? []);
  const [uploadingCount, setUploadingCount] = useState(0);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [savingStatus, setSavingStatus] = useState<string>('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const draftIdRef = useRef<string | undefined>(initial.draftId);
  const dragDepthRef = useRef(0);
  const toInputRef = useRef<HTMLInputElement | null>(null);
  const ccInputRef = useRef<HTMLInputElement | null>(null);
  const bccInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    draftIdRef.current = draftId;
  }, [draftId]);

  const totalAttachmentBytes = attachments.reduce((sum, a) => sum + a.sizeBytes, 0);

  const allIdentities = businesses.flatMap((b) =>
    b.identities.map((id) => ({ business: b, identity: id })),
  );
  const activeEntry = allIdentities.find((e) => e.identity.id === identityId);
  const switchedBusiness =
    Boolean(initial.originalBusinessId) && businessId !== initial.originalBusinessId;

  // Auto-save draft every 3 seconds when user edits
  useEffect(() => {
    if (!businessId || !identityId) return;
    const timer = window.setTimeout(() => {
      const to = mergeAddresses(toList, toDraft);
      const cc = mergeAddresses(ccList, ccDraft);
      const bcc = mergeAddresses(bccList, bccDraft);
      const payload = {
        businessId,
        identityId,
        threadId: initial.threadId ?? null,
        replyToMessageId: initial.replyToMessageId ?? null,
        mode: initial.mode,
        to,
        cc,
        bcc,
        subject,
        bodyHtml,
        bodyText,
      };

      const hasContent =
        payload.to.length > 0 || subject.trim().length > 0 || bodyText.trim().length > 0;
      if (!hasContent && !draftId) return;

      void (async () => {
        try {
          if (!draftId) {
            const created = await api.createDraft(payload);
            setDraftId(created.id);
          } else {
            await api.updateDraft(draftId, payload);
          }
          setSavingStatus('Draft saved');
          onDraftChanged();
        } catch {
          // silent auto-save failure
        }
      })();
    }, 3000);

    return () => window.clearTimeout(timer);
  }, [
    businessId,
    identityId,
    toList,
    toDraft,
    ccList,
    ccDraft,
    bccList,
    bccDraft,
    subject,
    bodyHtml,
    bodyText,
    draftId,
    initial.mode,
    initial.replyToMessageId,
    initial.threadId,
    onDraftChanged,
  ]);

  const handleIdentityChange = (nextId: string) => {
    const entry = allIdentities.find((e) => e.identity.id === nextId);
    if (!entry) return;
    setIdentityId(entry.identity.id);
    setBusinessId(entry.business.id);
    setBodyHtml((prev) => replaceSignatureBlock(prev, entry.identity.signatureHtml));
  };

  const handleInsertTemplate = (tpl: ReplyTemplate) => {
    if (!subject.trim() && tpl.subject) {
      setSubject(tpl.subject);
    }
    setBodyHtml((prev) => {
      const sigMatch = /<div data-multibiz-sig="1">[\s\S]*?<\/div>/i.exec(prev);
      const sigBlock = sigMatch ? sigMatch[0] : '';
      const withoutSig = prev.replace(/<div data-multibiz-sig="1">[\s\S]*?<\/div>/gi, '').trim();
      const isEmptyDraft =
        !withoutSig || withoutSig === '<p></p>' || withoutSig === '<p><br></p>';
      const combined = isEmptyDraft ? tpl.bodyHtml : `${withoutSig}${tpl.bodyHtml}`;
      return sigBlock ? `${combined}${sigBlock}` : combined;
    });
    setBodyText((prev) => (prev.trim() ? `${prev.trim()}\n\n${tpl.bodyText}` : tpl.bodyText));
  };

  const handleUploadFiles = async (files: File[]) => {
    if (files.length === 0) return;
    setError(null);

    const incomingBytes = files.reduce((sum, f) => sum + f.size, 0);
    if (totalAttachmentBytes + incomingBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
      setError('Total attachment size exceeds the 15 MB limit.');
      return;
    }

    setUploadingCount((c) => c + files.length);
    try {
      let currentDraftId = draftIdRef.current;
      if (!currentDraftId) {
        const created = await api.createDraft({
          businessId,
          identityId,
          threadId: initial.threadId ?? null,
          replyToMessageId: initial.replyToMessageId ?? null,
          mode: initial.mode,
          to: mergeAddresses(toList, toDraft),
          cc: mergeAddresses(ccList, ccDraft),
          bcc: mergeAddresses(bccList, bccDraft),
          subject,
          bodyHtml,
          bodyText,
        });
        currentDraftId = created.id;
        draftIdRef.current = created.id;
        setDraftId(created.id);
      }

      for (const file of files) {
        try {
          const uploaded = await api.uploadDraftAttachment(currentDraftId, file);
          setAttachments((prev) => [...prev, uploaded]);
        } catch (err) {
          setError(err instanceof Error ? err.message : `Failed to upload ${file.name}`);
        } finally {
          setUploadingCount((c) => Math.max(0, c - 1));
        }
      }
    } catch (err) {
      setUploadingCount((c) => Math.max(0, c - files.length));
      setError(err instanceof Error ? err.message : 'Attachment upload failed');
    }
  };

  const handleRemoveAttachment = (attId: string) => {
    setAttachments((prev) => prev.filter((a) => a.id !== attId));
  };

  const handleDiscard = async () => {
    if (draftId) {
      await api.deleteDraft(draftId).catch(() => {});
      onDraftChanged();
    }
    onClose();
  };

  const handleSubmit = useCallback(async () => {
    if (sending) return;
    const to = mergeAddresses(toList, toDraft);
    const cc = mergeAddresses(ccList, ccDraft);
    const bcc = mergeAddresses(bccList, bccDraft);

    if (to.length === 0) {
      setError('Please enter at least one valid recipient email address.');
      toInputRef.current?.focus();
      return;
    }
    if (!businessId || !identityId) {
      setError('Please select a sender identity.');
      return;
    }
    setSending(true);
    setError(null);
    try {
      await onSend(
        {
          draftId,
          businessId,
          identityId,
          threadId: initial.threadId,
          replyToMessageId: initial.replyToMessageId,
          to,
          cc,
          bcc,
          subject: subject.trim() || '(No Subject)',
          bodyHtml,
          bodyText,
          attachmentIds: attachments.map((a) => a.id),
        },
        activeEntry?.identity.email ?? '',
        attachments,
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send email');
    } finally {
      setSending(false);
    }
  }, [
    sending,
    toList,
    toDraft,
    ccList,
    ccDraft,
    bccList,
    bccDraft,
    businessId,
    identityId,
    onSend,
    draftId,
    initial.threadId,
    initial.replyToMessageId,
    subject,
    bodyHtml,
    bodyText,
    attachments,
    activeEntry,
    onClose,
  ]);

  const isReplyMode = initial.mode === 'reply' || initial.mode === 'reply_all';

  return (
    <>
      {/* Subtle scrim only in expanded fullscreen modal mode, just like Gmail */}
      {maximized && !minimized && (
        <div
          onClick={() => setMaximized(false)}
          className="fixed inset-0 z-30 bg-black/35 backdrop-blur-[1px]"
        />
      )}

      <div
        onDragEnter={(e) => {
          if (!e.dataTransfer.types.includes('Files')) return;
          e.preventDefault();
          dragDepthRef.current += 1;
          setIsDraggingFiles(true);
        }}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes('Files')) return;
          e.preventDefault();
        }}
        onDragLeave={(e) => {
          if (!e.dataTransfer.types.includes('Files')) return;
          e.preventDefault();
          dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
          if (dragDepthRef.current === 0) setIsDraggingFiles(false);
        }}
        onDrop={(e) => {
          if (!e.dataTransfer.types.includes('Files')) return;
          e.preventDefault();
          dragDepthRef.current = 0;
          setIsDraggingFiles(false);
          const dropped = Array.from(e.dataTransfer.files ?? []);
          if (dropped.length > 0) {
            if (minimized) setMinimized(false);
            void handleUploadFiles(dropped);
          }
        }}
        className={`fixed z-40 flex flex-col overflow-hidden border border-[var(--hairline)] bg-[var(--surface-canvas)] shadow-[0_12px_40px_rgba(0,0,0,0.18)] transition-[width,height] duration-150 ${
          maximized && !minimized
            ? 'inset-2 rounded-xl sm:inset-8 sm:mx-auto sm:max-w-4xl'
            : minimized
              ? 'right-3 bottom-0 w-64 rounded-t-xl sm:right-6 sm:w-72'
              : 'inset-2 rounded-xl sm:inset-auto sm:right-6 sm:bottom-0 sm:h-[560px] sm:w-[580px] sm:max-w-[calc(100vw-24px)] sm:rounded-t-xl sm:rounded-b-none'
        }`}
      >
        {isDraggingFiles && !minimized && (
          <div className="pointer-events-none absolute inset-0 z-50 flex flex-col items-center justify-center gap-2 rounded-t-xl border-2 border-dashed border-[var(--accent)] bg-[var(--surface-canvas)]/92 backdrop-blur-[1px]">
            <Upload className="h-7 w-7 text-[var(--accent)]" />
            <span className="text-[14px] font-medium text-[var(--ink-primary)]">
              Drop files to attach
            </span>
            <span className="text-[12px] text-[var(--ink-muted)]">
              Up to 15 MB total per message
            </span>
          </div>
        )}
        {/* Gmail-inspired top header bar */}
        <div
          onClick={() => {
            if (minimized) setMinimized(false);
          }}
          className={`flex h-10 shrink-0 items-center justify-between border-b border-[var(--hairline)] bg-[var(--surface-composer-bar)] px-4 select-none ${
            minimized ? 'cursor-pointer' : ''
          }`}
        >
          <div className="flex min-w-0 items-center gap-2">
            {activeEntry && (
              <span
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: activeEntry.business.color }}
                title={activeEntry.business.name}
              />
            )}
            <span className="truncate text-[13px] font-semibold text-[var(--ink-primary)]">
              {subject.trim() || (initial.mode === 'new' ? 'New Message' : 'Reply')}
            </span>
            {savingStatus && !minimized && (
              <span className="shrink-0 text-[11px] text-[var(--ink-muted)]">
                · {savingStatus}
              </span>
            )}
          </div>

          <div
            onClick={(e) => e.stopPropagation()}
            className="flex shrink-0 items-center gap-0.5"
          >
            <button
              type="button"
              onClick={() => setMinimized((v) => !v)}
              className="rounded-md p-1.5 text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)] cursor-pointer"
              title={minimized ? 'Restore' : 'Minimize'}
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                setMinimized(false);
                setMaximized((v) => !v);
              }}
              className="rounded-md p-1.5 text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)] cursor-pointer"
              title={maximized ? 'Exit full screen' : 'Full screen'}
            >
              {maximized ? (
                <Minimize2 className="h-3.5 w-3.5" />
              ) : (
                <Maximize2 className="h-3.5 w-3.5" />
              )}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-md p-1.5 text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)] cursor-pointer"
              title="Save & close"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {!minimized && (
          <>
            {/* Header fields (From / To / Cc / Bcc / Subject) */}
            <div className="divide-y divide-[var(--hairline)] border-b border-[var(--hairline)] text-[13px]">
              {/* From identity selector */}
              <div className="flex min-h-[38px] items-center gap-2 px-4 py-1.5">
                <label
                  htmlFor="composer-from-select"
                  className="w-10 shrink-0 text-[12px] font-medium text-[var(--ink-muted)] select-none"
                >
                  From
                </label>
                <div className="relative flex min-w-0 flex-1 items-center">
                  <select
                    id="composer-from-select"
                    value={identityId}
                    onChange={(e) => handleIdentityChange(e.target.value)}
                    className="w-full appearance-none truncate bg-transparent pr-6 text-[13px] text-[var(--ink-primary)] outline-none cursor-pointer"
                  >
                    {businesses
                      .filter((b) => b.identities.length > 0)
                      .map((biz) => (
                        <optgroup
                          key={biz.id}
                          label={`${biz.name} (${biz.domain})`}
                          className="bg-[var(--surface-canvas)] text-[var(--ink-primary)]"
                        >
                          {biz.identities.map((id) => (
                            <option
                              key={id.id}
                              value={id.id}
                              className="bg-[var(--surface-canvas)] text-[var(--ink-primary)]"
                            >
                              {id.displayName} &lt;{id.email}&gt;
                            </option>
                          ))}
                        </optgroup>
                      ))}
                  </select>
                  <ChevronDown className="pointer-events-none absolute right-0 h-3.5 w-3.5 text-[var(--ink-muted)]" />
                </div>
                {switchedBusiness && (
                  <span className="shrink-0 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-400">
                    Different business
                  </span>
                )}
              </div>

              {/* To recipient chips */}
              <RecipientField
                label="To"
                businessId={businessId}
                recipients={toList}
                onChange={setToList}
                draftText={toDraft}
                onDraftTextChange={setToDraft}
                placeholder="Recipients"
                autoFocus={!isReplyMode && toList.length === 0}
                inputRef={toInputRef}
                rightSlot={
                  (!showCc || !showBcc) && (
                    <>
                      {!showCc && (
                        <button
                          type="button"
                          onClick={() => {
                            setShowCc(true);
                            window.setTimeout(() => ccInputRef.current?.focus(), 0);
                          }}
                          className="text-[12px] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:underline cursor-pointer"
                        >
                          Cc
                        </button>
                      )}
                      {!showBcc && (
                        <button
                          type="button"
                          onClick={() => {
                            setShowBcc(true);
                            window.setTimeout(() => bccInputRef.current?.focus(), 0);
                          }}
                          className="text-[12px] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:underline cursor-pointer"
                        >
                          Bcc
                        </button>
                      )}
                    </>
                  )
                }
              />

              {showCc && (
                <RecipientField
                  label="Cc"
                  businessId={businessId}
                  recipients={ccList}
                  onChange={setCcList}
                  draftText={ccDraft}
                  onDraftTextChange={setCcDraft}
                  placeholder="Add Cc recipients"
                  inputRef={ccInputRef}
                />
              )}

              {showBcc && (
                <RecipientField
                  label="Bcc"
                  businessId={businessId}
                  recipients={bccList}
                  onChange={setBccList}
                  draftText={bccDraft}
                  onDraftTextChange={setBccDraft}
                  placeholder="Add Bcc recipients"
                  inputRef={bccInputRef}
                />
              )}

              {/* Subject */}
              <div className="flex min-h-[38px] items-center px-4 py-1.5">
                <input
                  type="text"
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                      e.preventDefault();
                      void handleSubmit();
                    }
                  }}
                  placeholder="Subject"
                  className="w-full bg-transparent text-[13px] font-medium text-[var(--ink-primary)] outline-none placeholder:font-normal placeholder:text-[var(--ink-muted)]"
                />
              </div>
            </div>

            {/* Body editor + Gmail-style bottom formatting toolbar */}
            <TipTapEditor
              contentHtml={bodyHtml}
              onChange={(html, text) => {
                setBodyHtml(html);
                setBodyText(text);
              }}
              showToolbar={showFormatting}
              autoFocus={isReplyMode}
              onSubmitShortcut={() => void handleSubmit()}
              onPasteFiles={(files) => void handleUploadFiles(files)}
            />

            {/* Attachments list + upload progress + 15 MB meter */}
            {(attachments.length > 0 || uploadingCount > 0) && (
              <div className="border-t border-[var(--hairline)] px-4 py-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {attachments.map((att) => (
                    <span
                      key={att.id}
                      className="inline-flex items-center gap-1.5 rounded-md border border-[var(--hairline)] bg-[var(--surface-sidebar)] py-1 pr-1.5 pl-2.5 text-[12px] text-[var(--ink-primary)]"
                    >
                      <span className="max-w-[170px] truncate font-medium">{att.filename}</span>
                      <span className="tabular-nums text-[11px] text-[var(--ink-muted)]">
                        ({formatBytes(att.sizeBytes)})
                      </span>
                      <button
                        type="button"
                        onClick={() => handleRemoveAttachment(att.id)}
                        className="rounded p-0.5 text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)] cursor-pointer"
                        title="Remove attachment"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                  {uploadingCount > 0 && (
                    <span className="inline-flex items-center gap-1.5 rounded-md border border-[var(--hairline)] bg-[var(--surface-sidebar)] px-2.5 py-1 text-[12px] text-[var(--ink-muted)]">
                      <Loader2 className="h-3 w-3 animate-spin text-[var(--accent)]" />
                      <span>
                        Uploading {uploadingCount} file{uploadingCount > 1 ? 's' : ''}...
                      </span>
                    </span>
                  )}
                </div>
                {attachments.length > 0 && (
                  <div className="mt-1.5 flex items-center justify-between text-[11px] tabular-nums text-[var(--ink-muted)]">
                    <span>
                      {attachments.length} file{attachments.length > 1 ? 's' : ''} attached
                    </span>
                    <span
                      className={
                        totalAttachmentBytes > MAX_TOTAL_ATTACHMENT_BYTES * 0.85
                          ? 'font-medium text-amber-600 dark:text-amber-400'
                          : ''
                      }
                    >
                      {formatBytes(totalAttachmentBytes)} / 15 MB
                    </span>
                  </div>
                )}
              </div>
            )}

            {error && (
              <div className="border-t border-red-500/20 bg-red-500/10 px-4 py-2 text-[12px] text-red-600 dark:text-red-400">
                {error}
              </div>
            )}

            {/* Gmail-style bottom action bar */}
            <div className="flex items-center justify-between border-t border-[var(--hairline)] px-4 py-2.5">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleSubmit()}
                  disabled={sending || uploadingCount > 0}
                  title="Send (Ctrl+Enter)"
                  className="inline-flex h-9 items-center gap-2 rounded-full bg-[var(--accent)] px-5 text-[13px] font-medium text-white shadow-xs transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer"
                >
                  <Send className="h-3.5 w-3.5" />
                  <span>{sending ? 'Sending...' : 'Send'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowFormatting((v) => !v)}
                  className={`ml-1 rounded-md p-2 transition-colors cursor-pointer ${
                    showFormatting
                      ? 'bg-[var(--surface-elevated)] text-[var(--ink-primary)]'
                      : 'text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)]'
                  }`}
                  title="Formatting options"
                >
                  <ALargeSmall className="h-4 w-4" />
                </button>

                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    const files = Array.from(e.target.files ?? []);
                    if (files.length > 0) {
                      void handleUploadFiles(files);
                    }
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="rounded-md p-2 text-[var(--ink-muted)] transition-colors hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)] cursor-pointer"
                  title="Attach files"
                >
                  <Paperclip className="h-4 w-4" />
                </button>

                <TemplatesPopover
                  businessId={businessId}
                  businessName={activeEntry?.business.name ?? 'Workspace'}
                  currentSubject={subject}
                  currentBodyHtml={bodyHtml}
                  currentBodyText={bodyText}
                  onInsert={handleInsertTemplate}
                />
              </div>

              <button
                type="button"
                onClick={() => void handleDiscard()}
                className="rounded-md p-2 text-[var(--ink-muted)] transition-colors hover:bg-[var(--surface-elevated)] hover:text-red-500 cursor-pointer"
                title="Discard draft"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          </>
        )}
      </div>
    </>
  );
}
