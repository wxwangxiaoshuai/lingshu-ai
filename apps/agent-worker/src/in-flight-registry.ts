/** 在途 Run 注册表与优雅停机排空控制器（支持 /readyz 过载摘流与 15s 宽限排空） */
export function createInFlightRegistry(maxInFlight: number) {
  let draining = false;
  const activeRuns = new Map<string, { readonly abort: () => void; readonly done: Promise<void> }>();

  return {
    isDraining(): boolean {
      return draining;
    },
    count(): number {
      return activeRuns.size;
    },
    canAccept(): boolean {
      return !draining && activeRuns.size < maxInFlight;
    },
    register(runId: string, abort: () => void, done: Promise<void>): void {
      activeRuns.set(runId, { abort, done });
      void done.finally(() => {
        activeRuns.delete(runId);
      });
    },
    async beginGracefulDrain(graceMs: number): Promise<void> {
      draining = true;
      if (activeRuns.size === 0) return;

      const allDone = Promise.allSettled([...activeRuns.values()].map((r) => r.done));
      const timeout = new Promise<'timeout'>((resolve) => {
        const timer = setTimeout(() => resolve('timeout'), graceMs);
        timer.unref();
      });

      const winner = await Promise.race([allDone.then(() => 'drained' as const), timeout]);
      if (winner === 'timeout') {
        for (const r of activeRuns.values()) {
          r.abort();
        }
        await Promise.allSettled([...activeRuns.values()].map((r) => r.done));
      }
    },
  };
}

export type InFlightRegistry = ReturnType<typeof createInFlightRegistry>;
