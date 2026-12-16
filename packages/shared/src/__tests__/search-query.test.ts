import { describe, expect, it } from 'vitest';
import { parseSearchQuery } from '../search-query.js';

describe('parseSearchQuery', () => {
  it('parses Gmail-style operators and free text accurately', () => {
    const parsed = parseSearchQuery(
      'from:budi@x.com biz:zavi has:attachment is:unread invoice',
    );

    expect(parsed).toEqual({
      from: ['budi@x.com'],
      to: [],
      biz: ['zavi'],
      hasAttachment: true,
      isUnread: true,
      freeText: 'invoice',
    });
  });

  it('supports to:, is:starred, in:folder, and quoted phrases', () => {
    const parsed = parseSearchQuery(
      'to:sales@zavi.com is:starred in:archive "quarterly report" 2026',
    );

    expect(parsed).toEqual({
      from: [],
      to: ['sales@zavi.com'],
      biz: [],
      hasAttachment: false,
      isStarred: true,
      folder: 'archive',
      freeText: '"quarterly report" 2026',
    });
  });

  it('handles empty query gracefully', () => {
    expect(parseSearchQuery('   ')).toEqual({
      from: [],
      to: [],
      biz: [],
      hasAttachment: false,
      freeText: '',
    });
  });

  it('keeps unknown operators in freeText', () => {
    const parsed = parseSearchQuery('foo:bar in:unknown hello');
    expect(parsed.freeText).toBe('foo:bar in:unknown hello');
    expect(parsed.folder).toBeUndefined();
  });
});
