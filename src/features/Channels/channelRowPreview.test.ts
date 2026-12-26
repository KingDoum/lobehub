import type { ChannelLastMessage } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { channelRowPreview, formatVoiceDuration } from './channelRowPreview';

const message = (patch: Partial<ChannelLastMessage> = {}): ChannelLastMessage => ({
  attachments: null,
  author: { id: 'user-2', name: 'Alice', type: 'user' },
  content: '',
  createdAt: new Date(0),
  thread: null,
  ...patch,
});

describe('channelRowPreview', () => {
  it('combines the author and thread while cleaning multiline Markdown', () => {
    expect(
      channelRowPreview(
        message({
          author: { id: 'user-self', name: 'Me', type: 'user' },
          content: '# Result\n\n**Ship** it\n<#cht_123>',
          thread: { id: 'cht_123', title: 'Release plan' },
        }),
        'user-self',
      ),
    ).toMatchObject({
      author: { kind: 'self' },
      body: 'Result Ship it',
      threadTitle: 'Release plan',
    });
  });

  it.each([
    ['**发布** <#cht_123>', '发布'],
    [null, null],
    ['<#cht_123>', null],
    ['![image](https://example.com/a.png)', null],
  ])('cleans the stored thread title %s', (title, expected) => {
    expect(
      channelRowPreview(
        message({
          thread: { id: 'cht_123', title },
        }),
      ).threadTitle,
    ).toBe(expected);
  });

  it('uses localized card placeholders instead of the stored fallback text', () => {
    expect(
      channelRowPreview(
        message({
          card: { name: 'Mia', type: 'user' },
          content: '[Contact card] Mia',
          kind: 'contact',
        }),
      ),
    ).toMatchObject({ body: undefined, cardName: 'Mia', placeholder: 'contactCard' });
    expect(
      channelRowPreview(
        message({
          card: { name: 'Builder', type: 'agent' },
          content: '[Agent card] Builder',
          kind: 'contact',
        }),
      ),
    ).toMatchObject({ cardName: 'Builder', placeholder: 'agentCard' });
  });

  it('keeps a voice duration with its transcript', () => {
    expect(
      channelRowPreview(
        message({
          content: 'The release is ready',
          kind: 'voice',
          voice: { durationMs: 12_400 },
        }),
      ),
    ).toMatchObject({
      body: 'The release is ready',
      placeholder: 'voice',
      value: '0:12',
    });
    expect(formatVoiceDuration(65_900)).toBe('1:05');
  });

  it('maps structural message kinds and attachments without leaking stored copy', () => {
    expect(channelRowPreview(message({ content: 'raw', kind: 'ask' }))).toMatchObject({
      body: undefined,
      placeholder: 'question',
    });
    expect(
      channelRowPreview(message({ attachments: { count: 2, fileType: 'image/png' }, content: '' })),
    ).toMatchObject({ body: undefined, hasAttachment: true });
  });

  it('distinguishes deleted and unnamed Agent authors', () => {
    expect(
      channelRowPreview(message({ author: { id: null, name: null, type: 'user' } }))?.author,
    ).toEqual({ kind: 'deleted' });
    expect(
      channelRowPreview(message({ author: { id: 'agent-1', name: null, type: 'agent' } }))?.author,
    ).toEqual({ kind: 'unnamedAgent' });
  });
});
