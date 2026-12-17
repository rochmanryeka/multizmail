import { useEffect, useRef, useState } from 'react';
import {
  AlertOctagon,
  Archive,
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Code2,
  Copy,
  Download,
  Eye,
  Forward,
  Inbox,
  Mail,
  Paperclip,
  Reply,
  ReplyAll,
  ShieldCheck,
  Star,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AttachmentDTO,
  AuthVerdict,
  BulkThreadAction,
  LabelDTO,
  MessageDTO,
  OriginalMessageDTO,
  ThreadDetailDTO,
} from '@multibiz/shared';
import { api } from '../../lib/api.js';
import {
  formatBytes,
  formatFullDateTime,
  formatRelativeTime,
  getInitials,
} from '../../lib/format.js';
import {
  AttachmentPreviewModal,
  getAttachmentPreviewKind,
} from './AttachmentPreviewModal.js';
import { SandboxedEmailFrame } from './SandboxedEmailFrame.js';

interface ThreadViewProps {
  thread: ThreadDetailDTO | undefined;
  isLoading: boolean;
  allLabels: LabelDTO[];
  darkMode: boolean;
  showBackButton: boolean;
  onBack: () => void;
  onBulkAction: (threadIds: string[], action: BulkThreadAction, labelId?: string) => void;
  onConfirmDeleteForever: (threadIds: string[]) => void;
  onNotify: (message: string) => void;
  onReply: (message: MessageDTO, mode: 'reply' | 'reply_all' | 'forward') => void;
}

function authBadgeClass(verdict: AuthVerdict): string {
  if (verdict === 'pass') {
    return 'text-emerald-700 bg-emerald-500/10 border-emerald-500/20 dark:text-emerald-400';
  }
  if (verdict === 'fail' || verdict === 'softfail') {
    return 'text-red-700 bg-red-500/10 border-red-500/20 dark:text-red-400';
  }
  return 'text-[var(--ink-muted)] bg-[var(--surface-elevated)] border-[var(--hairline)]';
}

export function ThreadView(props: ThreadViewProps) {
  const {
    thread,
    isLoading,
    allLabels,
    darkMode,
    showBackButton,
    onBack,
    onBulkAction,
    onConfirmDeleteForever,
    onNotify,
    onReply,
  } = props;

  const [expandedOverrides, setExpandedOverrides] = useState<Record<string, boolean>>({});
  const [labelMenuOpen, setLabelMenuOpen] = useState(false);
  const [originalModal, setOriginalModal] = useState<OriginalMessageDTO | null>(null);
  const [loadingOriginal, setLoadingOriginal] = useState(false);
  const [previewState, setPreviewState] = useState<{
    items: AttachmentDTO[];
    index: number;
  } | null>(null);
  const labelMenuRef = useRef<HTMLDivElement | null>(null);

  // Reset per-thread UI state when switching conversations
  useEffect(() => {
    setExpandedOverrides({});
    setLabelMenuOpen(false);
    setPreviewState(null);
  }, [thread?.id]);

  // Dismiss label dropdown on outside click
  useEffect(() => {
    if (!labelMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (labelMenuRef.current && !labelMenuRef.current.contains(e.target as Node)) {
        setLabelMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [labelMenuOpen]);

  // Close Show Original modal on Escape
  useEffect(() => {
    if (!originalModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOriginalModal(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [originalModal]);

  if (isLoading) {
    return (
      <main
        className="flex h-full min-w-0 flex-1 flex-col bg-[var(--surface-canvas)]"
        aria-label="Loading conversation"
      >
        <div className="flex h-12 shrink-0 items-center gap-2 border-b border-[var(--hairline)] px-4">
          <div className="h-7 w-7 animate-pulse rounded-full bg-black/8 dark:bg-white/10" />
          <div className="h-7 w-7 animate-pulse rounded-full bg-black/8 dark:bg-white/10" />
          <div className="h-7 w-7 animate-pulse rounded-full bg-black/8 dark:bg-white/10" />
        </div>
        <div className="space-y-6 p-8 animate-pulse">
          <div className="h-7 w-2/3 rounded bg-black/8 dark:bg-white/10" />
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-full bg-black/8 dark:bg-white/10" />
            <div className="space-y-2">
              <div className="h-3.5 w-48 rounded bg-black/8 dark:bg-white/10" />
              <div className="h-3 w-32 rounded bg-black/6 dark:bg-white/8" />
            </div>
          </div>
          <div className="space-y-2.5 pl-[52px]">
            <div className="h-3.5 w-full rounded bg-black/6 dark:bg-white/8" />
            <div className="h-3.5 w-11/12 rounded bg-black/6 dark:bg-white/8" />
            <div className="h-3.5 w-4/5 rounded bg-black/6 dark:bg-white/8" />
            <div className="h-3.5 w-3/5 rounded bg-black/6 dark:bg-white/8" />
          </div>
        </div>
      </main>
    );
  }

  if (!thread) {
    return (
      <main className="flex flex-1 flex-col items-center justify-center gap-2 bg-[var(--surface-canvas)] px-6 text-center">
        <div className="text-[15px] font-medium text-[var(--ink-secondary)]">
          No conversation selected
        </div>
        <p className="text-[13px] text-[var(--ink-muted)]">
          Select an email from the list or press{' '}
          <kbd className="rounded border border-[var(--hairline)] bg-[var(--surface-shell)] px-1.5 py-0.5 font-mono text-[11px]">
            c
          </kbd>{' '}
          to compose.
        </p>
      </main>
    );
  }

  const lastMessage = thread.messages[thread.messages.length - 1];
  const appliedLabelIds = new Set(thread.labels.map((l) => l.id));

  const isExpanded = (msg: MessageDTO, idx: number) => {
    const override = expandedOverrides[msg.id];
    if (override !== undefined) return override;
    return idx === thread.messages.length - 1 || !msg.isRead;
  };

  const toggleExpand = (msg: MessageDTO, idx: number) => {
    const currentlyExpanded = isExpanded(msg, idx);
    setExpandedOverrides((prev) => ({
      ...prev,
      [msg.id]: !currentlyExpanded,
    }));
  };

  const allExpanded =
    thread.messages.length > 0 && thread.messages.every((m, idx) => isExpanded(m, idx));

  const toggleExpandAll = () => {
    const nextVal = !allExpanded;
    const nextMap: Record<string, boolean> = {};
    for (let i = 0; i < thread.messages.length; i++) {
      const m = thread.messages[i]!;
      // When collapsing all, keep the latest message open just like Gmail
      nextMap[m.id] = nextVal ? true : i === thread.messages.length - 1;
    }
    setExpandedOverrides(nextMap);
  };

  const isInTrashOrSpam = thread.folder === 'trash' || thread.folder === 'spam';
  const handleDeleteClick = () => {
    if (isInTrashOrSpam) {
      onConfirmDeleteForever([thread.id]);
    } else {
      onBulkAction([thread.id], 'trash');
    }
  };

  const handleShowOriginal = async (messageId: string) => {
    setLoadingOriginal(true);
    try {
      const data = await api.getOriginalMessage(messageId);
      setOriginalModal(data);
    } finally {
      setLoadingOriginal(false);
    }
  };

  const handleCopyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onNotify(label);
    } catch {
      onNotify('Could not copy to clipboard');
    }
  };

  const handleDownloadRawEml = (orig: OriginalMessageDTO) => {
    const blob = new Blob([orig.rawEml], { type: 'message/rfc822' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `message-${orig.messageId}.eml`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <main className="flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-[var(--surface-canvas)]">
      {/* Gmail Top Thread Action Bar */}
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-[var(--hairline)] px-4">
        <div className="flex items-center gap-1">
          {showBackButton && (
            <button
              type="button"
              onClick={onBack}
              className="mr-2 flex h-9 w-9 items-center justify-center rounded-full text-[var(--ink-secondary)] hover:bg-black/6 dark:hover:bg-white/10 cursor-pointer"
              title="Back to inbox"
            >
              <ArrowLeft className="h-[18px] w-[18px]" strokeWidth={1.85} />
            </button>
          )}
          {isInTrashOrSpam ? (
            <button
              type="button"
              onClick={() => onBulkAction([thread.id], 'inbox')}
              className="flex h-9 w-9 items-center justify-center rounded-full text-[var(--ink-secondary)] hover:bg-black/6 dark:hover:bg-white/10 cursor-pointer"
              title="Move to Inbox"
            >
              <Inbox className="h-[18px] w-[18px]" strokeWidth={1.75} />
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => onBulkAction([thread.id], 'archive')}
                className="flex h-9 w-9 items-center justify-center rounded-full text-[var(--ink-secondary)] hover:bg-black/6 dark:hover:bg-white/10 cursor-pointer"
                title="Archive (e)"
              >
                <Archive className="h-[18px] w-[18px]" strokeWidth={1.75} />
              </button>
              <button
                type="button"
                onClick={() => onBulkAction([thread.id], 'spam')}
                className="flex h-9 w-9 items-center justify-center rounded-full text-[var(--ink-secondary)] hover:bg-black/6 dark:hover:bg-white/10 cursor-pointer"
                title="Report spam"
              >
                <AlertOctagon className="h-[18px] w-[18px]" strokeWidth={1.75} />
              </button>
            </>
          )}
          <button
            type="button"
            onClick={handleDeleteClick}
            className={`flex h-9 w-9 items-center justify-center rounded-full hover:bg-black/6 dark:hover:bg-white/10 cursor-pointer ${
              isInTrashOrSpam ? 'text-red-600 dark:text-red-400' : 'text-[var(--ink-secondary)]'
            }`}
            title={isInTrashOrSpam ? 'Delete forever' : 'Delete (#)'}
          >
            <Trash2 className="h-[18px] w-[18px]" strokeWidth={1.75} />
          </button>

          <span className="mx-1.5 h-5 w-px bg-[var(--hairline)]" />

          <button
            type="button"
            onClick={() => {
              onBulkAction([thread.id], 'unread');
              if (showBackButton) onBack();
            }}
            className="flex h-9 w-9 items-center justify-center rounded-full text-[var(--ink-secondary)] hover:bg-black/6 dark:hover:bg-white/10 cursor-pointer"
            title="Mark as unread (Shift+U)"
          >
            <Mail className="h-[18px] w-[18px]" strokeWidth={1.75} />
          </button>

          <button
            type="button"
            onClick={() => onBulkAction([thread.id], thread.isStarred ? 'unstar' : 'star')}
            className={`flex h-9 w-9 items-center justify-center rounded-full hover:bg-black/6 dark:hover:bg-white/10 cursor-pointer ${
              thread.isStarred ? 'text-amber-500' : 'text-[var(--ink-secondary)]'
            }`}
            title="Star (s)"
          >
            <Star
              className="h-[18px] w-[18px]"
              strokeWidth={1.75}
              fill={thread.isStarred ? 'currentColor' : 'none'}
            />
          </button>

          {/* Label dropdown */}
          <div ref={labelMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setLabelMenuOpen((v) => !v)}
              className="flex h-9 w-9 items-center justify-center rounded-full text-[var(--ink-secondary)] hover:bg-black/6 dark:hover:bg-white/10 cursor-pointer"
              title="Labels"
            >
              <Tag className="h-[18px] w-[18px]" strokeWidth={1.75} />
            </button>
            {labelMenuOpen && (
              <div className="absolute left-0 z-20 mt-1 w-48 rounded-xl border border-[var(--hairline)] bg-[var(--surface-canvas)] p-1.5 shadow-xl">
                {allLabels.length === 0 ? (
                  <div className="px-2.5 py-2 text-[12px] text-[var(--ink-muted)]">
                    No labels created yet
                  </div>
                ) : (
                  allLabels.map((lbl) => {
                    const has = appliedLabelIds.has(lbl.id);
                    return (
                      <button
                        key={lbl.id}
                        type="button"
                        onClick={() => {
                          onBulkAction(
                            [thread.id],
                            has ? 'remove_label' : 'add_label',
                            lbl.id,
                          );
                          setLabelMenuOpen(false);
                        }}
                        className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-[13px] text-[var(--ink-primary)] hover:bg-[var(--surface-elevated)] cursor-pointer"
                      >
                        <span className="flex items-center gap-2">
                          <span
                            className="h-2.5 w-2.5 rounded-full"
                            style={{ backgroundColor: lbl.color }}
                          />
                          <span>{lbl.name}</span>
                        </span>
                        {has && <span className="text-[12px] font-bold text-[var(--accent)]">✓</span>}
                      </button>
                    );
                  })
                )}
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2">
          {thread.messages.length > 1 && (
            <button
              type="button"
              onClick={toggleExpandAll}
              className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--ink-secondary)] hover:bg-black/6 dark:hover:bg-white/10 cursor-pointer"
              title={allExpanded ? 'Collapse older messages' : 'Expand all messages'}
            >
              {allExpanded ? (
                <ChevronsDownUp className="h-4 w-4" strokeWidth={1.75} />
              ) : (
                <ChevronsUpDown className="h-4 w-4" strokeWidth={1.75} />
              )}
            </button>
          )}
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--hairline)] bg-[var(--surface-shell)] px-3 py-1 text-[12px] font-medium text-[var(--ink-secondary)]">
            <span
              className="h-2 w-2 rounded-full"
              style={{ backgroundColor: thread.businessColor }}
            />
            {thread.businessName}
          </span>
        </div>
      </div>

      {/* Scrollable Gmail Conversation Canvas */}
      <div className="flex-1 overflow-y-auto px-4 py-4 sm:px-8 sm:py-5">
        {/* Gmail Subject Header */}
        <div className="mb-5 flex flex-wrap items-center gap-2 sm:mb-6 sm:gap-2.5 sm:pl-12">
          <h1 className="text-[18px] font-normal tracking-tight text-[var(--ink-primary)] sm:text-[22px]">
            {thread.subject}
          </h1>
          <span className="rounded bg-black/6 px-2 py-0.5 text-[11px] font-medium text-[var(--ink-secondary)] capitalize dark:bg-white/10">
            {thread.folder}
          </span>
          {thread.labels.map((l) => (
            <span
              key={l.id}
              className="rounded px-2 py-0.5 text-[11px] font-medium text-white"
              style={{ backgroundColor: l.color }}
            >
              {l.name}
            </span>
          ))}
        </div>

        {/* Messages Flow (Flush Gmail Dividers, Zero Box-Inside-Box Clutter) */}
        <div className="divide-y divide-[var(--hairline)]">
          {thread.messages.map((msg, idx) => {
            const expanded = isExpanded(msg, idx);
            const nonInlineAttachments = msg.attachments.filter((a) => !a.isInline);
            const previewableAttachments = nonInlineAttachments.filter(
              (a) => getAttachmentPreviewKind(a) !== null,
            );

            return (
              <article key={msg.id} className="py-4 first:pt-0">
                {/* Message header */}
                <div
                  onClick={() => toggleExpand(msg, idx)}
                  className="flex cursor-pointer items-start justify-between gap-3"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <div
                      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[13px] font-semibold text-white"
                      style={{
                        backgroundColor:
                          msg.direction === 'outbound' ? thread.businessColor : '#5f6368',
                      }}
                    >
                      {getInitials(msg.from.name || msg.from.address)}
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-baseline gap-1.5">
                        <span className="truncate text-[14px] font-semibold text-[var(--ink-primary)]">
                          {msg.from.name || msg.from.address}
                        </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleCopyText(
                              msg.from.address,
                              `Copied ${msg.from.address}`,
                            );
                          }}
                          title="Click to copy email address"
                          className="truncate rounded px-1 text-[12px] text-[var(--ink-muted)] transition-colors hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)] cursor-pointer"
                        >
                          &lt;{msg.from.address}&gt;
                        </button>
                        {msg.direction === 'outbound' && (
                          <span className="rounded bg-[var(--surface-elevated)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--ink-secondary)]">
                            Sent
                          </span>
                        )}
                      </div>
                      <div className="truncate text-[12px] text-[var(--ink-muted)]">
                        to {msg.to.map((r) => r.address).join(', ') || 'undisclosed'}
                        {msg.cc.length > 0 && ` · cc ${msg.cc.map((r) => r.address).join(', ')}`}
                      </div>
                    </div>
                  </div>

                  <div
                    className="flex shrink-0 items-center gap-1"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <span
                      title={formatFullDateTime(msg.sentAt)}
                      className="mr-1 tabular-nums text-[12px] text-[var(--ink-muted)]"
                    >
                      {formatRelativeTime(msg.sentAt)}
                    </span>
                    <button
                      type="button"
                      onClick={() => onReply(msg, 'reply')}
                      className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--ink-muted)] hover:bg-black/6 hover:text-[var(--ink-primary)] dark:hover:bg-white/10 cursor-pointer"
                      title="Reply"
                    >
                      <Reply className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleShowOriginal(msg.id)}
                      disabled={loadingOriginal}
                      className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--ink-muted)] hover:bg-black/6 hover:text-[var(--ink-primary)] dark:hover:bg-white/10 cursor-pointer"
                      title="Show original (.eml)"
                    >
                      <Code2 className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleExpand(msg, idx)}
                      className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--ink-muted)] hover:bg-black/6 dark:hover:bg-white/10 cursor-pointer"
                      title={expanded ? 'Collapse' : 'Expand'}
                    >
                      {expanded ? (
                        <ChevronDown className="h-4 w-4" />
                      ) : (
                        <ChevronRight className="h-4 w-4" />
                      )}
                    </button>
                  </div>
                </div>

                {/* Message body aligned with sender text (Gmail 52px indent on desktop, flush on mobile) */}
                {expanded && (
                  <div className="mt-3 pl-0 sm:pl-[52px]">
                    {/* Compact inbound SPF/DKIM/DMARC verification strip */}
                    {msg.direction === 'inbound' && (
                      <div className="mb-3 flex flex-wrap items-center gap-1.5 text-[11px]">
                        <ShieldCheck className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                        <span
                          className={`rounded-full border px-2 py-0.5 font-mono text-[10px] uppercase ${authBadgeClass(
                            msg.authResults.spf,
                          )}`}
                        >
                          SPF {msg.authResults.spf}
                        </span>
                        <span
                          className={`rounded-full border px-2 py-0.5 font-mono text-[10px] uppercase ${authBadgeClass(
                            msg.authResults.dkim,
                          )}`}
                        >
                          DKIM {msg.authResults.dkim}
                        </span>
                        <span
                          className={`rounded-full border px-2 py-0.5 font-mono text-[10px] uppercase ${authBadgeClass(
                            msg.authResults.dmarc,
                          )}`}
                        >
                          DMARC {msg.authResults.dmarc}
                        </span>
                      </div>
                    )}

                    {/* Sandboxed email content */}
                    <SandboxedEmailFrame
                      html={msg.bodyHtml}
                      text={msg.bodyText}
                      attachments={msg.attachments}
                      darkMode={darkMode}
                    />

                    {/* Attachments */}
                    {nonInlineAttachments.length > 0 && (
                      <div className="mt-4 border-t border-[var(--hairline)] pt-3">
                        <div className="mb-2 flex items-center gap-1.5 text-[12px] font-medium text-[var(--ink-secondary)]">
                          <Paperclip className="h-3.5 w-3.5" />
                          <span>
                            {nonInlineAttachments.length} Attachment
                            {nonInlineAttachments.length > 1 ? 's' : ''}
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {nonInlineAttachments.map((att) => {
                            const previewKind = getAttachmentPreviewKind(att);
                            const previewIndex = previewableAttachments.findIndex(
                              (p) => p.id === att.id,
                            );

                            return (
                              <div
                                key={att.id}
                                className="flex items-center gap-1 rounded-xl border border-[var(--hairline)] bg-[var(--surface-shell)] pr-1.5 text-[12px] text-[var(--ink-primary)] transition-colors hover:border-[var(--accent)]"
                              >
                                {previewKind ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setPreviewState({
                                        items: previewableAttachments,
                                        index: Math.max(0, previewIndex),
                                      })
                                    }
                                    className="flex items-center gap-2 py-2 pr-1.5 pl-3 text-left cursor-pointer"
                                    title={`Preview ${att.filename}`}
                                  >
                                    <Eye className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                                    <span className="max-w-[180px] truncate font-medium">
                                      {att.filename}
                                    </span>
                                    <span className="tabular-nums text-[11px] text-[var(--ink-muted)]">
                                      {formatBytes(att.sizeBytes)}
                                    </span>
                                  </button>
                                ) : (
                                  <a
                                    href={att.downloadUrl}
                                    download={att.filename}
                                    className="flex items-center gap-2 py-2 pr-1.5 pl-3"
                                  >
                                    <span className="max-w-[180px] truncate font-medium">
                                      {att.filename}
                                    </span>
                                    <span className="tabular-nums text-[11px] text-[var(--ink-muted)]">
                                      {formatBytes(att.sizeBytes)}
                                    </span>
                                  </a>
                                )}
                                <a
                                  href={att.downloadUrl}
                                  download={att.filename}
                                  title={`Download ${att.filename}`}
                                  aria-label={`Download ${att.filename}`}
                                  className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)]"
                                >
                                  <Download className="h-3.5 w-3.5" />
                                </a>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>

        {/* Iconic Gmail Pill Reply / Reply All / Forward Buttons */}
        {lastMessage && (
          <div className="mt-6 flex flex-wrap items-center gap-2.5 pl-0 sm:pl-[52px]">
            <button
              type="button"
              onClick={() => onReply(lastMessage, 'reply')}
              className="inline-flex h-9 items-center gap-2 rounded-full border border-[var(--hairline)] bg-[var(--surface-canvas)] px-5 text-[13px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)] cursor-pointer"
            >
              <Reply className="h-4 w-4" strokeWidth={1.75} />
              <span>Reply</span>
            </button>
            <button
              type="button"
              onClick={() => onReply(lastMessage, 'reply_all')}
              className="inline-flex h-9 items-center gap-2 rounded-full border border-[var(--hairline)] bg-[var(--surface-canvas)] px-5 text-[13px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)] cursor-pointer"
            >
              <ReplyAll className="h-4 w-4" strokeWidth={1.75} />
              <span>Reply all</span>
            </button>
            <button
              type="button"
              onClick={() => onReply(lastMessage, 'forward')}
              className="inline-flex h-9 items-center gap-2 rounded-full border border-[var(--hairline)] bg-[var(--surface-canvas)] px-5 text-[13px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)] cursor-pointer"
            >
              <Forward className="h-4 w-4" strokeWidth={1.75} />
              <span>Forward</span>
            </button>
          </div>
        )}
      </div>

      {/* Attachment Lightbox Preview Modal */}
      {previewState && (
        <AttachmentPreviewModal
          attachments={previewState.items}
          activeIndex={previewState.index}
          onChangeIndex={(index) =>
            setPreviewState((prev) => (prev ? { ...prev, index } : null))
          }
          onClose={() => setPreviewState(null)}
        />
      )}

      {/* Show Original modal */}
      {originalModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setOriginalModal(null)}
        >
          <div
            className="flex max-h-[85vh] w-full max-w-3xl flex-col rounded-2xl border border-[var(--hairline)] bg-[var(--surface-canvas)] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--hairline)] px-5 py-3.5">
              <div className="flex items-center gap-2.5">
                <h3 className="text-[15px] font-medium text-[var(--ink-primary)]">
                  Original Message (.eml)
                </h3>
                <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                  SPF={originalModal.authResults.spf} · DKIM={originalModal.authResults.dkim} ·
                  DMARC={originalModal.authResults.dmarc}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                {originalModal.rawEml && (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        void handleCopyText(originalModal.rawEml, 'Copied raw .eml to clipboard')
                      }
                      className="inline-flex h-7 items-center gap-1 rounded-full border border-[var(--hairline)] px-2.5 text-[11px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)] cursor-pointer"
                    >
                      <Copy className="h-3 w-3" />
                      <span>Copy raw</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDownloadRawEml(originalModal)}
                      className="inline-flex h-7 items-center gap-1 rounded-full border border-[var(--hairline)] px-2.5 text-[11px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)] cursor-pointer"
                    >
                      <Download className="h-3 w-3" />
                      <span>Download .eml</span>
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => setOriginalModal(null)}
                  className="rounded-full p-1.5 text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <pre className="flex-1 overflow-auto p-5 font-mono text-[11px] leading-relaxed text-[var(--ink-primary)]">
              {originalModal.rawEml || '(Raw .eml not found)'}
            </pre>
          </div>
        </div>
      )}
    </main>
  );
}
