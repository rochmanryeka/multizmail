import { useState, type RefObject } from 'react';
import {
  Columns2,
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
import type { SyncStatusDTO } from '@multibiz/shared';
import { ZmailLogo } from '../brand/ZmailLogo.js';

interface TopSearchBarProps {
  searchInputRef: RefObject<HTMLInputElement | null>;
  query: string;
  onQueryChange: (q: string) => void;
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

export function TopSearchBar(props: TopSearchBarProps) {
  const {
    searchInputRef,
    query,
    onQueryChange,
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

  const toggleToken = (token: string) => {
    if (query.includes(token)) {
      onQueryChange(query.replace(token, '').replace(/\s+/g, ' ').trim());
    } else {
      onQueryChange(`${query} ${token}`.trim());
    }
  };

  return (
    <header className="flex h-16 shrink-0 items-center justify-between gap-2 bg-[var(--surface-shell)] px-3 select-none">
      {/* Left: Hamburger + Gmail-style Brand */}
      <div className="flex w-[232px] shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={onToggleSidebar}
          className="flex h-10 w-10 items-center justify-center rounded-full text-[var(--ink-secondary)] transition-colors hover:bg-black/6 dark:hover:bg-white/10 cursor-pointer"
          title="Main menu"
          aria-label="Toggle sidebar"
        >
          <Menu className="h-5 w-5" strokeWidth={1.75} />
        </button>

        <div className="flex items-center gap-2 pl-1">
          <ZmailLogo size={28} />
          <span className="text-[20px] font-medium tracking-tight text-[var(--ink-secondary)]">
            MultiZmail
          </span>
        </div>
      </div>

      {/* Center: Iconic Gmail Rounded Pill Search Bar */}
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <div
          className={`relative flex h-12 w-full max-w-[720px] items-center rounded-full px-2 transition-all ${
            searchFocused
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
            className="h-full min-w-0 flex-1 bg-transparent px-2 text-[15px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] outline-none"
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

          {query ? (
            <button
              type="button"
              onClick={() => onQueryChange('')}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[var(--ink-secondary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              aria-label="Clear search"
              title="Clear search"
            >
              <X className="h-[18px] w-[18px]" />
            </button>
          ) : (
            <button
              type="button"
              onClick={onOpenCommandPalette}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[var(--ink-secondary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              title="Quick commands (Ctrl/Cmd+K)"
            >
              <SlidersHorizontal className="h-[18px] w-[18px]" strokeWidth={1.75} />
            </button>
          )}
        </div>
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
          onClick={onToggleLayoutMode}
          className="flex h-10 w-10 items-center justify-center rounded-full text-[var(--ink-secondary)] transition-colors hover:bg-black/6 dark:hover:bg-white/10 cursor-pointer"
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
          className="flex h-10 w-10 items-center justify-center rounded-full text-[var(--ink-secondary)] transition-colors hover:bg-black/6 dark:hover:bg-white/10 cursor-pointer"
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
          className="flex h-10 w-10 items-center justify-center rounded-full text-[var(--ink-secondary)] transition-colors hover:bg-black/6 dark:hover:bg-white/10 cursor-pointer"
          title="Keyboard shortcuts (?)"
        >
          <HelpCircle className="h-[19px] w-[19px]" strokeWidth={1.75} />
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          className="flex h-10 w-10 items-center justify-center rounded-full text-[var(--ink-secondary)] transition-colors hover:bg-black/6 dark:hover:bg-white/10 cursor-pointer"
          title="Settings & DNS"
        >
          <Settings className="h-[19px] w-[19px]" strokeWidth={1.75} />
        </button>

        {appMode === 'cloud' && onLogout && (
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
