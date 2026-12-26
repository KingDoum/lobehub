import type { LobeChatDatabase } from '@lobechat/database';

import { recoverBackgroundSubAgentDeliveries } from './backgroundSubAgentRecovery';

export const BACKGROUND_SUBAGENT_RECOVERY_INTERVAL_MS = 60_000;

interface RecoveryWorker {
  running: boolean;
  timer: ReturnType<typeof setInterval>;
}

const WORKER_KEY = Symbol.for('lobehub.backgroundSubagentRecoveryWorker');

type GlobalWithWorker = typeof globalThis & {
  [WORKER_KEY]?: RecoveryWorker;
};

/**
 * Sweep on a real process timer, independently of new agent steps. Row leases
 * and conditional operation claims make overlapping instances harmless.
 */
export const startBackgroundSubAgentRecoveryWorker = (params: {
  getDB: () => Promise<LobeChatDatabase>;
  intervalMs?: number;
  sweepOperations?: (db: LobeChatDatabase) => Promise<unknown>;
}): (() => void) => {
  const globalState = globalThis as GlobalWithWorker;
  if (globalState[WORKER_KEY]) return () => {};

  const state: RecoveryWorker = {
    running: false,
    timer: setInterval(() => {
      if (state.running) return;
      state.running = true;
      params
        .getDB()
        .then(async (db) => {
          const sweepOperations =
            params.sweepOperations ??
            (async (runtimeDb: LobeChatDatabase) => {
              const { StaleOperationReaper } =
                await import('@/server/services/agentRuntime/StaleOperationReaper');
              await new StaleOperationReaper(runtimeDb).sweep();
            });
          await Promise.all([
            recoverBackgroundSubAgentDeliveries(db),
            sweepOperations(db),
            process.env.AUTONOMY_ENABLED === '1' &&
              import('@/server/services/autonomy').then((module) => module.sweep(db)),
          ]);
        })
        .catch((error) => {
          console.error('[background-sub-agent] recovery sweep failed: %O', error);
        })
        .finally(() => {
          state.running = false;
        });
    }, params.intervalMs ?? BACKGROUND_SUBAGENT_RECOVERY_INTERVAL_MS),
  };
  state.timer.unref?.();
  globalState[WORKER_KEY] = state;

  return () => {
    clearInterval(state.timer);
    delete globalState[WORKER_KEY];
  };
};
