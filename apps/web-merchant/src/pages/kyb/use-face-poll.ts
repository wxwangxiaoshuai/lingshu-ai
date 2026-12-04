import { useEffect, useRef } from 'react';

export const FACE_POLL_MS = 2500;
const MAX_CONSECUTIVE_ERRORS = 3;

export type FacePollStatus = 'PENDING' | 'PASSED' | 'FAILED' | 'EXPIRED';

/**
 * 刷脸轮询固定 2.5 秒。服务端 2 秒内重复查单会把完成态打回 PENDING，
 * 页面不可见时停表，重新可见立即查一次；瞬时网络异常不中断轮询。
 */
export function useFacePoll(input: {
  readonly enabled: boolean;
  readonly sessionId: string | null;
  readonly onTick: () => Promise<FacePollStatus>;
  readonly onError?: (err: unknown) => void;
}): void {
  const onTickRef = useRef(input.onTick);
  onTickRef.current = input.onTick;
  const onErrorRef = useRef(input.onError);
  onErrorRef.current = input.onError;

  useEffect(() => {
    if (!input.enabled || !input.sessionId) return;
    let timer = 0;
    let stopped = false;
    let consecutiveErrors = 0;

    const schedule = () => {
      if (stopped || document.visibilityState !== 'visible') return;
      timer = window.setTimeout(() => void run(), FACE_POLL_MS);
    };
    const run = async () => {
      if (stopped || document.visibilityState !== 'visible') return;
      try {
        const status = await onTickRef.current();
        consecutiveErrors = 0;
        if (!stopped && status === 'PENDING') schedule();
      } catch (err) {
        if (stopped) return;
        consecutiveErrors += 1;
        if (consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
          onErrorRef.current?.(err);
          return;
        }
        schedule();
      }
    };
    const onVisibility = () => {
      window.clearTimeout(timer);
      if (document.visibilityState === 'visible') void run();
    };

    document.addEventListener('visibilitychange', onVisibility);
    // 二维码刚生成时不第 0ms 抢查，等 2.5s 后发起首次查询（既避开服务端 2s 节流又防止二维码一闪而过）
    schedule();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [input.enabled, input.sessionId]);
}
