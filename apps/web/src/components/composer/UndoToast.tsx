import { useEffect, useState } from 'react';
import { RotateCcw } from 'lucide-react';

interface UndoToastProps {
  queueId: string;
  fromEmail: string;
  undoWindowMs: number;
  onUndo: (queueId: string) => Promise<void>;
  onExpire: () => void;
}

export function UndoToast({
  queueId,
  fromEmail,
  undoWindowMs,
  onUndo,
  onExpire,
}: UndoToastProps) {
  const [remainingSec, setRemainingSec] = useState(Math.ceil(undoWindowMs / 1000));

  useEffect(() => {
    const start = Date.now();
    const interval = setInterval(() => {
      const left = Math.max(0, Math.ceil((undoWindowMs - (Date.now() - start)) / 1000));
      setRemainingSec(left);
      if (left <= 0) {
        clearInterval(interval);
        onExpire();
      }
    }, 250);
    return () => clearInterval(interval);
  }, [queueId, undoWindowMs, onExpire]);

  return (
    <div className="fixed bottom-5 left-5 z-50 flex items-center gap-3 rounded-lg border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-[13px] text-zinc-100 shadow-xl">
      <span className="tabular-nums">
        Sending from <span className="font-medium">{fromEmail || 'workspace'}</span>... (
        {remainingSec}s)
      </span>
      <button
        type="button"
        onClick={() => void onUndo(queueId)}
        className="inline-flex items-center gap-1 rounded bg-zinc-800 px-2.5 py-1 text-[12px] font-semibold text-blue-400 hover:bg-zinc-700 cursor-pointer"
      >
        <RotateCcw className="h-3 w-3" />
        <span>Undo</span>
      </button>
    </div>
  );
}
