import { useEffect, useState } from 'react';
import Link from '@tiptap/extension-link';
import Underline from '@tiptap/extension-underline';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import {
  Bold,
  Italic,
  Link2,
  List,
  ListOrdered,
  Quote,
  Redo2,
  Underline as UnderlineIcon,
  Undo2,
  Unlink,
  X,
} from 'lucide-react';

interface TipTapEditorProps {
  contentHtml: string;
  onChange: (html: string, text: string) => void;
  showToolbar?: boolean;
  autoFocus?: boolean;
  onSubmitShortcut?: () => void;
  onPasteFiles?: (files: File[]) => void;
}

const ALLOWED_LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

function normalizeSafeHref(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    return ALLOWED_LINK_PROTOCOLS.has(parsed.protocol.toLowerCase()) ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export function TipTapEditor({
  contentHtml,
  onChange,
  showToolbar = true,
  autoFocus = false,
  onSubmitShortcut,
  onPasteFiles,
}: TipTapEditorProps) {
  const [linkPopoverOpen, setLinkPopoverOpen] = useState(false);
  const [linkInput, setLinkInput] = useState('');
  const [linkError, setLinkError] = useState<string | null>(null);

  const editor = useEditor({
    extensions: [
      StarterKit,
      Underline,
      Link.configure({
        openOnClick: false,
        protocols: ['http', 'https', 'mailto'],
        validate: (href) => normalizeSafeHref(href) !== null,
      }),
    ],
    content: contentHtml,
    autofocus: autoFocus ? 'start' : false,
    editorProps: {
      handleKeyDown: (_view, event) => {
        if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
          event.preventDefault();
          onSubmitShortcut?.();
          return true;
        }
        return false;
      },
      handlePaste: (_view, event) => {
        if (!onPasteFiles || !event.clipboardData) return false;
        const pastedFiles = Array.from(event.clipboardData.files ?? []);
        if (pastedFiles.length > 0) {
          event.preventDefault();
          onPasteFiles(pastedFiles);
          return true;
        }
        return false;
      },
    },
    onUpdate: ({ editor: ed }) => {
      onChange(ed.getHTML(), ed.getText());
    },
  });

  // Sync external content changes (e.g. signature swap when switching From identity)
  useEffect(() => {
    if (!editor) return;
    if (editor.getHTML() !== contentHtml) {
      editor.commands.setContent(contentHtml, false);
    }
  }, [editor, contentHtml]);

  if (!editor) return null;

  const openLinkPopover = () => {
    if (linkPopoverOpen) {
      setLinkPopoverOpen(false);
      setLinkError(null);
      return;
    }
    const prev = editor.getAttributes('link').href as string | undefined;
    setLinkInput(prev ?? 'https://');
    setLinkError(null);
    setLinkPopoverOpen(true);
  };

  const applyLink = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = linkInput.trim();
    if (!trimmed) {
      editor.chain().focus().extendMarkRange('link').unsetLink().run();
      setLinkPopoverOpen(false);
      setLinkError(null);
      return;
    }
    const safeUrl = normalizeSafeHref(trimmed);
    if (!safeUrl) {
      setLinkError('Use a valid https://, http://, or mailto: URL.');
      return;
    }
    editor.chain().focus().extendMarkRange('link').setLink({ href: safeUrl }).run();
    setLinkPopoverOpen(false);
    setLinkError(null);
  };

  const removeLink = () => {
    editor.chain().focus().extendMarkRange('link').unsetLink().run();
    setLinkPopoverOpen(false);
    setLinkError(null);
  };

  const btn = (active: boolean) =>
    `rounded p-1.5 transition-colors cursor-pointer ${
      active
        ? 'bg-[var(--surface-elevated)] text-[var(--accent)]'
        : 'text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)]'
    }`;

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Writing area directly beneath Subject, just like Gmail */}
      <div
        onClick={() => editor.commands.focus()}
        className="flex-1 cursor-text overflow-y-auto px-4 py-3"
      >
        <EditorContent editor={editor} />
      </div>

      {/* Inline Link Editor Popover (replaces native window.prompt) */}
      {linkPopoverOpen && (
        <form
          onSubmit={applyLink}
          className="mx-3 mb-2 rounded-lg border border-[var(--hairline)] bg-[var(--surface-canvas)] p-2.5 shadow-lg"
        >
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              value={linkInput}
              onChange={(e) => {
                setLinkInput(e.target.value);
                setLinkError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setLinkPopoverOpen(false);
                  setLinkError(null);
                }
              }}
              placeholder="https://example.com or mailto:team@domain.com"
              autoFocus
              className="h-7 min-w-0 flex-1 rounded-md border border-[var(--hairline)] bg-[var(--surface-sidebar)] px-2 text-[12px] text-[var(--ink-primary)] outline-none focus:border-[var(--accent)]"
            />
            <button
              type="submit"
              className="h-7 rounded-md bg-[var(--accent)] px-2.5 text-[11px] font-medium text-white hover:bg-[var(--accent-hover)] cursor-pointer"
            >
              Apply
            </button>
            {editor.isActive('link') && (
              <button
                type="button"
                onClick={removeLink}
                title="Remove link"
                className="flex h-7 w-7 items-center justify-center rounded-md border border-[var(--hairline)] text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] hover:text-red-500 cursor-pointer"
              >
                <Unlink className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setLinkPopoverOpen(false);
                setLinkError(null);
              }}
              aria-label="Close link editor"
              className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          {linkError && (
            <p className="mt-1.5 text-[11px] text-red-600 dark:text-red-400">{linkError}</p>
          )}
        </form>
      )}

      {/* Gmail-style collapsible formatting bar docked directly above Send bar */}
      {showToolbar && (
        <div className="mx-3 mb-2 flex items-center gap-0.5 rounded-lg border border-[var(--hairline)] bg-[var(--surface-sidebar)] px-2 py-1 shadow-xs">
          <button
            type="button"
            onClick={() => editor.chain().focus().undo().run()}
            disabled={!editor.can().undo()}
            className="rounded p-1.5 text-[var(--ink-muted)] transition-colors hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)] disabled:opacity-30 cursor-pointer"
            title="Undo (Ctrl+Z)"
          >
            <Undo2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => editor.chain().focus().redo().run()}
            disabled={!editor.can().redo()}
            className="rounded p-1.5 text-[var(--ink-muted)] transition-colors hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)] disabled:opacity-30 cursor-pointer"
            title="Redo (Ctrl+Y)"
          >
            <Redo2 className="h-3.5 w-3.5" />
          </button>
          <span className="mx-1 h-4 w-px bg-[var(--hairline)]" />
          <button
            type="button"
            onClick={() => editor.chain().focus().toggleBold().run()}
            className={btn(editor.isActive('bold'))}
            title="Bold (Ctrl+B)"
          >
            <Bold className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => editor.chain().focus().toggleItalic().run()}
            className={btn(editor.isActive('italic'))}
            title="Italic (Ctrl+I)"
          >
            <Italic className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => editor.chain().focus().toggleUnderline().run()}
            className={btn(editor.isActive('underline'))}
            title="Underline (Ctrl+U)"
          >
            <UnderlineIcon className="h-3.5 w-3.5" />
          </button>
          <span className="mx-1 h-4 w-px bg-[var(--hairline)]" />
          <button
            type="button"
            onClick={() => editor.chain().focus().toggleBulletList().run()}
            className={btn(editor.isActive('bulletList'))}
            title="Bulleted list"
          >
            <List className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => editor.chain().focus().toggleOrderedList().run()}
            className={btn(editor.isActive('orderedList'))}
            title="Numbered list"
          >
            <ListOrdered className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => editor.chain().focus().toggleBlockquote().run()}
            className={btn(editor.isActive('blockquote'))}
            title="Quote"
          >
            <Quote className="h-3.5 w-3.5" />
          </button>
          <span className="mx-1 h-4 w-px bg-[var(--hairline)]" />
          <button
            type="button"
            onClick={openLinkPopover}
            className={btn(editor.isActive('link') || linkPopoverOpen)}
            title="Insert link"
          >
            <Link2 className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
