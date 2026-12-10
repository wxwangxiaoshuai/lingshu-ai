import type { StoreId } from '@lingshu/shared';
import { useCallback, useEffect, useState } from 'react';
import { merchantAgentApi } from '../api/agent-api';

const POLL_INTERVAL_MS = 30_000;

/**
 * 侧栏审批角标轻量轮询 Hook（D-06 / NFR-02）：
 * - 仅对老板/店长启用，执行专员不发请求恒为 0；
 * - 30s 静默轮询，标签页隐藏时自动暂停，切回可见或切换门店立即刷新。
 */
export function useApprovalBadgePolling(input: {
  readonly enabled: boolean;
  readonly currentStoreId: StoreId | null;
}) {
  const [count, setCount] = useState(0);

  const refresh = useCallback(async () => {
    if (!input.enabled) {
      setCount(0);
      return;
    }
    try {
      const res = await merchantAgentApi.getPendingApprovalCount();
      setCount(Math.max(0, res.pendingCount));
    } catch {
      // 轮询静默降级，不打断用户当前页面操作
    }
  }, [input.enabled]);

  useEffect(() => {
    if (!input.enabled) {
      setCount(0);
      return;
    }
    void refresh();

    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void refresh();
    }, POLL_INTERVAL_MS);

    const onVisibility = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        void refresh();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }

    return () => {
      clearInterval(timer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
    };
  }, [input.enabled, input.currentStoreId, refresh]);

  return { count, refresh };
}
