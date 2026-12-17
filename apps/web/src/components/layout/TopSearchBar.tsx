import { useEffect, useRef, useState, type RefObject } from 'react';
import {
  Columns2,
  Command,
  HelpCircle,
  LogOut,
  Menu,
  Moon,
  Rows3,
  Search,
  Settings,
  SlidersHorizontal,
  Sun,
  X,
} from 'lucide-react';
import {
  parseSearchQuery,
  type BusinessDTO,
  type MailFolder,
  type SyncStatusDTO,
} from '@multibiz/shared';
import { ZmailLogo } from '../brand/ZmailLogo.js';

interface TopSearchBarProps {
  searchInputRef: RefObject<HTMLInputElement | null>;
  query: string;
  onQueryChange: (q: string) => void;
  businesses: BusinessDTO[];
  darkMode: boolean;
  onToggleDarkMode: () => void;
  layoutMode: 'split' | 'classic';
  onToggleLayoutMode: () => void;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onOpenShortcuts: () => void;
  onOpenCommandPalette: () => void;
  onOpenSettings: () => void;
  appMode: 'cloud' | 'local';
  syncStatus: SyncStatusDTO | undefined;
  onLogout?: () => void;
}

function quoteIfNeeded(val: string): string {
  const trimmed = val.trim();
  return /\s/.test(trimmed) ? `"${trimmed.replace(/"/g, '')}"` : trimmed;
}

export function TopSearchBar(props: TopSearchBarProps) {
  const {
    searchInputRef,
    query,
    onQueryChange,
    businesses,
    darkMode,
    onToggleDarkMode,
    layoutMode,
    onToggleLayoutMode,
    onToggleSidebar,
    onOpenShortcuts,
    onOpenCommandPalette,
    onOpenSettings,
    appMode,
    syncStatus,
    onLogout,
  } = props;

  const [searchFocused, setSearchFocused] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filterContainerRef = useRef<HTMLDivElement | null>(null);

  // Advanced filter form fields synced from current query when opened
  const [fFrom, setFFrom] = useState('');
  const [fTo, setFTo] = useState('');
  const [fText, setFText] = useState('');
  const [fBiz, setFBiz] = useState('');
  const [fFolder, setFFolder] = useState<'' | MailFolder>('');
  const [fHasAttachment, setFHasAttachment] = useState(false);
  const [fUnread, setFUnread] = useState(false);
  const [fStarred, setFStarred] = useState(false);

  const userBusinesses = businesses.filter((b) => !b.isSystem);
  const parsedCurrent = parseSearchQuery(query);
  const activeFilterCount =
    parsedCurrent.from.length +
    parsedCurrent.to.length +
    parsedCurrent.biz.length +
    (parsedCurrent.folder ? 1 : 0) +
    (parsedCurrent.hasAttachment ? 1 : 0) +
    (parsedCurrent.isUnread !== undefined ? 1 : 0) +
    (parsedCurrent.isStarred ? 1 : 0);

  const openFilters = () => {
    if (filtersOpen) {
      setFiltersOpen(false);
      return;
    }
    const parsed = parseSearchQuery(query);
    setFFrom(parsed.from.join(', '));
    setFTo(parsed.to.join(', '));
    setFText(parsed.freeText);
    setFBiz(parsed.biz[0] ?? '');
    setFFolder(parsed.folder ?? '');
    setFHasAttachment(parsed.hasAttachment);
    setFUnread(parsed.isUnread === true);
    setFStarred(parsed.isStarred === true);
    setFiltersOpen(true);
  };

  // Close popover on outside click or Escape
  useEffect(() => {
    if (!filtersOpen) return;
    const onDown = (e: MouseEvent) => {
      if (filterContainerRef.current && !filterContainerRef.current.contains(e.target as Node)) {
        setFiltersOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setFiltersOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [filtersOpen]);

  const applyFilters = (e: React.FormEvent) => {
    e.preventDefault();
    const parts: string[] = [];
    for (const part of fFrom.split(',').map((s) => s.trim()).filter(Boolean)) {
      parts.push(`from:${quoteIfNeeded(part)}`);
    }
    for (const part of fTo.split(',').map((s) => s.trim()).filter(Boolean)) {
      parts.push(`to:${quoteIfNeeded(part)}`);
    }
    if (fBiz.trim()) {
      parts.push(`biz:${quoteIfNeeded(fBiz)}`);
    }
    if (fFolder) {
      parts.push(`in:${fFolder}`);
    }
    if (fHasAttachment) {
      parts.push('has:attachment');
    }
    if (fUnread) {
      parts.push('is:unread');
    }
    if (fStarred) {
      parts.push('is:starred');
    }
    if (fText.trim()) {
      parts.push(fText.trim());
    }
    onQueryChange(parts.join(' '));
    setFiltersOpen(false);
  };

  const resetFilters = () => {
    setFFrom('');
    setFTo('');
    setFText('');
    setFBiz('');
    setFFolder('');
    setFHasAttachment(false);
    setFUnread(false);
    setFStarred(false);
    onQueryChange('');
    setFiltersOpen(false);
  };

  const toggleToken = (token: string) => {
    if (query.includes(token)) {
      onQueryChange(query.replace(token, '').replace(/\s+/g, ' ').trim());
    } else {
      onQueryChange(`${query} ${token}`.trim());
    }
  };

  const filterInputCls =
    'h-8 w-full rounded-lg border border-[var(--hairline)] bg-[var(--surface-sidebar)] px-2.5 text-[13px] text-[var(--ink-primary)] outline-none focus:border-[var(--accent)]';

  return (
    <header className="flex h-14 shrink-0 items-center justify-between gap-2 bg-[var(--surface-shell)] px-2 sm:h-16 sm:px-3 select-none">
      {/* Left: Hamburger + Gmail-style Brand */}
      <div className="flex shrink-0 items-center gap-1 md:w-[232px] md:gap-1.5">
        <button
          type="button"
          onClick={onToggleSidebar}
          className="flex h-10 w-10 items-center justify-center rounded-full text-[var(--ink-secondary)] transition-colors hover:bg-black/6 dark:hover:bg-white/10 cursor-pointer"
          title="Main menu"
          aria-label="Toggle sidebar"
        >
          <Menu className="h-5 w-5" strokeWidth={1.75} />
        </button>

        <div className="flex items-center gap-2 pl-0.5 sm:pl-1">
          <ZmailLogo size={26} />
          <span className="hidden text-[20px] font-medium tracking-tight text-[var(--ink-secondary)] sm:inline">
            MultiZmail
          </span>
        </div>
      </div>

      {/* Center: Iconic Gmail Rounded Pill Search Bar + Advanced Filter Popover */}
      <div ref={filterContainerRef} className="relative flex min-w-0 flex-1 items-center gap-2">
        <div
          className={`relative flex h-10 w-full max-w-[720px] items-center rounded-full px-1.5 transition-all sm:h-12 sm:px-2 ${
            searchFocused || filtersOpen
              ? 'bg-[var(--surface-canvas)] shadow-[0_1px_4px_rgba(0,0,0,0.18)] ring-1 ring-[var(--hairline)]'
              : 'bg-[var(--surface-search)]'
          }`}
        >
          <button
            type="button"
            onClick={() => searchInputRef.current?.focus()}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[var(--ink-secondary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
            aria-label="Search"
          >
            <Search className="h-[18px] w-[18px]" strokeWidth={1.85} />
          </button>

          <input
            ref={searchInputRef}
            type="text"
            value={query}
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setSearchFocused(false)}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder="Search mail"
            className="h-full min-w-0 flex-1 bg-transparent px-1.5 text-[14px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] outline-none sm:px-2 sm:text-[15px]"
          />

          {/* Quick Gmail filter chips inside/beside search on wide screens */}
          <div className="hidden items-center gap-1 pr-1 lg:flex">
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => toggleToken('is:unread')}
              className={`rounded-full px-2.5 py-1 text-[12px] font-medium transition-colors cursor-pointer ${
                query.includes('is:unread')
                  ? 'bg-[var(--surface-nav-active)] text-[var(--ink-nav-active)]'
                  : 'text-[var(--ink-muted)] hover:bg-black/5 dark:hover:bg-white/10'
              }`}
            >
              Unread
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => toggleToken('has:attachment')}
              className={`rounded-full px-2.5 py-1 text-[12px] font-medium transition-colors cursor-pointer ${
                query.includes('has:attachment')
                  ? 'bg-[var(--surface-nav-active)] text-[var(--ink-nav-active)]'
                  : 'text-[var(--ink-muted)] hover:bg-black/5 dark:hover:bg-white/10'
              }`}
            >
              Attachment
            </button>
          </div>

          {query && (
            <button
              type="button"
              onClick={() => onQueryChange('')}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[var(--ink-secondary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              aria-label="Clear search"
              title="Clear search"
            >
              <X className="h-[18px] w-[18px]" />
            </button>
          )}

          <button
            type="button"
            onClick={openFilters}
            className={`relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors cursor-pointer ${
              filtersOpen || activeFilterCount > 0
                ? 'bg-[var(--surface-nav-active)] text-[var(--ink-nav-active)]'
                : 'text-[var(--ink-secondary)] hover:bg-black/5 dark:hover:bg-white/10'
            }`}
            title="Show search options"
            aria-label="Show search options"
            aria-expanded={filtersOpen}
          >
            <SlidersHorizontal className="h-[18px] w-[18px]" strokeWidth={1.75} />
            {activeFilterCount > 0 && (
              <span className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-[var(--accent)]" />
            )}
          </button>
        </div>

        {/* Advanced Search Filter Popover */}
        {filtersOpen && (
          <form
            onSubmit={applyFilters}
            className="absolute top-full left-0 z-40 mt-2 w-full max-w-[540px] rounded-2xl border border-[var(--hairline)] bg-[var(--surface-canvas)] p-4 shadow-2xl"
          >
            <div className="mb-3 flex items-center justify-between">
              <span className="text-[13px] font-semibold text-[var(--ink-primary)]">
                Search Filters
              </span>
              <button
                type="button"
                onClick={() => setFiltersOpen(false)}
                className="rounded-full p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="space-y-2.5 text-[12px]">
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block font-medium text-[var(--ink-muted)]">From</label>
                  <input
                    type="text"
                    value={fFrom}
                    onChange={(e) => setFFrom(e.target.value)}
                    placeholder="client@company.com"
                    className={filterInputCls}
                    autoFocus
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-[var(--ink-muted)]">To</label>
                  <input
                    type="text"
                    value={fTo}
                    onChange={(e) => setFTo(e.target.value)}
                    placeholder="sales@domain.com"
                    className={filterInputCls}
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block font-medium text-[var(--ink-muted)]">
                  Has the words
                </label>
                <input
                  type="text"
                  value={fText}
                  onChange={(e) => setFText(e.target.value)}
                  placeholder="invoice, proposal, contract..."
                  className={filterInputCls}
                />
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block font-medium text-[var(--ink-muted)]">Business</label>
                  <select
                    value={fBiz}
                    onChange={(e) => setFBiz(e.target.value)}
                    className={filterInputCls}
                  >
                    <option value="">All businesses</option>
                    {userBusinesses.map((b) => (
                      <option key={b.id} value={b.slug}>
                        {b.name} ({b.domain})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-medium text-[var(--ink-muted)]">Search in</label>
                  <select
                    value={fFolder}
                    onChange={(e) => setFFolder(e.target.value as '' | MailFolder)}
                    className={filterInputCls}
                  >
                    <option value="">Current folder</option>
                    <option value="inbox">Inbox</option>
                    <option value="sent">Sent</option>
                    <option value="archive">Archive</option>
                    <option value="spam">Spam</option>
                    <option value="trash">Trash</option>
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-4 pt-1">
                <label className="inline-flex items-center gap-1.5 text-[var(--ink-secondary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={fHasAttachment}
                    onChange={(e) => setFHasAttachment(e.target.checked)}
                    className="h-3.5 w-3.5 accent-[var(--accent)]"
                  />
                  <span>Has attachment</span>
                </label>
                <label className="inline-flex items-center gap-1.5 text-[var(--ink-secondary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={fUnread}
                    onChange={(e) => setFUnread(e.target.checked)}
                    className="h-3.5 w-3.5 accent-[var(--accent)]"
                  />
                  <span>Unread only</span>
                </label>
                <label className="inline-flex items-center gap-1.5 text-[var(--ink-secondary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={fStarred}
                    onChange={(e) => setFStarred(e.target.checked)}
                    className="h-3.5 w-3.5 accent-[var(--accent)]"
                  />
                  <span>Starred only</span>
                </label>
              </div>
            </div>

            <div className="mt-4 flex items-center justify-between border-t border-[var(--hairline)] pt-3">
              <button
                type="button"
                onClick={resetFilters}
                className="text-[12px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
              >
                Clear filters
              </button>
              <button
                type="submit"
                className="h-8 rounded-full bg-[var(--accent)] px-4 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)] cursor-pointer"
              >
                Search
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Right: Status + Gmail Utility Circle Icons */}
      <div className="flex shrink-0 items-center gap-0.5">
        <div
          className="mr-1 hidden items-center gap-1.5 rounded-full border border-[var(--hairline)] bg-[var(--surface-canvas)] px-2.5 py-1 text-[11px] font-medium text-[var(--ink-secondary)] xl:flex"
          title={appMode === 'cloud' ? 'Cloudflare Workers + D1 Live' : 'Local Sync Mode'}
        >
          <span
            className={`h-2 w-2 rounded-full ${
              syncStatus?.lastError
                ? 'bg-red-500'
                : appMode === 'cloud' || syncStatus?.edgeConfigured
                  ? 'bg-emerald-500'
                  : 'bg-zinc-400'
            }`}
          />
          <span>{appMode === 'cloud' ? 'Active' : 'Local'}</span>
        </div>

        <button
          type="button"
          onClick={onOpenCommandPalette}
          className="hidden h-10 w-10 items-center justify-center rounded-full text-[var(--ink-secondary)] transition-colors hover:bg-black/6 sm:flex dark:hover:bg-white/10 cursor-pointer"
          title="Command palette (Ctrl/Cmd+K)"
        >
          <Command className="h-[18px] w-[18px]" strokeWidth={1.75} />
        </button>

        <button
          type="button"
          onClick={onToggleLayoutMode}
          className="hidden h-10 w-10 items-center justify-center rounded-full text-[var(--ink-secondary)] transition-colors hover:bg-black/6 md:flex dark:hover:bg-white/10 cursor-pointer"
          title={
            layoutMode === 'classic'
              ? 'Switch to Reading Pane (Split View)'
              : 'Switch to Classic Gmail Inbox'
          }
        >
          {layoutMode === 'classic' ? (
            <Columns2 className="h-[19px] w-[19px]" strokeWidth={1.75} />
          ) : (
            <Rows3 className="h-[19px] w-[19px]" strokeWidth={1.75} />
          )}
        </button>

        <button
          type="button"
          onClick={onToggleDarkMode}
          className="flex h-9 w-9 items-center justify-center rounded-full text-[var(--ink-secondary)] transition-colors hover:bg-black/6 sm:h-10 sm:w-10 dark:hover:bg-white/10 cursor-pointer"
          title={darkMode ? 'Light theme' : 'Dark theme'}
        >
          {darkMode ? (
            <Sun className="h-[19px] w-[19px]" strokeWidth={1.75} />
          ) : (
            <Moon className="h-[19px] w-[19px]" strokeWidth={1.75} />
          )}
        </button>

        <button
          type="button"
          onClick={onOpenShortcuts}
          className="hidden h-10 w-10 items-center justify-center rounded-full text-[var(--ink-secondary)] transition-colors hover:bg-black/6 sm:flex dark:hover:bg-white/10 cursor-pointer"
          title="Keyboard shortcuts (?)"
        >
          <HelpCircle className="h-[19px] w-[19px]" strokeWidth={1.75} />
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          className="flex h-9 w-9 items-center justify-center rounded-full text-[var(--ink-secondary)] transition-colors hover:bg-black/6 sm:h-10 sm:w-10 dark:hover:bg-white/10 cursor-pointer"
          title="Settings & DNS"
        >
          <Settings className="h-[19px] w-[19px]" strokeWidth={1.75} />
        </button>

        {onLogout && (
          <button
            type="button"
            onClick={onLogout}
            className="ml-0.5 flex h-10 w-10 items-center justify-center rounded-full text-[var(--ink-secondary)] transition-colors hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-400 cursor-pointer"
            title="Sign out"
          >
            <LogOut className="h-[18px] w-[18px]" strokeWidth={1.75} />
          </button>
        )}
      </div>
    </header>
  );
}
