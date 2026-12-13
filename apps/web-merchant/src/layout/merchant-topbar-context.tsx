import { createContext, useContext, useEffect, type ReactNode } from 'react';

interface MerchantTopbarSlotContextValue {
  readonly setSlot: (node: ReactNode | null) => void;
}

const MerchantTopbarSlotContext = createContext<MerchantTopbarSlotContextValue | null>(null);

export const MerchantTopbarSlotProvider = MerchantTopbarSlotContext.Provider;

/**
 * 子页面向商家端顶栏 `.where` 区域注入上下文控制栏（如总管家页融合历史会话与 AI 偏好按钮）。
 * 卸载时自动清空，恢复默认页面位置文案。
 */
export function useMerchantTopbarSlot(node: ReactNode | null) {
  const ctx = useContext(MerchantTopbarSlotContext);
  useEffect(() => {
    if (!ctx) return;
    ctx.setSlot(node);
    return () => ctx.setSlot(null);
  }, [ctx, node]);
}
