import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Copy,
  DatabaseBackup,
  Download,
  ExternalLink,
  Globe,
  HardDrive,
  KeyRound,
  Plus,
  RefreshCw,
  Send,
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
  type ProviderType,
  type SyncStatusDTO,
  type UpsertProviderInput,
} from '@multibiz/shared';
import { api } from '../../lib/api.js';
import { formatRelativeTime } from '../../lib/format.js';

type SettingsTab = 'businesses' | 'providers' | 'dns' | 'drive' | 'sync';

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  businesses: BusinessDTO[];
  syncStatus: SyncStatusDTO | undefined;
  appMode: 'cloud' | 'local';
  onRefreshData: () => void;
  onTriggerSync: () => void;
}

const BIZ_COLORS = ['#2563EB', '#059669', '#7C3AED', '#D97706', '#DC2626', '#0891B2'];

export function SettingsModal(props: SettingsModalProps) {
  const { open, onClose, businesses, syncStatus, appMode, onRefreshData, onTriggerSync } = props;
  const [tab, setTab] = useState<SettingsTab>('businesses');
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
    }
  };

  const handleTestDriveSync = async () => {
    setDriveBusy(true);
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
    }
  };

  const handleBackfillDriveSync = async () => {
    setDriveBusy(true);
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
    }
  };

  const handleBackupDriveMetadata = async () => {
    setDriveBusy(true);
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
    }
  };

  const handleRestoreFromDrive = async () => {
    if (
      !window.confirm(
        'Restore missing emails, attachments, businesses, labels, and folder/star states from Google Drive? Existing emails will NOT be duplicated or deleted.',
      )
    ) {
      return;
    }
    setDriveBusy(true);
    setErrorMsg(null);
    let offset: number | null = 0;
    let totalBiz = 0;
    let totalIds = 0;
    let totalLabels = 0;
    let totalRestored = 0;
    let totalSkipped = 0;
    let totalFailed = 0;
    let firstError = '';
    try {
      let guard = 0;
      while (offset !== null && guard < 100) {
        guard += 1;
        setStatusMsg(
          `Restoring from Google Drive... (batch ${guard}, restored ${totalRestored}, skipped ${totalSkipped})`,
        );
        const batch = await api.restoreFromDrive(offset, 5);
        totalBiz += batch.businessesRestored;
        totalIds += batch.identitiesRestored;
        totalLabels += batch.labelsRestored;
        totalRestored += batch.messagesRestored;
        totalSkipped += batch.messagesSkipped;
        totalFailed += batch.messagesFailed;
        if (!firstError && batch.errors[0]) firstError = batch.errors[0];
        offset = batch.nextOffset;
      }

      const fresh = await api.getDriveSync();
      setDriveSummary(fresh);
      onRefreshData();

      if (totalFailed > 0 && firstError) {
        setErrorMsg(
          `Restored ${totalRestored} email(s), skipped ${totalSkipped} existing, failed ${totalFailed}: ${firstError}`,
        );
        setStatusMsg(null);
      } else {
        showStatus(
          `Restore complete! Restored ${totalRestored} email(s), ${totalBiz} business(es), ${totalIds} identity(ies), ${totalLabels} label(s); skipped ${totalSkipped} already-existing email(s).`,
        );
      }
    } catch (err) {
      showError(err);
    } finally {
      setDriveBusy(false);
    }
  };

  const handleDeleteDriveSync = async () => {
    if (!window.confirm('Disconnect Google Drive Sync? Existing archived files in Drive will remain intact.')) {
      return;
    }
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
              ['sync', 'Sync & Tunnel', RefreshCw],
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
                    {userBusinesses.map((biz) => (
                      <div key={biz.id} className="p-3.5">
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
                          <button
                            type="button"
                            onClick={async () => {
                              if (!window.confirm(`Delete ${biz.name} and its local threads?`)) {
                                return;
                              }
                              await api.deleteBusiness(biz.id);
                              onRefreshData();
                              showStatus(`Deleted ${biz.name}`);
                            }}
                            className="rounded p-1 text-[var(--ink-muted)] hover:text-red-500 cursor-pointer"
                            title="Delete business"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>

                        <div className="mt-2 space-y-1 pl-4">
                          {biz.identities.map((id) => (
                            <div
                              key={id.id}
                              className="flex items-center justify-between text-[12px] text-[var(--ink-secondary)]"
                            >
                              <span>
                                <span className="font-medium text-[var(--ink-primary)]">
                                  {id.displayName}
                                </span>{' '}
                                &lt;{id.email}&gt;
                                {id.isDefault && (
                                  <span className="ml-1.5 rounded bg-[var(--surface-elevated)] px-1.5 py-0.5 text-[10px]">
                                    Default
                                  </span>
                                )}
                              </span>
                              <button
                                type="button"
                                onClick={async () => {
                                  await api.deleteIdentity(id.id);
                                  onRefreshData();
                                }}
                                className="text-[var(--ink-muted)] hover:text-red-500 cursor-pointer"
                              >
                                Remove
                              </button>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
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
                    className="rounded-md bg-[var(--accent)] px-3.5 py-1.5 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer"
                  >
                    Save Drive Sync
                  </button>
                  <button
                    type="button"
                    disabled={driveBusy || !driveSummary?.configured}
                    onClick={() => void handleTestDriveSync()}
                    className="rounded-md border border-[var(--hairline)] bg-[var(--surface-sidebar)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-elevated)] disabled:opacity-50 cursor-pointer"
                  >
                    Test Connection
                  </button>
                  <button
                    type="button"
                    disabled={driveBusy || !driveSummary?.configured || !driveSummary.enabled}
                    onClick={() => void handleBackfillDriveSync()}
                    className="inline-flex items-center gap-1.5 rounded-md border border-[var(--hairline)] bg-[var(--surface-sidebar)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-elevated)] disabled:opacity-50 cursor-pointer"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>Sync Pending Now</span>
                  </button>
                  <button
                    type="button"
                    disabled={driveBusy || !driveSummary?.configured}
                    onClick={() => void handleBackupDriveMetadata()}
                    className="inline-flex items-center gap-1.5 rounded-md border border-[var(--hairline)] bg-[var(--surface-sidebar)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-elevated)] disabled:opacity-50 cursor-pointer"
                    title="Backup businesses, identities, labels, and folder/star/read states (no secrets)"
                  >
                    <DatabaseBackup className="h-3.5 w-3.5" />
                    <span>Backup Metadata</span>
                  </button>
                  <button
                    type="button"
                    disabled={driveBusy || !driveSummary?.configured}
                    onClick={() => void handleRestoreFromDrive()}
                    className="inline-flex items-center gap-1.5 rounded-md border border-[var(--accent)]/40 bg-[var(--accent)]/10 px-3 py-1.5 text-[12px] font-medium text-[var(--accent)] hover:bg-[var(--accent)]/15 disabled:opacity-50 cursor-pointer"
                    title="Safely merge missing emails, attachments, and metadata from Google Drive without duplicating existing data"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Restore from Drive</span>
                  </button>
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

              <div className="rounded-md border border-[var(--hairline)] bg-[var(--surface-sidebar)] p-3.5 text-[12px] text-[var(--ink-secondary)] space-y-1.5">
                <div className="font-semibold text-[var(--ink-primary)]">
                  2-Minute Setup (Google Apps Script — 100% Free, Never Expires)
                </div>
                <ol className="list-decimal space-y-1 pl-4">
                  <li>
                    Open <code className="font-mono">https://script.google.com</code> while signed
                    into your Google account (e.g. <code className="font-mono">zavigrid@gmail.com</code>).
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

          {/* TAB 5: SYNC & TUNNEL */}
          {tab === 'sync' && (
            <div className="space-y-4 text-[13px]">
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
    </div>
  );
}
