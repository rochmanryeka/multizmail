import { useEffect, useRef } from 'react';
import type { NavFolder } from '../components/layout/Sidebar.js';

export interface ShortcutHandlers {
  onCompose: () => void;
  onNextThread: () => void;
  onPrevThread: () => void;
  onOpenThread: () => void;
  onToggleCheckSelected: () => void;
  onArchive: () => void;
  onTrash: () => void;
  onStar: () => void;
  onReply: () => void;
  onReplyAll: () => void;
  onForward: () => void;
  onMarkUnread: () => void;
  onFocusSearch: () => void;
  onOpenShortcuts: () => void;
  onOpenCommandPalette: () => void;
  onNavigateFolder: (folder: NavFolder) => void;
  onEscape: () => void;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest('[contenteditable="true"]'));
}

export function useGmailShortcuts(handlers: ShortcutHandlers) {
  const pendingGoChordRef = useRef<number | null>(null);

  useEffect(() => {
    const clearGoChord = () => {
      if (pendingGoChordRef.current !== null) {
        window.clearTimeout(pendingGoChordRef.current);
        pendingGoChordRef.current = null;
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      // Cmd/Ctrl + K always opens command palette
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        clearGoChord();
        handlers.onOpenCommandPalette();
        return;
      }

      if (e.key === 'Escape' && !isEditableTarget(e.target)) {
        clearGoChord();
        handlers.onEscape();
        return;
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isEditableTarget(e.target)) return;

      // Second key of Gmail "g + <key>" navigation chord
      if (pendingGoChordRef.current !== null) {
        clearGoChord();
        const lower = e.key.toLowerCase();
        if (lower === 'i') {
          e.preventDefault();
          handlers.onNavigateFolder('inbox');
          return;
        }
        if (lower === 's') {
          e.preventDefault();
          handlers.onNavigateFolder('starred');
          return;
        }
        if (lower === 't') {
          e.preventDefault();
          handlers.onNavigateFolder('sent');
          return;
        }
        if (lower === 'd') {
          e.preventDefault();
          handlers.onNavigateFolder('drafts');
          return;
        }
        if (lower === 'a') {
          e.preventDefault();
          handlers.onNavigateFolder('all');
          return;
        }
        if (lower === 'e') {
          e.preventDefault();
          handlers.onNavigateFolder('archive');
          return;
        }
      }

      switch (e.key) {
        case 'g':
          pendingGoChordRef.current = window.setTimeout(() => {
            pendingGoChordRef.current = null;
          }, 900);
          break;
        case 'c':
          e.preventDefault();
          handlers.onCompose();
          break;
        case 'j':
          e.preventDefault();
          handlers.onNextThread();
          break;
        case 'k':
          e.preventDefault();
          handlers.onPrevThread();
          break;
        case 'o':
        case 'Enter':
          e.preventDefault();
          handlers.onOpenThread();
          break;
        case 'x':
          e.preventDefault();
          handlers.onToggleCheckSelected();
          break;
        case 'e':
          e.preventDefault();
          handlers.onArchive();
          break;
        case '#':
          e.preventDefault();
          handlers.onTrash();
          break;
        case 's':
          e.preventDefault();
          handlers.onStar();
          break;
        case 'r':
          e.preventDefault();
          handlers.onReply();
          break;
        case 'a':
          e.preventDefault();
          handlers.onReplyAll();
          break;
        case 'f':
          e.preventDefault();
          handlers.onForward();
          break;
        case 'U':
          e.preventDefault();
          handlers.onMarkUnread();
          break;
        case '/':
          e.preventDefault();
          handlers.onFocusSearch();
          break;
        case '?':
          e.preventDefault();
          handlers.onOpenShortcuts();
          break;
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      clearGoChord();
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [handlers]);
}
