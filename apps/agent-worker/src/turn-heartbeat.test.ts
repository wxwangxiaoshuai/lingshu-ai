import { expect, it, vi } from 'vitest';
import { monitorTurn } from './turn-heartbeat.js';

it.each([1200, 15000])('未决续期按原租期与五秒窗口较早者退出，晚到成功不得复活 %i', async ttl => {
  vi.useFakeTimers();
  const controller = new AbortController();
  let resolve!: (ok: boolean) => void;
  const renewal = new Promise<boolean>(done => { resolve = done; });
  const beat = monitorTurn({
    signal: new AbortController().signal, checkLocal: () => 'active', checkpoint: async () => {},
  }, new Date(Date.now() + ttl), ttl, 100, () => renewal, controller);
  try {
    await vi.advanceTimersByTimeAsync(101);
    const rejected = expect(beat.guard.checkpoint('remote')).rejects.toMatchObject({ code: 'LEASE_LOST' });
    await vi.advanceTimersByTimeAsync(Math.min(ttl, 5100) - 101);
    await rejected;
    expect(controller.signal.aborted).toBe(true);
    resolve(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(() => beat.guard.checkLocal()).toThrow();
  } finally {
    beat.close();
    vi.useRealTimers();
  }
});
