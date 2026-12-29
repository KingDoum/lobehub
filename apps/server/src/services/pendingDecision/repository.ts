/**
 * P2 持久化适配：生产使用 drizzleRepository.ts（`pending_decision_states` 表）。
 * 进程内 Map 与文件仓库只用于单测/隔离环境，不是生产记录。
 */
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { createEmptyState, type PendingDecisionState } from './core';

export interface PendingDecisionRepository {
  runExclusive: <T>(fn: (state: PendingDecisionState) => T | Promise<T>) => Promise<T>;
}

const sleep = (ms: number) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));

/** 仅用于单测；不具备跨进程持久化。 */
export class MemoryPendingDecisionRepository implements PendingDecisionRepository {
  private state: PendingDecisionState;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(initial?: Partial<PendingDecisionState>) {
    this.state = { ...createEmptyState(), ...initial };
  }

  runExclusive<T>(fn: (state: PendingDecisionState) => T | Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      const working = structuredClone(this.state);
      const result = await fn(working);
      this.state = working;
      return result;
    };
    const next = this.queue.then(run, run);
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  snapshot(): PendingDecisionState {
    return structuredClone(this.state);
  }
}

/**
 * 隔离联调用持久 JSON 仓库：带跨进程文件锁与原子写入。
 * 之所以不用内存 Map：两轮独立进程复测需要真实的跨进程状态与互斥。
 */
export class FilePendingDecisionRepository implements PendingDecisionRepository {
  private readonly filePath: string;
  private readonly lockDir: string;

  constructor(filePath: string) {
    this.filePath = filePath;
    this.lockDir = `${filePath}.lock`;
  }

  private async acquireLock(): Promise<void> {
    const started = Date.now();
    await mkdir(dirname(this.filePath), { recursive: true });
    while (true) {
      try {
        await mkdir(this.lockDir);
        return;
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST') throw error;
        try {
          const info = await stat(this.lockDir);
          if (Date.now() - info.mtimeMs > 60_000) {
            await rm(this.lockDir, { recursive: true, force: true });
            continue;
          }
        } catch {
          continue;
        }
        if (Date.now() - started > 15_000) {
          throw new Error(`等待待决仓库锁超时：${this.lockDir}`, { cause: error });
        }
        await sleep(25);
      }
    }
  }

  private async readState(): Promise<PendingDecisionState> {
    try {
      const text = await readFile(this.filePath, 'utf8');
      if (!text.trim()) return createEmptyState();
      const parsed = JSON.parse(text) as PendingDecisionState;
      return { ...createEmptyState(), ...parsed };
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return createEmptyState();
      throw error;
    }
  }

  private async writeState(state: PendingDecisionState): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    const tmp = join(
      dirname(this.filePath),
      `.${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`,
    );
    await writeFile(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
    await rename(tmp, this.filePath);
  }

  async runExclusive<T>(fn: (state: PendingDecisionState) => T | Promise<T>): Promise<T> {
    await this.acquireLock();
    try {
      const state = await this.readState();
      const result = await fn(state);
      await this.writeState(state);
      return result;
    } finally {
      await rm(this.lockDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
