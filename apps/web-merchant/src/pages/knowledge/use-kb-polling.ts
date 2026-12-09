import { useEffect, useRef } from 'react';

/**
 * 知识库解析中文档 / Re-index 任务 4 秒静默轮询 Hook（D-05）：
 * - 仅在 enabled=true 且页面可见时轮询
 * - 内置并发防重入锁，上一次请求未完成不叠发
 * - 切回前台时立即补刷一次，全部终态或卸载时立即释放定时器
 */
export function useKbSilentPolling(
  enabled: boolean,
  onTick: () => Promise<void>,
  intervalMs = 4000,
): void {
  const tickRef = useRef(onTick);
  tickRef.current = onTick;

  useEffect(() => {
    if (!enabled) return;
    let inFlight = false;
    let disposed = false;

    const run = async () => {
      if (disposed || inFlight || document.visibilityState !== 'visible') return;
      inFlight = true;
      try {
        await tickRef.current();
      } catch {
        // 静默轮询失败不弹 toast 打断用户
      } finally {
        inFlight = false;
      }
    };

    const timer = window.setInterval(() => {
      void run();
    }, intervalMs);

    const onVisibility = () => {
      if (document.visibilityState === 'visible') void run();
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      disposed = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [enabled, intervalMs]);
}
