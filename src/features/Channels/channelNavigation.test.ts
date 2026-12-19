import { describe, expect, it } from 'vitest';

import {
  channelParentPath,
  channelReturnState,
  channelThreadPath,
  channelThreadsPath,
  readChannelReturnTarget,
  resolveChannelMainBack,
  resolveChannelThreadBack,
} from './channelNavigation';

describe('Channel navigation paths', () => {
  it.each([
    ['/channels/chn_1', '/channels/chn_1/threads'],
    ['/acme/channels/chn_1', '/acme/channels/chn_1/threads'],
    ['/project/prj_1/channels/chn_1', '/project/prj_1/channels/chn_1/threads'],
    ['/acme/project/prj_1/channels/chn_1', '/acme/project/prj_1/channels/chn_1/threads'],
  ])('builds the sibling threads route from %s', (pathname, expected) => {
    expect(channelThreadsPath(pathname)).toBe(expected);
    expect(channelThreadPath(pathname, 'cht 1')).toBe(`${expected}/cht%201`);
  });

  it.each([
    ['/channels/chn_1', '/channels'],
    ['/acme/channels/chn_1', '/acme/channels'],
    ['/project/prj_1/channels/chn_1', '/project/prj_1'],
    ['/acme/project/prj_1/channels/chn_1', '/acme/project/prj_1'],
  ])('keeps the right parent outside %s', (pathname, expected) => {
    expect(channelParentPath(pathname)).toBe(expected);
  });
});

describe('Channel back targets', () => {
  const recorded = channelReturnState('channel', 'history-entry');

  it('returns through history only when a source was recorded', () => {
    expect(readChannelReturnTarget(recorded)).toEqual({
      key: 'history-entry',
      kind: 'channel',
    });
    expect(
      resolveChannelThreadBack('/acme/project/prj_1/channels/chn_1/threads/cht_1', recorded, true),
    ).toEqual({ kind: 'history' });
  });

  it('replaces a thread deep link with its owning Channel and keeps project and workspace', () => {
    expect(
      resolveChannelThreadBack('/acme/project/prj_1/channels/chn_1/threads/cht_1', undefined, true),
    ).toEqual({
      kind: 'replace',
      to: '/acme/project/prj_1/channels/chn_1',
    });
  });

  it('does not trust a history stack when no Channel source was recorded', () => {
    expect(
      resolveChannelThreadBack('/acme/channels/chn_1/threads/cht_1', { unrelated: true }, true),
    ).toEqual({
      kind: 'replace',
      to: '/acme/channels/chn_1',
    });
  });

  it('uses history for an in-app Channel entry and its project parent for a deep link', () => {
    expect(resolveChannelMainBack('/project/prj_1/channels/chn_1', true)).toEqual({
      kind: 'history',
    });
    expect(resolveChannelMainBack('/acme/project/prj_1/channels/chn_1', false)).toEqual({
      kind: 'replace',
      to: '/acme/project/prj_1',
    });
  });
});
