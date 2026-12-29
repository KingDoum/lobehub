export type HeteroSessionCleanup = () => Promise<void>;

/** Releases per-session transport resources before an interrupted run has unwound. */
export class HeteroSessionCleanupRegistry {
  private readonly cleanupsBySession = new Map<string, Set<HeteroSessionCleanup>>();

  track(sessionId: string, cleanup: HeteroSessionCleanup): HeteroSessionCleanup {
    const cleanups = this.cleanupsBySession.get(sessionId) ?? new Set();
    if (!this.cleanupsBySession.has(sessionId)) {
      this.cleanupsBySession.set(sessionId, cleanups);
    }

    const trackedCleanup = async () => {
      if (!cleanups.delete(trackedCleanup)) return;
      if (cleanups.size === 0 && this.cleanupsBySession.get(sessionId) === cleanups) {
        this.cleanupsBySession.delete(sessionId);
      }
      await cleanup();
    };
    cleanups.add(trackedCleanup);
    return trackedCleanup;
  }

  async cleanup(sessionId: string): Promise<unknown[]> {
    const cleanups = this.cleanupsBySession.get(sessionId);
    if (!cleanups) return [];

    const results = await Promise.allSettled([...cleanups].map((cleanup) => cleanup()));
    return results.flatMap((result) => (result.status === 'rejected' ? [result.reason] : []));
  }
}
