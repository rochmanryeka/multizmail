import { useEffect } from 'react';

export interface ShortcutHandlers {
  onCompose: () => void;
  onNextThread: () => void;
  onPrevThread: () => void;
  onOpenThread: () => void;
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
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest('[contenteditable="true"]'));
}

export function useGmailShortcuts(handlers: ShortcutHandlers) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Cmd/Ctrl + K always opens command palette
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        handlers.onOpenCommandPalette();
        return;
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isEditableTarget(e.target)) return;

      switch (e.key) {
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
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handlers]);
}
