import { act, render } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useFacePoll, type FacePollStatus } from './use-face-poll';

function Harness(props: { onTick: () => Promise<FacePollStatus>; onError?: (err: unknown) => void; sessionId?: string | null }) {
  const [sessionId] = useState(props.sessionId === undefined ? 'fs_1' : props.sessionId);
  useFacePoll({ enabled: true, sessionId, onTick: props.onTick, onError: props.onError });
  return null;
}

describe('useFacePoll', () => {
  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  });

  it('首次延迟 2.5 秒查询（防二维码一闪而过），之后间隔 2.5 秒；页面隐藏后不再请求', async () => {
    vi.useFakeTimers();
    const onTick = vi.fn<() => Promise<FacePollStatus>>().mockResolvedValue('PENDING');
    render(<Harness onTick={onTick} />);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2499);
    });
    expect(onTick).toHaveBeenCalledTimes(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(onTick).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2500);
    });
    expect(onTick).toHaveBeenCalledTimes(2);

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(onTick).toHaveBeenCalledTimes(2);

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(onTick).toHaveBeenCalledTimes(3);
  });

  it('瞬时网络异常不中断轮询，连续失败 3 次后回调 onError', async () => {
    vi.useFakeTimers();
    const onError = vi.fn();
    const onTick = vi.fn<() => Promise<FacePollStatus>>()
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce('PENDING')
      .mockRejectedValue(new Error('down'));
    render(<Harness onTick={onTick} onError={onError} />);

    await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
    expect(onTick).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();

    await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
    expect(onTick).toHaveBeenCalledTimes(2);

    await act(async () => { await vi.advanceTimersByTimeAsync(7500); });
    expect(onError).toHaveBeenCalledTimes(1);
  });
});
