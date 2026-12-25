import { ContextBoundary } from './session/context-boundary';
import { App } from './App';
import { MerchantSessionProvider } from './session/merchant-session';

/** 商家端 PC 主应用根组件（经 main.tsx 懒加载，与侧边栏 H5 物理隔离会话） */
export function MerchantAppRoot() {
  return (
    <MerchantSessionProvider>
      <ContextBoundary>
        <App />
      </ContextBoundary>
    </MerchantSessionProvider>
  );
}
