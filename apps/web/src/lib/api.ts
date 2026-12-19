import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type {
  AttachmentDTO,
  AuthStatusDTO,
  BulkThreadRequest,
  BusinessDTO,
  ContactDTO,
  DnsCheckResult,
  DraftDTO,
  DriveMetadataBackupResponse,
  DriveRestoreResponse,
  DriveSyncBackfillResponse,
  DriveSyncConfigSummaryDTO,
  DriveSyncTestResponse,
  IdentityDTO,
  LabelDTO,
  OriginalMessageDTO,
  OutboundProviderSummaryDTO,
  SendEmailRequest,
  SendEmailResponse,
  StorageUsageDTO,
  SyncStatusDTO,
  ThreadDetailDTO,
  ThreadListResponse,
  UpsertDriveSyncConfigInput,
  UpsertProviderInput,
} from '@zvmail/shared';

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const errJson = (await res.json()) as { message?: string; error?: string };
      message = errJson.message || errJson.error || message;
    } catch {
      // ignore
    }
    throw new Error(message);
  }
  return (await res.json()) as T;
}

export const api = {
  // Authentication (enforced in Cloudflare Cloud mode, auto-authenticated in Local mode)
  getAuthStatus: () => request<AuthStatusDTO>('/api/auth/me'),
  login: (password: string) =>
    request<{ ok: boolean; authenticated: boolean }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),
  logout: () => request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),

  // Single Domain & Identities
  getDomain: () => request<{ domain: BusinessDTO | null }>('/api/domain'),
  saveDomain: (payload: {
    name: string;
    domain: string;
    color?: string;
    defaultIdentity?: {
      email: string;
      displayName: string;
      replyTo?: string | null;
      signatureHtml?: string;
      signatureText?: string;
      isDefault?: boolean;
    };
  }) =>
    request<{ domain: BusinessDTO | null }>('/api/domain', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  listBusinesses: () => request<{ items: BusinessDTO[] }>('/api/businesses'),
  createBusiness: (payload: {
    name: string;
    domain: string;
    color: string;
    slug?: string;
    defaultIdentity?: {
      email: string;
      displayName: string;
      replyTo?: string | null;
      signatureHtml?: string;
      signatureText?: string;
      isDefault?: boolean;
    };
  }) =>
    request<BusinessDTO>('/api/businesses', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateBusiness: (
    id: string,
    payload: { name?: string; domain?: string; color?: string; isActive?: boolean },
  ) =>
    request<{ ok: boolean }>(`/api/businesses/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteBusiness: (id: string) =>
    request<{ ok: boolean }>(`/api/businesses/${id}?confirm=true`, { method: 'DELETE' }),

  createIdentity: (
    businessId: string,
    payload: {
      email: string;
      displayName: string;
      replyTo?: string | null;
      signatureHtml?: string;
      signatureText?: string;
      isDefault?: boolean;
    },
  ) =>
    request<IdentityDTO>(`/api/businesses/${businessId}/identities`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateIdentity: (
    id: string,
    payload: {
      displayName?: string;
      replyTo?: string | null;
      signatureHtml?: string;
      signatureText?: string;
      isDefault?: boolean;
    },
  ) =>
    request<{ ok: boolean }>(`/api/identities/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteIdentity: (id: string) =>
    request<{ ok: boolean }>(`/api/identities/${id}`, { method: 'DELETE' }),

  upsertProvider: (businessId: string, payload: UpsertProviderInput) =>
    request<OutboundProviderSummaryDTO>(`/api/businesses/${businessId}/provider`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  testProvider: (businessId: string, testEmail?: string) =>
    request<{ ok: boolean; message: string }>(`/api/businesses/${businessId}/provider/test`, {
      method: 'POST',
      body: JSON.stringify(testEmail ? { testEmail } : {}),
    }),

  // Threads & Messages
  listThreads: (params: {
    businessId?: string;
    folder?: string;
    labelId?: string;
    q?: string;
    cursor?: string;
    limit?: number;
  }) => {
    const sp = new URLSearchParams();
    if (params.businessId) sp.set('businessId', params.businessId);
    if (params.folder) sp.set('folder', params.folder);
    if (params.labelId) sp.set('labelId', params.labelId);
    if (params.q) sp.set('q', params.q);
    if (params.cursor) sp.set('cursor', params.cursor);
    if (params.limit) sp.set('limit', String(params.limit));
    return request<ThreadListResponse>(`/api/threads?${sp.toString()}`);
  },
  getThread: (id: string) => request<ThreadDetailDTO>(`/api/threads/${id}`),
  bulkThreads: (payload: BulkThreadRequest) =>
    request<{ ok: boolean }>('/api/threads/bulk', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  getOriginalMessage: (messageId: string) =>
    request<OriginalMessageDTO>(`/api/messages/${messageId}/original`),

  // Drafts & Sending
  listDrafts: (businessId?: string) =>
    request<{ items: DraftDTO[] }>(
      businessId ? `/api/drafts?businessId=${encodeURIComponent(businessId)}` : '/api/drafts',
    ),
  createDraft: (payload: {
    businessId: string;
    identityId: string;
    threadId?: string | null;
    replyToMessageId?: string | null;
    mode?: 'new' | 'reply' | 'reply_all' | 'forward';
    to: Array<{ name?: string; address: string }>;
    cc?: Array<{ name?: string; address: string }>;
    bcc?: Array<{ name?: string; address: string }>;
    subject: string;
    bodyHtml: string;
    bodyText: string;
  }) =>
    request<DraftDTO>('/api/drafts', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateDraft: (
    id: string,
    payload: {
      businessId: string;
      identityId: string;
      threadId?: string | null;
      replyToMessageId?: string | null;
      mode?: 'new' | 'reply' | 'reply_all' | 'forward';
      to: Array<{ name?: string; address: string }>;
      cc?: Array<{ name?: string; address: string }>;
      bcc?: Array<{ name?: string; address: string }>;
      subject: string;
      bodyHtml: string;
      bodyText: string;
    },
  ) =>
    request<{ ok: boolean; updatedAt: string }>(`/api/drafts/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  uploadDraftAttachment: (draftId: string, file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    return request<AttachmentDTO>(`/api/drafts/${draftId}/attachments`, {
      method: 'POST',
      body: fd,
    });
  },
  deleteDraft: (id: string) =>
    request<{ ok: boolean }>(`/api/drafts/${id}`, { method: 'DELETE' }),

  sendEmail: (payload: SendEmailRequest) =>
    request<SendEmailResponse>('/api/send', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  undoSend: (queueId: string) =>
    request<{ ok: boolean; cancelled: boolean; payload?: SendEmailRequest }>(
      `/api/send/${queueId}/undo`,
      { method: 'POST' },
    ),

  // Labels & Contacts
  listLabels: (businessId?: string) =>
    request<{ items: LabelDTO[] }>(
      businessId ? `/api/labels?businessId=${encodeURIComponent(businessId)}` : '/api/labels',
    ),
  createLabel: (payload: { name: string; color: string; businessId?: string | null }) =>
    request<LabelDTO>('/api/labels', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteLabel: (id: string) =>
    request<{ ok: boolean }>(`/api/labels/${id}`, { method: 'DELETE' }),
  searchContacts: (q: string, businessId?: string) => {
    const sp = new URLSearchParams();
    sp.set('q', q);
    if (businessId) sp.set('businessId', businessId);
    return request<{ items: ContactDTO[] }>(`/api/contacts?${sp.toString()}`);
  },

  // Sync, Storage & DNS
  getSyncStatus: () => request<SyncStatusDTO>('/api/sync/status'),
  getStorageUsage: () => request<StorageUsageDTO>('/api/storage/usage'),
  triggerSync: () =>
    request<{ importedCount: number; ackedCount: number; status: SyncStatusDTO }>(
      '/api/sync/trigger',
      { method: 'POST' },
    ),
  checkDns: (businessId: string, dkimSelector?: string) => {
    const qs = dkimSelector ? `?dkimSelector=${encodeURIComponent(dkimSelector)}` : '';
    return request<DnsCheckResult>(`/api/businesses/${businessId}/dns-check${qs}`);
  },

  // Google Drive Archive Sync (Cloud mode)
  getDriveSync: () => request<DriveSyncConfigSummaryDTO>('/api/drive-sync'),
  saveDriveSync: (payload: UpsertDriveSyncConfigInput) =>
    request<DriveSyncConfigSummaryDTO>('/api/drive-sync', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  deleteDriveSync: () => request<{ ok: boolean }>('/api/drive-sync', { method: 'DELETE' }),
  testDriveSync: () =>
    request<DriveSyncTestResponse>('/api/drive-sync/test', { method: 'POST' }),
  backfillDriveSync: (limit = 10) =>
    request<DriveSyncBackfillResponse>('/api/drive-sync/backfill', {
      method: 'POST',
      body: JSON.stringify({ limit }),
    }),
  backupDriveMetadata: () =>
    request<DriveMetadataBackupResponse>('/api/drive-sync/backup-metadata', {
      method: 'POST',
    }),
  restoreFromDrive: (offset = 0, limit = 5) =>
    request<DriveRestoreResponse>('/api/drive-sync/restore', {
      method: 'POST',
      body: JSON.stringify({ offset, limit }),
    }),
};

export function useRealtimeEvents(enabled: boolean) {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!enabled) return;
    const es = new EventSource('/api/events');

    const invalidateMail = () => {
      void queryClient.invalidateQueries({ queryKey: ['threads'] });
      void queryClient.invalidateQueries({ queryKey: ['thread'] });
      void queryClient.invalidateQueries({ queryKey: ['businesses'] });
      void queryClient.invalidateQueries({ queryKey: ['sync-status'] });
      void queryClient.invalidateQueries({ queryKey: ['storage-usage'] });
      void queryClient.invalidateQueries({ queryKey: ['drafts'] });
    };

    es.addEventListener('thread:new', invalidateMail);
    es.addEventListener('sync:completed', invalidateMail);
    es.addEventListener('send:completed', invalidateMail);
    es.addEventListener('send:failed', invalidateMail);

    return () => {
      es.close();
    };
  }, [queryClient, enabled]);
}
