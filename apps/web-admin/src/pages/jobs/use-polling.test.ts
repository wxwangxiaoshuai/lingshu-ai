import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { usePolling, type PollingIntervalMs } from './use-polling';

describe('usePolling (NFR-04 / DR-05)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  });

  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  });

  it('默认 intervalMs=0 不触发轮询，切换至 10s 后按周期触发并在卸载时清理', async () => {
    const onTick = vi.fn().mockResolvedValue(undefined);
    const { rerender, unmount } = renderHook(
      ({ intervalMs, paused }: { intervalMs: PollingIntervalMs; paused: boolean }) =>
        usePolling({ intervalMs, paused, onTick }),
      { initialProps: { intervalMs: 0 as PollingIntervalMs, paused: false } },
    );

    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });
    expect(onTick).not.toHaveBeenCalled();

    rerender({ intervalMs: 10_000, paused: false });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(25_000);
    });
    expect(onTick).toHaveBeenCalledTimes(2);

    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(onTick).toHaveBeenCalledTimes(2);
  });

  it('抽屉/弹窗开启（paused=true）或页面切后台（document.hidden）时暂停，恢复后继续', async () => {
    const onTick = vi.fn().mockResolvedValue(undefined);
    const { result, rerender } = renderHook(
      ({ paused }: { paused: boolean }) =>
        usePolling({ intervalMs: 10_000, paused, onTick }),
      { initialProps: { paused: false } },
    );

    expect(result.current.isSuspended).toBe(false);

    // 抽屉打开暂停
    rerender({ paused: true });
    expect(result.current.isSuspended).toBe(true);
    await act(async () => {
      vi.advanceTimersByTime(20_000);
    });
    expect(onTick).not.toHaveBeenCalled();

    // 关闭抽屉恢复
    rerender({ paused: false });
    expect(result.current.isSuspended).toBe(false);

    // 切后台暂停
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(result.current.isSuspended).toBe(true);
    await act(async () => {
      vi.advanceTimersByTime(20_000);
    });
    expect(onTick).not.toHaveBeenCalled();

    // 切回前台恢复
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(result.current.isSuspended).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(onTick).toHaveBeenCalledTimes(1);
  });

  it('DR-05：onTick 抛错时不触发 unhandledrejection 且复位 inFlightRef 恢复下一轮', async () => {
    const onTick = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error('network boom'))
      .mockResolvedValueOnce(undefined);

    renderHook(() => usePolling({ intervalMs: 10_000, paused: false, onTick }));

    await act(async () => {
      vi.advanceTimersByTime(10_000);
      await Promise.resolve();
    });
    expect(onTick).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(10_000);
      await Promise.resolve();
    });
    expect(onTick).toHaveBeenCalledTimes(2);
  });
});
