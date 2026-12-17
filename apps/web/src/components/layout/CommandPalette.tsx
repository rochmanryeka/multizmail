import { useEffect, useMemo, useRef, useState, type ComponentType } from 'react';
import {
  Archive,
  Columns2,
  FileText,
  Inbox,
  Layers,
  Moon,
  PenSquare,
  RefreshCw,
  Rows3,
  Search,
  Send,
  Settings,
  Star,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import type { BusinessDTO } from '@multibiz/shared';
import type { NavFolder } from './Sidebar.js';

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  businesses: BusinessDTO[];
  darkMode: boolean;
  layoutMode: 'split' | 'classic';
  appMode: 'cloud' | 'local';
  onSelectBusiness: (id: string | null) => void;
  onSelectFolder: (folder: NavFolder) => void;
  onToggleDarkMode: () => void;
  onToggleLayoutMode: () => void;
  onCompose: () => void;
  onTriggerSync: () => void;
  onOpenSettings: () => void;
}

interface PaletteAction {
  id: string;
  label: string;
  group: 'Actions' | 'Navigate' | 'Workspaces';
  hint: string;
  icon?: ComponentType<{ className?: string }>;
  color?: string;
  run: () => void;
}

export function CommandPalette(props: CommandPaletteProps) {
  const {
    open,
    onClose,
    businesses,
    darkMode,
    layoutMode,
    appMode,
    onSelectBusiness,
    onSelectFolder,
    onToggleDarkMode,
    onToggleLayoutMode,
    onCompose,
    onTriggerSync,
    onOpenSettings,
  } = props;

  const [filter, setFilter] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const actions = useMemo<PaletteAction[]>(() => {
    const q = filter.trim().toLowerCase();
    const all: PaletteAction[] = [
      {
        id: 'compose',
        label: 'Compose new email',
        group: 'Actions',
        hint: 'C',
        icon: PenSquare,
        run: () => {
          onCompose();
          onClose();
        },
      },
      {
        id: 'sync',
        label: appMode === 'cloud' ? 'Refresh inbox now' : 'Sync with Cloudflare Edge now',
        group: 'Actions',
        hint: 'Sync',
        icon: RefreshCw,
        run: () => {
          onTriggerSync();
          onClose();
        },
      },
      {
        id: 'theme',
        label: darkMode ? 'Switch to Light theme' : 'Switch to Dark theme',
        group: 'Actions',
        hint: 'Theme',
        icon: darkMode ? Sun : Moon,
        run: () => {
          onToggleDarkMode();
          onClose();
        },
      },
      {
        id: 'layout',
        label:
          layoutMode === 'classic'
            ? 'Switch to Split Reading Pane'
            : 'Switch to Classic Gmail Inbox',
        group: 'Actions',
        hint: 'Layout',
        icon: layoutMode === 'classic' ? Columns2 : Rows3,
        run: () => {
          onToggleLayoutMode();
          onClose();
        },
      },
      {
        id: 'settings',
        label: 'Open Settings & DNS Health Checker',
        group: 'Actions',
        hint: 'Config',
        icon: Settings,
        run: () => {
          onOpenSettings();
          onClose();
        },
      },
      {
        id: 'nav-inbox',
        label: 'Go to Inbox',
        group: 'Navigate',
        hint: 'G I',
        icon: Inbox,
        run: () => {
          onSelectFolder('inbox');
          onClose();
        },
      },
      {
        id: 'nav-starred',
        label: 'Go to Starred',
        group: 'Navigate',
        hint: 'G S',
        icon: Star,
        run: () => {
          onSelectFolder('starred');
          onClose();
        },
      },
      {
        id: 'nav-sent',
        label: 'Go to Sent',
        group: 'Navigate',
        hint: 'G T',
        icon: Send,
        run: () => {
          onSelectFolder('sent');
          onClose();
        },
      },
      {
        id: 'nav-drafts',
        label: 'Go to Drafts',
        group: 'Navigate',
        hint: 'G D',
        icon: FileText,
        run: () => {
          onSelectFolder('drafts');
          onClose();
        },
      },
      {
        id: 'nav-all',
        label: 'Go to All Mail',
        group: 'Navigate',
        hint: 'G A',
        icon: Layers,
        run: () => {
          onSelectFolder('all');
          onClose();
        },
      },
      {
        id: 'nav-archive',
        label: 'Go to Archive',
        group: 'Navigate',
        hint: 'G E',
        icon: Archive,
        run: () => {
          onSelectFolder('archive');
          onClose();
        },
      },
      {
        id: 'nav-trash',
        label: 'Go to Trash',
        group: 'Navigate',
        hint: 'Folder',
        icon: Trash2,
        run: () => {
          onSelectFolder('trash');
          onClose();
        },
      },
      {
        id: 'biz-all',
        label: 'Switch workspace: All Businesses (Unified)',
        group: 'Workspaces',
        hint: 'Workspace',
        color: '#0b57d0',
        run: () => {
          onSelectBusiness(null);
          onClose();
        },
      },
      ...businesses
        .filter((b) => !b.isSystem)
        .map<PaletteAction>((b) => ({
          id: `biz-${b.id}`,
          label: `Switch workspace: ${b.name} (${b.domain})`,
          group: 'Workspaces',
          hint: 'Workspace',
          color: b.color,
          run: () => {
            onSelectBusiness(b.id);
            onClose();
          },
        })),
    ];

    if (!q) return all;
    return all.filter(
      (a) =>
        a.label.toLowerCase().includes(q) ||
        a.group.toLowerCase().includes(q) ||
        a.hint.toLowerCase().includes(q),
    );
  }, [
    filter,
    appMode,
    darkMode,
    layoutMode,
    businesses,
    onCompose,
    onClose,
    onTriggerSync,
    onToggleDarkMode,
    onToggleLayoutMode,
    onOpenSettings,
    onSelectFolder,
    onSelectBusiness,
  ]);

  useEffect(() => {
    if (!open) {
      setFilter('');
      setActiveIndex(0);
      return;
    }
    setActiveIndex(0);
  }, [open]);

  useEffect(() => {
    setActiveIndex(0);
  }, [filter]);

  useEffect(() => {
    if (!open) return;
    itemRefs.current[activeIndex]?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((prev) => (actions.length === 0 ? 0 : (prev + 1) % actions.length));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((prev) =>
          actions.length === 0 ? 0 : (prev - 1 + actions.length) % actions.length,
        );
      } else if (e.key === 'Enter') {
        const picked = actions[activeIndex];
        if (picked) {
          e.preventDefault();
          picked.run();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose, actions, activeIndex]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Command Palette"
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/45 px-4 pt-16 sm:pt-20"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg overflow-hidden rounded-xl border border-[var(--hairline)] bg-[var(--surface-canvas)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-[var(--hairline)] px-3.5 py-2.5">
          <Search className="h-4 w-4 shrink-0 text-[var(--ink-muted)]" />
          <input
            type="text"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Type a command, folder, or workspace..."
            className="flex-1 bg-transparent text-[13px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
            autoFocus
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="Close command palette"
            className="rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="max-h-80 overflow-y-auto p-1.5" role="listbox">
          {actions.length === 0 ? (
            <div className="px-3 py-6 text-center text-[12px] text-[var(--ink-muted)]">
              No matching commands
            </div>
          ) : (
            actions.map((item, idx) => {
              const Icon = item.icon ?? null;
              const isSelected = idx === activeIndex;
              const prevGroup = idx > 0 ? actions[idx - 1]?.group : null;
              const showGroupHeader = item.group !== prevGroup;

              return (
                <div key={item.id}>
                  {showGroupHeader && (
                    <div className="px-2.5 pt-2 pb-1 text-[10px] font-semibold tracking-wider text-[var(--ink-muted)] uppercase">
                      {item.group}
                    </div>
                  )}
                  <button
                    ref={(el) => {
                      itemRefs.current[idx] = el;
                    }}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={item.run}
                    className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-[var(--surface-nav-active)] text-[var(--ink-nav-active)]'
                        : 'text-[var(--ink-primary)] hover:bg-[var(--surface-elevated)]'
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      {Icon ? (
                        <Icon
                          className={`h-3.5 w-3.5 shrink-0 ${
                            isSelected ? 'text-[var(--ink-nav-active)]' : 'text-[var(--ink-muted)]'
                          }`}
                        />
                      ) : (
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-full"
                          style={{ backgroundColor: item.color ?? '#64748B' }}
                        />
                      )}
                      <span className="truncate">{item.label}</span>
                    </span>
                    <span
                      className={`ml-2 shrink-0 font-mono text-[11px] ${
                        isSelected ? 'text-[var(--ink-nav-active)]/80' : 'text-[var(--ink-muted)]'
                      }`}
                    >
                      {item.hint}
                    </span>
                  </button>
                </div>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--hairline)] bg-[var(--surface-sidebar)] px-3.5 py-1.5 text-[11px] text-[var(--ink-muted)]">
          <span>
            <kbd className="rounded border border-[var(--hairline)] bg-[var(--surface-canvas)] px-1 font-mono text-[10px]">
              ↑↓
            </kbd>{' '}
            navigate ·{' '}
            <kbd className="rounded border border-[var(--hairline)] bg-[var(--surface-canvas)] px-1 font-mono text-[10px]">
              Enter
            </kbd>{' '}
            run
          </span>
          <span>
            <kbd className="rounded border border-[var(--hairline)] bg-[var(--surface-canvas)] px-1 font-mono text-[10px]">
              Esc
            </kbd>{' '}
            close
          </span>
        </div>
      </div>
    </div>
  );
}
