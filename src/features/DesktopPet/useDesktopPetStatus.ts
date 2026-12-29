import type { DesktopPetCompletedItem } from '@lobechat/types';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { useReminderMute } from '@/features/Autonomy/useReminderMute';
import { useAppOrigin } from '@/hooks/useAppOrigin';
import { useSingleton } from '@/hooks/useSingleton';
import { useRealtimeTopic } from '@/libs/realtime';
import { subscribeAutonomyChange } from '@/services/autonomyEvents';
import { type DesktopPetRequestResult, requestDesktopPetStatus } from '@/services/desktopPet';
import { useUserStore } from '@/store/user';

import {
  DESKTOP_PET_CELEBRATION_TTL_MS,
  DESKTOP_PET_POLL_INTERVAL_MS,
  DESKTOP_PET_SNAPSHOT_TTL_MS,
  DesktopPetCompletionMemory,
  DesktopPetRequestDeduplicator,
  type DesktopPetSnapshot,
  type DesktopPetStatusState,
  initialDesktopPetState,
  isDesktopPetSnapshotFresh,
} from './petState';
import { filterLegacyPetAlerts, sanitizeDesktopPetStatus } from './privacy';

const authIdentity = (state: ReturnType<typeof useUserStore.getState>) =>
  state.isSignedIn ? `signed:${state.user?.id ?? ''}` : 'anonymous';

let activeAuthIdentity = authIdentity(useUserStore.getState());
let loginGeneration = 0;
const loginGenerationListeners = new Set<() => void>();

useUserStore.subscribe((state) => {
  const next = authIdentity(state);
  if (next === activeAuthIdentity) return;

  activeAuthIdentity = next;
  loginGeneration += 1;
  for (const listener of loginGenerationListeners) listener();
});

const subscribeLoginGeneration = (listener: () => void) => {
  loginGenerationListeners.add(listener);
  return () => loginGenerationListeners.delete(listener);
};

const useLoginGeneration = () =>
  useSyncExternalStore(
    subscribeLoginGeneration,
    () => loginGeneration,
    () => loginGeneration,
  );

export interface UseDesktopPetStatusOptions {
  alerts?: string;
  allowCelebration?: boolean;
  enabled?: boolean;
  includeAgentName?: boolean;
  includeTopicTitle?: boolean;
  onWorkChange?: () => void;
}

export interface DesktopPetSubscriptionResult extends DesktopPetStatusState {
  celebration: DesktopPetCompletedItem | null;
  completionCount?: number;
  refresh: () => void;
  reminders?: ReturnType<typeof useReminderMute>;
}

interface StateSlot {
  scopeKey: string | null;
  state: DesktopPetStatusState;
}

interface CelebrationSlot {
  count?: number;
  item: DesktopPetCompletedItem | null;
  scopeKey: string | null;
}

export const createDesktopPetScopeKey = ({
  includeAgentName,
  includeTopicTitle,
  loginGeneration: generation,
  origin,
  userId,
  workspaceId,
}: {
  includeAgentName: boolean;
  includeTopicTitle: boolean;
  loginGeneration: number;
  origin: string;
  userId: string;
  workspaceId: string | null;
}) =>
  JSON.stringify([
    origin,
    workspaceId ?? 'personal',
    userId,
    generation,
    includeAgentName,
    includeTopicTitle,
  ]);

/**
 * Livestream subscription for the personal desktop pet. Scope changes are
 * reflected synchronously in the returned value, while their effects abort old
 * requests and clear request/completion memories before a new poll may start.
 */
export const useDesktopPetStatus = ({
  alerts = 'running,approval',
  onWorkChange,
  allowCelebration = true,
  enabled = false,
  includeAgentName = false,
  includeTopicTitle = false,
}: UseDesktopPetStatusOptions = {}): DesktopPetSubscriptionResult => {
  const isSignedIn = useUserStore((state) => state.isSignedIn === true);
  const userId = useUserStore((state) => state.user?.id ?? '');
  const reminders = useReminderMute(`${userId}:personal`);
  const activeAlerts = reminders.until
    ? alerts
        .split(',')
        .filter((id) => id !== 'approval')
        .join(',')
    : alerts;
  const origin = useAppOrigin();
  const workspaceId = useActiveWorkspaceId();
  const generation = useLoginGeneration();
  const eligible = enabled && isSignedIn && !!userId && !!origin && !workspaceId;
  const scopeKey = eligible
    ? activeAlerts +
      ':' +
      createDesktopPetScopeKey({
        includeAgentName,
        includeTopicTitle,
        loginGeneration: generation,
        origin,
        userId,
        workspaceId,
      })
    : null;

  const [slot, setSlot] = useState<StateSlot>(() => ({
    scopeKey,
    state: initialDesktopPetState(scopeKey ? 'loading' : 'disabled'),
  }));
  const [celebrationSlot, setCelebrationSlot] = useState<CelebrationSlot>({
    item: null,
    scopeKey,
  });
  const [refreshVersion, setRefreshVersion] = useState(0);
  const loadRef = useRef<(() => void) | null>(null);
  const invalidateRef = useRef<(() => void) | null>(null);
  const changeRef = useRef(onWorkChange);
  changeRef.current = onWorkChange;
  useRealtimeTopic(scopeKey ? { kind: 'operation' } : null, () => invalidateRef.current?.());
  useRealtimeTopic(
    scopeKey && activeAlerts.split(',').includes('running') ? { kind: 'channel' } : null,
    () => invalidateRef.current?.(),
  );
  const requests = useSingleton(() => new DesktopPetRequestDeduplicator<DesktopPetRequestResult>());
  const completions = useSingleton(() => new DesktopPetCompletionMemory());
  const allowCelebrationRef = useRef(allowCelebration);
  allowCelebrationRef.current = allowCelebration;

  const refresh = useCallback(() => setRefreshVersion((version) => version + 1), []);
  useEffect(() => {
    if (!allowCelebration) {
      setCelebrationSlot((current) => ({ ...current, item: null }));
    }
  }, [allowCelebration]);

  useEffect(() => {
    requests.reset();
    completions.reset();
    loadRef.current = null;

    const disabled = initialDesktopPetState(scopeKey ? 'loading' : 'disabled');
    setSlot({ scopeKey, state: disabled });
    setCelebrationSlot({ item: null, scopeKey });
    if (!scopeKey) return;

    let disposed = false;
    let hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
    let offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    let failures = 0;
    let dirty = false;
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    const invalidate = () => {
      if (disposed || stopped || hidden || offline) return;
      dirty = true;
      if (pending || refreshTimer !== undefined) return;
      refreshTimer = setTimeout(() => {
        refreshTimer = undefined;
        if (disposed || stopped || hidden || offline || pending) return;
        dirty = false;
        clearPollTimer();
        requests.reset();
        load();
        changeRef.current?.();
      }, 250);
    };
    invalidateRef.current = invalidate;
    let pending: Promise<{
      completedAt: number;
      reused: boolean;
      value: DesktopPetRequestResult;
    }> | null = null;
    let pollTimer: ReturnType<typeof setTimeout> | undefined;
    let snapshot: DesktopPetSnapshot | null = null;
    let stopped = false;
    let terminalReason: 'forbidden' | 'unauthorized' | 'unsupported' | null = null;
    let expiryTimer: ReturnType<typeof setTimeout> | undefined;
    let celebrationTimer: ReturnType<typeof setTimeout> | undefined;

    const clearExpiryTimer = () => {
      if (expiryTimer !== undefined) clearTimeout(expiryTimer);
      expiryTimer = undefined;
    };

    const clearPollTimer = () => {
      if (pollTimer !== undefined) clearTimeout(pollTimer);
      pollTimer = undefined;
    };

    const clearCelebration = () => {
      if (celebrationTimer !== undefined) clearTimeout(celebrationTimer);
      celebrationTimer = undefined;
      setCelebrationSlot({ item: null, scopeKey });
    };

    const expire = () => {
      snapshot = null;
      completions.reset();
      clearCelebration();
      if (disposed) return;
      setSlot({
        scopeKey,
        state: { ...initialDesktopPetState('expired'), isStale: true },
      });
    };

    const applyResult = (result: DesktopPetRequestResult, completedAt: number) => {
      if (disposed || result.kind === 'cancelled') return;

      if (result.kind === 'unsupported') {
        terminalReason = 'unsupported';
        clearExpiryTimer();
        snapshot = null;
        completions.reset();
        clearCelebration();
        requests.reset();
        setSlot({ scopeKey, state: initialDesktopPetState('unsupported') });
        return 'stop';
      }

      if (result.kind === 'error') {
        if (result.cause === 'unauthorized' || result.cause === 'forbidden') {
          terminalReason = result.cause;
          clearExpiryTimer();
          snapshot = null;
          completions.reset();
          clearCelebration();
          requests.reset();
          setSlot({
            scopeKey,
            state: {
              connection: 'error',
              data: null,
              error: result.cause,
              isStale: true,
            },
          });
          return 'stop';
        }

        completions.markDisconnected();
        const keepData = snapshot && isDesktopPetSnapshotFresh(snapshot, Date.now());
        setSlot({
          scopeKey,
          state: {
            connection: 'error',
            data: keepData ? snapshot!.value : null,
            error: result.cause,
            isStale: !keepData,
          },
        });
        if (!keepData) snapshot = null;
        return 'continue';
      }

      const data = sanitizeDesktopPetStatus(filterLegacyPetAlerts(result.data, activeAlerts), {
        includeAgentName,
        includeTopicTitle,
      });
      const completion = completions.consume(data.recentDone);
      const idle =
        data.topics.length === 0 &&
        data.summary.failed === 0 &&
        data.summary.running === 0 &&
        !data.summary.channelRunning &&
        data.summary.waitingForHuman === 0;
      const receivedAt = completedAt;
      const nextSnapshot: DesktopPetSnapshot = {
        expiresAt: receivedAt + DESKTOP_PET_SNAPSHOT_TTL_MS,
        receivedAt,
        value: data,
      };
      snapshot = nextSnapshot;
      clearExpiryTimer();
      expiryTimer = setTimeout(expire, Math.max(0, nextSnapshot.expiresAt - Date.now()));
      setSlot({
        scopeKey,
        state: {
          connection: 'ready',
          data,
          error: null,
          isStale: false,
        },
      });

      if (!idle || !allowCelebrationRef.current) {
        clearCelebration();
      } else if (completion) {
        if (celebrationTimer !== undefined) clearTimeout(celebrationTimer);
        setCelebrationSlot({ item: completion, count: completions.freshCount, scopeKey });
        celebrationTimer = setTimeout(() => {
          if (!disposed) setCelebrationSlot({ item: null, scopeKey });
        }, DESKTOP_PET_CELEBRATION_TTL_MS);
      }
      return 'continue';
    };

    const stopPolling = () => {
      stopped = true;
      clearPollTimer();
    };

    const invalidateOffline = () => {
      clearExpiryTimer();
      clearPollTimer();
      snapshot = null;
      pending = null;
      completions.reset();
      clearCelebration();
      requests.reset();
      setSlot({
        scopeKey,
        state: {
          connection: 'error',
          data: null,
          error: 'network',
          isStale: true,
        },
      });
    };

    const schedule = (delay: number) => {
      clearPollTimer();
      if (disposed || stopped || hidden || offline) return;
      pollTimer = setTimeout(load, delay);
    };

    const load = () => {
      if (disposed || stopped || hidden || offline || pending) return;

      const current = requests.run(scopeKey, (signal) =>
        requestDesktopPetStatus({
          alerts: (['running', 'approval', 'failure', 'review', 'budget'] as const).filter((id) =>
            activeAlerts.split(',').includes(id),
          ),
          includeAgentName,
          includeTopicTitle,
          signal,
        }).then((result) =>
          result.kind === 'success'
            ? {
                ...result,
                data: sanitizeDesktopPetStatus(result.data, {
                  includeAgentName,
                  includeTopicTitle,
                }),
              }
            : result,
        ),
      );
      pending = current;
      void current
        .then(({ completedAt, reused, value }) => {
          if (disposed || pending !== current) return;

          const outcome = applyResult(value, completedAt);
          if (outcome === 'stop') {
            stopPolling();
          } else if (!reused && value.kind === 'success') {
            failures = 0;
            schedule(DESKTOP_PET_POLL_INTERVAL_MS);
          } else if (!reused && value.kind !== 'cancelled') {
            const backoff = Math.min(60_000, DESKTOP_PET_POLL_INTERVAL_MS * 2 ** failures);
            failures += 1;
            schedule(backoff);
          }
        })
        .catch((error: unknown) => {
          if (disposed || stopped || pending !== current) return;
          applyResult({ cause: 'network', error, kind: 'error' }, Date.now());
          failures += 1;
          schedule(Math.min(60_000, DESKTOP_PET_POLL_INTERVAL_MS * 2 ** (failures - 1)));
          console.error('[desktopPet:poll]', error);
        })
        .finally(() => {
          if (pending === current) {
            pending = null;
            if (dirty) invalidate();
          }
        });
    };

    const onVisibilityChange = () => {
      const nextHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
      if (nextHidden === hidden) return;
      hidden = nextHidden;

      if (hidden) {
        clearPollTimer();
        pending = null;
        clearCelebration();
        completions.markDisconnected();
        requests.reset();
        return;
      }

      if (offline || terminalReason) return;
      if (snapshot && !isDesktopPetSnapshotFresh(snapshot, Date.now())) expire();
      load();
    };

    const onOffline = () => {
      offline = true;
      if (terminalReason) return;
      invalidateOffline();
    };

    const onOnline = () => {
      offline = false;
      if (hidden || terminalReason) return;
      if (snapshot && !isDesktopPetSnapshotFresh(snapshot, Date.now())) expire();
      load();
    };

    const onWindowVisibilityChange = () => onVisibilityChange();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onWindowVisibilityChange);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('offline', onOffline);
      window.addEventListener('online', onOnline);
    }

    const manualRefresh = () => {
      if (terminalReason === 'unsupported') {
        if (offline || hidden) return;
        terminalReason = null;
        stopped = false;
        failures = 0;
        pending = null;
        requests.reset();
        setSlot({
          scopeKey,
          state: initialDesktopPetState('loading'),
        });
        load();
        return;
      }
      if (terminalReason) return;
      load();
    };

    const unsubscribe = subscribeAutonomyChange(() => {
      if (disposed || stopped || hidden || offline) return;
      clearPollTimer();
      pending = null;
      requests.reset();
      load();
    });
    loadRef.current = manualRefresh;
    expiryTimer = setTimeout(expire, DESKTOP_PET_SNAPSHOT_TTL_MS);
    if (offline) {
      invalidateOffline();
    } else if (!hidden) {
      load();
    }

    return () => {
      disposed = true;
      unsubscribe();
      invalidateRef.current = null;
      clearTimeout(refreshTimer);
      clearExpiryTimer();
      clearPollTimer();
      if (celebrationTimer !== undefined) clearTimeout(celebrationTimer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onWindowVisibilityChange);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('offline', onOffline);
        window.removeEventListener('online', onOnline);
      }
      requests.reset();
      if (loadRef.current === manualRefresh) loadRef.current = null;
    };
  }, [activeAlerts, completions, includeAgentName, includeTopicTitle, requests, scopeKey]);

  useEffect(() => {
    if (refreshVersion > 0) loadRef.current?.();
  }, [refreshVersion]);

  const visibleState =
    slot.scopeKey === scopeKey
      ? slot.state
      : initialDesktopPetState(scopeKey ? 'loading' : 'disabled');
  const visibleCelebration = celebrationSlot.scopeKey === scopeKey ? celebrationSlot.item : null;

  return {
    ...visibleState,
    reminders,
    completionCount: visibleCelebration ? celebrationSlot.count : 0,
    celebration: visibleCelebration,
    refresh,
  };
};
