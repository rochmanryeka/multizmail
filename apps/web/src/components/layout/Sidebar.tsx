import { useState } from 'react';
import {
  AlertOctagon,
  Archive,
  Database,
  FileText,
  Inbox,
  Layers,
  Pencil,
  Plus,
  Send,
  Star,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import type { BusinessDTO, LabelDTO, StorageUsageDTO } from '@multibiz/shared';
import { formatBytes } from '../../lib/format.js';
import { ZmailLogo } from '../brand/ZmailLogo.js';

export type NavFolder =
  | 'inbox'
  | 'starred'
  | 'sent'
  | 'drafts'
  | 'archive'
  | 'spam'
  | 'trash'
  | 'all';

interface SidebarProps {
  collapsed: boolean;
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
  businesses: BusinessDTO[];
  selectedBusinessId: string | null;
  onSelectBusiness: (id: string | null) => void;
  selectedFolder: NavFolder;
  onSelectFolder: (folder: NavFolder) => void;
  labels: LabelDTO[];
  selectedLabelId: string | null;
  onSelectLabel: (labelId: string | null) => void;
  onCreateLabel: (name: string, color: string) => Promise<void>;
  onDeleteLabel: (labelId: string, labelName: string) => void;
  draftCount: number;
  storageUsage?: StorageUsageDTO;
  onCompose: () => void;
  onOpenSettings: () => void;
  onOpenStorage: () => void;
}

const FOLDERS: Array<{ id: NavFolder; label: string; icon: typeof Inbox }> = [
  { id: 'inbox', label: 'Inbox', icon: Inbox },
  { id: 'starred', label: 'Starred', icon: Star },
  { id: 'sent', label: 'Sent', icon: Send },
  { id: 'drafts', label: 'Drafts', icon: FileText },
  { id: 'all', label: 'All Mail', icon: Layers },
  { id: 'archive', label: 'Archive', icon: Archive },
  { id: 'spam', label: 'Spam', icon: AlertOctagon },
  { id: 'trash', label: 'Trash', icon: Trash2 },
];

const LABEL_COLORS = ['#5f6368', '#0b57d0', '#188038', '#e37400', '#d93025', '#8430ce'];

export function Sidebar(props: SidebarProps) {
  const {
    collapsed,
    mobileOpen = false,
    onCloseMobile,
    businesses,
    selectedBusinessId,
    onSelectBusiness,
    selectedFolder,
    onSelectFolder,
    labels,
    selectedLabelId,
    onSelectLabel,
    onCreateLabel,
    onDeleteLabel,
    draftCount,
    storageUsage,
    onCompose,
    onOpenSettings,
    onOpenStorage,
  } = props;

  const [addingLabel, setAddingLabel] = useState(false);
  const [newLabelName, setNewLabelName] = useState('');
  const [newLabelColor, setNewLabelColor] = useState(LABEL_COLORS[0]!);

  const visibleBusinesses = businesses.filter((b) => !b.isSystem || b.unreadCount > 0);
  const totalUnread = businesses.reduce((sum, b) => sum + b.unreadCount, 0);

  const handleCreateLabel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newLabelName.trim()) return;
    await onCreateLabel(newLabelName.trim(), newLabelColor);
    setNewLabelName('');
    setAddingLabel(false);
  };

  // On mobile drawer, always render full labels/names (never icon-only collapsed rail)
  const isCompact = collapsed && !mobileOpen;

  const sidebarInner = (
    <aside
      className={`flex h-full shrink-0 flex-col bg-[var(--surface-shell)] transition-[width] duration-150 select-none ${
        mobileOpen
          ? 'w-[272px] max-w-[82vw] shadow-2xl'
          : isCompact
            ? 'w-[72px]'
            : 'w-[256px]'
      }`}
    >
      {/* Mobile drawer header */}
      {mobileOpen && (
        <div className="flex h-14 shrink-0 items-center justify-between border-b border-[var(--hairline)] px-4 md:hidden">
          <div className="flex items-center gap-2">
            <ZmailLogo size={24} />
            <span className="text-[17px] font-medium tracking-tight text-[var(--ink-secondary)]">
              MultiZmail
            </span>
          </div>
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close navigation menu"
            className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--ink-secondary)] hover:bg-black/6 dark:hover:bg-white/10 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Iconic Gmail Floating Compose FAB */}
      <div className={isCompact ? 'px-2 pt-1 pb-4' : 'px-3 pt-2 pb-4 md:pt-1'}>
        <button
          type="button"
          onClick={() => {
            onCloseMobile?.();
            onCompose();
          }}
          title="Compose (c)"
          className={`flex h-14 items-center justify-center gap-3 rounded-2xl bg-[var(--surface-compose)] text-[14px] font-medium text-[var(--ink-compose)] shadow-[0_1px_3px_rgba(0,0,0,0.14)] transition-all hover:bg-[var(--surface-compose-hover)] hover:shadow-[0_3px_8px_rgba(0,0,0,0.18)] cursor-pointer ${
            isCompact ? 'w-14' : 'px-5 pr-6'
          }`}
        >
          <Pencil className="h-[18px] w-[18px] shrink-0" strokeWidth={2} />
          {!isCompact && <span>Compose</span>}
        </button>
      </div>

      {/* Scrollable Gmail Navigation */}
      <div className="flex-1 overflow-y-auto pb-4">
        {/* Primary Folders (Gmail Pill Style) */}
        <nav className={isCompact ? 'space-y-1 px-2' : 'space-y-0.5 pr-3'}>
          {FOLDERS.map((f) => {
            const Icon = f.icon;
            const active = selectedFolder === f.id && selectedLabelId === null;
            const badge =
              f.id === 'inbox'
                ? selectedBusinessId
                  ? (businesses.find((b) => b.id === selectedBusinessId)?.unreadCount ?? 0)
                  : totalUnread
                : f.id === 'drafts'
                  ? draftCount
                  : 0;

            return (
              <button
                key={f.id}
                type="button"
                title={isCompact ? f.label : undefined}
                onClick={() => {
                  onSelectLabel(null);
                  onSelectFolder(f.id);
                  onCloseMobile?.();
                }}
                className={`flex h-8 w-full items-center transition-colors cursor-pointer ${
                  isCompact
                    ? 'justify-center rounded-full'
                    : 'justify-between rounded-r-full pr-4 pl-6'
                } ${
                  active
                    ? 'bg-[var(--surface-nav-active)] font-semibold text-[var(--ink-nav-active)]'
                    : 'text-[var(--ink-secondary)] hover:bg-black/5 dark:hover:bg-white/8'
                }`}
              >
                <span className="flex min-w-0 items-center gap-4">
                  <Icon
                    className="h-[17px] w-[17px] shrink-0"
                    strokeWidth={active ? 2.1 : 1.75}
                  />
                  {!isCompact && <span className="truncate text-[14px]">{f.label}</span>}
                </span>
                {!isCompact && badge > 0 && (
                  <span
                    className={`tabular-nums text-[12px] ${
                      active ? 'font-bold text-[var(--ink-nav-active)]' : 'font-semibold text-[var(--ink-secondary)]'
                    }`}
                  >
                    {badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Multi-Business Workspaces */}
        {!isCompact && (
          <div className="mt-5 pr-3">
            <div className="flex items-center justify-between pr-2 pb-1.5 pl-6">
              <span className="text-[13px] font-medium text-[var(--ink-secondary)]">
                Businesses
              </span>
              <button
                type="button"
                onClick={() => {
                  onCloseMobile?.();
                  onOpenSettings();
                }}
                className="flex h-6 w-6 items-center justify-center rounded-full text-[var(--ink-muted)] hover:bg-black/6 hover:text-[var(--ink-primary)] dark:hover:bg-white/10 cursor-pointer"
                title="Manage businesses & domains"
              >
                <Plus className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-0.5">
              <button
                type="button"
                onClick={() => {
                  onSelectBusiness(null);
                  onCloseMobile?.();
                }}
                className={`flex h-8 w-full items-center justify-between rounded-r-full pr-4 pl-6 text-[14px] transition-colors cursor-pointer ${
                  selectedBusinessId === null
                    ? 'bg-[var(--surface-nav-active)] font-semibold text-[var(--ink-nav-active)]'
                    : 'text-[var(--ink-secondary)] hover:bg-black/5 dark:hover:bg-white/8'
                }`}
              >
                <span className="flex min-w-0 items-center gap-3.5">
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-[var(--accent)]" />
                  <span className="truncate">All Businesses</span>
                </span>
                {totalUnread > 0 && (
                  <span className="tabular-nums text-[12px] font-semibold">{totalUnread}</span>
                )}
              </button>

              {visibleBusinesses.map((biz) => {
                const active = selectedBusinessId === biz.id;
                return (
                  <button
                    key={biz.id}
                    type="button"
                    onClick={() => {
                      onSelectBusiness(biz.id);
                      onCloseMobile?.();
                    }}
                    className={`flex h-8 w-full items-center justify-between rounded-r-full pr-4 pl-6 text-[14px] transition-colors cursor-pointer ${
                      active
                        ? 'bg-[var(--surface-nav-active)] font-semibold text-[var(--ink-nav-active)]'
                        : 'text-[var(--ink-secondary)] hover:bg-black/5 dark:hover:bg-white/8'
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-3.5">
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: biz.color }}
                      />
                      <span className="truncate">{biz.name}</span>
                    </span>
                    {biz.unreadCount > 0 && (
                      <span className="tabular-nums text-[12px] font-semibold">
                        {biz.unreadCount}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Labels */}
        {!isCompact && (
          <div className="mt-5 pr-3">
            <div className="flex items-center justify-between pr-2 pb-1.5 pl-6">
              <span className="text-[13px] font-medium text-[var(--ink-secondary)]">Labels</span>
              <button
                type="button"
                onClick={() => setAddingLabel((v) => !v)}
                className="flex h-6 w-6 items-center justify-center rounded-full text-[var(--ink-muted)] hover:bg-black/6 hover:text-[var(--ink-primary)] dark:hover:bg-white/10 cursor-pointer"
                title="Create new label"
              >
                <Plus className="h-4 w-4" />
              </button>
            </div>

            {addingLabel && (
              <form
                onSubmit={(e) => void handleCreateLabel(e)}
                className="mb-2 ml-4 space-y-2 rounded-xl border border-[var(--hairline)] bg-[var(--surface-canvas)] p-2.5 shadow-sm"
              >
                <input
                  type="text"
                  value={newLabelName}
                  onChange={(e) => setNewLabelName(e.target.value)}
                  placeholder="Label name..."
                  className="w-full rounded-lg border border-[var(--hairline)] bg-transparent px-2.5 py-1.5 text-[13px] text-[var(--ink-primary)] outline-none focus:border-[var(--accent)]"
                  autoFocus
                />
                <div className="flex items-center justify-between">
                  <div className="flex gap-1.5">
                    {LABEL_COLORS.map((c) => (
                      <button
                        key={c}
                        type="button"
                        onClick={() => setNewLabelColor(c)}
                        className={`h-4 w-4 rounded-full cursor-pointer ${
                          newLabelColor === c ? 'ring-2 ring-[var(--ink-primary)] ring-offset-1' : ''
                        }`}
                        style={{ backgroundColor: c }}
                      />
                    ))}
                  </div>
                  <button
                    type="submit"
                    className="rounded-full bg-[var(--accent)] px-3 py-1 text-[12px] font-medium text-white cursor-pointer"
                  >
                    Create
                  </button>
                </div>
              </form>
            )}

            <div className="space-y-0.5">
              {labels.map((lbl) => {
                const active = selectedLabelId === lbl.id;
                return (
                  <div
                    key={lbl.id}
                    className={`group flex h-8 w-full items-center rounded-r-full pr-2 pl-6 text-[14px] transition-colors ${
                      active
                        ? 'bg-[var(--surface-nav-active)] font-semibold text-[var(--ink-nav-active)]'
                        : 'text-[var(--ink-secondary)] hover:bg-black/5 dark:hover:bg-white/8'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        onSelectLabel(active ? null : lbl.id);
                        onCloseMobile?.();
                      }}
                      className="flex min-w-0 flex-1 items-center gap-4 text-left cursor-pointer"
                    >
                      <Tag className="h-4 w-4 shrink-0" style={{ color: lbl.color }} />
                      <span className="truncate">{lbl.name}</span>
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteLabel(lbl.id, lbl.name);
                      }}
                      title={`Delete label "${lbl.name}"`}
                      aria-label={`Delete label ${lbl.name}`}
                      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[var(--ink-muted)] opacity-0 transition-opacity hover:bg-black/8 hover:text-red-600 group-hover:opacity-100 focus:opacity-100 dark:hover:bg-white/12 dark:hover:text-red-400 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Storage Usage Monitor Bar (below Labels) */}
        {storageUsage && !isCompact && (() => {
          const pct = Math.min(100, Math.max(0, storageUsage.percentUsed));
          const displayPct = pct > 0 && pct < 0.1 ? '<0.1%' : `${pct.toFixed(pct >= 10 ? 0 : 1)}%`;
          const barColor =
            storageUsage.health === 'critical'
              ? 'bg-red-500'
              : storageUsage.health === 'warning'
                ? 'bg-amber-500'
                : 'bg-[var(--accent)]';
          const pctTextColor =
            storageUsage.health === 'critical'
              ? 'text-red-600 dark:text-red-400 font-semibold'
              : storageUsage.health === 'warning'
                ? 'text-amber-600 dark:text-amber-400 font-semibold'
                : 'text-[var(--ink-secondary)] font-medium';
          const visualWidth = storageUsage.usedBytes > 0 ? Math.max(2, pct) : 0;

          return (
            <div className="mt-5 px-4">
              <div className="border-t border-[var(--hairline)] pt-3.5">
                <button
                  type="button"
                  onClick={() => {
                    onCloseMobile?.();
                    onOpenStorage();
                  }}
                  title="Open Storage Monitor in Settings"
                  className="group w-full rounded-xl px-2 py-2 text-left transition-colors hover:bg-black/5 dark:hover:bg-white/8 cursor-pointer"
                >
                  <div className="flex items-center justify-between text-[12px]">
                    <span className="flex items-center gap-1.5 font-medium text-[var(--ink-secondary)] group-hover:text-[var(--ink-primary)]">
                      <Database className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
                      <span>{storageUsage.mode === 'cloud' ? 'D1 Storage' : 'Storage'}</span>
                    </span>
                    <span className={`tabular-nums text-[11px] ${pctTextColor}`}>
                      {displayPct}
                    </span>
                  </div>
                  <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-black/8 dark:bg-white/12">
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${barColor}`}
                      style={{ width: `${visualWidth}%` }}
                    />
                  </div>
                  <div className="mt-1.5 flex items-center justify-between text-[11px] text-[var(--ink-muted)] tabular-nums">
                    <span>
                      {formatBytes(storageUsage.usedBytes)} of {formatBytes(storageUsage.limitBytes)}
                    </span>
                  </div>
                </button>
              </div>
            </div>
          );
        })()}

        {storageUsage && isCompact && (() => {
          const pct = Math.min(100, Math.max(0, storageUsage.percentUsed));
          const displayPct = pct > 0 && pct < 0.1 ? '<0.1%' : `${pct.toFixed(0)}%`;
          const iconColor =
            storageUsage.health === 'critical'
              ? 'text-red-500'
              : storageUsage.health === 'warning'
                ? 'text-amber-500'
                : 'text-[var(--ink-muted)]';

          return (
            <div className="mt-4 flex justify-center px-2">
              <button
                type="button"
                onClick={onOpenStorage}
                title={`Storage: ${formatBytes(storageUsage.usedBytes)} / ${formatBytes(storageUsage.limitBytes)} (${displayPct})`}
                className="flex flex-col items-center gap-1 rounded-xl p-2 hover:bg-black/5 dark:hover:bg-white/8 cursor-pointer"
              >
                <Database className={`h-4 w-4 ${iconColor}`} />
                <span className="tabular-nums text-[10px] font-medium text-[var(--ink-muted)]">
                  {displayPct}
                </span>
              </button>
            </div>
          );
        })()}
      </div>
    </aside>
  );

  return (
    <>
      {/* Desktop persistent sidebar */}
      <div className="hidden h-full md:block">{sidebarInner}</div>

      {/* Mobile slide-over drawer */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-50 flex md:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Navigation menu"
        >
          <div
            className="fixed inset-0 bg-black/45 backdrop-blur-[1px]"
            onClick={onCloseMobile}
          />
          <div className="relative z-10 h-full">{sidebarInner}</div>
        </div>
      )}
    </>
  );
}
