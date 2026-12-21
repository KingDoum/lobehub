import type { DesktopPetCompletedItem, DesktopPetStatus } from '@lobechat/types';

import type { DesktopPetRequestFailure } from '@/services/desktopPet';

export const DESKTOP_PET_POLL_INTERVAL_MS = 15_000;
export const DESKTOP_PET_REQUEST_DEDUPE_MS = 7_500;
export const DESKTOP_PET_SNAPSHOT_TTL_MS = 45_000;
export const DESKTOP_PET_COMPLETION_TTL_MS = 2 * 60_000;
export const DESKTOP_PET_CELEBRATION_TTL_MS = 5_000;

export type DesktopPetConnection =
  'disabled' | 'error' | 'expired' | 'loading' | 'ready' | 'unsupported';

export interface DesktopPetSnapshot {
  expiresAt: number;
  receivedAt: number;
  value: DesktopPetStatus;
}

export interface DesktopPetStatusState {
  connection: DesktopPetConnection;
  data: DesktopPetStatus | null;
  error: DesktopPetRequestFailure | null;
  isStale: boolean;
}

export const initialDesktopPetState = (
  connection: DesktopPetConnection = 'disabled',
): DesktopPetStatusState => ({
  connection,
  data: null,
  error: null,
  isStale: false,
});

export const isDesktopPetSnapshotFresh = (snapshot: DesktopPetSnapshot, now: number) =>
  now < snapshot.expiresAt;

interface DedupeEntry<T> {
  controller: AbortController;
  key: string;
  promise?: Promise<DesktopPetDedupedResult<T>>;
  result?: DesktopPetDedupedResult<T>;
}

export interface DesktopPetDedupedResult<T> {
  completedAt: number;
  reused: boolean;
  value: T;
}

/**
 * Coalesces concurrent callers and reuses a completed result for 7.5 seconds.
 * `reset` is the identity boundary: old requests are aborted and a late settle
 * cannot write their result back into the new scope.
 */
export class DesktopPetRequestDeduplicator<T> {
  private readonly dedupeMs: number;
  private entry?: DedupeEntry<T>;
  private readonly now: () => number;
  private serial = 0;

  constructor({
    dedupeMs = DESKTOP_PET_REQUEST_DEDUPE_MS,
    now = Date.now,
  }: { dedupeMs?: number; now?: () => number } = {}) {
    this.dedupeMs = dedupeMs;
    this.now = now;
  }

  run = (
    key: string,
    execute: (signal: AbortSignal) => Promise<T>,
  ): Promise<DesktopPetDedupedResult<T>> => {
    const current = this.entry;
    if (current?.key === key) {
      if (current.promise) return current.promise;
      if (current.result && this.now() - current.result.completedAt < this.dedupeMs) {
        return Promise.resolve({ ...current.result, reused: true });
      }
    } else {
      current?.controller.abort();
    }

    const controller = new AbortController();
    const entry: DedupeEntry<T> = { controller, key };
    this.entry = entry;
    const serial = ++this.serial;

    entry.promise = execute(controller.signal)
      .then((value) => {
        const result = { completedAt: this.now(), reused: false, value };
        if (this.entry === entry && this.serial === serial) {
          entry.result = result;
          entry.promise = undefined;
        }
        return result;
      })
      .catch((error) => {
        if (this.entry === entry && this.serial === serial) this.entry = undefined;
        throw error;
      });

    return entry.promise;
  };

  reset = () => {
    this.serial += 1;
    this.entry?.controller.abort();
    this.entry = undefined;
  };
}

/**
 * Completion events are announced only after a stable baseline. First load,
 * identity changes and recovery from a failed request establish a new baseline.
 */
export class DesktopPetCompletionMemory {
  freshCount = 0;
  private baselineRequired = true;
  private readonly now: () => number;
  private readonly seen = new Map<string, number>();
  private readonly ttlMs: number;

  constructor({
    now = Date.now,
    ttlMs = DESKTOP_PET_COMPLETION_TTL_MS,
  }: { now?: () => number; ttlMs?: number } = {}) {
    this.now = now;
    this.ttlMs = ttlMs;
  }

  markDisconnected = () => {
    this.baselineRequired = true;
  };

  reset = () => {
    this.baselineRequired = true;
    this.seen.clear();
  };

  consume = (items: DesktopPetCompletedItem[]): DesktopPetCompletedItem | null => {
    const now = this.now();
    for (const [id, seenAt] of this.seen) {
      if (now - seenAt >= this.ttlMs) this.seen.delete(id);
    }

    // 只统计本轮新完成的话题，过滤重复轮询和同话题重复事件。
    const fresh = this.baselineRequired
      ? []
      : items.filter((item) => !this.seen.has(item.completionId));
    this.freshCount = new Set(fresh.map((item) => item.topicId)).size;
    for (const item of items) this.seen.set(item.completionId, now);
    this.baselineRequired = false;
    return fresh[0] ?? null;
  };
}
