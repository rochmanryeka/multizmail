import { useEffect, useState } from 'react';
import { PenSquare, RefreshCw, Search, Settings, X } from 'lucide-react';
import type { BusinessDTO } from '@multibiz/shared';

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  businesses: BusinessDTO[];
  onSelectBusiness: (id: string | null) => void;
  onCompose: () => void;
  onTriggerSync: () => void;
  onOpenSettings: () => void;
}

export function CommandPalette(props: CommandPaletteProps) {
  const {
    open,
    onClose,
    businesses,
    onSelectBusiness,
    onCompose,
    onTriggerSync,
    onOpenSettings,
  } = props;
  const [filter, setFilter] = useState('');

  useEffect(() => {
    if (!open) {
      setFilter('');
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const q = filter.trim().toLowerCase();
  const actions = [
    {
      id: 'compose',
      label: 'Compose new email',
      hint: 'C',
      icon: PenSquare,
      run: () => {
        onCompose();
        onClose();
      },
    },
    {
      id: 'sync',
      label: 'Sync with Cloudflare Edge now',
      hint: 'Sync',
      icon: RefreshCw,
      run: () => {
        onTriggerSync();
        onClose();
      },
    },
    {
      id: 'settings',
      label: 'Open Settings & DNS Health Checker',
      hint: 'Config',
      icon: Settings,
      run: () => {
        onOpenSettings();
        onClose();
      },
    },
    {
      id: 'biz-all',
      label: 'Switch workspace: All Businesses (Unified)',
      hint: 'Workspace',
      color: '#111827',
      run: () => {
        onSelectBusiness(null);
        onClose();
      },
    },
    ...businesses
      .filter((b) => !b.isSystem)
      .map((b) => ({
        id: `biz-${b.id}`,
        label: `Switch workspace: ${b.name} (${b.domain})`,
        hint: 'Workspace',
        color: b.color,
        run: () => {
          onSelectBusiness(b.id);
          onClose();
        },
      })),
  ].filter((a) => !q || a.label.toLowerCase().includes(q));

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/45 pt-20"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg overflow-hidden rounded-lg border border-[var(--hairline)] bg-[var(--surface-canvas)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-[var(--hairline)] px-3 py-2.5">
          <Search className="h-4 w-4 text-[var(--ink-muted)]" />
          <input
            type="text"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Type a command or workspace..."
            className="flex-1 bg-transparent text-[13px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
            autoFocus
          />
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="max-h-72 overflow-y-auto p-1.5">
          {actions.length === 0 ? (
            <div className="px-3 py-6 text-center text-[12px] text-[var(--ink-muted)]">
              No matching commands
            </div>
          ) : (
            actions.map((item) => {
              const Icon = 'icon' in item ? item.icon : null;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={item.run}
                  className="flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left text-[13px] text-[var(--ink-primary)] hover:bg-[var(--surface-elevated)] cursor-pointer"
                >
                  <span className="flex items-center gap-2.5">
                    {Icon ? (
                      <Icon className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                    ) : (
                      <span
                        className="h-2.5 w-2.5 rounded-full"
                        style={{ backgroundColor: 'color' in item ? item.color : '#64748B' }}
                      />
                    )}
                    <span>{item.label}</span>
                  </span>
                  <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                    {item.hint}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
