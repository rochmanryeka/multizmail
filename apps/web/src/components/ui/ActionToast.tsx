import { useEffect } from 'react';
import { RotateCcw, X } from 'lucide-react';

export interface ActionToastState {
  id: number;
  message: string;
  undoLabel?: string;
  onUndo?: () => void;
  durationMs?: number;
}

interface ActionToastProps {
  toast: ActionToastState;
  offsetBottom?: boolean;
  onDismiss: () => void;
}

export function ActionToast({ toast, offsetBottom = false, onDismiss }: ActionToastProps) {
  const duration = toast.durationMs ?? 5000;

  useEffect(() => {
    const timer = window.setTimeout(onDismiss, duration);
    return () => window.clearTimeout(timer);
  }, [toast.id, duration, onDismiss]);

  return (
    <div
      role="status"
      aria-live="polite"
      className={`fixed left-5 z-50 flex items-center gap-3 rounded-lg border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-[13px] text-zinc-100 shadow-xl transition-all ${
        offsetBottom ? 'bottom-16' : 'bottom-5'
      }`}
    >
      <span>{toast.message}</span>
      {toast.onUndo && (
        <button
          type="button"
          onClick={() => {
            toast.onUndo?.();
            onDismiss();
          }}
          className="inline-flex items-center gap-1 rounded bg-zinc-800 px-2.5 py-1 text-[12px] font-semibold text-blue-400 hover:bg-zinc-700 cursor-pointer"
        >
          <RotateCcw className="h-3 w-3" />
          <span>{toast.undoLabel ?? 'Undo'}</span>
        </button>
      )}
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss notification"
        className="rounded p-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200 cursor-pointer"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
