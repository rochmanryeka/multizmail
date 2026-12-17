import { useEffect, useRef, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import type { ContactDTO, EmailAddress } from '@multibiz/shared';
import { api } from '../../lib/api.js';

interface RecipientFieldProps {
  label: string;
  businessId?: string;
  recipients: EmailAddress[];
  onChange: (next: EmailAddress[]) => void;
  draftText: string;
  onDraftTextChange: (next: string) => void;
  placeholder?: string;
  autoFocus?: boolean;
  rightSlot?: ReactNode;
  inputRef?: React.RefObject<HTMLInputElement | null>;
}

const SIMPLE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function extractEmailAddresses(raw: string): EmailAddress[] {
  const parts = raw
    .split(/[,;\n\r]+/)
    .map((p) => p.trim())
    .filter(Boolean);

  const out: EmailAddress[] = [];
  for (const part of parts) {
    // Support "Display Name <email@domain.com>" as well as bare "email@domain.com"
    const angleMatch = /^(?:"?([^"<]+)"?\s*)?<([^>\s]+@[^>\s]+)>$/.exec(part);
    if (angleMatch) {
      const name = angleMatch[1]?.trim() || undefined;
      const address = angleMatch[2]!.trim().toLowerCase();
      if (SIMPLE_EMAIL_RE.test(address)) {
        out.push({ name, address });
      }
      continue;
    }

    // Handle space-separated emails if pasted
    for (const token of part.split(/\s+/)) {
      const cleaned = token.trim().toLowerCase();
      if (SIMPLE_EMAIL_RE.test(cleaned)) {
        out.push({ address: cleaned });
      }
    }
  }
  return out;
}

function getInitials(name: string | undefined, email: string): string {
  const source = (name?.trim() || email).replace(/[^a-zA-Z0-9\s]/g, '').trim();
  const words = source.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0]![0]}${words[1]![0]}`.toUpperCase();
  }
  return (source.slice(0, 1) || '@').toUpperCase();
}

export function RecipientField(props: RecipientFieldProps) {
  const {
    label,
    businessId,
    recipients,
    onChange,
    draftText,
    onDraftTextChange,
    placeholder,
    autoFocus,
    rightSlot,
    inputRef: externalRef,
  } = props;

  const internalRef = useRef<HTMLInputElement | null>(null);
  const inputRef = externalRef ?? internalRef;
  const containerRef = useRef<HTMLDivElement | null>(null);

  const [isFocused, setIsFocused] = useState(false);
  const [suggestions, setSuggestions] = useState<ContactDTO[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [invalidHint, setInvalidHint] = useState<string | null>(null);

  // Fetch contact suggestions ONLY while the input is focused and the user has typed text
  useEffect(() => {
    const q = draftText.trim();
    if (!isFocused || q.length < 1) {
      setSuggestions([]);
      setActiveIndex(0);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      void api
        .searchContacts(q, businessId)
        .then((res) => {
          if (cancelled) return;
          const existing = new Set(recipients.map((r) => r.address.toLowerCase()));
          const seen = new Set<string>();
          const filtered: ContactDTO[] = [];
          for (const c of res.items) {
            const addr = c.email.trim().toLowerCase();
            if (!addr || existing.has(addr) || seen.has(addr)) continue;
            seen.add(addr);
            filtered.push({ ...c, email: addr });
          }
          setSuggestions(filtered.slice(0, 6));
          setActiveIndex(0);
        })
        .catch(() => {
          if (!cancelled) setSuggestions([]);
        });
    }, 150);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [draftText, isFocused, recipients, businessId]);

  // Dismiss dropdown when clicking outside the field container
  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsFocused(false);
        setSuggestions([]);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, []);

  const addRecipients = (incoming: EmailAddress[]) => {
    if (incoming.length === 0) return;
    const existing = new Set(recipients.map((r) => r.address.toLowerCase()));
    const merged = [...recipients];
    for (const item of incoming) {
      const addr = item.address.trim().toLowerCase();
      if (!addr || existing.has(addr)) continue;
      existing.add(addr);
      merged.push({ name: item.name?.trim() || undefined, address: addr });
    }
    onChange(merged);
  };

  const commitDraftText = (raw: string): boolean => {
    const trimmed = raw.trim();
    if (!trimmed) {
      setInvalidHint(null);
      return false;
    }
    const parsed = extractEmailAddresses(trimmed);
    if (parsed.length > 0) {
      addRecipients(parsed);
      onDraftTextChange('');
      setSuggestions([]);
      setInvalidHint(null);
      return true;
    }
    setInvalidHint(`"${trimmed}" is not a valid email address`);
    return false;
  };

  const removeRecipient = (address: string) => {
    onChange(recipients.filter((r) => r.address.toLowerCase() !== address.toLowerCase()));
  };

  const selectSuggestion = (contact: ContactDTO) => {
    addRecipients([{ name: contact.name || undefined, address: contact.email }]);
    onDraftTextChange('');
    setSuggestions([]);
    setActiveIndex(0);
    setInvalidHint(null);
    inputRef.current?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (suggestions.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((prev) => (prev + 1) % suggestions.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((prev) => (prev - 1 + suggestions.length) % suggestions.length);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setSuggestions([]);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        const picked = suggestions[activeIndex];
        if (picked) {
          e.preventDefault();
          selectSuggestion(picked);
          return;
        }
      }
    } else if (e.key === 'Escape') {
      setIsFocused(false);
      inputRef.current?.blur();
      return;
    }

    if (e.key === 'Enter' || e.key === ',' || e.key === ';') {
      if (draftText.trim()) {
        e.preventDefault();
        commitDraftText(draftText);
      }
      return;
    }

    if (e.key === 'Tab' && draftText.trim()) {
      if (commitDraftText(draftText)) {
        e.preventDefault();
      }
      return;
    }

    if (e.key === 'Backspace' && draftText === '' && recipients.length > 0) {
      e.preventDefault();
      onChange(recipients.slice(0, -1));
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData.getData('text');
    if (/[,\n;\s]/.test(pasted)) {
      const parsed = extractEmailAddresses(pasted);
      if (parsed.length > 0) {
        e.preventDefault();
        addRecipients(parsed);
        onDraftTextChange('');
        setSuggestions([]);
      }
    }
  };

  const showDropdown = isFocused && suggestions.length > 0;

  return (
    <div
      ref={containerRef}
      onClick={() => inputRef.current?.focus()}
      className="relative flex min-h-[38px] cursor-text items-center gap-2 px-4 py-1.5"
    >
      <span className="w-10 shrink-0 text-[12px] font-medium text-[var(--ink-muted)] select-none">
        {label}
      </span>

      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
        {recipients.map((r) => (
          <span
            key={r.address}
            title={r.name ? `${r.name} <${r.address}>` : r.address}
            className="inline-flex max-w-[260px] items-center gap-1.5 rounded-full border border-[var(--hairline)] bg-[var(--surface-elevated)] py-0.5 pr-1.5 pl-1 text-[12px] text-[var(--ink-primary)] transition-colors hover:border-[var(--ink-muted)]/40"
          >
            <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[var(--accent)]/15 text-[9px] font-semibold text-[var(--accent)]">
              {getInitials(r.name, r.address)}
            </span>
            <span className="truncate font-medium">{r.name || r.address}</span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                removeRecipient(r.address);
              }}
              aria-label={`Remove ${r.address}`}
              className="rounded-full p-0.5 text-[var(--ink-muted)] hover:bg-[var(--surface-canvas)] hover:text-[var(--ink-primary)] cursor-pointer"
            >
              <X className="h-3 w-3" />
            </button>
          </span>
        ))}

        <input
          ref={inputRef}
          type="text"
          value={draftText}
          autoFocus={autoFocus}
          onFocus={() => setIsFocused(true)}
          onBlur={() => {
            if (draftText.trim()) {
              commitDraftText(draftText);
            }
            setIsFocused(false);
            setSuggestions([]);
          }}
          onChange={(e) => {
            const val = e.target.value;
            setInvalidHint(null);
            if (val.endsWith(',') || val.endsWith(';')) {
              const committed = commitDraftText(val.slice(0, -1));
              if (!committed) onDraftTextChange(val);
            } else {
              onDraftTextChange(val);
            }
          }}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          placeholder={recipients.length === 0 ? placeholder : ''}
          className="min-w-[120px] flex-1 bg-transparent py-0.5 text-[13px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
        />
      </div>

      {rightSlot && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="flex shrink-0 items-center gap-2 select-none"
        >
          {rightSlot}
        </div>
      )}

      {invalidHint && (
        <div className="pointer-events-none absolute -bottom-5 left-14 z-30 rounded bg-red-600 px-2 py-0.5 text-[10px] font-medium text-white shadow">
          {invalidHint}
        </div>
      )}

      {showDropdown && (
        <div
          role="listbox"
          className="absolute top-full right-3 left-14 z-50 mt-1 max-h-56 overflow-y-auto rounded-lg border border-[var(--hairline)] bg-[var(--surface-canvas)] py-1 shadow-xl"
        >
          {suggestions.map((contact, idx) => {
            const highlighted = idx === activeIndex;
            return (
              <button
                key={contact.email}
                type="button"
                role="option"
                aria-selected={highlighted}
                onMouseDown={(e) => {
                  e.preventDefault();
                  selectSuggestion(contact);
                }}
                onMouseEnter={() => setActiveIndex(idx)}
                className={`flex w-full items-center gap-2.5 px-3 py-2 text-left transition-colors cursor-pointer ${
                  highlighted
                    ? 'bg-[var(--surface-elevated)]'
                    : 'hover:bg-[var(--surface-elevated)]/60'
                }`}
              >
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--accent)]/12 text-[11px] font-semibold text-[var(--accent)]">
                  {getInitials(contact.name, contact.email)}
                </span>
                <div className="min-w-0 flex-1">
                  {contact.name ? (
                    <>
                      <div className="truncate text-[13px] font-medium text-[var(--ink-primary)]">
                        {contact.name}
                      </div>
                      <div className="truncate text-[11px] text-[var(--ink-muted)]">
                        {contact.email}
                      </div>
                    </>
                  ) : (
                    <div className="truncate text-[13px] font-medium text-[var(--ink-primary)]">
                      {contact.email}
                    </div>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
