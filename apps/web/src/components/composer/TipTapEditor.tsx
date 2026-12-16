import { useEffect } from 'react';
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
} from 'lucide-react';

interface TipTapEditorProps {
  contentHtml: string;
  onChange: (html: string, text: string) => void;
  showToolbar?: boolean;
  autoFocus?: boolean;
  onSubmitShortcut?: () => void;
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
}: TipTapEditorProps) {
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

  const setLink = () => {
    const prev = editor.getAttributes('link').href as string | undefined;
    const url = window.prompt('Enter URL (https://, http://, or mailto:)', prev ?? 'https://');
    if (url === null) return;
    if (url.trim() === '') {
      editor.chain().focus().extendMarkRange('link').unsetLink().run();
      return;
    }
    const safeUrl = normalizeSafeHref(url);
    if (!safeUrl) {
      window.alert('Only https://, http://, and mailto: links are allowed.');
      return;
    }
    editor.chain().focus().extendMarkRange('link').setLink({ href: safeUrl }).run();
  };

  const btn = (active: boolean) =>
    `rounded p-1.5 transition-colors cursor-pointer ${
      active
        ? 'bg-[var(--surface-elevated)] text-[var(--accent)]'
        : 'text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)]'
    }`;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Writing area directly beneath Subject, just like Gmail */}
      <div
        onClick={() => editor.commands.focus()}
        className="flex-1 cursor-text overflow-y-auto px-4 py-3"
      >
        <EditorContent editor={editor} />
      </div>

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
            onClick={setLink}
            className={btn(editor.isActive('link'))}
            title="Insert link"
          >
            <Link2 className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
