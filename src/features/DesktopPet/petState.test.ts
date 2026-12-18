import type { DesktopPetCompletedItem } from '@lobechat/types';
import { describe, expect, it, vi } from 'vitest';

import {
  DESKTOP_PET_COMPLETION_TTL_MS,
  DESKTOP_PET_REQUEST_DEDUPE_MS,
  DesktopPetCompletionMemory,
  DesktopPetRequestDeduplicator,
} from './petState';

const completed = (id: string): DesktopPetCompletedItem => ({
  activity: 'completed',
  agentId: 'agent',
  completionId: `${id}:completed`,
  operationId: id,
  reason: 'completed',
  since: new Date(0),
  sinceSource: 'operationCompletedAt',
  topicId: `topic-${id}`,
});

describe('DesktopPetRequestDeduplicator', () => {
  it('coalesces concurrent work and reuses a result for exactly 7.5 seconds', async () => {
    let now = 0;
    const deduper = new DesktopPetRequestDeduplicator<string>({ now: () => now });
    const execute = vi.fn(async (_signal: AbortSignal) => 'first');

    const one = deduper.run('scope', execute);
    const concurrent = deduper.run('scope', execute);
    expect(execute).toHaveBeenCalledTimes(1);
    await expect(one).resolves.toMatchObject({ reused: false, value: 'first' });
    await expect(concurrent).resolves.toMatchObject({ reused: false, value: 'first' });

    now = DESKTOP_PET_REQUEST_DEDUPE_MS - 1;
    await expect(deduper.run('scope', execute)).resolves.toMatchObject({
      reused: true,
      value: 'first',
    });
    expect(execute).toHaveBeenCalledTimes(1);

    now = DESKTOP_PET_REQUEST_DEDUPE_MS;
    await expect(deduper.run('scope', execute)).resolves.toMatchObject({ reused: false });
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it('aborts and prevents an old scope result from becoming the current cache', async () => {
    let resolveOld!: (value: string) => void;
    const old = new Promise<string>((resolve) => {
      resolveOld = resolve;
    });
    const deduper = new DesktopPetRequestDeduplicator<string>();
    let oldSignal!: AbortSignal;
    const oldRun = deduper.run('scope-a', (signal) => {
      oldSignal = signal;
      return old;
    });

    deduper.reset();
    expect(oldSignal.aborted).toBe(true);
    await deduper.run('scope-b', async () => 'new');
    resolveOld('old');
    await oldRun;

    await expect(deduper.run('scope-b', async () => 'unexpected')).resolves.toMatchObject({
      reused: true,
      value: 'new',
    });
  });
});

describe('DesktopPetCompletionMemory', () => {
  it('baselines first load and duplicates, emits a new event, and suppresses recovery', () => {
    let now = 0;
    const memory = new DesktopPetCompletionMemory({ now: () => now });

    expect(memory.consume([completed('first')])).toBeNull();
    expect(memory.consume([completed('first')])).toBeNull();
    expect(memory.consume([completed('first'), completed('new')])?.operationId).toBe('new');

    memory.markDisconnected();
    expect(memory.consume([completed('during-outage')])).toBeNull();
    expect(memory.consume([completed('during-outage')])).toBeNull();

    now = DESKTOP_PET_COMPLETION_TTL_MS;
    expect(memory.consume([completed('during-outage')])?.operationId).toBe('during-outage');
  });

  it('clears both baseline and event memory on a new login scope', () => {
    const memory = new DesktopPetCompletionMemory();

    expect(memory.consume([completed('old-login')])).toBeNull();
    memory.reset();
    expect(memory.consume([completed('event')])).toBeNull();
    expect(memory.consume([completed('event')])).toBeNull();
  });
});
