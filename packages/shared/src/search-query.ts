import type { MailFolder } from './types.js';

export interface ParsedSearchQuery {
  from: string[];
  to: string[];
  biz: string[];
  hasAttachment: boolean;
  isUnread?: boolean;
  isStarred?: boolean;
  folder?: MailFolder;
  freeText: string;
}

const VALID_FOLDERS = new Set<MailFolder>(['inbox', 'sent', 'archive', 'spam', 'trash']);

/**
 * Tokenizes a Gmail-style search query, preserving quoted substrings.
 */
function tokenize(input: string): string[] {
  const tokens: string[] = [];
  const regex = /(\w+:"[^"]+"|"[^"]+"|\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(input)) !== null) {
    if (match[1]) {
      tokens.push(match[1]);
    }
  }
  return tokens;
}

function stripQuotes(val: string): string {
  if (val.length >= 2 && val.startsWith('"') && val.endsWith('"')) {
    return val.slice(1, -1);
  }
  return val;
}

/**
 * Parses Gmail-style search operators:
 * - from:<email-or-name>
 * - to:<email-or-name>
 * - biz:<slug-or-domain>
 * - has:attachment
 * - is:unread | is:read | is:starred
 * - in:inbox | in:sent | in:archive | in:trash | in:spam
 * - freeText (everything else joined by spaces)
 */
export function parseSearchQuery(rawQuery: string): ParsedSearchQuery {
  const result: ParsedSearchQuery = {
    from: [],
    to: [],
    biz: [],
    hasAttachment: false,
    freeText: '',
  };

  const trimmed = rawQuery.trim();
  if (!trimmed) {
    return result;
  }

  const freeTokens: string[] = [];

  for (const token of tokenize(trimmed)) {
    const colonIdx = token.indexOf(':');
    if (colonIdx > 0 && !token.startsWith('"')) {
      const key = token.slice(0, colonIdx).toLowerCase();
      const rawValue = stripQuotes(token.slice(colonIdx + 1)).trim();
      const value = rawValue.toLowerCase();

      if (!rawValue) {
        freeTokens.push(token);
        continue;
      }

      switch (key) {
        case 'from':
          result.from.push(value);
          continue;
        case 'to':
          result.to.push(value);
          continue;
        case 'biz':
        case 'business':
          result.biz.push(value);
          continue;
        case 'has':
          if (value === 'attachment' || value === 'attachments') {
            result.hasAttachment = true;
            continue;
          }
          break;
        case 'is':
          if (value === 'unread') {
            result.isUnread = true;
            continue;
          }
          if (value === 'read') {
            result.isUnread = false;
            continue;
          }
          if (value === 'starred') {
            result.isStarred = true;
            continue;
          }
          break;
        case 'in':
          if (VALID_FOLDERS.has(value as MailFolder)) {
            result.folder = value as MailFolder;
            continue;
          }
          break;
      }
    }

    freeTokens.push(token);
  }

  result.freeText = freeTokens.join(' ').trim();
  return result;
}
