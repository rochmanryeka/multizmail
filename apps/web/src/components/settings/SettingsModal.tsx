import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Copy,
  Database,
  DatabaseBackup,
  Download,
  ExternalLink,
  Globe,
  HardDrive,
  KeyRound,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Send,
  Square,
  Terminal,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import {
  escapeHtmlText,
  type BusinessDTO,
  type CustomHttpPayloadFormat,
  type DnsCheckResult,
  type DriveSyncConfigSummaryDTO,
  type IdentityDTO,
  type ProviderType,
  type StorageUsageDTO,
  type SyncStatusDTO,
  type UpsertProviderInput,
} from '@multibiz/shared';
import { api } from '../../lib/api.js';
import { formatBytes, formatRelativeTime } from '../../lib/format.js';
import { ConfirmDialog } from '../ui/ConfirmDialog.js';

export type SettingsTab = 'businesses' | 'providers' | 'dns' | 'drive' | 'sync';

interface SettingsModalProps {
  open: boolean;
  initialTab?: SettingsTab;
  onClose: () => void;
  businesses: BusinessDTO[];
  syncStatus: SyncStatusDTO | undefined;
  storageUsage: StorageUsageDTO | undefined;
  storageLoading?: boolean;
  appMode: 'cloud' | 'local';
  onRefreshData: () => void;
  onRefreshStorage: () => void;
  onTriggerSync: () => void;
}

const BIZ_COLORS = ['#2563EB', '#059669', '#7C3AED', '#D97706', '#DC2626', '#0891B2'];

export function SettingsModal(props: SettingsModalProps) {
  const {
    open,
    initialTab,
    onClose,
    businesses,
    syncStatus,
    storageUsage,
    storageLoading,
    appMode,
    onRefreshData,
    onRefreshStorage,
    onTriggerSync,
  } = props;
  const [tab, setTab] = useState<SettingsTab>(initialTab ?? 'businesses');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Add business form
  const [bizName, setBizName] = useState('');
  const [bizDomain, setBizDomain] = useState('');
  const [bizColor, setBizColor] = useState(BIZ_COLORS[0]!);
  const [bizEmail, setBizEmail] = useState('');
  const [bizDisplayName, setBizDisplayName] = useState('');
  const [bizSignature, setBizSignature] = useState('');

  // Add identity form
  const [newIdBizId, setNewIdBizId] = useState('');
  const [newIdEmail, setNewIdEmail] = useState('');
  const [newIdName, setNewIdName] = useState('');
  const [newIdSig, setNewIdSig] = useState('');

  // Edit existing business state
  const [editingBizId, setEditingBizId] = useState<string | null>(null);
  const [editBizName, setEditBizName] = useState('');
  const [editBizDomain, setEditBizDomain] = useState('');
  const [editBizColor, setEditBizColor] = useState(BIZ_COLORS[0]!);
  const [savingEditBiz, setSavingEditBiz] = useState(false);

  // Edit existing identity state
  const [editingIdId, setEditingIdId] = useState<string | null>(null);
  const [editIdName, setEditIdName] = useState('');
  const [editIdReplyTo, setEditIdReplyTo] = useState('');
  const [editIdSig, setEditIdSig] = useState('');
  const [editIdDefault, setEditIdDefault] = useState(false);
  const [savingEditId, setSavingEditId] = useState(false);

  // Confirmation modal (replaces native window.confirm)
  const [confirmModal, setConfirmModal] = useState<{
    title: string;
    description: string;
    confirmLabel: string;
    variant: 'default' | 'danger';
    onConfirm: () => Promise<void> | void;
  } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  // Provider form
  const userBusinesses = businesses.filter((b) => !b.isSystem);
  const [provBizId, setProvBizId] = useState(userBusinesses[0]?.id ?? '');
  const [provType, setProvType] = useState<ProviderType>(appMode === 'cloud' ? 'brevo' : 'brevo');
  const [smtpHost, setSmtpHost] = useState('smtp-relay.brevo.com');
  const [smtpPort, setSmtpPort] = useState(587);
  const [smtpSecure, setSmtpSecure] = useState(false);
  const [smtpUser, setSmtpUser] = useState('');
  const [smtpPass, setSmtpPass] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [customEndpointUrl, setCustomEndpointUrl] = useState('');
  const [customHeaderName, setCustomHeaderName] = useState('Authorization');
  const [customHeaderPrefix, setCustomHeaderPrefix] = useState('Bearer ');
  const [customPayloadFormat, setCustomPayloadFormat] =
    useState<CustomHttpPayloadFormat>('standard');
  const [dkimSelector, setDkimSelector] = useState('mail');
  const [testEmail, setTestEmail] = useState('');
  const [testingProv, setTestingProv] = useState(false);

  // DNS checker
  const [dnsBizId, setDnsBizId] = useState(userBusinesses[0]?.id ?? '');
  const [dnsSelector, setDnsSelector] = useState('default');
  const [dnsResult, setDnsResult] = useState<DnsCheckResult | null>(null);
  const [checkingDns, setCheckingDns] = useState(false);

  // Google Drive Archive Sync (Cloud mode)
  const [driveSummary, setDriveSummary] = useState<DriveSyncConfigSummaryDTO | null>(null);
  const [driveEnabled, setDriveEnabled] = useState(true);
  const [driveWebhookUrl, setDriveWebhookUrl] = useState('');
  const [driveSecret, setDriveSecret] = useState('');
  const [driveRootFolder, setDriveRootFolder] = useState('MultiZmail Archive');
  const [driveSyncInbound, setDriveSyncInbound] = useState(true);
  const [driveSyncOutbound, setDriveSyncOutbound] = useState(true);
  const [driveBusy, setDriveBusy] = useState(false);
  const [driveAction, setDriveAction] = useState<
    null | 'save' | 'test' | 'backfill' | 'metadata' | 'restore'
  >(null);
  const [restoreChunkSize, setRestoreChunkSize] = useState<number>(3);
  const [restoreProgress, setRestoreProgress] = useState<{
    running: boolean;
    stopped: boolean;
    chunk: number;
    processed: number;
    total: number;
    restored: number;
    skipped: number;
    failed: number;
    businesses: number;
    identities: number;
    labels: number;
  } | null>(null);
  const [restoreLogs, setRestoreLogs] = useState<
    Array<{
      id: number;
      time: string;
      level: 'info' | 'chunk' | 'ok' | 'skip' | 'warn' | 'err';
      text: string;
    }>
  >([]);
  const restoreAbortRef = useRef(false);
  const restoreLogSeqRef = useRef(0);
  const restoreLogEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (open && initialTab) {
      setTab(initialTab);
      setStatusMsg(null);
      setErrorMsg(null);
    }
  }, [open, initialTab]);

  useEffect(() => {
    if (!open || confirmModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, confirmModal, onClose]);

  useEffect(() => {
    restoreLogEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [restoreLogs]);

  useEffect(() => {
    if (!open || appMode !== 'cloud' || tab !== 'drive') return;
    let cancelled = false;
    void api
      .getDriveSync()
      .then((res) => {
        if (cancelled) return;
        setDriveSummary(res);
        setDriveEnabled(res.configured ? res.enabled : true);
        setDriveWebhookUrl(res.webhookUrl);
        setDriveRootFolder(res.rootFolderName || 'MultiZmail Archive');
        setDriveSyncInbound(res.syncInbound);
        setDriveSyncOutbound(res.syncOutbound);
      })
      .catch(() => {
        // ignore if not available
      });
    return () => {
      cancelled = true;
    };
  }, [open, appMode, tab]);

  if (!open) return null;

  const effectiveProvBizId = provBizId || userBusinesses[0]?.id || '';
  const effectiveDnsBizId = dnsBizId || userBusinesses[0]?.id || '';

  const showStatus = (msg: string) => {
    setErrorMsg(null);
    setStatusMsg(msg);
  };
  const showError = (err: unknown) => {
    setStatusMsg(null);
    setErrorMsg(err instanceof Error ? err.message : 'Operation failed');
  };

  const handleCreateBusiness = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const domain = bizDomain.trim().toLowerCase();
      const email = bizEmail.trim().toLowerCase() || `founder@${domain}`;
      await api.createBusiness({
        name: bizName.trim(),
        domain,
        color: bizColor,
        defaultIdentity: {
          email,
          displayName: bizDisplayName.trim() || bizName.trim(),
          signatureHtml: bizSignature.trim()
            ? `<p>${escapeHtmlText(bizSignature.trim()).replace(/\n/g, '<br/>')}</p>`
            : '',
          signatureText: bizSignature.trim(),
          isDefault: true,
        },
      });
      setBizName('');
      setBizDomain('');
      setBizEmail('');
      setBizDisplayName('');
      setBizSignature('');
      onRefreshData();
      showStatus(`Business "${bizName.trim()}" created.`);
    } catch (err) {
      showError(err);
    }
  };

  const handleAddIdentity = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newIdBizId) return;
    try {
      await api.createIdentity(newIdBizId, {
        email: newIdEmail.trim(),
        displayName: newIdName.trim(),
        signatureHtml: newIdSig.trim()
          ? `<p>${escapeHtmlText(newIdSig.trim()).replace(/\n/g, '<br/>')}</p>`
          : '',
        signatureText: newIdSig.trim(),
        isDefault: false,
      });
      setNewIdEmail('');
      setNewIdName('');
      setNewIdSig('');
      onRefreshData();
      showStatus('Sender identity added.');
    } catch (err) {
      showError(err);
    }
  };

  const startEditBusiness = (biz: BusinessDTO) => {
    setEditingBizId(biz.id);
    setEditBizName(biz.name);
    setEditBizDomain(biz.domain);
    setEditBizColor(biz.color);
    setEditingIdId(null);
  };

  const handleSaveEditBusiness = async (e: React.FormEvent, bizId: string) => {
    e.preventDefault();
    if (!editBizName.trim() || !editBizDomain.trim()) return;
    setSavingEditBiz(true);
    try {
      await api.updateBusiness(bizId, {
        name: editBizName.trim(),
        domain: editBizDomain.trim().toLowerCase(),
        color: editBizColor,
      });
      setEditingBizId(null);
      onRefreshData();
      showStatus('Business updated.');
    } catch (err) {
      showError(err);
    } finally {
      setSavingEditBiz(false);
    }
  };

  const startEditIdentity = (identity: IdentityDTO) => {
    setEditingIdId(identity.id);
    setEditIdName(identity.displayName);
    setEditIdReplyTo(identity.replyTo ?? '');
    setEditIdSig(identity.signatureText || '');
    setEditIdDefault(identity.isDefault);
    setEditingBizId(null);
  };

  const handleSaveEditIdentity = async (e: React.FormEvent, id: string) => {
    e.preventDefault();
    if (!editIdName.trim()) return;
    setSavingEditId(true);
    try {
      const sigText = editIdSig.trim();
      await api.updateIdentity(id, {
        displayName: editIdName.trim(),
        replyTo: editIdReplyTo.trim() ? editIdReplyTo.trim().toLowerCase() : null,
        signatureHtml: sigText
          ? `<p>${escapeHtmlText(sigText).replace(/\n/g, '<br/>')}</p>`
          : '',
        signatureText: sigText,
        isDefault: editIdDefault,
      });
      setEditingIdId(null);
      onRefreshData();
      showStatus('Sender identity updated.');
    } catch (err) {
      showError(err);
    } finally {
      setSavingEditId(false);
    }
  };

  const handleSaveProvider = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!effectiveProvBizId) return;
    try {
      let payload: UpsertProviderInput;
      if (provType === 'smtp') {
        payload = {
          providerType: 'smtp',
          host: smtpHost.trim(),
          port: Number(smtpPort),
          secure: smtpSecure,
          user: smtpUser.trim(),
          pass: smtpPass,
          dkimSelector: dkimSelector.trim() || 'default',
        };
      } else if (provType === 'resend') {
        payload = {
          providerType: 'resend',
          apiKey: apiKey.trim(),
          dkimSelector: dkimSelector.trim() || 'resend',
        };
      } else if (provType === 'brevo') {
        payload = {
          providerType: 'brevo',
          apiKey: apiKey.trim(),
          dkimSelector: dkimSelector.trim() || 'mail',
        };
      } else if (provType === 'smtp2go') {
        payload = {
          providerType: 'smtp2go',
          apiKey: apiKey.trim(),
          dkimSelector: dkimSelector.trim() || 's1',
        };
      } else {
        payload = {
          providerType: 'custom_http',
          endpointUrl: customEndpointUrl.trim(),
          authHeaderName: customHeaderName.trim() || 'Authorization',
          authHeaderPrefix: customHeaderPrefix,
          apiKey: apiKey.trim(),
          payloadFormat: customPayloadFormat,
          dkimSelector: dkimSelector.trim() || 'default',
        };
      }
      await api.upsertProvider(effectiveProvBizId, payload);
      setSmtpPass('');
      setApiKey('');
      onRefreshData();
      showStatus('Outbound provider saved & encrypted with AES-256-GCM.');
    } catch (err) {
      showError(err);
    }
  };

  const handleTestProvider = async () => {
    if (!effectiveProvBizId) return;
    setTestingProv(true);
    try {
      const res = await api.testProvider(
        effectiveProvBizId,
        testEmail.trim() || undefined,
      );
      onRefreshData();
      showStatus(res.message);
    } catch (err) {
      showError(err);
    } finally {
      setTestingProv(false);
    }
  };

  const handleCheckDns = async () => {
    if (!effectiveDnsBizId) return;
    setCheckingDns(true);
    try {
      const res = await api.checkDns(effectiveDnsBizId, dnsSelector.trim() || undefined);
      setDnsResult(res);
      setErrorMsg(null);
    } catch (err) {
      showError(err);
    } finally {
      setCheckingDns(false);
    }
  };

  const copyText = (txt: string, label = 'Copied to clipboard.') => {
    void navigator.clipboard.writeText(txt);
    showStatus(label);
  };

  const generateDriveSecret = () => {
    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    setDriveSecret(hex);
    showStatus('Generated 48-char random secret. Copy it into Google Apps Script before saving.');
  };

  const handleSaveDriveSync = async (e: React.FormEvent) => {
    e.preventDefault();
    setDriveBusy(true);
    setDriveAction('save');
    try {
      const updated = await api.saveDriveSync({
        enabled: driveEnabled,
        webhookUrl: driveWebhookUrl.trim(),
        secretToken: driveSecret.trim() || undefined,
        rootFolderName: driveRootFolder.trim() || 'MultiZmail Archive',
        syncInbound: driveSyncInbound,
        syncOutbound: driveSyncOutbound,
      });
      setDriveSummary(updated);
      setDriveSecret('');
      showStatus('Google Drive Sync saved & encrypted with AES-256-GCM.');
    } catch (err) {
      showError(err);
    } finally {
      setDriveBusy(false);
      setDriveAction(null);
    }
  };

  const handleTestDriveSync = async () => {
    setDriveBusy(true);
    setDriveAction('test');
    try {
      const res = await api.testDriveSync();
      const fresh = await api.getDriveSync();
      setDriveSummary(fresh);
      showStatus(
        res.accountEmail ? `${res.message} (${res.accountEmail})` : res.message,
      );
    } catch (err) {
      showError(err);
    } finally {
      setDriveBusy(false);
      setDriveAction(null);
    }
  };

  const handleBackfillDriveSync = async () => {
    setDriveBusy(true);
    setDriveAction('backfill');
    try {
      const res = await api.backfillDriveSync(10);
      const fresh = await api.getDriveSync();
      setDriveSummary(fresh);
      if (res.failed > 0 && res.errors[0]) {
        setErrorMsg(`Synced ${res.synced}/${res.attempted}, failed ${res.failed}: ${res.errors[0]}`);
        setStatusMsg(null);
      } else {
        showStatus(
          res.attempted === 0
            ? 'All matching emails are already synced to Google Drive.'
            : `Synced ${res.synced} email(s) to Google Drive. Remaining pending: ${res.remainingPending}.`,
        );
      }
    } catch (err) {
      showError(err);
    } finally {
      setDriveBusy(false);
      setDriveAction(null);
    }
  };

  const handleBackupDriveMetadata = async () => {
    setDriveBusy(true);
    setDriveAction('metadata');
    try {
      const res = await api.backupDriveMetadata();
      const fresh = await api.getDriveSync();
      setDriveSummary(fresh);
      showStatus(
        `Metadata backed up to Drive (${res.businessesCount} business(es), ${res.identitiesCount} identity(ies), ${res.labelsCount} label(s), ${res.threadsCount} thread state(s)).`,
      );
    } catch (err) {
      showError(err);
    } finally {
      setDriveBusy(false);
      setDriveAction(null);
    }
  };

  const appendRestoreLog = (
    level: 'info' | 'chunk' | 'ok' | 'skip' | 'warn' | 'err',
    text: string,
  ) => {
    const now = new Date();
    const time = now.toTimeString().slice(0, 8);
    restoreLogSeqRef.current += 1;
    const entry = { id: restoreLogSeqRef.current, time, level, text };
    setRestoreLogs((prev) => [...prev.slice(-249), entry]);
  };

  const handleStopRestore = () => {
    restoreAbortRef.current = true;
    appendRestoreLog('warn', 'Stop requested — finishing current chunk safely before halting...');
  };

  const runRestoreFromDrive = async () => {
    restoreAbortRef.current = false;
    setDriveBusy(true);
    setDriveAction('restore');
    setErrorMsg(null);
    setStatusMsg(null);
    setRestoreLogs([]);
    setRestoreProgress({
      running: true,
      stopped: false,
      chunk: 0,
      processed: 0,
      total: 0,
      restored: 0,
      skipped: 0,
      failed: 0,
      businesses: 0,
      identities: 0,
      labels: 0,
    });

    appendRestoreLog(
      'info',
      `Starting Google Drive chunked restore (${restoreChunkSize} emails/chunk, idempotent merge mode)...`,
    );

    let offset: number | null = 0;
    let totalFiles = 0;
    let processed = 0;
    let totalBiz = 0;
    let totalIds = 0;
    let totalLabels = 0;
    let totalRestored = 0;
    let totalSkipped = 0;
    let totalFailed = 0;
    let firstError = '';
    let chunkNum = 0;
    let wasStopped = false;

    try {
      while (offset !== null && chunkNum < 2000) {
        if (restoreAbortRef.current) {
          wasStopped = true;
          break;
        }

        chunkNum += 1;
        const chunkStart = offset + 1;
        const chunkEnd = totalFiles > 0 ? Math.min(totalFiles, offset + restoreChunkSize) : offset + restoreChunkSize;
        appendRestoreLog(
          'chunk',
          totalFiles > 0
            ? `Chunk #${chunkNum}: fetching emails ${chunkStart}–${chunkEnd} of ${totalFiles}...`
            : `Chunk #${chunkNum}: scanning Google Drive archive & loading workspace metadata...`,
        );

        // Retry transient Apps Script / network hiccups up to 2 times per chunk
        let batch = null;
        let lastChunkErr: unknown = null;
        for (let attempt = 1; attempt <= 3; attempt++) {
          try {
            batch = await api.restoreFromDrive(offset, restoreChunkSize);
            break;
          } catch (err) {
            lastChunkErr = err;
            const msg = err instanceof Error ? err.message : 'Chunk request failed';
            if (attempt < 3 && !restoreAbortRef.current) {
              appendRestoreLog(
                'warn',
                `Chunk #${chunkNum} attempt ${attempt} failed (${msg}). Retrying in 1.5s...`,
              );
              await new Promise((r) => window.setTimeout(r, 1500));
            }
          }
        }

        if (!batch) {
          throw lastChunkErr instanceof Error
            ? lastChunkErr
            : new Error(`Chunk #${chunkNum} failed after 3 attempts`);
        }

        if (chunkNum === 1) {
          totalFiles = batch.totalFiles;
          if (batch.metadataFound) {
            appendRestoreLog(
              'info',
              `Workspace metadata loaded: +${batch.businessesRestored} business(es), +${batch.identitiesRestored} identity(ies), +${batch.labelsRestored} label(s).`,
            );
          } else {
            appendRestoreLog(
              'info',
              'No _backup/workspace-meta.json found; restoring emails & attachments directly from Drive folders.',
            );
          }
          appendRestoreLog('info', `Discovered ${totalFiles} archived email(s) in Google Drive.`);
        }

        totalBiz += batch.businessesRestored;
        totalIds += batch.identitiesRestored;
        totalLabels += batch.labelsRestored;
        totalRestored += batch.messagesRestored;
        totalSkipped += batch.messagesSkipped;
        totalFailed += batch.messagesFailed;
        processed += batch.messagesScanned;
        if (!firstError && batch.errors[0]) firstError = batch.errors[0];

        for (const item of batch.entries ?? []) {
          const label = `${item.domain} (${item.direction}) · ${item.subject || item.prefix}`;
          if (item.status === 'restored') {
            appendRestoreLog('ok', `Restored: ${label} — ${item.detail}`);
          } else if (item.status === 'skipped') {
            appendRestoreLog('skip', `Skipped: ${label}`);
          } else {
            appendRestoreLog('err', `Failed: ${label} — ${item.detail}`);
          }
        }

        setRestoreProgress({
          running: true,
          stopped: false,
          chunk: chunkNum,
          processed,
          total: totalFiles,
          restored: totalRestored,
          skipped: totalSkipped,
          failed: totalFailed,
          businesses: totalBiz,
          identities: totalIds,
          labels: totalLabels,
        });

        offset = batch.nextOffset;
        if (offset !== null && !restoreAbortRef.current) {
          // Brief breather between chunks to keep Google Apps Script rate limits happy
          await new Promise((r) => window.setTimeout(r, 250));
        }
      }

      const fresh = await api.getDriveSync();
      setDriveSummary(fresh);
      onRefreshData();

      setRestoreProgress({
        running: false,
        stopped: wasStopped,
        chunk: chunkNum,
        processed,
        total: totalFiles,
        restored: totalRestored,
        skipped: totalSkipped,
        failed: totalFailed,
        businesses: totalBiz,
        identities: totalIds,
        labels: totalLabels,
      });

      if (wasStopped) {
        appendRestoreLog(
          'warn',
          `Restore paused at ${processed}/${totalFiles}. Safe to run Restore again later (already-restored emails will be skipped).`,
        );
        showStatus(
          `Restore stopped after ${processed}/${totalFiles} email(s): ${totalRestored} restored, ${totalSkipped} skipped.`,
        );
      } else if (totalFailed > 0 && firstError) {
        appendRestoreLog(
          'warn',
          `Completed with warnings: ${totalRestored} restored, ${totalSkipped} skipped, ${totalFailed} failed.`,
        );
        setErrorMsg(
          `Restored ${totalRestored} email(s), skipped ${totalSkipped} existing, failed ${totalFailed}: ${firstError}`,
        );
        setStatusMsg(null);
      } else {
        appendRestoreLog(
          'ok',
          `All done! ${totalRestored} email(s) restored, ${totalSkipped} already existed (skipped), ${totalBiz} business(es), ${totalIds} identity(ies), ${totalLabels} label(s).`,
        );
        showStatus(
          `Restore complete! Restored ${totalRestored} email(s), ${totalBiz} business(es), ${totalIds} identity(ies), ${totalLabels} label(s); skipped ${totalSkipped} already-existing email(s).`,
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Restore failed';
      appendRestoreLog('err', `Restore aborted: ${msg}`);
      setRestoreProgress((prev) => (prev ? { ...prev, running: false } : null));
      showError(err);
    } finally {
      setDriveBusy(false);
      setDriveAction(null);
    }
  };

  const handleRestoreFromDrive = () => {
    setConfirmModal({
      title: 'Restore archive from Google Drive?',
      description: `Restore missing emails, attachments, businesses, labels, and folder/star states in safe chunks (${restoreChunkSize} emails/chunk). Existing emails will not be duplicated or deleted.`,
      confirmLabel: 'Start restore',
      variant: 'default',
      onConfirm: () => {
        void runRestoreFromDrive();
      },
    });
  };

  const handleDeleteDriveSync = () => {
    setConfirmModal({
      title: 'Disconnect Google Drive Sync?',
      description:
        'MultiZmail will stop archiving new messages to Google Drive. Existing archived files in your Drive will remain intact.',
      confirmLabel: 'Disconnect',
      variant: 'danger',
      onConfirm: async () => {
        setDriveBusy(true);
        try {
          await api.deleteDriveSync();
          const fresh = await api.getDriveSync();
          setDriveSummary(fresh);
          setDriveWebhookUrl('');
          setDriveSecret('');
          showStatus('Google Drive Sync disconnected.');
        } catch (err) {
          showError(err);
        } finally {
          setDriveBusy(false);
        }
      },
    });
  };

  const inputCls =
    'h-8 w-full rounded-md border border-[var(--hairline)] bg-[var(--surface-sidebar)] px-2.5 text-[13px] text-[var(--ink-primary)] outline-none focus:border-[var(--accent)]';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={onClose}
    >
      <div
        className="flex h-[84vh] w-full max-w-4xl flex-col overflow-hidden rounded-lg border border-[var(--hairline)] bg-[var(--surface-canvas)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--hairline)] px-5 py-3.5">
          <h2 className="text-[15px] font-semibold text-[var(--ink-primary)]">
            Workspace Settings & Deliverability
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex gap-1 border-b border-[var(--hairline)] bg-[var(--surface-sidebar)] px-5 pt-2">
          {(
            [
              ['businesses', 'Businesses & Identities', Building2],
              ['providers', 'Outbound Providers', Send],
              ['dns', 'DNS & Deliverability', Globe],
              ...(appMode === 'cloud'
                ? ([['drive', 'Google Drive', HardDrive]] as const)
                : ([] as const)),
              ['sync', appMode === 'cloud' ? 'Cloud & Storage' : 'Sync & Storage', Database],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                setTab(id);
                setStatusMsg(null);
                setErrorMsg(null);
              }}
              className={`flex items-center gap-1.5 border-b-2 px-3 py-2 text-[12px] font-medium transition-colors cursor-pointer ${
                tab === id
                  ? 'border-[var(--accent)] text-[var(--ink-primary)]'
                  : 'border-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{label}</span>
            </button>
          ))}
        </div>

        {/* Feedback banner */}
        {(statusMsg || errorMsg) && (
          <div
            className={`border-b border-[var(--hairline)] px-5 py-2 text-[12px] ${
              errorMsg
                ? 'bg-red-500/10 text-red-600 dark:text-red-400'
                : 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
            }`}
          >
            {errorMsg || statusMsg}
          </div>
        )}

        {/* Tab Body */}
        <div className="flex-1 overflow-y-auto p-5">
          {/* TAB 1: BUSINESSES & IDENTITIES */}
          {tab === 'businesses' && (
            <div className="space-y-6">
              {/* Existing businesses */}
              <div>
                <h3 className="mb-3 text-[13px] font-semibold text-[var(--ink-primary)]">
                  Configured Businesses ({userBusinesses.length})
                </h3>
                {userBusinesses.length === 0 ? (
                  <p className="rounded-md border border-dashed border-[var(--hairline)] p-4 text-[13px] text-[var(--ink-muted)]">
                    No business domains configured yet. Add your first business below to start
                    receiving and sending email.
                  </p>
                ) : (
                  <div className="divide-y divide-[var(--hairline)] rounded-md border border-[var(--hairline)]">
                    {userBusinesses.map((biz) => {
                      const isEditingBiz = editingBizId === biz.id;
                      return (
                        <div key={biz.id} className="p-3.5">
                          {isEditingBiz ? (
                            <form
                              onSubmit={(e) => void handleSaveEditBusiness(e, biz.id)}
                              className="space-y-2.5 rounded-lg border border-[var(--hairline)] bg-[var(--surface-sidebar)] p-3"
                            >
                              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                                <div>
                                  <label className="mb-1 block text-[11px] font-medium text-[var(--ink-muted)]">
                                    Business Name
                                  </label>
                                  <input
                                    required
                                    value={editBizName}
                                    onChange={(e) => setEditBizName(e.target.value)}
                                    className={inputCls}
                                  />
                                </div>
                                <div>
                                  <label className="mb-1 block text-[11px] font-medium text-[var(--ink-muted)]">
                                    Primary Domain
                                  </label>
                                  <input
                                    required
                                    value={editBizDomain}
                                    onChange={(e) => setEditBizDomain(e.target.value)}
                                    className={inputCls}
                                  />
                                </div>
                              </div>
                              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                                <div className="flex items-center gap-2">
                                  <span className="text-[11px] font-medium text-[var(--ink-muted)]">
                                    Color:
                                  </span>
                                  <div className="flex gap-1.5">
                                    {BIZ_COLORS.map((c) => (
                                      <button
                                        key={c}
                                        type="button"
                                        onClick={() => setEditBizColor(c)}
                                        className={`h-4 w-4 rounded-full cursor-pointer ${
                                          editBizColor === c
                                            ? 'ring-2 ring-[var(--ink-primary)] ring-offset-1'
                                            : ''
                                        }`}
                                        style={{ backgroundColor: c }}
                                      />
                                    ))}
                                  </div>
                                </div>
                                <div className="flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => setEditingBizId(null)}
                                    className="rounded-md border border-[var(--hairline)] px-2.5 py-1 text-[11px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-elevated)] cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                  <button
                                    type="submit"
                                    disabled={savingEditBiz}
                                    className="rounded-md bg-[var(--accent)] px-3 py-1 text-[11px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer"
                                  >
                                    {savingEditBiz ? 'Saving...' : 'Save'}
                                  </button>
                                </div>
                              </div>
                            </form>
                          ) : (
                            <div className="flex items-center justify-between">
                              <div className="flex items-center gap-2">
                                <span
                                  className="h-2.5 w-2.5 rounded-full"
                                  style={{ backgroundColor: biz.color }}
                                />
                                <span className="text-[13px] font-semibold text-[var(--ink-primary)]">
                                  {biz.name}
                                </span>
                                <span className="font-mono text-[12px] text-[var(--ink-muted)]">
                                  {biz.domain}
                                </span>
                              </div>
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => startEditBusiness(biz)}
                                  className="rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)] cursor-pointer"
                                  title="Edit business"
                                >
                                  <Pencil className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setConfirmModal({
                                      title: `Delete "${biz.name}"?`,
                                      description:
                                        'This removes the business domain, sender identities, outbound provider config, and all threads stored under this workspace.',
                                      confirmLabel: 'Delete business',
                                      variant: 'danger',
                                      onConfirm: async () => {
                                        await api.deleteBusiness(biz.id);
                                        onRefreshData();
                                        showStatus(`Deleted ${biz.name}`);
                                      },
                                    })
                                  }
                                  className="rounded p-1 text-[var(--ink-muted)] hover:bg-red-500/10 hover:text-red-500 cursor-pointer"
                                  title="Delete business"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </div>
                          )}

                          <div className="mt-2 space-y-1.5 pl-4">
                            {biz.identities.map((id) => {
                              const isEditingId = editingIdId === id.id;
                              if (isEditingId) {
                                return (
                                  <form
                                    key={id.id}
                                    onSubmit={(e) => void handleSaveEditIdentity(e, id.id)}
                                    className="space-y-2 rounded-lg border border-[var(--hairline)] bg-[var(--surface-sidebar)] p-2.5 text-[12px]"
                                  >
                                    <div className="font-mono text-[11px] text-[var(--ink-muted)]">
                                      Editing &lt;{id.email}&gt;
                                    </div>
                                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                      <div>
                                        <label className="mb-1 block text-[11px] font-medium text-[var(--ink-muted)]">
                                          Display Name
                                        </label>
                                        <input
                                          required
                                          value={editIdName}
                                          onChange={(e) => setEditIdName(e.target.value)}
                                          className={inputCls}
                                        />
                                      </div>
                                      <div>
                                        <label className="mb-1 block text-[11px] font-medium text-[var(--ink-muted)]">
                                          Reply-To (optional)
                                        </label>
                                        <input
                                          type="email"
                                          value={editIdReplyTo}
                                          onChange={(e) => setEditIdReplyTo(e.target.value)}
                                          placeholder="support@domain.com"
                                          className={inputCls}
                                        />
                                      </div>
                                    </div>
                                    <div>
                                      <label className="mb-1 block text-[11px] font-medium text-[var(--ink-muted)]">
                                        Signature (plain text / line breaks)
                                      </label>
                                      <textarea
                                        rows={2}
                                        value={editIdSig}
                                        onChange={(e) => setEditIdSig(e.target.value)}
                                        placeholder="Best regards,&#10;Your Name"
                                        className="w-full rounded-md border border-[var(--hairline)] bg-[var(--surface-canvas)] p-2 text-[12px] text-[var(--ink-primary)] outline-none focus:border-[var(--accent)]"
                                      />
                                    </div>
                                    <div className="flex items-center justify-between pt-0.5">
                                      <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--ink-secondary)] cursor-pointer">
                                        <input
                                          type="checkbox"
                                          checked={editIdDefault}
                                          onChange={(e) => setEditIdDefault(e.target.checked)}
                                          className="h-3.5 w-3.5 accent-[var(--accent)]"
                                        />
                                        <span>Default sender for {biz.name}</span>
                                      </label>
                                      <div className="flex items-center gap-1.5">
                                        <button
                                          type="button"
                                          onClick={() => setEditingIdId(null)}
                                          className="rounded-md border border-[var(--hairline)] px-2.5 py-1 text-[11px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-elevated)] cursor-pointer"
                                        >
                                          Cancel
                                        </button>
                                        <button
                                          type="submit"
                                          disabled={savingEditId}
                                          className="rounded-md bg-[var(--accent)] px-3 py-1 text-[11px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer"
                                        >
                                          {savingEditId ? 'Saving...' : 'Save'}
                                        </button>
                                      </div>
                                    </div>
                                  </form>
                                );
                              }

                              return (
                                <div
                                  key={id.id}
                                  className="flex items-center justify-between gap-2 text-[12px] text-[var(--ink-secondary)]"
                                >
                                  <span className="min-w-0 truncate">
                                    <span className="font-medium text-[var(--ink-primary)]">
                                      {id.displayName}
                                    </span>{' '}
                                    &lt;{id.email}&gt;
                                    {id.isDefault && (
                                      <span className="ml-1.5 rounded bg-[var(--surface-elevated)] px-1.5 py-0.5 text-[10px]">
                                        Default
                                      </span>
                                    )}
                                    {id.replyTo && (
                                      <span className="ml-1.5 text-[11px] text-[var(--ink-muted)]">
                                        · Reply-To: {id.replyTo}
                                      </span>
                                    )}
                                  </span>
                                  <div className="flex shrink-0 items-center gap-2">
                                    <button
                                      type="button"
                                      onClick={() => startEditIdentity(id)}
                                      className="text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
                                    >
                                      Edit
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setConfirmModal({
                                          title: `Remove identity <${id.email}>?`,
                                          description:
                                            'You will no longer be able to send from this sender identity until you add it again.',
                                          confirmLabel: 'Remove identity',
                                          variant: 'danger',
                                          onConfirm: async () => {
                                            await api.deleteIdentity(id.id);
                                            onRefreshData();
                                            showStatus(`Removed ${id.email}`);
                                          },
                                        })
                                      }
                                      className="text-[var(--ink-muted)] hover:text-red-500 cursor-pointer"
                                    >
                                      Remove
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Add business form */}
              <form
                onSubmit={(e) => void handleCreateBusiness(e)}
                className="space-y-3 border-t border-[var(--hairline)] pt-5"
              >
                <h3 className="text-[13px] font-semibold text-[var(--ink-primary)]">
                  Add New Business Domain
                </h3>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--ink-muted)]">
                      Business Name
                    </label>
                    <input
                      required
                      value={bizName}
                      onChange={(e) => setBizName(e.target.value)}
                      placeholder="Zavi Digital"
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--ink-muted)]">
                      Primary Domain
                    </label>
                    <input
                      required
                      value={bizDomain}
                      onChange={(e) => setBizDomain(e.target.value)}
                      placeholder="zavidigital.com"
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--ink-muted)]">
                      Default Sender Email
                    </label>
                    <input
                      type="email"
                      value={bizEmail}
                      onChange={(e) => setBizEmail(e.target.value)}
                      placeholder="founder@zavidigital.com"
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--ink-muted)]">
                      Display Name
                    </label>
                    <input
                      value={bizDisplayName}
                      onChange={(e) => setBizDisplayName(e.target.value)}
                      placeholder="Rochman — Zavi Digital"
                      className={inputCls}
                    />
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  <span className="text-[11px] font-medium text-[var(--ink-muted)]">Badge Color:</span>
                  <div className="flex gap-1.5">
                    {BIZ_COLORS.map((c) => (
                      <button
                        key={c}
                        type="button"
                        onClick={() => setBizColor(c)}
                        className={`h-5 w-5 rounded-full cursor-pointer ${
                          bizColor === c ? 'ring-2 ring-[var(--ink-primary)] ring-offset-2' : ''
                        }`}
                        style={{ backgroundColor: c }}
                      />
                    ))}
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[var(--ink-muted)]">
                    Default Signature (plain text / line breaks)
                  </label>
                  <textarea
                    rows={2}
                    value={bizSignature}
                    onChange={(e) => setBizSignature(e.target.value)}
                    placeholder="Best regards,&#10;Rochman — Founder, Zavi Digital"
                    className="w-full rounded-md border border-[var(--hairline)] bg-[var(--surface-sidebar)] p-2 text-[13px] text-[var(--ink-primary)] outline-none focus:border-[var(--accent)]"
                  />
                </div>

                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 rounded-md bg-[var(--accent)] px-3.5 py-1.5 text-[13px] font-medium text-white hover:bg-[var(--accent-hover)] cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Add Business</span>
                </button>
              </form>

              {/* Add alias identity to existing business */}
              {userBusinesses.length > 0 && (
                <form
                  onSubmit={(e) => void handleAddIdentity(e)}
                  className="space-y-3 border-t border-[var(--hairline)] pt-5"
                >
                  <h3 className="text-[13px] font-semibold text-[var(--ink-primary)]">
                    Add Additional Sender Identity / Alias
                  </h3>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <select
                      required
                      value={newIdBizId}
                      onChange={(e) => setNewIdBizId(e.target.value)}
                      className={inputCls}
                    >
                      <option value="">Select business...</option>
                      {userBusinesses.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name} ({b.domain})
                        </option>
                      ))}
                    </select>
                    <input
                      required
                      type="email"
                      value={newIdEmail}
                      onChange={(e) => setNewIdEmail(e.target.value)}
                      placeholder="sales@domain.com"
                      className={inputCls}
                    />
                    <input
                      required
                      value={newIdName}
                      onChange={(e) => setNewIdName(e.target.value)}
                      placeholder="Sales Team"
                      className={inputCls}
                    />
                  </div>
                  <textarea
                    rows={2}
                    value={newIdSig}
                    onChange={(e) => setNewIdSig(e.target.value)}
                    placeholder="Optional signature for this alias..."
                    className="w-full rounded-md border border-[var(--hairline)] bg-[var(--surface-sidebar)] p-2 text-[13px] text-[var(--ink-primary)] outline-none focus:border-[var(--accent)]"
                  />
                  <button
                    type="submit"
                    className="rounded-md border border-[var(--hairline)] bg-[var(--surface-sidebar)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-elevated)] cursor-pointer"
                  >
                    Add Identity
                  </button>
                </form>
              )}
            </div>
          )}

          {/* TAB 2: OUTBOUND PROVIDERS */}
          {tab === 'providers' && (
            <div className="space-y-5">
              {userBusinesses.length === 0 ? (
                <p className="text-[13px] text-[var(--ink-muted)]">
                  Add a business first in the Businesses tab.
                </p>
              ) : (
                <>
                  <form onSubmit={(e) => void handleSaveProvider(e)} className="space-y-4">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-[var(--ink-muted)]">
                          Business
                        </label>
                        <select
                          value={effectiveProvBizId}
                          onChange={(e) => setProvBizId(e.target.value)}
                          className={inputCls}
                        >
                          {userBusinesses.map((b) => (
                            <option key={b.id} value={b.id}>
                              {b.name} ({b.domain}){b.provider ? ` — ${b.provider.summaryLabel}` : ''}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-[var(--ink-muted)]">
                          Provider Type
                        </label>
                        <select
                          value={provType}
                          onChange={(e) => {
                            const next = e.target.value as ProviderType;
                            setProvType(next);
                            if (next === 'brevo') setDkimSelector('mail');
                            else if (next === 'smtp2go') setDkimSelector('s1');
                            else if (next === 'resend') setDkimSelector('resend');
                            else setDkimSelector('default');
                          }}
                          className={inputCls}
                        >
                          <option value="brevo">Brevo HTTP API (Free 300 emails/day)</option>
                          <option value="smtp2go">SMTP2GO HTTP API (Free 1,000 emails/mo)</option>
                          <option value="resend">Resend HTTP API (Free 3,000 emails/mo)</option>
                          <option value="custom_http">Custom HTTP Relay API (Any provider)</option>
                          {appMode === 'local' && (
                            <option value="smtp">SMTP Relay (Local Server only — 465/587)</option>
                          )}
                        </select>
                      </div>
                    </div>

                    {provType === 'smtp' ? (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-[var(--ink-muted)]">
                            SMTP Host
                          </label>
                          <input
                            required
                            value={smtpHost}
                            onChange={(e) => setSmtpHost(e.target.value)}
                            className={inputCls}
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-[var(--ink-muted)]">
                            Port (587 STARTTLS or 465 SSL)
                          </label>
                          <input
                            required
                            type="number"
                            value={smtpPort}
                            onChange={(e) => {
                              const p = Number(e.target.value);
                              setSmtpPort(p);
                              setSmtpSecure(p === 465);
                            }}
                            className={inputCls}
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-[var(--ink-muted)]">
                            SMTP Username
                          </label>
                          <input
                            required
                            value={smtpUser}
                            onChange={(e) => setSmtpUser(e.target.value)}
                            className={inputCls}
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-[var(--ink-muted)]">
                            SMTP Password (encrypted at rest)
                          </label>
                          <input
                            required
                            type="password"
                            value={smtpPass}
                            onChange={(e) => setSmtpPass(e.target.value)}
                            className={inputCls}
                          />
                        </div>
                      </div>
                    ) : provType === 'custom_http' ? (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div className="sm:col-span-2">
                          <label className="mb-1 block text-[11px] font-medium text-[var(--ink-muted)]">
                            Relay Endpoint URL (HTTPS POST)
                          </label>
                          <input
                            required
                            type="url"
                            value={customEndpointUrl}
                            onChange={(e) => setCustomEndpointUrl(e.target.value)}
                            placeholder="https://api.your-relay.com/v1/send"
                            className={inputCls}
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-[var(--ink-muted)]">
                            Auth Header Name
                          </label>
                          <input
                            required
                            value={customHeaderName}
                            onChange={(e) => setCustomHeaderName(e.target.value)}
                            placeholder="Authorization / X-Api-Key / api-key"
                            className={inputCls}
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-[var(--ink-muted)]">
                            Auth Header Prefix (optional)
                          </label>
                          <input
                            value={customHeaderPrefix}
                            onChange={(e) => setCustomHeaderPrefix(e.target.value)}
                            placeholder="Bearer  (leave empty if raw key)"
                            className={inputCls}
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-[var(--ink-muted)]">
                            API Key / Secret (encrypted AES-256-GCM)
                          </label>
                          <input
                            required
                            type="password"
                            value={apiKey}
                            onChange={(e) => setApiKey(e.target.value)}
                            placeholder="Your secret API key"
                            className={inputCls}
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-[var(--ink-muted)]">
                            JSON Payload Format
                          </label>
                          <select
                            value={customPayloadFormat}
                            onChange={(e) =>
                              setCustomPayloadFormat(e.target.value as CustomHttpPayloadFormat)
                            }
                            className={inputCls}
                          >
                            <option value="standard">Standard JSON (from, to, subject, html, text, headers)</option>
                            <option value="brevo">Brevo-compatible JSON</option>
                            <option value="smtp2go">SMTP2GO-compatible JSON</option>
                            <option value="resend">Resend-compatible JSON</option>
                          </select>
                        </div>
                      </div>
                    ) : (
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-[var(--ink-muted)]">
                          API Key (encrypted at rest with AES-256-GCM)
                        </label>
                        <input
                          required
                          type="password"
                          value={apiKey}
                          onChange={(e) => setApiKey(e.target.value)}
                          placeholder={
                            provType === 'resend'
                              ? 're_...'
                              : provType === 'smtp2go'
                                ? 'api-...'
                                : 'xkeysib-...'
                          }
                          className={inputCls}
                        />
                      </div>
                    )}

                    <div className="max-w-xs">
                      <label className="mb-1 block text-[11px] font-medium text-[var(--ink-muted)]">
                        DKIM Selector (for DNS check)
                      </label>
                      <input
                        value={dkimSelector}
                        onChange={(e) => setDkimSelector(e.target.value)}
                        placeholder="default / resend / mail"
                        className={inputCls}
                      />
                    </div>

                    <button
                      type="submit"
                      className="rounded-md bg-[var(--accent)] px-3.5 py-1.5 text-[13px] font-medium text-white hover:bg-[var(--accent-hover)] cursor-pointer"
                    >
                      Save Encrypted Provider
                    </button>
                  </form>

                  {/* Test connection / send test email */}
                  <div className="border-t border-[var(--hairline)] pt-4">
                    <h4 className="mb-2 text-[13px] font-semibold text-[var(--ink-primary)]">
                      Verify Connection & Send Test Email
                    </h4>
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="email"
                        value={testEmail}
                        onChange={(e) => setTestEmail(e.target.value)}
                        placeholder="Optional: test@mail-tester.com or your Gmail"
                        className={`${inputCls} max-w-sm`}
                      />
                      <button
                        type="button"
                        onClick={() => void handleTestProvider()}
                        disabled={testingProv}
                        className="rounded-md border border-[var(--hairline)] bg-[var(--surface-sidebar)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-elevated)] disabled:opacity-50 cursor-pointer"
                      >
                        {testingProv
                          ? 'Testing...'
                          : testEmail.trim()
                            ? 'Verify & Send Test Email'
                            : 'Verify Connection'}
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {/* TAB 3: DNS & DELIVERABILITY */}
          {tab === 'dns' && (
            <div className="space-y-4">
              {userBusinesses.length === 0 ? (
                <p className="text-[13px] text-[var(--ink-muted)]">
                  Add a business domain first to run live DNS deliverability checks.
                </p>
              ) : (
                <>
                  <div className="flex flex-wrap items-end gap-3">
                    <div className="min-w-[220px] flex-1">
                      <label className="mb-1 block text-[11px] font-medium text-[var(--ink-muted)]">
                        Business Domain
                      </label>
                      <select
                        value={effectiveDnsBizId}
                        onChange={(e) => setDnsBizId(e.target.value)}
                        className={inputCls}
                      >
                        {userBusinesses.map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.name} ({b.domain})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="w-40">
                      <label className="mb-1 block text-[11px] font-medium text-[var(--ink-muted)]">
                        DKIM Selector
                      </label>
                      <input
                        value={dnsSelector}
                        onChange={(e) => setDnsSelector(e.target.value)}
                        className={inputCls}
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleCheckDns()}
                      disabled={checkingDns}
                      className="h-8 rounded-md bg-[var(--accent)] px-3.5 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer"
                    >
                      {checkingDns ? 'Checking DNS...' : 'Run Live DNS Check'}
                    </button>
                  </div>

                  {dnsResult && (
                    <div className="space-y-3 pt-2">
                      <div className="flex items-center justify-between rounded-md border border-[var(--hairline)] bg-[var(--surface-sidebar)] px-4 py-3">
                        <div>
                          <div className="text-[13px] font-semibold text-[var(--ink-primary)]">
                            Deliverability Score for {dnsResult.domain}
                          </div>
                          <div className="text-[11px] text-[var(--ink-muted)]">
                            Checked {formatRelativeTime(dnsResult.checkedAt)}
                          </div>
                        </div>
                        <div className="tabular-nums text-[22px] font-bold text-[var(--ink-primary)]">
                          {dnsResult.score}/100
                        </div>
                      </div>

                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        {(
                          [
                            ['MX (Cloudflare Inbound)', dnsResult.mx.status, dnsResult.mx.message, dnsResult.mx.records.join('\n')],
                            ['SPF (Single v=spf1)', dnsResult.spf.status, dnsResult.spf.message, dnsResult.spf.records.join('\n')],
                            ['DKIM (' + dnsResult.dkim.selector + '._domainkey)', dnsResult.dkim.status, dnsResult.dkim.message, dnsResult.dkim.record ?? ''],
                            ['DMARC (_dmarc)', dnsResult.dmarc.status, dnsResult.dmarc.message, dnsResult.dmarc.record ?? ''],
                          ] as const
                        ).map(([title, status, msg, record]) => (
                          <div
                            key={title}
                            className="rounded-md border border-[var(--hairline)] p-3"
                          >
                            <div className="flex items-center justify-between">
                              <span className="text-[12px] font-semibold text-[var(--ink-primary)]">
                                {title}
                              </span>
                              {status === 'pass' ? (
                                <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                              ) : status === 'warn' ? (
                                <AlertTriangle className="h-4 w-4 text-amber-500" />
                              ) : (
                                <XCircle className="h-4 w-4 text-red-500" />
                              )}
                            </div>
                            <p className="mt-1 text-[12px] text-[var(--ink-secondary)]">{msg}</p>
                            {record && (
                              <pre className="mt-2 overflow-x-auto rounded bg-[var(--surface-sidebar)] p-2 font-mono text-[11px] text-[var(--ink-muted)]">
                                {record}
                              </pre>
                            )}
                          </div>
                        ))}
                      </div>

                      {/* Recommended copyable DNS snippet */}
                      <div className="rounded-md border border-[var(--hairline)] bg-[var(--surface-sidebar)] p-3">
                        <div className="mb-1.5 flex items-center justify-between">
                          <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                            Recommended SPF & DMARC Templates
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              copyText(
                                `v=spf1 include:_spf.mx.cloudflare.net include:spf.brevo.com ~all\nv=DMARC1; p=quarantine; pct=100; adkim=r; aspf=r; rua=mailto:dmarc@${dnsResult.domain}`,
                              )
                            }
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--accent)] hover:underline cursor-pointer"
                          >
                            <Copy className="h-3 w-3" />
                            <span>Copy</span>
                          </button>
                        </div>
                        <pre className="font-mono text-[11px] text-[var(--ink-secondary)]">
                          {`@      TXT "v=spf1 include:_spf.mx.cloudflare.net include:spf.brevo.com ~all"\n_dmarc TXT "v=DMARC1; p=quarantine; pct=100; adkim=r; aspf=r; rua=mailto:dmarc@${dnsResult.domain}"`}
                        </pre>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {/* TAB 4: GOOGLE DRIVE ARCHIVE SYNC (CLOUD MODE) */}
          {tab === 'drive' && appMode === 'cloud' && (
            <div className="space-y-5 text-[13px]">
              {/* Live status counters */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-md border border-[var(--hairline)] p-3">
                  <div className="text-[11px] text-[var(--ink-muted)]">Status</div>
                  <div className="mt-1 font-semibold text-[var(--ink-primary)]">
                    {driveSummary?.configured
                      ? driveSummary.enabled
                        ? 'Active'
                        : 'Paused'
                      : 'Not Configured'}
                  </div>
                </div>
                <div className="rounded-md border border-[var(--hairline)] p-3">
                  <div className="text-[11px] text-[var(--ink-muted)]">Synced to Drive</div>
                  <div className="mt-1 tabular-nums font-semibold text-emerald-600 dark:text-emerald-400">
                    {driveSummary?.syncedCount ?? 0}
                  </div>
                </div>
                <div className="rounded-md border border-[var(--hairline)] p-3">
                  <div className="text-[11px] text-[var(--ink-muted)]">Pending / Retry</div>
                  <div className="mt-1 tabular-nums font-semibold text-[var(--ink-primary)]">
                    {driveSummary?.pendingCount ?? 0}
                  </div>
                </div>
                <div className="rounded-md border border-[var(--hairline)] p-3">
                  <div className="text-[11px] text-[var(--ink-muted)]">Last Sync</div>
                  <div className="mt-1 text-[12px] font-medium text-[var(--ink-primary)]">
                    {driveSummary?.lastSyncAt
                      ? formatRelativeTime(driveSummary.lastSyncAt)
                      : 'Never'}
                  </div>
                </div>
              </div>

              {driveSummary?.driveFolderUrl && (
                <div className="flex items-center justify-between rounded-md border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-2.5 text-[12px]">
                  <span className="text-emerald-700 dark:text-emerald-300">
                    Archive folder ready in Google Drive: <strong>{driveSummary.rootFolderName}</strong>
                  </span>
                  <a
                    href={driveSummary.driveFolderUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 font-medium text-emerald-700 hover:underline dark:text-emerald-300"
                  >
                    <span>Open Folder</span>
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                </div>
              )}

              {driveSummary?.lastError && (
                <div className="rounded-md border border-red-500/20 bg-red-500/10 p-3 text-[12px] text-red-600 dark:text-red-400">
                  Last Drive sync error: {driveSummary.lastError}
                </div>
              )}

              <form onSubmit={(e) => void handleSaveDriveSync(e)} className="space-y-4">
                <div className="flex flex-wrap items-center gap-5">
                  <label className="flex items-center gap-2 text-[12px] font-medium text-[var(--ink-primary)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={driveEnabled}
                      onChange={(e) => setDriveEnabled(e.target.checked)}
                    />
                    <span>Enable automatic Drive archive</span>
                  </label>
                  <label className="flex items-center gap-2 text-[12px] text-[var(--ink-secondary)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={driveSyncInbound}
                      onChange={(e) => setDriveSyncInbound(e.target.checked)}
                    />
                    <span>Sync Inbound emails</span>
                  </label>
                  <label className="flex items-center gap-2 text-[12px] text-[var(--ink-secondary)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={driveSyncOutbound}
                      onChange={(e) => setDriveSyncOutbound(e.target.checked)}
                    />
                    <span>Sync Outbound emails</span>
                  </label>
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[var(--ink-muted)]">
                    Google Apps Script Web App URL (must end with /exec)
                  </label>
                  <input
                    required
                    type="url"
                    value={driveWebhookUrl}
                    onChange={(e) => setDriveWebhookUrl(e.target.value)}
                    placeholder="https://script.google.com/macros/s/AKfycb.../exec"
                    className={inputCls}
                  />
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--ink-muted)]">
                      Shared HMAC Secret {driveSummary?.hasSecret ? '(leave blank to keep existing)' : '(min 16 chars)'}
                    </label>
                    <div className="flex gap-1.5">
                      <input
                        required={!driveSummary?.hasSecret}
                        type="text"
                        value={driveSecret}
                        onChange={(e) => setDriveSecret(e.target.value)}
                        placeholder={driveSummary?.hasSecret ? '•••••••• (saved encrypted)' : 'Click Generate or paste secret'}
                        className={inputCls}
                      />
                      <button
                        type="button"
                        onClick={generateDriveSecret}
                        className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[var(--hairline)] bg-[var(--surface-sidebar)] px-2.5 text-[11px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-elevated)] cursor-pointer"
                        title="Generate random secret"
                      >
                        <KeyRound className="h-3.5 w-3.5" />
                        <span>Generate</span>
                      </button>
                      {driveSecret && (
                        <button
                          type="button"
                          onClick={() => copyText(driveSecret, 'Secret copied to clipboard.')}
                          className="inline-flex shrink-0 items-center rounded-md border border-[var(--hairline)] bg-[var(--surface-sidebar)] px-2 text-[11px] text-[var(--ink-primary)] hover:bg-[var(--surface-elevated)] cursor-pointer"
                          title="Copy secret"
                        >
                          <Copy className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--ink-muted)]">
                      Google Drive Root Folder Name
                    </label>
                    <input
                      required
                      value={driveRootFolder}
                      onChange={(e) => setDriveRootFolder(e.target.value)}
                      placeholder="MultiZmail Archive"
                      className={inputCls}
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="submit"
                    disabled={driveBusy}
                    className="inline-flex items-center gap-1.5 rounded-md bg-[var(--accent)] px-3.5 py-1.5 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer"
                  >
                    {driveAction === 'save' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    <span>Save Drive Sync</span>
                  </button>
                  <button
                    type="button"
                    disabled={driveBusy || !driveSummary?.configured}
                    onClick={() => void handleTestDriveSync()}
                    className="inline-flex items-center gap-1.5 rounded-md border border-[var(--hairline)] bg-[var(--surface-sidebar)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-elevated)] disabled:opacity-50 cursor-pointer"
                  >
                    {driveAction === 'test' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    <span>Test Connection</span>
                  </button>
                  <button
                    type="button"
                    disabled={driveBusy || !driveSummary?.configured || !driveSummary.enabled}
                    onClick={() => void handleBackfillDriveSync()}
                    className="inline-flex items-center gap-1.5 rounded-md border border-[var(--hairline)] bg-[var(--surface-sidebar)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-elevated)] disabled:opacity-50 cursor-pointer"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${driveAction === 'backfill' ? 'animate-spin' : ''}`}
                    />
                    <span>{driveAction === 'backfill' ? 'Syncing...' : 'Sync Pending Now'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={driveBusy || !driveSummary?.configured}
                    onClick={() => void handleBackupDriveMetadata()}
                    className="inline-flex items-center gap-1.5 rounded-md border border-[var(--hairline)] bg-[var(--surface-sidebar)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-elevated)] disabled:opacity-50 cursor-pointer"
                    title="Backup businesses, identities, labels, and folder/star/read states (no secrets)"
                  >
                    {driveAction === 'metadata' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <DatabaseBackup className="h-3.5 w-3.5" />
                    )}
                    <span>{driveAction === 'metadata' ? 'Backing up...' : 'Backup Metadata'}</span>
                  </button>

                  <div className="inline-flex items-center gap-1.5">
                    <select
                      aria-label="Restore chunk size"
                      value={restoreChunkSize}
                      disabled={driveBusy}
                      onChange={(e) => setRestoreChunkSize(Number(e.target.value))}
                      className="h-8 rounded-md border border-[var(--hairline)] bg-[var(--surface-sidebar)] px-2 text-[11px] text-[var(--ink-secondary)] outline-none"
                      title="Emails per chunk (smaller chunks are safer for large attachments)"
                    >
                      <option value={3}>3 / chunk</option>
                      <option value={5}>5 / chunk</option>
                      <option value={10}>10 / chunk</option>
                    </select>
                    <button
                      type="button"
                      disabled={driveBusy || !driveSummary?.configured}
                      onClick={() => void handleRestoreFromDrive()}
                      className="inline-flex items-center gap-1.5 rounded-md border border-[var(--accent)]/40 bg-[var(--accent)]/10 px-3 py-1.5 text-[12px] font-medium text-[var(--accent)] hover:bg-[var(--accent)]/15 disabled:opacity-50 cursor-pointer"
                      title="Safely merge missing emails, attachments, and metadata from Google Drive in chunks without duplicating existing data"
                    >
                      {driveAction === 'restore' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Download className="h-3.5 w-3.5" />
                      )}
                      <span>
                        {driveAction === 'restore' ? 'Restoring...' : 'Restore from Drive'}
                      </span>
                    </button>
                  </div>

                  {driveSummary?.configured && (
                    <button
                      type="button"
                      disabled={driveBusy}
                      onClick={() => void handleDeleteDriveSync()}
                      className="ml-auto rounded-md px-2.5 py-1.5 text-[12px] text-red-600 hover:bg-red-500/10 dark:text-red-400 cursor-pointer"
                    >
                      Disconnect
                    </button>
                  )}
                </div>
              </form>

              {/* Live Chunked Restore Progress Bar & Activity Log */}
              {(restoreProgress || restoreLogs.length > 0) && (
                <div className="overflow-hidden rounded-lg border border-[var(--hairline)] bg-[var(--surface-sidebar)]">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--hairline)] px-3.5 py-2.5">
                    <div className="flex items-center gap-2 text-[12px] font-semibold text-[var(--ink-primary)]">
                      {restoreProgress?.running ? (
                        <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />
                      ) : (
                        <Terminal className="h-4 w-4 text-[var(--ink-muted)]" />
                      )}
                      <span>
                        {restoreProgress?.running
                          ? `Restoring from Google Drive — Chunk #${restoreProgress.chunk}`
                          : restoreProgress?.stopped
                            ? 'Restore Paused'
                            : 'Restore Activity Log'}
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      {restoreProgress && restoreProgress.total > 0 && (
                        <span className="tabular-nums text-[11px] font-medium text-[var(--ink-secondary)]">
                          {restoreProgress.processed} / {restoreProgress.total} (
                          {Math.min(
                            100,
                            Math.round((restoreProgress.processed / restoreProgress.total) * 100),
                          )}
                          %)
                        </span>
                      )}
                      {restoreProgress?.running ? (
                        <button
                          type="button"
                          onClick={handleStopRestore}
                          className="inline-flex items-center gap-1 rounded border border-red-500/30 bg-red-500/10 px-2 py-0.5 text-[11px] font-medium text-red-600 hover:bg-red-500/15 dark:text-red-400 cursor-pointer"
                        >
                          <Square className="h-2.5 w-2.5 fill-current" />
                          <span>Stop</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setRestoreProgress(null);
                            setRestoreLogs([]);
                          }}
                          className="text-[11px] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                  </div>

                  {restoreProgress && (
                    <div className="space-y-2 border-b border-[var(--hairline)] px-3.5 py-2.5">
                      <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--surface-elevated)]">
                        <div
                          className={`h-full rounded-full transition-[width] duration-300 ${
                            restoreProgress.running
                              ? 'bg-[var(--accent)]'
                              : restoreProgress.failed > 0
                                ? 'bg-amber-500'
                                : 'bg-emerald-500'
                          }`}
                          style={{
                            width:
                              restoreProgress.total > 0
                                ? `${Math.min(100, Math.round((restoreProgress.processed / restoreProgress.total) * 100))}%`
                                : restoreProgress.running
                                  ? '18%'
                                  : '100%',
                          }}
                        />
                      </div>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] tabular-nums">
                        <span className="text-emerald-600 dark:text-emerald-400">
                          Restored: <strong>{restoreProgress.restored}</strong>
                        </span>
                        <span className="text-[var(--ink-muted)]">
                          Skipped: <strong>{restoreProgress.skipped}</strong>
                        </span>
                        <span
                          className={
                            restoreProgress.failed > 0
                              ? 'text-red-600 dark:text-red-400'
                              : 'text-[var(--ink-muted)]'
                          }
                        >
                          Failed: <strong>{restoreProgress.failed}</strong>
                        </span>
                        <span className="text-[var(--ink-secondary)]">
                          Metadata: +{restoreProgress.businesses} biz · +{restoreProgress.identities}{' '}
                          id · +{restoreProgress.labels} label
                        </span>
                      </div>
                    </div>
                  )}

                  <div className="max-h-56 overflow-y-auto bg-[var(--surface-canvas)] px-3.5 py-2 font-mono text-[11px] leading-relaxed">
                    {restoreLogs.map((log) => {
                      const badgeCls =
                        log.level === 'ok'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : log.level === 'err'
                            ? 'text-red-600 dark:text-red-400'
                            : log.level === 'warn'
                              ? 'text-amber-600 dark:text-amber-400'
                              : log.level === 'chunk'
                                ? 'text-[var(--accent)]'
                                : 'text-[var(--ink-muted)]';
                      return (
                        <div key={log.id} className="flex items-start gap-2 py-0.5">
                          <span className="shrink-0 tabular-nums text-[var(--ink-muted)]">
                            {log.time}
                          </span>
                          <span className={`w-11 shrink-0 font-semibold uppercase ${badgeCls}`}>
                            [{log.level}]
                          </span>
                          <span className="min-w-0 break-words text-[var(--ink-primary)]">
                            {log.text}
                          </span>
                        </div>
                      );
                    })}
                    <div ref={restoreLogEndRef} />
                  </div>
                </div>
              )}

              <div className="rounded-md border border-[var(--hairline)] bg-[var(--surface-sidebar)] p-3.5 text-[12px] text-[var(--ink-secondary)] space-y-1.5">
                <div className="font-semibold text-[var(--ink-primary)]">
                  2-Minute Setup (Google Apps Script — 100% Free, Never Expires)
                </div>
                <ol className="list-decimal space-y-1 pl-4">
                  <li>
                    Open <code className="font-mono">https://script.google.com</code> while signed
                    into your Google account (e.g. <code className="font-mono">you@gmail.com</code>).
                  </li>
                  <li>
                    Create a new project and paste <code className="font-mono">scripts/google-drive-bridge.gs</code> from this repo.
                  </li>
                  <li>
                    Click <strong>Generate</strong> above, paste that secret into{' '}
                    <code className="font-mono">FALLBACK_SHARED_SECRET</code> (or Script Properties{' '}
                    <code className="font-mono">SHARED_SECRET</code>).
                  </li>
                  <li>
                    Click <strong>Deploy → New deployment → Web app</strong> (Execute as:{' '}
                    <strong>Me</strong>, Who has access: <strong>Anyone</strong>), authorize Drive,
                    copy the <code className="font-mono">/exec</code> URL here, then click{' '}
                    <strong>Save Drive Sync</strong> and <strong>Test Connection</strong>.{' '}
                    <em>
                      (When updating an existing script to v2 for Restore & Metadata, use{' '}
                      <strong>Deploy → Manage deployments → Edit → New version</strong> to keep the
                      same URL.)
                    </em>
                  </li>
                </ol>
                <div className="pt-1 font-mono text-[11px] text-[var(--ink-muted)]">
                  Drive layout: {driveRootFolder || 'MultiZmail Archive'}/&lt;domain&gt;/&lt;YYYY&gt;/&lt;MM&gt;/inbound|outbound/ + _backup/workspace-meta.json
                </div>
              </div>
            </div>
          )}

          {/* TAB 5: CLOUD / SYNC & STORAGE MONITOR */}
          {tab === 'sync' && (
            <div className="space-y-4 text-[13px]">
              {/* Storage Usage Monitor Card */}
              <div className="rounded-lg border border-[var(--hairline)] bg-[var(--surface-canvas)] p-4 space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Database className="h-4 w-4 text-[var(--accent)]" />
                    <h3 className="text-[13px] font-semibold text-[var(--ink-primary)]">
                      {appMode === 'cloud'
                        ? 'Cloudflare D1 Storage Monitor'
                        : 'Local SQLite Storage Monitor'}
                    </h3>
                    {storageUsage && (
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                          storageUsage.health === 'critical'
                            ? 'bg-red-500/15 text-red-600 dark:text-red-400'
                            : storageUsage.health === 'warning'
                              ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                              : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                        }`}
                      >
                        {storageUsage.health === 'critical'
                          ? 'Near Limit'
                          : storageUsage.health === 'warning'
                            ? 'Warning'
                            : 'Healthy'}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={onRefreshStorage}
                    disabled={storageLoading}
                    className="inline-flex items-center gap-1.5 rounded-md border border-[var(--hairline)] bg-[var(--surface-sidebar)] px-2.5 py-1 text-[11px] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] disabled:opacity-50 cursor-pointer"
                  >
                    <RefreshCw
                      className={`h-3 w-3 ${storageLoading ? 'animate-spin' : ''}`}
                    />
                    <span>Refresh</span>
                  </button>
                </div>

                {storageUsage ? (() => {
                  const pct = Math.min(100, Math.max(0, storageUsage.percentUsed));
                  const pctLabel =
                    pct > 0 && pct < 0.1 ? '<0.1%' : `${pct.toFixed(pct >= 10 ? 1 : 2)}%`;
                  const totalSafe = Math.max(1, storageUsage.usedBytes);
                  const msgShare = (storageUsage.breakdown.messagesBytes / totalSafe) * pct;
                  const rawShare = (storageUsage.breakdown.rawBlobsBytes / totalSafe) * pct;
                  const attShare = (storageUsage.breakdown.attachmentBlobsBytes / totalSafe) * pct;
                  const otherShare = Math.max(0, pct - msgShare - rawShare - attShare);

                  return (
                    <>
                      <div className="space-y-1.5">
                        <div className="flex items-baseline justify-between gap-2">
                          <div className="tabular-nums text-[14px] font-semibold text-[var(--ink-primary)]">
                            {formatBytes(storageUsage.usedBytes)}{' '}
                            <span className="text-[12px] font-normal text-[var(--ink-muted)]">
                              of {formatBytes(storageUsage.limitBytes)} ({storageUsage.storageMode === 'd1_only' ? 'D1 Free Tier' : 'R2 + D1'})
                            </span>
                          </div>
                          <span
                            className={`tabular-nums text-[13px] font-semibold ${
                              storageUsage.health === 'critical'
                                ? 'text-red-600 dark:text-red-400'
                                : storageUsage.health === 'warning'
                                  ? 'text-amber-600 dark:text-amber-400'
                                  : 'text-[var(--ink-primary)]'
                            }`}
                          >
                            {pctLabel} used
                          </span>
                        </div>

                        {/* Segmented capacity progress bar */}
                        <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-black/8 dark:bg-white/12">
                          {storageUsage.usedBytes > 0 && (
                            <>
                              <div
                                className="h-full bg-blue-500 transition-all duration-300"
                                style={{ width: `${Math.max(msgShare > 0 ? 0.5 : 0, msgShare)}%` }}
                                title={`Messages: ${formatBytes(storageUsage.breakdown.messagesBytes)}`}
                              />
                              <div
                                className="h-full bg-indigo-500 transition-all duration-300"
                                style={{ width: `${Math.max(rawShare > 0 ? 0.5 : 0, rawShare)}%` }}
                                title={`Raw .eml: ${formatBytes(storageUsage.breakdown.rawBlobsBytes)}`}
                              />
                              <div
                                className="h-full bg-amber-500 transition-all duration-300"
                                style={{ width: `${Math.max(attShare > 0 ? 0.5 : 0, attShare)}%` }}
                                title={`Attachments: ${formatBytes(storageUsage.breakdown.attachmentBlobsBytes)}`}
                              />
                              <div
                                className="h-full bg-slate-400 dark:bg-slate-500 transition-all duration-300"
                                style={{
                                  width: `${Math.max(otherShare > 0 ? 0.5 : 0, otherShare)}%`,
                                }}
                                title={`Indexes & SQLite overhead: ${formatBytes(storageUsage.breakdown.otherBytes)}`}
                              />
                            </>
                          )}
                        </div>

                        {/* Legend */}
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-0.5 text-[11px] text-[var(--ink-muted)]">
                          <span className="inline-flex items-center gap-1.5">
                            <span className="h-2 w-2 rounded-full bg-blue-500" />
                            Messages
                          </span>
                          <span className="inline-flex items-center gap-1.5">
                            <span className="h-2 w-2 rounded-full bg-indigo-500" />
                            Raw .eml
                          </span>
                          <span className="inline-flex items-center gap-1.5">
                            <span className="h-2 w-2 rounded-full bg-amber-500" />
                            Attachments
                          </span>
                          <span className="inline-flex items-center gap-1.5">
                            <span className="h-2 w-2 rounded-full bg-slate-400 dark:bg-slate-500" />
                            Indexes & Overhead
                          </span>
                          <span className="ml-auto text-[10px]">
                            Source:{' '}
                            {storageUsage.sizeSource === 'd1_meta'
                              ? 'D1 Exact'
                              : storageUsage.sizeSource === 'sqlite_pragma'
                                ? 'SQLite Pages'
                                : 'Estimated'}
                          </span>
                        </div>
                      </div>

                      {/* 4 Breakdown Cards */}
                      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                        <div className="rounded-md border border-[var(--hairline)] bg-[var(--surface-sidebar)] p-2.5">
                          <div className="text-[11px] text-[var(--ink-muted)]">Messages</div>
                          <div className="mt-0.5 tabular-nums font-semibold text-[var(--ink-primary)]">
                            {formatBytes(storageUsage.breakdown.messagesBytes)}
                          </div>
                          <div className="text-[11px] tabular-nums text-[var(--ink-muted)]">
                            {storageUsage.counts.messages} msgs · {storageUsage.counts.threads} threads
                          </div>
                        </div>
                        <div className="rounded-md border border-[var(--hairline)] bg-[var(--surface-sidebar)] p-2.5">
                          <div className="text-[11px] text-[var(--ink-muted)]">Raw .eml Blobs</div>
                          <div className="mt-0.5 tabular-nums font-semibold text-[var(--ink-primary)]">
                            {formatBytes(storageUsage.breakdown.rawBlobsBytes)}
                          </div>
                          <div className="text-[11px] tabular-nums text-[var(--ink-muted)]">
                            {storageUsage.counts.rawBlobCount} raw archives
                          </div>
                        </div>
                        <div className="rounded-md border border-[var(--hairline)] bg-[var(--surface-sidebar)] p-2.5">
                          <div className="text-[11px] text-[var(--ink-muted)]">Attachments</div>
                          <div className="mt-0.5 tabular-nums font-semibold text-[var(--ink-primary)]">
                            {formatBytes(storageUsage.breakdown.attachmentBlobsBytes)}
                          </div>
                          <div className="text-[11px] tabular-nums text-[var(--ink-muted)]">
                            {storageUsage.counts.attachments} files
                          </div>
                        </div>
                        <div className="rounded-md border border-[var(--hairline)] bg-[var(--surface-sidebar)] p-2.5">
                          <div className="text-[11px] text-[var(--ink-muted)]">Index & Overhead</div>
                          <div className="mt-0.5 tabular-nums font-semibold text-[var(--ink-primary)]">
                            {formatBytes(storageUsage.breakdown.otherBytes)}
                          </div>
                          <div className="text-[11px] tabular-nums text-[var(--ink-muted)]">
                            Trash: {storageUsage.counts.trashThreads} · Spam: {storageUsage.counts.spamThreads}
                          </div>
                        </div>
                      </div>

                      {appMode === 'cloud' && storageUsage.counts.driveSyncedMessages > 0 && (
                        <div className="flex items-center justify-between rounded-md border border-emerald-500/20 bg-emerald-500/8 px-3 py-2 text-[12px] text-emerald-700 dark:text-emerald-300">
                          <span>
                            Google Drive backup: <strong>{storageUsage.counts.driveSyncedMessages}</strong>{' '}
                            email(s) synced ({formatBytes(storageUsage.counts.prunableRawBlobBytes)} of raw .eml safely archived on Drive).
                          </span>
                        </div>
                      )}

                      {storageUsage.health !== 'healthy' && (
                        <div
                          className={`flex items-start gap-2 rounded-md border px-3 py-2 text-[12px] ${
                            storageUsage.health === 'critical'
                              ? 'border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300'
                              : 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                          }`}
                        >
                          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                          <span>
                            {storageUsage.health === 'critical'
                              ? 'D1 database is approaching the 500 MB Cloudflare Free Tier limit. Empty Trash/Spam, enable R2 storage, or prune Drive-backed raw .eml blobs soon to prevent write errors.'
                              : 'D1 database has passed 70% of the 500 MB Free Tier limit. Consider cleaning Trash/Spam or archiving older attachments to Google Drive / R2.'}
                          </span>
                        </div>
                      )}
                    </>
                  );
                })() : (
                  <div className="flex items-center gap-2 py-2 text-[12px] text-[var(--ink-muted)]">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Measuring database storage...</span>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-md border border-[var(--hairline)] p-3">
                  <div className="text-[11px] text-[var(--ink-muted)]">Edge Connection</div>
                  <div className="mt-1 font-semibold text-[var(--ink-primary)]">
                    {syncStatus?.edgeConfigured ? 'Configured' : 'Not Configured'}
                  </div>
                </div>
                <div className="rounded-md border border-[var(--hairline)] p-3">
                  <div className="text-[11px] text-[var(--ink-muted)]">Sync Mode</div>
                  <div className="mt-1 font-semibold uppercase text-[var(--ink-primary)]">
                    {syncStatus?.mode ?? 'pull'}
                  </div>
                </div>
                <div className="rounded-md border border-[var(--hairline)] p-3">
                  <div className="text-[11px] text-[var(--ink-muted)]">Pending on Edge</div>
                  <div className="mt-1 tabular-nums font-semibold text-[var(--ink-primary)]">
                    {syncStatus?.pendingOnEdge ?? 0}
                  </div>
                </div>
                <div className="rounded-md border border-[var(--hairline)] p-3">
                  <div className="text-[11px] text-[var(--ink-muted)]">Total Imported</div>
                  <div className="mt-1 tabular-nums font-semibold text-[var(--ink-primary)]">
                    {syncStatus?.totalImported ?? 0}
                  </div>
                </div>
              </div>

              {syncStatus?.lastError && (
                <div className="rounded-md border border-red-500/20 bg-red-500/10 p-3 text-[12px] text-red-600 dark:text-red-400">
                  Last sync error: {syncStatus.lastError}
                </div>
              )}

              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={onTriggerSync}
                  className="inline-flex items-center gap-1.5 rounded-md bg-[var(--accent)] px-3.5 py-1.5 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)] cursor-pointer"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>Sync Now</span>
                </button>
                <span className="text-[12px] text-[var(--ink-muted)]">
                  Last success: {formatRelativeTime(syncStatus?.lastSuccessAt)}
                </span>
              </div>

              <div className="rounded-md border border-[var(--hairline)] bg-[var(--surface-sidebar)] p-3 text-[12px] text-[var(--ink-secondary)]">
                {appMode === 'cloud' ? (
                  <>
                    Running in <strong>Full-Cloud Cloudflare Free Tier</strong> mode. Inbound mail
                    from Cloudflare Email Routing lands directly in your D1 database in real time —
                    no laptop server or Cloudflare Tunnel required.
                  </>
                ) : (
                  <>
                    Configure <code className="font-mono">EDGE_WORKER_URL</code>,{' '}
                    <code className="font-mono">EDGE_SYNC_TOKEN</code>, and optional{' '}
                    <code className="font-mono">EDGE_WEBHOOK_SECRET</code> in your local{' '}
                    <code className="font-mono">.env</code> file. Local backups can be created
                    anytime with <code className="font-mono">scripts/backup.ps1</code> or{' '}
                    <code className="font-mono">scripts/backup.sh</code>.
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(confirmModal)}
        title={confirmModal?.title ?? ''}
        description={confirmModal?.description ?? ''}
        confirmLabel={confirmModal?.confirmLabel}
        variant={confirmModal?.variant}
        busy={confirmBusy}
        onCancel={() => {
          if (!confirmBusy) setConfirmModal(null);
        }}
        onConfirm={() => {
          if (!confirmModal) return;
          setConfirmBusy(true);
          void Promise.resolve(confirmModal.onConfirm())
            .catch((err) => showError(err))
            .finally(() => {
              setConfirmBusy(false);
              setConfirmModal(null);
            });
        }}
      />
    </div>
  );
}
