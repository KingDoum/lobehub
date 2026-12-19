import { describe, expect, it } from 'vitest';

import { threadReplyPreview } from './threadPreview';

describe('threadReplyPreview', () => {
  it('removes Markdown and channel references from the reply summary', () => {
    expect(
      threadReplyPreview(
        '## Result\n**Fixed** the [mobile list](https://example.com) in `<#cht_123>`\nNext line',
      ),
    ).toBe('Result Fixed the mobile list in Next line');
  });

  it('parses multiline Markdown before collapsing whitespace', () => {
    expect(threadReplyPreview('# Result\n\n> **Quoted**\n\n- Item one\n- Item two')).toBe(
      'Result Quoted Item one Item two',
    );
  });

  it('uses the attachment fallback when Markdown leaves no readable text', () => {
    expect(threadReplyPreview('![diagram](https://example.com/a.png)', 'Attachment')).toBe(
      'Attachment',
    );
  });

  it('keeps ordinary text and whitespace readable', () => {
    expect(threadReplyPreview('  Ship   it  ')).toBe('Ship it');
  });

  it('handles the 279, 280 and 281 character boundaries', () => {
    expect(threadReplyPreview('a'.repeat(279))).toBe('a'.repeat(279));
    expect(threadReplyPreview('a'.repeat(280))).toBe('a'.repeat(280));
    expect(threadReplyPreview('a'.repeat(281))).toBe(`${'a'.repeat(279)}…`);
  });

  it('does not split surrogate pairs or joined emoji while truncating', () => {
    const emoji = '😀'.repeat(141);
    expect(threadReplyPreview(emoji)).toBe(emoji);

    const family = '👨‍👩‍👧‍👦';
    const truncated = threadReplyPreview(family.repeat(281));
    expect(truncated).toBe(`${family.repeat(279)}…`);
    expect(truncated).not.toMatch(/[\uD800-\uDFFF]/u);
  });
});
