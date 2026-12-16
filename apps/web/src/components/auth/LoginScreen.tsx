import { useState } from 'react';
import { Lock } from 'lucide-react';
import { ZmailLogo } from '../brand/ZmailLogo.js';

interface LoginScreenProps {
  onLogin: (password: string) => Promise<void>;
}

export function LoginScreen({ onLogin }: LoginScreenProps) {
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      await onLogin(password);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign in failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen w-screen items-center justify-center bg-[var(--surface-shell)] px-4">
      <div className="w-full max-w-[400px] rounded-3xl border border-[var(--hairline)] bg-[var(--surface-canvas)] p-8 shadow-sm">
        <div className="mb-6 flex flex-col items-center text-center">
          <ZmailLogo size={42} className="mb-3 shrink-0" />
          <h1 className="text-[22px] font-normal tracking-tight text-[var(--ink-primary)]">
            Sign in to MultiZmail
          </h1>
          <p className="mt-1 text-[13px] text-[var(--ink-muted)]">
            Enter your workspace password to continue
          </p>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          <div>
            <label
              htmlFor="admin-password"
              className="mb-1.5 block text-[12px] font-medium text-[var(--ink-secondary)]"
            >
              Password
            </label>
            <div className="relative flex items-center">
              <Lock className="pointer-events-none absolute left-3 h-4 w-4 text-[var(--ink-muted)]" />
              <input
                id="admin-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter your password"
                autoFocus
                required
                className="h-11 w-full rounded-xl border border-[var(--hairline)] bg-transparent pr-3.5 pl-9 text-[14px] text-[var(--ink-primary)] outline-none focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent)]/15"
              />
            </div>
          </div>

          {error && (
            <div className="rounded-xl border border-red-500/20 bg-red-500/10 px-3.5 py-2.5 text-[12px] text-red-600 dark:text-red-400">
              {error}
            </div>
          )}

          <div className="pt-1">
            <button
              type="submit"
              disabled={submitting}
              className="h-10 w-full rounded-full bg-[var(--accent)] text-[14px] font-medium text-white transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer"
            >
              {submitting ? 'Signing in...' : 'Next'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
