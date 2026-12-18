import { afterEach, describe, expect, it, vi } from 'vitest';

const { recover } = vi.hoisted(() => ({ recover: vi.fn() }));
vi.mock('../backgroundSubAgentRecovery', () => ({
  recoverBackgroundSubAgentDeliveries: recover,
}));

const { startBackgroundSubAgentRecoveryWorker } =
  await import('../backgroundSubAgentRecoveryWorker');

describe('background sub-agent recovery worker', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('sweeps after a restart without requiring a new agent step', async () => {
    vi.useFakeTimers();
    recover.mockResolvedValue({ topics: 1 });
    const stop = startBackgroundSubAgentRecoveryWorker({
      getDB: vi.fn().mockResolvedValue({}),
      intervalMs: 1000,
      sweepOperations: vi.fn().mockResolvedValue(undefined),
    });

    await vi.advanceTimersByTimeAsync(1000);

    expect(recover).toHaveBeenCalledTimes(1);
    stop();
    await vi.advanceTimersByTimeAsync(2000);
    expect(recover).toHaveBeenCalledTimes(1);
  });

  it('does not overlap sweeps while one is still running', async () => {
    vi.useFakeTimers();
    let finish!: () => void;
    recover.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
    const stop = startBackgroundSubAgentRecoveryWorker({
      getDB: vi.fn().mockResolvedValue({}),
      intervalMs: 1000,
      sweepOperations: vi.fn().mockResolvedValue(undefined),
    });

    await vi.advanceTimersByTimeAsync(2000);
    expect(recover).toHaveBeenCalledTimes(1);

    finish();
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(1000);
    expect(recover).toHaveBeenCalledTimes(2);
    stop();
  });
});
