import { useEffect } from 'react';
import { X } from 'lucide-react';

interface ShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

const SHORTCUT_GROUPS: Array<{ title: string; items: Array<[string, string]> }> = [
  {
    title: 'Navigation',
    items: [
      ['j / k', 'Next / previous thread'],
      ['Enter / o', 'Open selected thread'],
      ['g then i', 'Go to Inbox'],
      ['g then s', 'Go to Starred'],
      ['g then t', 'Go to Sent'],
      ['g then d', 'Go to Drafts'],
      ['g then a / e', 'Go to All Mail / Archive'],
      ['/', 'Focus search bar'],
      ['Ctrl / Cmd + K', 'Open Command Palette'],
      ['Esc', 'Back to list / close modal'],
    ],
  },
  {
    title: 'Actions & Selection',
    items: [
      ['x', 'Toggle select on current thread'],
      ['Shift + Click', 'Select range of threads'],
      ['e', 'Archive thread'],
      ['#', 'Move thread to Trash'],
      ['s', 'Star / unstar thread'],
      ['Shift + u', 'Mark as unread'],
    ],
  },
  {
    title: 'Compose & Reply',
    items: [
      ['c', 'Compose new email'],
      ['r / a / f', 'Reply / Reply All / Forward'],
      ['Ctrl / Cmd + Enter', 'Send email'],
      ['?', 'Toggle keyboard shortcuts'],
    ],
  },
];

export function ShortcutsModal({ open, onClose }: ShortcutsModalProps) {
  useEffect(() => {
    if (!open) return;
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

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Keyboard Shortcuts"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
      onClick={onClose}
    >
      <div
        className="flex max-h-[85vh] w-full max-w-md flex-col overflow-hidden rounded-2xl border border-[var(--hairline)] bg-[var(--surface-canvas)] shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-[var(--hairline)] px-5 py-3.5">
          <h2 className="text-[14px] font-semibold text-[var(--ink-primary)]">
            Keyboard Shortcuts
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close shortcuts"
            className="rounded-full p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-3.5">
          {SHORTCUT_GROUPS.map((group) => (
            <div key={group.title}>
              <div className="mb-1.5 text-[11px] font-semibold tracking-wider text-[var(--ink-muted)] uppercase">
                {group.title}
              </div>
              <div className="divide-y divide-[var(--hairline)] rounded-lg border border-[var(--hairline)] px-3">
                {group.items.map(([keys, desc]) => (
                  <div key={keys} className="flex items-center justify-between py-2 text-[13px]">
                    <span className="text-[var(--ink-secondary)]">{desc}</span>
                    <kbd className="rounded border border-[var(--hairline)] bg-[var(--surface-sidebar)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--ink-primary)]">
                      {keys}
                    </kbd>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
