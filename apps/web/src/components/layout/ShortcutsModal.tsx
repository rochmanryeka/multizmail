import { X } from 'lucide-react';

interface ShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

const SHORTCUTS = [
  ['c', 'Compose new email'],
  ['j / k', 'Next / previous thread'],
  ['Enter / o', 'Open selected thread'],
  ['e', 'Archive thread'],
  ['#', 'Move thread to Trash'],
  ['s', 'Star / unstar thread'],
  ['r / a / f', 'Reply / Reply All / Forward'],
  ['Shift + u', 'Mark as unread'],
  ['/', 'Focus search bar'],
  ['Ctrl / Cmd + K', 'Open Command Palette'],
  ['?', 'Show keyboard shortcuts'],
];

export function ShortcutsModal({ open, onClose }: ShortcutsModalProps) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-lg border border-[var(--hairline)] bg-[var(--surface-canvas)] shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--hairline)] px-4 py-3">
          <h2 className="text-[14px] font-semibold text-[var(--ink-primary)]">
            Keyboard Shortcuts
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="divide-y divide-[var(--hairline)] px-4 py-2">
          {SHORTCUTS.map(([keys, desc]) => (
            <div key={keys} className="flex items-center justify-between py-2 text-[13px]">
              <span className="text-[var(--ink-secondary)]">{desc}</span>
              <kbd className="rounded border border-[var(--hairline)] bg-[var(--surface-sidebar)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--ink-primary)]">
                {keys}
              </kbd>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
