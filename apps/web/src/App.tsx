import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import DOMPurify from 'dompurify';
import type {
  AttachmentDTO,
  BulkThreadAction,
  DraftDTO,
  MessageDTO,
  SendEmailRequest,
} from '@multibiz/shared';
import { LoginScreen } from './components/auth/LoginScreen.js';
import {
  FloatingComposer,
  type ComposerInitialState,
} from './components/composer/FloatingComposer.js';
import { UndoToast } from './components/composer/UndoToast.js';
import { CommandPalette } from './components/layout/CommandPalette.js';
import { ShortcutsModal } from './components/layout/ShortcutsModal.js';
import { Sidebar, type NavFolder } from './components/layout/Sidebar.js';
import { TopSearchBar } from './components/layout/TopSearchBar.js';
import { sanitizeEmailHtml } from './components/reader/SandboxedEmailFrame.js';
import { ThreadView } from './components/reader/ThreadView.js';
import { SettingsModal, type SettingsTab } from './components/settings/SettingsModal.js';
import { ThreadList } from './components/threads/ThreadList.js';
import { api, useRealtimeEvents } from './lib/api.js';
import { useGmailShortcuts } from './lib/shortcuts.js';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeSignatureHtml(raw: string): string {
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
    FORBID_ATTR: ['onerror', 'onload', 'onclick', 'onmouseover', 'onfocus', 'formaction', 'xlink:href'],
    ALLOW_DATA_ATTR: false,
  });
}

export function App() {
  const queryClient = useQueryClient();
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const cloudSendTimerRef = useRef<number | null>(null);

  const [darkMode, setDarkMode] = useState<boolean>(() => {
    return localStorage.getItem('multibiz-theme') === 'dark';
  });
  const [layoutMode, setLayoutMode] = useState<'split' | 'classic'>(() => {
    const saved = localStorage.getItem('multibiz-layout');
    return saved === 'split' ? 'split' : 'classic';
  });
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [selectedBusinessId, setSelectedBusinessId] = useState<string | null>(null);
  const [selectedFolder, setSelectedFolder] = useState<NavFolder>('inbox');
  const [selectedLabelId, setSelectedLabelId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());

  const [composer, setComposer] = useState<ComposerInitialState | null>(null);
  const [undoToast, setUndoToast] = useState<{
    queueId: string;
    fromEmail: string;
    undoWindowMs: number;
    pendingCloudPayload?: SendEmailRequest;
    pendingAttachments?: AttachmentDTO[];
  } | null>(null);
  const [sendErrorBanner, setSendErrorBanner] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTab>('businesses');
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);

  const openSettingsAt = useCallback((initialTab: SettingsTab = 'businesses') => {
    setSettingsInitialTab(initialTab);
    setSettingsOpen(true);
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    localStorage.setItem('multibiz-theme', darkMode ? 'dark' : 'light');
  }, [darkMode]);

  useEffect(() => {
    localStorage.setItem('multibiz-layout', layoutMode);
  }, [layoutMode]);

  // Check authentication status & runtime mode (cloud vs local)
  const authQuery = useQuery({
    queryKey: ['auth-status'],
    queryFn: api.getAuthStatus,
    retry: false,
  });

  const appMode: 'cloud' | 'local' = authQuery.data?.mode ?? 'local';
  const isAuthenticated = authQuery.data ? authQuery.data.authenticated : false;

  // Use SSE only in local mode; in cloud mode use lightweight focused polling
  useRealtimeEvents(isAuthenticated && appMode === 'local');

  const cloudPollMs = appMode === 'cloud' ? 20_000 : false;

  // Queries (enabled once authenticated)
  const businessesQuery = useQuery({
    queryKey: ['businesses'],
    queryFn: api.listBusinesses,
    enabled: isAuthenticated,
    refetchInterval: cloudPollMs,
  });
  const labelsQuery = useQuery({
    queryKey: ['labels', selectedBusinessId],
    queryFn: () => api.listLabels(selectedBusinessId ?? undefined),
    enabled: isAuthenticated,
  });
  const draftsQuery = useQuery({
    queryKey: ['drafts', selectedBusinessId],
    queryFn: () => api.listDrafts(selectedBusinessId ?? undefined),
    enabled: isAuthenticated,
  });
  const syncStatusQuery = useQuery({
    queryKey: ['sync-status'],
    queryFn: api.getSyncStatus,
    enabled: isAuthenticated,
    refetchInterval: 30_000,
  });
  const storageUsageQuery = useQuery({
    queryKey: ['storage-usage'],
    queryFn: api.getStorageUsage,
    enabled: isAuthenticated,
    refetchInterval: 60_000,
  });

  const threadsQuery = useQuery({
    queryKey: [
      'threads',
      selectedBusinessId,
      selectedFolder,
      selectedLabelId,
      searchQuery,
    ],
    queryFn: () =>
      api.listThreads({
        businessId: selectedBusinessId ?? undefined,
        folder: selectedFolder === 'drafts' ? 'inbox' : selectedFolder,
        labelId: selectedLabelId ?? undefined,
        q: searchQuery || undefined,
      }),
    enabled: isAuthenticated && selectedFolder !== 'drafts',
    refetchInterval: cloudPollMs,
  });

  const threadDetailQuery = useQuery({
    queryKey: ['thread', selectedThreadId],
    queryFn: () => api.getThread(selectedThreadId!),
    enabled: isAuthenticated && Boolean(selectedThreadId),
  });

  const businesses = businessesQuery.data?.items ?? [];
  const userBusinesses = businesses.filter((b) => !b.isSystem);
  const selectedBusiness = businesses.find((b) => b.id === selectedBusinessId) ?? null;
  const threads = threadsQuery.data?.items ?? [];
  const drafts = draftsQuery.data?.items ?? [];
  const labels = labelsQuery.data?.items ?? [];

  const refreshAll = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ['businesses'] });
    void queryClient.invalidateQueries({ queryKey: ['threads'] });
    void queryClient.invalidateQueries({ queryKey: ['thread'] });
    void queryClient.invalidateQueries({ queryKey: ['labels'] });
    void queryClient.invalidateQueries({ queryKey: ['drafts'] });
    void queryClient.invalidateQueries({ queryKey: ['sync-status'] });
    void queryClient.invalidateQueries({ queryKey: ['storage-usage'] });
  }, [queryClient]);

  const syncMutation = useMutation({
    mutationFn: api.triggerSync,
    onSuccess: refreshAll,
  });

  const bulkMutation = useMutation({
    mutationFn: api.bulkThreads,
    onSuccess: (_data, vars) => {
      if (
        vars.action === 'archive' ||
        vars.action === 'trash' ||
        vars.action === 'spam' ||
        vars.action === 'delete_forever'
      ) {
        if (selectedThreadId && vars.threadIds.includes(selectedThreadId)) {
          setSelectedThreadId(null);
        }
      }
      setCheckedIds(new Set());
      refreshAll();
    },
  });

  const handleBulkAction = useCallback(
    (threadIds: string[], action: BulkThreadAction, labelId?: string) => {
      if (threadIds.length === 0) return;
      bulkMutation.mutate({ threadIds, action, labelId });
    },
    [bulkMutation],
  );

  const handleSelectThread = useCallback(
    (id: string) => {
      setSelectedThreadId(id);
      const t = threads.find((x) => x.id === id);
      if (t && t.unreadCount > 0) {
        handleBulkAction([id], 'read');
      }
    },
    [threads, handleBulkAction],
  );

  const openNewComposer = useCallback(() => {
    const preferredBiz =
      businesses.find((b) => b.id === selectedBusinessId && b.identities.length > 0) ??
      businesses.find((b) => !b.isSystem && b.identities.length > 0);

    if (!preferredBiz) {
      setSettingsOpen(true);
      return;
    }

    const defaultId =
      preferredBiz.identities.find((i) => i.isDefault) ?? preferredBiz.identities[0]!;
    const cleanSig = sanitizeSignatureHtml(defaultId.signatureHtml);
    const sigHtml = cleanSig
      ? `<p></p><div data-multibiz-sig="1"><!--multibiz-sig-start--><br/>${cleanSig}<!--multibiz-sig-end--></div>`
      : '<p></p>';

    setComposer({
      businessId: preferredBiz.id,
      identityId: defaultId.id,
      mode: 'new',
      to: [],
      cc: [],
      bcc: [],
      subject: '',
      bodyHtml: sigHtml,
      bodyText: defaultId.signatureText ? `\n\n${defaultId.signatureText}` : '',
    });
  }, [businesses, selectedBusinessId]);

  const openReplyComposer = useCallback(
    (message: MessageDTO, mode: 'reply' | 'reply_all' | 'forward') => {
      const biz =
        businesses.find((b) => b.id === message.businessId && b.identities.length > 0) ??
        businesses.find((b) => !b.isSystem && b.identities.length > 0);

      if (!biz || biz.identities.length === 0) {
        setSettingsOpen(true);
        return;
      }

      const matchedIdentity =
        biz.identities.find((i) => i.id === message.identityId) ??
        biz.identities.find((i) =>
          message.to.some((t) => t.address.toLowerCase() === i.email.toLowerCase()),
        ) ??
        biz.identities.find((i) => i.isDefault) ??
        biz.identities[0]!;

      const to =
        mode === 'forward'
          ? []
          : message.direction === 'inbound'
            ? [message.from]
            : message.to;

      const cc =
        mode === 'reply_all'
          ? [...message.to, ...message.cc].filter(
              (r) => r.address.toLowerCase() !== matchedIdentity.email.toLowerCase(),
            )
          : [];

      const subjectPrefix = mode === 'forward' ? 'Fwd: ' : 'Re: ';
      const cleanSubj = message.subject.replace(/^(re|fwd):\s*/i, '');
      const cleanSig = sanitizeSignatureHtml(matchedIdentity.signatureHtml);
      const sigHtml = cleanSig
        ? `<div data-multibiz-sig="1"><!--multibiz-sig-start--><br/>${cleanSig}<!--multibiz-sig-end--></div>`
        : '';
      let quoted = `<p></p>${sigHtml}`;
      if (mode === 'forward') {
        const safeFrom = escapeHtml(message.from.address);
        const safeSubject = escapeHtml(message.subject);
        const safeBody = message.bodyHtml.trim()
          ? sanitizeEmailHtml(message.bodyHtml, [], false).safeHtml
          : `<p>${escapeHtml(message.bodyText).replace(/\n/g, '<br/>')}</p>`;
        quoted = `<p></p>${sigHtml}<br/><blockquote><p>---------- Forwarded message ----------<br/>From: ${safeFrom}<br/>Subject: ${safeSubject}</p>${safeBody}</blockquote>`;
      }

      setComposer({
        businessId: biz.id,
        identityId: matchedIdentity.id,
        originalBusinessId: biz.id,
        threadId: message.threadId,
        replyToMessageId: message.id,
        mode,
        to,
        cc,
        bcc: [],
        subject: `${subjectPrefix}${cleanSubj}`,
        bodyHtml: quoted,
        bodyText: matchedIdentity.signatureText ? `\n\n${matchedIdentity.signatureText}` : '',
      });
    },
    [businesses],
  );

  const openDraftInComposer = useCallback((draft: DraftDTO) => {
    const safeDraftHtml = draft.bodyHtml.trim()
      ? sanitizeSignatureHtml(draft.bodyHtml)
      : '';
    setComposer({
      draftId: draft.id,
      businessId: draft.businessId,
      identityId: draft.identityId,
      threadId: draft.threadId ?? undefined,
      replyToMessageId: draft.replyToMessageId ?? undefined,
      mode: draft.mode,
      to: draft.to,
      cc: draft.cc,
      bcc: draft.bcc,
      subject: draft.subject,
      bodyHtml: safeDraftHtml,
      bodyText: draft.bodyText,
      attachments: draft.attachments,
    });
  }, []);

  const handleSendEmail = useCallback(
    async (req: SendEmailRequest, fromEmail: string, sentAttachments: AttachmentDTO[]) => {
      setSendErrorBanner(null);

      if (appMode === 'cloud') {
        if (cloudSendTimerRef.current) {
          window.clearTimeout(cloudSendTimerRef.current);
        }
        const tempId = `cloud_${Date.now()}`;
        setUndoToast({
          queueId: tempId,
          fromEmail,
          undoWindowMs: 5000,
          pendingCloudPayload: req,
          pendingAttachments: sentAttachments,
        });

        cloudSendTimerRef.current = window.setTimeout(() => {
          cloudSendTimerRef.current = null;
          setUndoToast(null);
          void api
            .sendEmail({ ...req, immediate: true })
            .then(() => refreshAll())
            .catch((err) => {
              setSendErrorBanner(err instanceof Error ? err.message : 'Failed to send email');
              setComposer({
                draftId: req.draftId,
                businessId: req.businessId,
                identityId: req.identityId,
                threadId: req.threadId,
                replyToMessageId: req.replyToMessageId,
                mode: req.replyToMessageId ? 'reply' : 'new',
                to: req.to,
                cc: req.cc ?? [],
                bcc: req.bcc ?? [],
                subject: req.subject,
                bodyHtml: req.bodyHtml,
                bodyText: req.bodyText,
                attachments: sentAttachments,
              });
            });
        }, 5000);
        return;
      }

      const res = await api.sendEmail(req);
      setUndoToast({
        queueId: res.queueId,
        fromEmail,
        undoWindowMs: res.undoWindowMs,
        pendingAttachments: sentAttachments,
      });
      refreshAll();
    },
    [appMode, refreshAll],
  );

  const handleUndoSend = useCallback(
    async (queueId: string) => {
      if (undoToast?.pendingCloudPayload) {
        if (cloudSendTimerRef.current) {
          window.clearTimeout(cloudSendTimerRef.current);
          cloudSendTimerRef.current = null;
        }
        const p = undoToast.pendingCloudPayload;
        const savedAtts = undoToast.pendingAttachments ?? [];
        setUndoToast(null);
        setComposer({
          draftId: p.draftId,
          businessId: p.businessId,
          identityId: p.identityId,
          threadId: p.threadId,
          replyToMessageId: p.replyToMessageId,
          mode: p.replyToMessageId ? 'reply' : 'new',
          to: p.to,
          cc: p.cc ?? [],
          bcc: p.bcc ?? [],
          subject: p.subject,
          bodyHtml: p.bodyHtml,
          bodyText: p.bodyText,
          attachments: savedAtts,
        });
        return;
      }

      const savedAtts = undoToast?.pendingAttachments ?? [];
      const res = await api.undoSend(queueId);
      setUndoToast(null);
      if (res.cancelled && res.payload) {
        setComposer({
          draftId: res.payload.draftId,
          businessId: res.payload.businessId,
          identityId: res.payload.identityId,
          threadId: res.payload.threadId,
          replyToMessageId: res.payload.replyToMessageId,
          mode: res.payload.replyToMessageId ? 'reply' : 'new',
          to: res.payload.to,
          cc: res.payload.cc ?? [],
          bcc: res.payload.bcc ?? [],
          subject: res.payload.subject,
          bodyHtml: res.payload.bodyHtml,
          bodyText: res.payload.bodyText,
          attachments: savedAtts,
        });
      }
    },
    [undoToast],
  );

  const shortcutHandlers = useMemo(
    () => ({
      onCompose: openNewComposer,
      onNextThread: () => {
        if (threads.length === 0) return;
        const idx = threads.findIndex((t) => t.id === selectedThreadId);
        const next = threads[Math.min(threads.length - 1, idx + 1)];
        if (next) handleSelectThread(next.id);
      },
      onPrevThread: () => {
        if (threads.length === 0) return;
        const idx = threads.findIndex((t) => t.id === selectedThreadId);
        const prev = threads[Math.max(0, idx <= 0 ? 0 : idx - 1)];
        if (prev) handleSelectThread(prev.id);
      },
      onOpenThread: () => {
        if (!selectedThreadId && threads[0]) handleSelectThread(threads[0].id);
      },
      onArchive: () => {
        if (selectedThreadId) handleBulkAction([selectedThreadId], 'archive');
      },
      onTrash: () => {
        if (selectedThreadId) handleBulkAction([selectedThreadId], 'trash');
      },
      onStar: () => {
        const cur = threads.find((t) => t.id === selectedThreadId);
        if (cur) handleBulkAction([cur.id], cur.isStarred ? 'unstar' : 'star');
      },
      onReply: () => {
        const msgs = threadDetailQuery.data?.messages;
        const last = msgs?.[msgs.length - 1];
        if (last) openReplyComposer(last, 'reply');
      },
      onReplyAll: () => {
        const msgs = threadDetailQuery.data?.messages;
        const last = msgs?.[msgs.length - 1];
        if (last) openReplyComposer(last, 'reply_all');
      },
      onForward: () => {
        const msgs = threadDetailQuery.data?.messages;
        const last = msgs?.[msgs.length - 1];
        if (last) openReplyComposer(last, 'forward');
      },
      onMarkUnread: () => {
        if (selectedThreadId) handleBulkAction([selectedThreadId], 'unread');
      },
      onFocusSearch: () => searchInputRef.current?.focus(),
      onOpenShortcuts: () => setShortcutsOpen((v) => !v),
      onOpenCommandPalette: () => setPaletteOpen((v) => !v),
    }),
    [
      openNewComposer,
      threads,
      selectedThreadId,
      handleSelectThread,
      handleBulkAction,
      threadDetailQuery.data,
      openReplyComposer,
    ],
  );

  useGmailShortcuts(shortcutHandlers);

  // Loading auth state
  if (authQuery.isLoading) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-[var(--surface-shell)] text-[14px] text-[var(--ink-muted)]">
        Loading MultiZmail...
      </div>
    );
  }

  // Cloud login screen
  if (authQuery.data?.authRequired && !authQuery.data.authenticated) {
    return (
      <LoginScreen
        onLogin={async (password) => {
          await api.login(password);
          await queryClient.invalidateQueries({ queryKey: ['auth-status'] });
        }}
      />
    );
  }

  const showListPane = layoutMode === 'split' || !selectedThreadId;
  const showReaderPane = layoutMode === 'split' || Boolean(selectedThreadId);

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[var(--surface-shell)] text-[var(--ink-primary)]">
      {/* Full-width Gmail Top Header */}
      <TopSearchBar
        searchInputRef={searchInputRef}
        query={searchQuery}
        onQueryChange={setSearchQuery}
        darkMode={darkMode}
        onToggleDarkMode={() => setDarkMode((v) => !v)}
        layoutMode={layoutMode}
        onToggleLayoutMode={() =>
          setLayoutMode((m) => (m === 'split' ? 'classic' : 'split'))
        }
        sidebarCollapsed={sidebarCollapsed}
        onToggleSidebar={() => setSidebarCollapsed((v) => !v)}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        onOpenCommandPalette={() => setPaletteOpen(true)}
        onOpenSettings={() => openSettingsAt('businesses')}
        appMode={appMode}
        syncStatus={syncStatusQuery.data}
        onLogout={
          authQuery.data?.authRequired
            ? () => {
                void api.logout().then(() => {
                  queryClient.clear();
                  void queryClient.invalidateQueries({ queryKey: ['auth-status'] });
                });
              }
            : undefined
        }
      />

      {/* Body: Left Gmail Sidebar + Rounded Floating Main Card */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <Sidebar
          collapsed={sidebarCollapsed}
          businesses={businesses}
          selectedBusinessId={selectedBusinessId}
          onSelectBusiness={(id) => {
            setSelectedBusinessId(id);
            setSelectedThreadId(null);
            setCheckedIds(new Set());
          }}
          selectedFolder={selectedFolder}
          onSelectFolder={(f) => {
            setSelectedFolder(f);
            setSelectedThreadId(null);
            setCheckedIds(new Set());
          }}
          labels={labels}
          selectedLabelId={selectedLabelId}
          onSelectLabel={(id) => {
            setSelectedLabelId(id);
            setSelectedThreadId(null);
          }}
          onCreateLabel={async (name, color) => {
            await api.createLabel({ name, color, businessId: selectedBusinessId });
            void queryClient.invalidateQueries({ queryKey: ['labels'] });
          }}
          draftCount={drafts.length}
          storageUsage={storageUsageQuery.data}
          onCompose={openNewComposer}
          onOpenSettings={() => openSettingsAt('businesses')}
          onOpenStorage={() => openSettingsAt('sync')}
        />

        {/* Gmail Rounded Main Workspace Surface */}
        <div className="mr-4 mb-4 flex min-w-0 flex-1 flex-col overflow-hidden rounded-2xl bg-[var(--surface-canvas)] shadow-[0_1px_2px_rgba(0,0,0,0.06)]">
          {sendErrorBanner && (
            <div className="flex items-center justify-between border-b border-red-500/20 bg-red-500/10 px-4 py-2 text-[13px] text-red-600 dark:text-red-400">
              <span>Send failed: {sendErrorBanner}</span>
              <button
                type="button"
                onClick={() => setSendErrorBanner(null)}
                className="font-medium underline cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* Guided onboarding bar when no business is configured yet */}
          {!businessesQuery.isLoading && userBusinesses.length === 0 && (
            <div className="flex items-center justify-between border-b border-[var(--hairline)] bg-[var(--surface-search)] px-5 py-2.5 text-[13px]">
              <span className="text-[var(--ink-primary)]">
                Welcome to MultiZmail. Add your first business domain, sender identity, and
                Brevo / SMTP2GO / Custom HTTP relay to get started.
              </span>
              <button
                type="button"
                onClick={() => setSettingsOpen(true)}
                className="shrink-0 rounded-full bg-[var(--accent)] px-4 py-1.5 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)] cursor-pointer"
              >
                Setup First Business
              </button>
            </div>
          )}

          {/* Classic Gmail Full-Width or Split Reading Pane */}
          <div className="flex min-h-0 flex-1 overflow-hidden">
            {showListPane && (
              <ThreadList
                threads={threads}
                totalThreadsCount={threadsQuery.data?.totalCount ?? threads.length}
                currentFolder={selectedFolder}
                drafts={drafts}
                isDraftsFolder={selectedFolder === 'drafts'}
                isLoading={threadsQuery.isLoading}
                isRefreshing={syncMutation.isPending || threadsQuery.isFetching}
                onRefresh={() => {
                  if (appMode === 'cloud') refreshAll();
                  else syncMutation.mutate();
                }}
                isUnifiedMode={selectedBusinessId === null}
                activeBusinessName={selectedBusiness?.name ?? null}
                activeBusinessColor={selectedBusiness?.color ?? null}
                onClearBusinessFilter={() => setSelectedBusinessId(null)}
                selectedThreadId={selectedThreadId}
                checkedIds={checkedIds}
                onToggleCheck={(id) =>
                  setCheckedIds((prev) => {
                    const next = new Set(prev);
                    if (next.has(id)) next.delete(id);
                    else next.add(id);
                    return next;
                  })
                }
                onToggleCheckAll={() => {
                  if (threads.every((t) => checkedIds.has(t.id))) {
                    setCheckedIds(new Set());
                  } else {
                    setCheckedIds(new Set(threads.map((t) => t.id)));
                  }
                }}
                onSelectThread={handleSelectThread}
                onOpenDraft={openDraftInComposer}
                onBulkAction={handleBulkAction}
                fullWidth={layoutMode === 'classic'}
              />
            )}

            {showReaderPane && (
              <ThreadView
                thread={threadDetailQuery.data}
                isLoading={threadDetailQuery.isLoading}
                allLabels={labels}
                darkMode={darkMode}
                showBackButton={layoutMode === 'classic'}
                onBack={() => setSelectedThreadId(null)}
                onBulkAction={handleBulkAction}
                onReply={openReplyComposer}
              />
            )}
          </div>
        </div>
      </div>

      {/* Floating Gmail Composer */}
      {composer && (
        <FloatingComposer
          key={`${composer.draftId ?? 'new'}-${composer.replyToMessageId ?? 'root'}`}
          initial={composer}
          businesses={businesses}
          onClose={() => setComposer(null)}
          onSend={handleSendEmail}
          onDraftChanged={() => {
            void queryClient.invalidateQueries({ queryKey: ['drafts'] });
          }}
        />
      )}

      {/* Undo-Send Toast */}
      {undoToast && (
        <UndoToast
          queueId={undoToast.queueId}
          fromEmail={undoToast.fromEmail}
          undoWindowMs={undoToast.undoWindowMs}
          onUndo={handleUndoSend}
          onExpire={() => setUndoToast(null)}
        />
      )}

      {/* Modals */}
      <SettingsModal
        open={settingsOpen}
        initialTab={settingsInitialTab}
        onClose={() => setSettingsOpen(false)}
        businesses={businesses}
        syncStatus={syncStatusQuery.data}
        storageUsage={storageUsageQuery.data}
        storageLoading={storageUsageQuery.isFetching}
        appMode={appMode}
        onRefreshData={refreshAll}
        onRefreshStorage={() => void storageUsageQuery.refetch()}
        onTriggerSync={() => syncMutation.mutate()}
      />

      <ShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        businesses={businesses}
        onSelectBusiness={(id) => {
          setSelectedBusinessId(id);
          setSelectedThreadId(null);
        }}
        onCompose={openNewComposer}
        onTriggerSync={() => syncMutation.mutate()}
        onOpenSettings={() => setSettingsOpen(true)}
      />
    </div>
  );
}
