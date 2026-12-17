import {
  AlertOctagon,
  Archive,
  Inbox,
  Mail,
  MailOpen,
  Paperclip,
  RefreshCw,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import type { BulkThreadAction, DraftDTO, ThreadSummaryDTO } from '@multibiz/shared';
import { formatRelativeTime } from '../../lib/format.js';

interface ThreadListProps {
  threads: ThreadSummaryDTO[];
  totalThreadsCount: number;
  currentFolder: string;
  drafts: DraftDTO[];
  isDraftsFolder: boolean;
  isLoading: boolean;
  isRefreshing: boolean;
  onRefresh: () => void;
  isUnifiedMode: boolean;
  activeBusinessName: string | null;
  activeBusinessColor: string | null;
  onClearBusinessFilter: () => void;
  selectedThreadId: string | null;
  checkedIds: Set<string>;
  onToggleCheck: (id: string) => void;
  onToggleCheckAll: () => void;
  onSelectThread: (id: string) => void;
  onOpenDraft: (draft: DraftDTO) => void;
  onBulkAction: (threadIds: string[], action: BulkThreadAction) => void;
  fullWidth: boolean;
}

export function ThreadList(props: ThreadListProps) {
  const {
    threads,
    totalThreadsCount,
    currentFolder,
    drafts,
    isDraftsFolder,
    isLoading,
    isRefreshing,
    onRefresh,
    isUnifiedMode,
    activeBusinessName,
    activeBusinessColor,
    onClearBusinessFilter,
    selectedThreadId,
    checkedIds,
    onToggleCheck,
    onToggleCheckAll,
    onSelectThread,
    onOpenDraft,
    onBulkAction,
    fullWidth,
  } = props;

  const selectedArray = [...checkedIds];
  const allChecked = threads.length > 0 && threads.every((t) => checkedIds.has(t.id));
  const isInTrashOrSpam = currentFolder === 'trash' || currentFolder === 'spam';
  const totalCount = isDraftsFolder ? drafts.length : totalThreadsCount;

  const handleDeleteThreads = (ids: string[]) => {
    if (isInTrashOrSpam) {
      if (
        !window.confirm(
          `Permanently delete ${ids.length} conversation${ids.length > 1 ? 's' : ''}? This cannot be undone.`,
        )
      ) {
        return;
      }
      onBulkAction(ids, 'delete_forever');
    } else {
      onBulkAction(ids, 'trash');
    }
  };

  return (
    <section
      className={`flex h-full flex-col bg-[var(--surface-list)] ${
        fullWidth ? 'min-w-0 flex-1' : 'w-[380px] shrink-0 border-r border-[var(--hairline)]'
      }`}
    >
      {/* Gmail Inbox Action Toolbar */}
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-[var(--hairline)] px-4">
        <div className="flex items-center gap-1.5">
          {!isDraftsFolder && (
            <label
              className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              title="Select all"
            >
              <input
                type="checkbox"
                checked={allChecked}
                onChange={onToggleCheckAll}
                aria-label="Select all threads"
                className="h-4 w-4 rounded border-[var(--hairline)] accent-[var(--accent)] cursor-pointer"
              />
            </label>
          )}

          {selectedArray.length > 0 ? (
            <div className="flex items-center gap-0.5">
              {isInTrashOrSpam ? (
                <button
                  type="button"
                  onClick={() => onBulkAction(selectedArray, 'inbox')}
                  className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--ink-secondary)] hover:bg-black/6 dark:hover:bg-white/10 cursor-pointer"
                  title="Move to Inbox"
                >
                  <Inbox className="h-[17px] w-[17px]" strokeWidth={1.75} />
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => onBulkAction(selectedArray, 'archive')}
                    className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--ink-secondary)] hover:bg-black/6 dark:hover:bg-white/10 cursor-pointer"
                    title="Archive (e)"
                  >
                    <Archive className="h-[17px] w-[17px]" strokeWidth={1.75} />
                  </button>
                  <button
                    type="button"
                    onClick={() => onBulkAction(selectedArray, 'spam')}
                    className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--ink-secondary)] hover:bg-black/6 dark:hover:bg-white/10 cursor-pointer"
                    title="Report spam"
                  >
                    <AlertOctagon className="h-[17px] w-[17px]" strokeWidth={1.75} />
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => handleDeleteThreads(selectedArray)}
                className={`flex h-8 w-8 items-center justify-center rounded-full hover:bg-black/6 dark:hover:bg-white/10 cursor-pointer ${
                  isInTrashOrSpam ? 'text-red-600 dark:text-red-400' : 'text-[var(--ink-secondary)]'
                }`}
                title={isInTrashOrSpam ? 'Delete forever' : 'Delete (#)'}
              >
                <Trash2 className="h-[17px] w-[17px]" strokeWidth={1.75} />
              </button>
              <span className="mx-1 h-4 w-px bg-[var(--hairline)]" />
              <button
                type="button"
                onClick={() => onBulkAction(selectedArray, 'read')}
                className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--ink-secondary)] hover:bg-black/6 dark:hover:bg-white/10 cursor-pointer"
                title="Mark as read"
              >
                <MailOpen className="h-[17px] w-[17px]" strokeWidth={1.75} />
              </button>
              <button
                type="button"
                onClick={() => onBulkAction(selectedArray, 'unread')}
                className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--ink-secondary)] hover:bg-black/6 dark:hover:bg-white/10 cursor-pointer"
                title="Mark as unread"
              >
                <Mail className="h-[17px] w-[17px]" strokeWidth={1.75} />
              </button>
              <span className="ml-2 tabular-nums text-[12px] font-medium text-[var(--ink-muted)]">
                {selectedArray.length} selected
              </span>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onRefresh}
                disabled={isRefreshing}
                className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--ink-secondary)] hover:bg-black/6 disabled:opacity-50 dark:hover:bg-white/10 cursor-pointer"
                title="Refresh"
              >
                <RefreshCw
                  className={`h-[16px] w-[16px] ${isRefreshing ? 'animate-spin' : ''}`}
                  strokeWidth={1.85}
                />
              </button>

              {activeBusinessName && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--hairline)] bg-[var(--surface-shell)] py-0.5 pr-1.5 pl-2.5 text-[12px] font-medium text-[var(--ink-secondary)]">
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: activeBusinessColor ?? 'var(--accent)' }}
                  />
                  <span>{activeBusinessName}</span>
                  <button
                    type="button"
                    onClick={onClearBusinessFilter}
                    className="rounded-full p-0.5 text-[var(--ink-muted)] hover:bg-black/8 hover:text-[var(--ink-primary)] cursor-pointer"
                    title="Show All Businesses"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              )}
            </div>
          )}
        </div>

        <span className="tabular-nums text-[12px] text-[var(--ink-muted)]">
          {totalCount === 0
            ? '0 messages'
            : isDraftsFolder
              ? `1–${drafts.length} of ${drafts.length}`
              : `1–${threads.length} of ${totalThreadsCount}`}
        </span>
      </div>

      {/* Email Rows */}
      <div className="flex-1 overflow-y-auto divide-y divide-[var(--hairline)]">
        {isLoading ? (
          <div className="p-10 text-center text-[13px] text-[var(--ink-muted)]">Loading...</div>
        ) : isDraftsFolder ? (
          drafts.length === 0 ? (
            <div className="p-12 text-center text-[14px] text-[var(--ink-muted)]">
              You don&apos;t have any saved drafts.
            </div>
          ) : (
            drafts.map((draft) => (
              <div
                key={draft.id}
                onClick={() => onOpenDraft(draft)}
                className="flex cursor-pointer items-center gap-3 px-4 py-2.5 text-[14px] transition-shadow hover:z-10 hover:shadow-[inset_1px_0_0_#dadce0,inset_-1px_0_0_#dadce0,0_1px_2px_0_rgba(60,64,67,0.2)]"
              >
                <span className="w-40 shrink-0 truncate font-medium text-red-600 dark:text-red-400">
                  Draft
                </span>
                <div className="min-w-0 flex-1 truncate">
                  <span className="font-medium text-[var(--ink-primary)]">
                    {draft.subject || '(no subject)'}
                  </span>
                  <span className="text-[var(--ink-muted)]">
                    {' '}
                    — To: {draft.to.map((r) => r.address).join(', ') || '(no recipients)'}
                  </span>
                </div>
                <span className="shrink-0 tabular-nums text-[12px] text-[var(--ink-muted)]">
                  {formatRelativeTime(draft.updatedAt)}
                </span>
              </div>
            ))
          )
        ) : threads.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-1.5 p-14 text-center">
            <div className="text-[14px] font-medium text-[var(--ink-secondary)]">
              Nothing in this view
            </div>
            <p className="text-[12px] text-[var(--ink-muted)]">
              Messages matching this folder and workspace will appear here.
            </p>
          </div>
        ) : (
          threads.map((thread) => {
            const isSelected = selectedThreadId === thread.id;
            const isUnread = thread.unreadCount > 0;
            const isChecked = checkedIds.has(thread.id);
            const senderLabel =
              thread.participants
                .map((p) => p.name || p.address.split('@')[0])
                .slice(0, 2)
                .join(', ') || 'Unknown';

            const rowSurface = isSelected || isChecked
              ? 'bg-[var(--surface-row-selected)]'
              : isUnread
                ? 'bg-[var(--surface-canvas)]'
                : 'bg-[var(--surface-row-read)]';

            /* === CLASSIC GMAIL SINGLE-LINE ROW === */
            if (fullWidth) {
              return (
                <div
                  key={thread.id}
                  onClick={() => onSelectThread(thread.id)}
                  className={`group relative flex h-[42px] cursor-pointer items-center gap-2.5 px-4 transition-shadow hover:z-10 hover:shadow-[inset_1px_0_0_rgba(100,121,143,0.18),inset_-1px_0_0_rgba(100,121,143,0.18),0_1px_2px_0_rgba(60,64,67,0.22)] ${rowSurface}`}
                >
                  {/* Checkbox + Star */}
                  <div
                    className="flex shrink-0 items-center gap-1"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <label className="flex h-7 w-7 items-center justify-center rounded-full hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => onToggleCheck(thread.id)}
                        aria-label={`Select ${thread.subject}`}
                        className="h-4 w-4 rounded border-[var(--hairline)] accent-[var(--accent)] cursor-pointer"
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() =>
                        onBulkAction([thread.id], thread.isStarred ? 'unstar' : 'star')
                      }
                      className={`flex h-7 w-7 items-center justify-center rounded-full hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer ${
                        thread.isStarred
                          ? 'text-amber-500'
                          : 'text-[var(--ink-muted)]/55 hover:text-amber-500'
                      }`}
                      title={thread.isStarred ? 'Starred' : 'Not starred'}
                    >
                      <Star
                        className="h-4 w-4"
                        strokeWidth={1.75}
                        fill={thread.isStarred ? 'currentColor' : 'none'}
                      />
                    </button>
                  </div>

                  {/* Sender column */}
                  <div className="flex w-[196px] shrink-0 items-center gap-1.5 truncate">
                    <span
                      className={`truncate text-[14px] ${
                        isUnread
                          ? 'font-bold text-[var(--ink-primary)]'
                          : 'font-normal text-[var(--ink-primary)]'
                      }`}
                    >
                      {senderLabel}
                    </span>
                    {thread.messageCount > 1 && (
                      <span className="shrink-0 tabular-nums text-[12px] text-[var(--ink-muted)]">
                        {thread.messageCount}
                      </span>
                    )}
                  </div>

                  {/* Business badge + Labels + Subject — Snippet */}
                  <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
                    {isUnifiedMode && (
                      <span className="inline-flex shrink-0 items-center gap-1 rounded bg-black/5 px-1.5 py-0.5 text-[11px] font-medium text-[var(--ink-secondary)] dark:bg-white/10">
                        <span
                          className="h-1.5 w-1.5 rounded-full"
                          style={{ backgroundColor: thread.businessColor }}
                        />
                        {thread.businessName}
                      </span>
                    )}

                    {thread.labels.map((l) => (
                      <span
                        key={l.id}
                        className="shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium text-white"
                        style={{ backgroundColor: l.color }}
                      >
                        {l.name}
                      </span>
                    ))}

                    <div className="min-w-0 flex-1 truncate text-[14px]">
                      <span
                        className={
                          isUnread
                            ? 'font-bold text-[var(--ink-primary)]'
                            : 'font-normal text-[var(--ink-primary)]'
                        }
                      >
                        {thread.subject}
                      </span>
                      {thread.snippet && (
                        <span className="font-normal text-[var(--ink-muted)]">
                          {' '}
                          — {thread.snippet}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Right: Attachment + Date (swaps to Gmail Hover Action Icons) */}
                  <div className="flex shrink-0 items-center justify-end pl-2">
                    <div className="flex items-center gap-2 group-hover:hidden">
                      {thread.hasAttachments && (
                        <Paperclip className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                      )}
                      <span
                        className={`tabular-nums text-[12px] ${
                          isUnread
                            ? 'font-bold text-[var(--ink-primary)]'
                            : 'font-normal text-[var(--ink-muted)]'
                        }`}
                      >
                        {formatRelativeTime(thread.lastMessageAt)}
                      </span>
                    </div>

                    <div
                      className="hidden items-center gap-0.5 group-hover:flex"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        onClick={() => onBulkAction([thread.id], 'archive')}
                        className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--ink-secondary)] hover:bg-black/8 dark:hover:bg-white/12 cursor-pointer"
                        title="Archive (e)"
                      >
                        <Archive className="h-4 w-4" strokeWidth={1.75} />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteThreads([thread.id])}
                        className={`flex h-8 w-8 items-center justify-center rounded-full hover:bg-black/8 dark:hover:bg-white/12 cursor-pointer ${
                          isInTrashOrSpam ? 'text-red-600 dark:text-red-400' : 'text-[var(--ink-secondary)]'
                        }`}
                        title={isInTrashOrSpam ? 'Delete forever' : 'Delete (#)'}
                      >
                        <Trash2 className="h-4 w-4" strokeWidth={1.75} />
                      </button>
                      <button
                        type="button"
                        onClick={() => onBulkAction([thread.id], isUnread ? 'read' : 'unread')}
                        className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--ink-secondary)] hover:bg-black/8 dark:hover:bg-white/12 cursor-pointer"
                        title={isUnread ? 'Mark as read' : 'Mark as unread'}
                      >
                        {isUnread ? (
                          <MailOpen className="h-4 w-4" strokeWidth={1.75} />
                        ) : (
                          <Mail className="h-4 w-4" strokeWidth={1.75} />
                        )}
                      </button>
                    </div>
                  </div>
                </div>
              );
            }

            /* === SPLIT PANE 2-LINE GMAIL ROW === */
            return (
              <div
                key={thread.id}
                onClick={() => onSelectThread(thread.id)}
                className={`group relative flex cursor-pointer items-start gap-2.5 px-3.5 py-2.5 transition-colors hover:bg-[var(--surface-elevated)]/70 ${rowSurface}`}
              >
                <div
                  className="flex items-center gap-1 pt-0.5"
                  onClick={(e) => e.stopPropagation()}
                >
                  <input
                    type="checkbox"
                    checked={isChecked}
                    onChange={() => onToggleCheck(thread.id)}
                    aria-label={`Select ${thread.subject}`}
                    className="h-4 w-4 rounded border-[var(--hairline)] accent-[var(--accent)] cursor-pointer"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      onBulkAction([thread.id], thread.isStarred ? 'unstar' : 'star')
                    }
                    className={`cursor-pointer ${
                      thread.isStarred
                        ? 'text-amber-500'
                        : 'text-[var(--ink-muted)]/50 hover:text-amber-500'
                    }`}
                    title={thread.isStarred ? 'Unstar' : 'Star'}
                  >
                    <Star
                      className="h-4 w-4"
                      fill={thread.isStarred ? 'currentColor' : 'none'}
                    />
                  </button>
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span
                        className={`truncate text-[14px] ${
                          isUnread
                            ? 'font-bold text-[var(--ink-primary)]'
                            : 'font-normal text-[var(--ink-primary)]'
                        }`}
                      >
                        {senderLabel}
                      </span>
                      {thread.messageCount > 1 && (
                        <span className="tabular-nums text-[11px] text-[var(--ink-muted)]">
                          {thread.messageCount}
                        </span>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      {thread.hasAttachments && (
                        <Paperclip className="h-3 w-3 text-[var(--ink-muted)]" />
                      )}
                      <span
                        className={`tabular-nums text-[11px] group-hover:hidden ${
                          isUnread
                            ? 'font-bold text-[var(--ink-primary)]'
                            : 'text-[var(--ink-muted)]'
                        }`}
                      >
                        {formatRelativeTime(thread.lastMessageAt)}
                      </span>
                    </div>
                  </div>

                  <div className="mt-0.5 flex items-center gap-1.5">
                    {isUnifiedMode && (
                      <span className="inline-flex shrink-0 items-center gap-1 rounded bg-black/5 px-1.5 py-0.5 text-[10px] font-medium text-[var(--ink-secondary)] dark:bg-white/10">
                        <span
                          className="h-1.5 w-1.5 rounded-full"
                          style={{ backgroundColor: thread.businessColor }}
                        />
                        {thread.businessName}
                      </span>
                    )}
                    <span
                      className={`truncate text-[13px] ${
                        isUnread
                          ? 'font-semibold text-[var(--ink-primary)]'
                          : 'text-[var(--ink-secondary)]'
                      }`}
                    >
                      {thread.subject}
                    </span>
                  </div>

                  <p className="mt-0.5 truncate text-[12px] text-[var(--ink-muted)]">
                    {thread.snippet}
                  </p>

                  {thread.labels.length > 0 && (
                    <div className="mt-1 flex flex-wrap gap-1">
                      {thread.labels.map((l) => (
                        <span
                          key={l.id}
                          className="rounded px-1.5 py-0.5 text-[10px] font-medium text-white"
                          style={{ backgroundColor: l.color }}
                        >
                          {l.name}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div
                  className="hidden items-center gap-0.5 self-center rounded-full border border-[var(--hairline)] bg-[var(--surface-canvas)] p-0.5 shadow-sm group-hover:flex"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    onClick={() => onBulkAction([thread.id], 'archive')}
                    className="rounded-full p-1.5 text-[var(--ink-secondary)] hover:bg-[var(--surface-elevated)] cursor-pointer"
                    title="Archive (e)"
                  >
                    <Archive className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteThreads([thread.id])}
                    className={`rounded-full p-1.5 hover:bg-[var(--surface-elevated)] cursor-pointer ${
                      isInTrashOrSpam ? 'text-red-600 dark:text-red-400' : 'text-[var(--ink-secondary)]'
                    }`}
                    title={isInTrashOrSpam ? 'Delete forever' : 'Delete (#)'}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onBulkAction([thread.id], isUnread ? 'read' : 'unread')}
                    className="rounded-full p-1.5 text-[var(--ink-secondary)] hover:bg-[var(--surface-elevated)] cursor-pointer"
                    title={isUnread ? 'Mark read' : 'Mark unread'}
                  >
                    {isUnread ? (
                      <MailOpen className="h-3.5 w-3.5" />
                    ) : (
                      <Mail className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}
