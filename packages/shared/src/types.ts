// Shared TypeScript Contracts for MultiBiz Webmail

export type StorageMode = 'r2' | 'd1_only';
export type MailFolder = 'inbox' | 'sent' | 'archive' | 'spam' | 'trash';
export type ProviderType = 'smtp' | 'resend' | 'brevo' | 'smtp2go' | 'custom_http';
export type CustomHttpPayloadFormat = 'standard' | 'brevo' | 'smtp2go' | 'resend';
export type AuthVerdict = 'pass' | 'fail' | 'softfail' | 'neutral' | 'none' | 'unknown';

export interface AuthStatusDTO {
  authRequired: boolean;
  authenticated: boolean;
  mode: 'cloud' | 'local';
}

export interface EmailAddress {
  name?: string;
  address: string;
}

export interface AuthResults {
  spf: AuthVerdict;
  dkim: AuthVerdict;
  dmarc: AuthVerdict;
  rawHeader?: string;
}

// --- Cloudflare Edge Worker Contracts ---

export interface EdgeQueueItem {
  edgeId: string;
  recipientDomain: string;
  envelopeFrom: string;
  envelopeTo: string;
  subjectPreview: string;
  rfcMessageId: string | null;
  sizeBytes: number;
  storageMode: StorageMode;
  createdAt: string;
}

export interface EdgePendingResponse {
  items: EdgeQueueItem[];
  totalPending: number;
}

export interface EdgeAckRequest {
  edgeIds: string[];
}

export interface EdgeAckResponse {
  purged: string[];
  missing: string[];
}

export interface EdgePushWebhookPayload {
  event: 'mail.received';
  edgeId: string;
  recipientDomain: string;
  timestamp: number;
}

// --- Local Webmail Domain Models ---

export interface IdentityDTO {
  id: string;
  businessId: string;
  email: string;
  displayName: string;
  replyTo: string | null;
  signatureHtml: string;
  signatureText: string;
  isDefault: boolean;
}

export interface OutboundProviderSummaryDTO {
  id: string;
  providerType: ProviderType;
  dkimSelector: string;
  isVerified: boolean;
  lastTestedAt: string | null;
  // Non-sensitive display metadata only (e.g. smtp host or masked key)
  summaryLabel: string;
}

export interface BusinessDTO {
  id: string;
  name: string;
  slug: string;
  domain: string;
  color: string;
  isActive: boolean;
  isSystem: boolean;
  unreadCount: number;
  identities: IdentityDTO[];
  provider: OutboundProviderSummaryDTO | null;
}

export interface AttachmentDTO {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  contentId: string | null;
  isInline: boolean;
  downloadUrl: string;
}

export interface LabelDTO {
  id: string;
  businessId: string | null;
  name: string;
  color: string;
}

export interface ThreadSummaryDTO {
  id: string;
  businessId: string;
  businessName: string;
  businessColor: string;
  subject: string;
  snippet: string;
  participants: EmailAddress[];
  folder: MailFolder;
  isStarred: boolean;
  hasAttachments: boolean;
  messageCount: number;
  unreadCount: number;
  labels: LabelDTO[];
  lastMessageAt: string;
}

export interface ThreadListResponse {
  items: ThreadSummaryDTO[];
  nextCursor: string | null;
  totalCount: number;
}

export interface MessageDTO {
  id: string;
  threadId: string;
  businessId: string;
  identityId: string | null;
  direction: 'inbound' | 'outbound';
  rfcMessageId: string | null;
  from: EmailAddress;
  to: EmailAddress[];
  cc: EmailAddress[];
  bcc: EmailAddress[];
  subject: string;
  bodyText: string;
  bodyHtml: string;
  hasAttachments: boolean;
  isRead: boolean;
  isStarred: boolean;
  authResults: AuthResults;
  attachments: AttachmentDTO[];
  sentAt: string;
}

export interface ThreadDetailDTO extends ThreadSummaryDTO {
  messages: MessageDTO[];
}

export interface OriginalMessageDTO {
  messageId: string;
  rawEml: string;
  authResults: AuthResults;
  headers: Record<string, string | string[]>;
}

export interface DraftDTO {
  id: string;
  businessId: string;
  identityId: string;
  threadId: string | null;
  replyToMessageId: string | null;
  mode: 'new' | 'reply' | 'reply_all' | 'forward';
  to: EmailAddress[];
  cc: EmailAddress[];
  bcc: EmailAddress[];
  subject: string;
  bodyHtml: string;
  bodyText: string;
  attachments: AttachmentDTO[];
  updatedAt: string;
}

export interface ContactDTO {
  id: string;
  businessId: string | null;
  email: string;
  name: string;
  interactionCount: number;
  lastInteractedAt: string;
}

export type BulkThreadAction =
  | 'read'
  | 'unread'
  | 'star'
  | 'unstar'
  | 'archive'
  | 'inbox'
  | 'trash'
  | 'spam'
  | 'delete_forever'
  | 'add_label'
  | 'remove_label';

export interface BulkThreadRequest {
  threadIds: string[];
  action: BulkThreadAction;
  labelId?: string;
}

export interface SendEmailRequest {
  draftId?: string;
  businessId: string;
  identityId: string;
  threadId?: string;
  replyToMessageId?: string;
  to: EmailAddress[];
  cc?: EmailAddress[];
  bcc?: EmailAddress[];
  subject: string;
  bodyHtml: string;
  bodyText: string;
  attachmentIds?: string[];
  immediate?: boolean;
}

export interface SendEmailResponse {
  queueId: string;
  status: 'scheduled' | 'sending';
  sendAt: string;
  undoWindowMs: number;
}

export interface DnsCheckResult {
  domain: string;
  checkedAt: string;
  score: number; // 0 - 100
  mx: { status: 'pass' | 'warn' | 'fail'; records: string[]; message: string };
  spf: { status: 'pass' | 'warn' | 'fail'; records: string[]; message: string };
  dmarc: { status: 'pass' | 'warn' | 'fail'; record: string | null; message: string };
  dkim: { status: 'pass' | 'warn' | 'fail'; selector: string; record: string | null; message: string };
}

export interface SyncStatusDTO {
  isSyncing: boolean;
  edgeConfigured: boolean;
  mode: 'pull' | 'hybrid';
  lastSyncAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  pendingOnEdge: number;
  totalImported: number;
}

export type SseEventType =
  | 'sync:started'
  | 'sync:completed'
  | 'thread:new'
  | 'send:completed'
  | 'send:failed'
  | 'ping';

// --- Google Drive Archive Sync Contracts ---

export interface DriveSyncConfigSummaryDTO {
  configured: boolean;
  enabled: boolean;
  webhookUrl: string;
  rootFolderName: string;
  syncInbound: boolean;
  syncOutbound: boolean;
  hasSecret: boolean;
  driveFolderUrl: string | null;
  syncedCount: number;
  failedCount: number;
  pendingCount: number;
  lastSyncAt: string | null;
  lastError: string | null;
}

export interface DriveSyncTestResponse {
  ok: boolean;
  message: string;
  folderUrl?: string | null;
  accountEmail?: string | null;
}

export interface DriveSyncBackfillResponse {
  attempted: number;
  synced: number;
  failed: number;
  remainingPending: number;
  errors: string[];
}

export interface DriveMetadataBackupResponse {
  ok: boolean;
  businessesCount: number;
  identitiesCount: number;
  labelsCount: number;
  threadsCount: number;
  fileUrl: string | null;
  backedUpAt: string;
}

export interface DriveRestoreLogEntry {
  prefix: string;
  domain: string;
  direction: 'inbound' | 'outbound';
  subject?: string;
  status: 'restored' | 'skipped' | 'failed';
  detail: string;
}

export interface DriveRestoreResponse {
  metadataFound: boolean;
  businessesRestored: number;
  identitiesRestored: number;
  labelsRestored: number;
  totalFiles: number;
  messagesScanned: number;
  messagesRestored: number;
  messagesSkipped: number;
  messagesFailed: number;
  remainingFiles: number;
  nextOffset: number | null;
  entries: DriveRestoreLogEntry[];
  errors: string[];
}

// --- Storage Monitor Contracts (Cloudflare D1 / Local SQLite) ---

export type StorageHealthLevel = 'healthy' | 'warning' | 'critical';

export interface StorageUsageDTO {
  mode: 'cloud' | 'local';
  storageMode: StorageMode;
  usedBytes: number;
  limitBytes: number;
  percentUsed: number;
  sizeSource: 'd1_meta' | 'sqlite_pragma' | 'estimated';
  health: StorageHealthLevel;
  breakdown: {
    messagesBytes: number;
    rawBlobsBytes: number;
    attachmentBlobsBytes: number;
    otherBytes: number;
  };
  counts: {
    threads: number;
    messages: number;
    attachments: number;
    rawBlobCount: number;
    trashThreads: number;
    spamThreads: number;
    driveSyncedMessages: number;
    prunableRawBlobBytes: number;
  };
  measuredAt: string;
}
