import { useEffect, useRef, useState } from 'react';

export type PollingIntervalMs = 0 | 10_000 | 30_000;

/**
 * 管理端任务运维台受控自动轮询 Hook（NFR-04 / DR-05）：
 * - 支持关闭 / 10s / 30s；
 * - 页面切后台（document.hidden）或任意抽屉/弹窗开启（paused）时自动暂停；
 * - inFlightRef 防止慢网络下请求重叠堆积；
 * - 捕获 onTick 异常避免 unhandledrejection 并保证下一轮恢复；
 * - 组件卸载 100% 清理定时器与事件监听。
 */
export function usePolling(options: {
  readonly intervalMs: PollingIntervalMs;
  readonly paused: boolean;
  readonly onTick: () => Promise<void>;
}): { readonly isSuspended: boolean } {
  const [isDocHidden, setIsDocHidden] = useState(
    () => typeof document !== 'undefined' && document.hidden,
  );
  const onTickRef = useRef(options.onTick);
  onTickRef.current = options.onTick;
  const inFlightRef = useRef(false);

  useEffect(() => {
    const handleVisibility = () => setIsDocHidden(document.hidden);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, []);

  const isSuspended = options.intervalMs > 0 && (options.paused || isDocHidden);

  useEffect(() => {
    if (options.intervalMs <= 0 || options.paused || isDocHidden) return;
    const timer = window.setInterval(() => {
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      void onTickRef
        .current()
        .catch(() => undefined)
        .finally(() => {
          inFlightRef.current = false;
        });
    }, options.intervalMs);
    return () => window.clearInterval(timer);
  }, [options.intervalMs, options.paused, isDocHidden]);

  return { isSuspended };
}
