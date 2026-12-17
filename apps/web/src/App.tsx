import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
} from '@tanstack/react-query';
import DOMPurify from 'dompurify';
import type {
  AttachmentDTO,
  BulkThreadAction,
  DraftDTO,
  MessageDTO,
  SendEmailRequest,
  ThreadDetailDTO,
  ThreadListResponse,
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
import { ActionToast, type ActionToastState } from './components/ui/ActionToast.js';
import { ConfirmDialog } from './components/ui/ConfirmDialog.js';
import { api, useRealtimeEvents } from './lib/api.js';
import { useGmailShortcuts } from './lib/shortcuts.js';

const FOLDER_TITLES: Record<NavFolder, string> = {
  inbox: 'Inbox',
  starred: 'Starred',
  sent: 'Sent',
  drafts: 'Drafts',
  all: 'All Mail',
  archive: 'Archive',
  spam: 'Spam',
  trash: 'Trash',
};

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

interface ConfirmModalState {
  title: string;
  description: string;
  confirmLabel: string;
  variant: 'default' | 'danger';
  onConfirm: () => Promise<void> | void;
}

export function App() {
  const queryClient = useQueryClient();
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const cloudSendTimerRef = useRef<number | null>(null);
  const lastCheckedIdRef = useRef<string | null>(null);
  const toastSeqRef = useRef(0);

  const [isMobile, setIsMobile] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.matchMedia('(max-width: 767px)').matches : false,
  );
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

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
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState('');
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
  const [actionToast, setActionToast] = useState<ActionToastState | null>(null);
  const [confirmState, setConfirmState] = useState<ConfirmModalState | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [sendErrorBanner, setSendErrorBanner] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTab>('businesses');
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);

  const showActionToast = useCallback(
    (message: string, options?: { onUndo?: () => void; undoLabel?: string; durationMs?: number }) => {
      toastSeqRef.current += 1;
      setActionToast({
        id: toastSeqRef.current,
        message,
        onUndo: options?.onUndo,
        undoLabel: options?.undoLabel,
        durationMs: options?.durationMs,
      });
    },
    [],
  );

  const openSettingsAt = useCallback((initialTab: SettingsTab = 'businesses') => {
    setSettingsInitialTab(initialTab);
    setSettingsOpen(true);
  }, []);

  // Debounce search queries (250ms), with instant clear when emptied
  useEffect(() => {
    if (!searchQuery.trim()) {
      setDebouncedSearchQuery('');
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedSearchQuery(searchQuery);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchQuery]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    localStorage.setItem('multibiz-theme', darkMode ? 'dark' : 'light');
  }, [darkMode]);

  useEffect(() => {
    localStorage.setItem('multibiz-layout', layoutMode);
  }, [layoutMode]);

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767px)');
    const onChange = (e: MediaQueryListEvent) => {
      setIsMobile(e.matches);
      if (!e.matches) setMobileSidebarOpen(false);
    };
    setIsMobile(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Warn before closing tab if a cloud undo-send timer is still pending
  useEffect(() => {
    if (!undoToast?.pendingCloudPayload) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [undoToast?.pendingCloudPayload]);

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

  const threadsQueryKey = useMemo(
    () => [
      'threads',
      selectedBusinessId,
      selectedFolder,
      selectedLabelId,
      debouncedSearchQuery,
    ],
    [selectedBusinessId, selectedFolder, selectedLabelId, debouncedSearchQuery],
  );

  const threadsQuery = useInfiniteQuery({
    queryKey: threadsQueryKey,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.listThreads({
        businessId: selectedBusinessId ?? undefined,
        folder: selectedFolder === 'drafts' ? 'inbox' : selectedFolder,
        labelId: selectedLabelId ?? undefined,
        q: debouncedSearchQuery || undefined,
        cursor: pageParam,
        limit: 50,
      }),
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    enabled: isAuthenticated && selectedFolder !== 'drafts',
    refetchInterval: cloudPollMs,
  });

  const threadDetailQuery = useQuery({
    queryKey: ['thread', selectedThreadId],
    queryFn: () => api.getThread(selectedThreadId!),
    enabled: isAuthenticated && Boolean(selectedThreadId),
  });

  const businesses = useMemo(() => businessesQuery.data?.items ?? [], [businessesQuery.data]);
  const userBusinesses = useMemo(() => businesses.filter((b) => !b.isSystem), [businesses]);
  const selectedBusiness = useMemo(
    () => businesses.find((b) => b.id === selectedBusinessId) ?? null,
    [businesses, selectedBusinessId],
  );

  const threads = useMemo(() => {
    const seen = new Set<string>();
    const flat: ThreadListResponse['items'] = [];
    for (const page of threadsQuery.data?.pages ?? []) {
      for (const item of page.items) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          flat.push(item);
        }
      }
    }
    return flat;
  }, [threadsQuery.data]);

  const totalThreadsCount = threadsQuery.data?.pages[0]?.totalCount ?? threads.length;
  const drafts = useMemo(() => draftsQuery.data?.items ?? [], [draftsQuery.data]);
  const labels = useMemo(() => labelsQuery.data?.items ?? [], [labelsQuery.data]);

  // Dynamic browser tab title with live unread count
  const totalUnread = useMemo(
    () =>
      selectedBusinessId
        ? (businesses.find((b) => b.id === selectedBusinessId)?.unreadCount ?? 0)
        : businesses.reduce((sum, b) => sum + b.unreadCount, 0),
    [businesses, selectedBusinessId],
  );

  useEffect(() => {
    if (!isAuthenticated) {
      document.title = 'MultiZmail';
      return;
    }
    const folderTitle = FOLDER_TITLES[selectedFolder] ?? 'Inbox';
    const bizPrefix = selectedBusiness ? `${selectedBusiness.name} · ` : '';
    document.title =
      totalUnread > 0
        ? `(${totalUnread}) ${bizPrefix}${folderTitle} — MultiZmail`
        : `${bizPrefix}${folderTitle} — MultiZmail`;
  }, [isAuthenticated, totalUnread, selectedFolder, selectedBusiness]);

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
    onMutate: async (vars) => {
      await queryClient.cancelQueries({ queryKey: threadsQueryKey });
      const prevThreads = queryClient.getQueryData<InfiniteData<ThreadListResponse>>(threadsQueryKey);
      const idSet = new Set(vars.threadIds);

      const removesFromCurrentView =
        (vars.action === 'archive' && selectedFolder !== 'archive' && selectedFolder !== 'all') ||
        (vars.action === 'trash' && selectedFolder !== 'trash') ||
        (vars.action === 'spam' && selectedFolder !== 'spam') ||
        (vars.action === 'inbox' && selectedFolder !== 'inbox' && selectedFolder !== 'all') ||
        vars.action === 'delete_forever' ||
        (vars.action === 'unstar' && selectedFolder === 'starred');

      if (prevThreads) {
        const nextPages = prevThreads.pages.map((page) => {
          const nextItems = removesFromCurrentView
            ? page.items.filter((t) => !idSet.has(t.id))
            : page.items.map((t) => {
                if (!idSet.has(t.id)) return t;
                if (vars.action === 'star') return { ...t, isStarred: true };
                if (vars.action === 'unstar') return { ...t, isStarred: false };
                if (vars.action === 'read') return { ...t, unreadCount: 0 };
                if (vars.action === 'unread') {
                  return { ...t, unreadCount: Math.max(1, t.unreadCount) };
                }
                return t;
              });
          const removedDelta = page.items.length - nextItems.length;
          return {
            ...page,
            items: nextItems,
            totalCount: Math.max(0, page.totalCount - removedDelta),
          };
        });
        queryClient.setQueryData<InfiniteData<ThreadListResponse>>(threadsQueryKey, {
          ...prevThreads,
          pages: nextPages,
        });
      }

      // Also optimistically update open thread detail if affected
      let prevDetail: ThreadDetailDTO | undefined;
      if (selectedThreadId && idSet.has(selectedThreadId)) {
        prevDetail = queryClient.getQueryData<ThreadDetailDTO>(['thread', selectedThreadId]);
        if (prevDetail) {
          if (vars.action === 'star' || vars.action === 'unstar') {
            queryClient.setQueryData<ThreadDetailDTO>(['thread', selectedThreadId], {
              ...prevDetail,
              isStarred: vars.action === 'star',
            });
          } else if (vars.action === 'read' || vars.action === 'unread') {
            queryClient.setQueryData<ThreadDetailDTO>(['thread', selectedThreadId], {
              ...prevDetail,
              unreadCount: vars.action === 'read' ? 0 : Math.max(1, prevDetail.unreadCount),
            });
          }
        }
      }

      return { prevThreads, prevDetail, detailId: selectedThreadId };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prevThreads) {
        queryClient.setQueryData(threadsQueryKey, ctx.prevThreads);
      }
      if (ctx?.prevDetail && ctx.detailId) {
        queryClient.setQueryData(['thread', ctx.detailId], ctx.prevDetail);
      }
      showActionToast('Action failed. Please try again.');
    },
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
    (
      threadIds: string[],
      action: BulkThreadAction,
      labelId?: string,
      options?: { silent?: boolean },
    ) => {
      if (threadIds.length === 0) return;

      // Snapshot previous folders so Undo restores threads accurately
      const previousFolderById = new Map<string, string>();
      for (const id of threadIds) {
        const t = threads.find((x) => x.id === id);
        if (t) previousFolderById.set(id, t.folder);
      }

      bulkMutation.mutate({ threadIds, action, labelId });

      if (options?.silent) return;

      const count = threadIds.length;
      const noun = count === 1 ? 'Conversation' : `${count} conversations`;

      const restorePreviousFolders = () => {
        const grouped = new Map<BulkThreadAction, string[]>();
        for (const id of threadIds) {
          const prevFolder = previousFolderById.get(id) ?? 'inbox';
          const restoreAction: BulkThreadAction =
            prevFolder === 'archive'
              ? 'archive'
              : prevFolder === 'spam'
                ? 'spam'
                : prevFolder === 'trash'
                  ? 'trash'
                  : 'inbox';
          const bucket = grouped.get(restoreAction) ?? [];
          bucket.push(id);
          grouped.set(restoreAction, bucket);
        }
        for (const [undoAction, ids] of grouped.entries()) {
          bulkMutation.mutate({ threadIds: ids, action: undoAction });
        }
      };

      if (action === 'archive') {
        showActionToast(`${noun} archived`, { onUndo: restorePreviousFolders });
      } else if (action === 'trash') {
        showActionToast(`${noun} moved to Trash`, { onUndo: restorePreviousFolders });
      } else if (action === 'spam') {
        showActionToast(`${noun} reported as spam`, { onUndo: restorePreviousFolders });
      } else if (action === 'inbox') {
        showActionToast(`${noun} moved to Inbox`, { onUndo: restorePreviousFolders });
      } else if (action === 'delete_forever') {
        showActionToast(`${noun} permanently deleted`);
      } else if (action === 'unread') {
        showActionToast(`${noun} marked as unread`, {
          onUndo: () => bulkMutation.mutate({ threadIds, action: 'read' }),
        });
      } else if (action === 'add_label' && labelId) {
        const lblName = labels.find((l) => l.id === labelId)?.name ?? 'label';
        showActionToast(`Applied "${lblName}" to ${noun.toLowerCase()}`, {
          onUndo: () => bulkMutation.mutate({ threadIds, action: 'remove_label', labelId }),
        });
      } else if (action === 'remove_label' && labelId) {
        const lblName = labels.find((l) => l.id === labelId)?.name ?? 'label';
        showActionToast(`Removed "${lblName}" from ${noun.toLowerCase()}`, {
          onUndo: () => bulkMutation.mutate({ threadIds, action: 'add_label', labelId }),
        });
      }
    },
    [bulkMutation, labels, showActionToast, threads],
  );

  const handleConfirmDeleteForever = useCallback(
    (threadIds: string[]) => {
      if (threadIds.length === 0) return;
      const n = threadIds.length;
      setConfirmState({
        title: `Delete ${n === 1 ? 'conversation' : `${n} conversations`} forever?`,
        description:
          'This will permanently erase the selected messages and attachments. This action cannot be undone.',
        confirmLabel: 'Delete forever',
        variant: 'danger',
        onConfirm: () => {
          handleBulkAction(threadIds, 'delete_forever');
        },
      });
    },
    [handleBulkAction],
  );

  const handleEmptyTrashOrSpam = useCallback(() => {
    if (selectedFolder !== 'trash' && selectedFolder !== 'spam') return;
    const folderLabel = selectedFolder === 'trash' ? 'Trash' : 'Spam';
    const targetFolder = selectedFolder;
    const bizFilter = selectedBusinessId ?? undefined;

    setConfirmState({
      title: `Empty ${folderLabel} now?`,
      description: `All conversations currently in ${folderLabel}${
        selectedBusiness ? ` for ${selectedBusiness.name}` : ''
      } will be permanently deleted. This cannot be undone.`,
      confirmLabel: `Empty ${folderLabel}`,
      variant: 'danger',
      onConfirm: async () => {
        let deletedTotal = 0;
        // Loop in safe batches of 100 until folder is empty
        for (let guard = 0; guard < 50; guard++) {
          const page = await api.listThreads({
            businessId: bizFilter,
            folder: targetFolder,
            limit: 100,
          });
          if (page.items.length === 0) break;
          const ids = page.items.map((t) => t.id);
          await api.bulkThreads({ threadIds: ids, action: 'delete_forever' });
          deletedTotal += ids.length;
          if (!page.nextCursor) break;
        }
        setSelectedThreadId(null);
        setCheckedIds(new Set());
        refreshAll();
        showActionToast(
          deletedTotal > 0
            ? `Emptied ${folderLabel} (${deletedTotal} conversation${deletedTotal > 1 ? 's' : ''} deleted)`
            : `${folderLabel} is already empty`,
        );
      },
    });
  }, [refreshAll, selectedBusiness, selectedBusinessId, selectedFolder, showActionToast]);

  const handleDeleteLabel = useCallback(
    (labelId: string, labelName: string) => {
      setConfirmState({
        title: `Delete label "${labelName}"?`,
        description:
          'The label will be removed from all conversations, but your emails will remain intact.',
        confirmLabel: 'Delete label',
        variant: 'danger',
        onConfirm: async () => {
          await api.deleteLabel(labelId);
          if (selectedLabelId === labelId) {
            setSelectedLabelId(null);
          }
          refreshAll();
          showActionToast(`Label "${labelName}" deleted`);
        },
      });
    },
    [refreshAll, selectedLabelId, showActionToast],
  );

  const handleDeleteDraft = useCallback(
    (draftId: string) => {
      void api
        .deleteDraft(draftId)
        .then(() => {
          if (composer?.draftId === draftId) {
            setComposer(null);
          }
          void queryClient.invalidateQueries({ queryKey: ['drafts'] });
          showActionToast('Draft discarded');
        })
        .catch(() => {
          showActionToast('Failed to discard draft');
        });
    },
    [composer?.draftId, queryClient, showActionToast],
  );

  const handleSelectThread = useCallback(
    (id: string) => {
      setSelectedThreadId(id);
      const t = threads.find((x) => x.id === id);
      if (t && t.unreadCount > 0) {
        handleBulkAction([id], 'read', undefined, { silent: true });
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
            .then(() => {
              refreshAll();
              showActionToast('Message sent');
            })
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
    [appMode, refreshAll, showActionToast],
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

  const handleToggleCheck = useCallback(
    (id: string, shiftKey = false) => {
      setCheckedIds((prev) => {
        const next = new Set(prev);
        if (shiftKey && lastCheckedIdRef.current && lastCheckedIdRef.current !== id) {
          const anchorIdx = threads.findIndex((t) => t.id === lastCheckedIdRef.current);
          const targetIdx = threads.findIndex((t) => t.id === id);
          if (anchorIdx !== -1 && targetIdx !== -1) {
            const shouldCheck = !prev.has(id);
            const [start, end] =
              anchorIdx < targetIdx ? [anchorIdx, targetIdx] : [targetIdx, anchorIdx];
            for (let i = start; i <= end; i++) {
              const tid = threads[i]?.id;
              if (!tid) continue;
              if (shouldCheck) next.add(tid);
              else next.delete(tid);
            }
            lastCheckedIdRef.current = id;
            return next;
          }
        }
        if (next.has(id)) next.delete(id);
        else next.add(id);
        lastCheckedIdRef.current = id;
        return next;
      });
    },
    [threads],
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
      onToggleCheckSelected: () => {
        if (selectedThreadId) handleToggleCheck(selectedThreadId, false);
      },
      onArchive: () => {
        if (selectedThreadId) handleBulkAction([selectedThreadId], 'archive');
      },
      onTrash: () => {
        if (selectedThreadId) handleBulkAction([selectedThreadId], 'trash');
      },
      onStar: () => {
        const cur = threads.find((t) => t.id === selectedThreadId);
        if (cur) {
          handleBulkAction([cur.id], cur.isStarred ? 'unstar' : 'star', undefined, { silent: true });
        }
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
      onNavigateFolder: (folder: NavFolder) => {
        setSelectedLabelId(null);
        setSelectedFolder(folder);
        setSelectedThreadId(null);
        setCheckedIds(new Set());
      },
      onEscape: () => {
        if (mobileSidebarOpen) {
          setMobileSidebarOpen(false);
          return;
        }
        if (checkedIds.size > 0) {
          setCheckedIds(new Set());
          return;
        }
        if ((isMobile || layoutMode === 'classic') && selectedThreadId) {
          setSelectedThreadId(null);
        }
      },
    }),
    [
      openNewComposer,
      threads,
      selectedThreadId,
      handleSelectThread,
      handleToggleCheck,
      handleBulkAction,
      threadDetailQuery.data,
      openReplyComposer,
      mobileSidebarOpen,
      checkedIds.size,
      isMobile,
      layoutMode,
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

  const effectiveLayoutMode: 'split' | 'classic' = isMobile ? 'classic' : layoutMode;
  const showListPane = effectiveLayoutMode === 'split' || !selectedThreadId;
  const showReaderPane = effectiveLayoutMode === 'split' || Boolean(selectedThreadId);

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[var(--surface-shell)] text-[var(--ink-primary)]">
      {/* Full-width Gmail Top Header */}
      <TopSearchBar
        searchInputRef={searchInputRef}
        query={searchQuery}
        onQueryChange={setSearchQuery}
        businesses={businesses}
        darkMode={darkMode}
        onToggleDarkMode={() => setDarkMode((v) => !v)}
        layoutMode={layoutMode}
        onToggleLayoutMode={() =>
          setLayoutMode((m) => (m === 'split' ? 'classic' : 'split'))
        }
        sidebarCollapsed={sidebarCollapsed}
        onToggleSidebar={() => {
          if (isMobile) setMobileSidebarOpen((v) => !v);
          else setSidebarCollapsed((v) => !v);
        }}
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
          mobileOpen={mobileSidebarOpen}
          onCloseMobile={() => setMobileSidebarOpen(false)}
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
            showActionToast(`Label "${name}" created`);
          }}
          onDeleteLabel={handleDeleteLabel}
          draftCount={drafts.length}
          storageUsage={storageUsageQuery.data}
          onCompose={openNewComposer}
          onOpenSettings={() => openSettingsAt('businesses')}
          onOpenStorage={() => openSettingsAt('sync')}
        />

        {/* Gmail Rounded Main Workspace Surface */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--surface-canvas)] shadow-[0_1px_2px_rgba(0,0,0,0.06)] md:mr-4 md:mb-4 md:rounded-2xl">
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
                totalThreadsCount={totalThreadsCount}
                currentFolder={selectedFolder}
                drafts={drafts}
                allLabels={labels}
                isDraftsFolder={selectedFolder === 'drafts'}
                isLoading={threadsQuery.isLoading}
                isRefreshing={syncMutation.isPending || threadsQuery.isFetching}
                hasMore={Boolean(threadsQuery.hasNextPage)}
                isLoadingMore={threadsQuery.isFetchingNextPage}
                onLoadMore={() => void threadsQuery.fetchNextPage()}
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
                onToggleCheck={handleToggleCheck}
                onToggleCheckAll={() => {
                  lastCheckedIdRef.current = null;
                  if (threads.every((t) => checkedIds.has(t.id))) {
                    setCheckedIds(new Set());
                  } else {
                    setCheckedIds(new Set(threads.map((t) => t.id)));
                  }
                }}
                onSelectThread={handleSelectThread}
                onOpenDraft={openDraftInComposer}
                onDeleteDraft={handleDeleteDraft}
                onEmptyFolder={handleEmptyTrashOrSpam}
                onConfirmDeleteForever={handleConfirmDeleteForever}
                onBulkAction={(ids, action, labelId) =>
                  handleBulkAction(ids, action, labelId, {
                    silent: action === 'star' || action === 'unstar' || action === 'read',
                  })
                }
                fullWidth={effectiveLayoutMode === 'classic'}
              />
            )}

            {showReaderPane && (
              <ThreadView
                thread={threadDetailQuery.data}
                isLoading={threadDetailQuery.isLoading}
                allLabels={labels}
                darkMode={darkMode}
                showBackButton={effectiveLayoutMode === 'classic'}
                onBack={() => setSelectedThreadId(null)}
                onBulkAction={(ids, action, labelId) =>
                  handleBulkAction(ids, action, labelId, {
                    silent: action === 'star' || action === 'unstar',
                  })
                }
                onConfirmDeleteForever={handleConfirmDeleteForever}
                onNotify={(msg) => showActionToast(msg)}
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

      {/* Action Feedback & Undo Toast */}
      {actionToast && (
        <ActionToast
          toast={actionToast}
          offsetBottom={Boolean(undoToast)}
          onDismiss={() => setActionToast(null)}
        />
      )}

      {/* Custom Confirmation Dialog */}
      <ConfirmDialog
        open={Boolean(confirmState)}
        title={confirmState?.title ?? ''}
        description={confirmState?.description ?? ''}
        confirmLabel={confirmState?.confirmLabel}
        variant={confirmState?.variant}
        busy={confirmBusy}
        onCancel={() => {
          if (!confirmBusy) setConfirmState(null);
        }}
        onConfirm={() => {
          if (!confirmState) return;
          setConfirmBusy(true);
          void Promise.resolve(confirmState.onConfirm())
            .catch((err) => {
              showActionToast(err instanceof Error ? err.message : 'Operation failed');
            })
            .finally(() => {
              setConfirmBusy(false);
              setConfirmState(null);
            });
        }}
      />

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
        darkMode={darkMode}
        layoutMode={layoutMode}
        appMode={appMode}
        onSelectBusiness={(id) => {
          setSelectedBusinessId(id);
          setSelectedThreadId(null);
          setCheckedIds(new Set());
        }}
        onSelectFolder={(folder) => {
          setSelectedLabelId(null);
          setSelectedFolder(folder);
          setSelectedThreadId(null);
          setCheckedIds(new Set());
        }}
        onToggleDarkMode={() => setDarkMode((v) => !v)}
        onToggleLayoutMode={() =>
          setLayoutMode((m) => (m === 'split' ? 'classic' : 'split'))
        }
        onCompose={openNewComposer}
        onTriggerSync={() => {
          if (appMode === 'cloud') refreshAll();
          else syncMutation.mutate();
        }}
        onOpenSettings={() => openSettingsAt('businesses')}
      />
    </div>
  );
}
