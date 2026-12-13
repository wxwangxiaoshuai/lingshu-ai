import type { ReactNode } from 'react';
import { TooltipProvider } from '../overlays.js';
import { SkipLink } from './skip-link.js';

export interface ShellFrameProps {
  /** 左侧导航，桌面端可见 */
  aside: ReactNode;
  /** 顶栏 */
  topbar: ReactNode;
  topBanner?: ReactNode;
  canvasMode?: 'standard' | 'immersive';
  variant?: 'merchant' | 'admin';
  children: ReactNode;
}

/** 商家端渐变底板 + 纯白圆角画布 / 管理端冷灰蓝平铺底板 */
export function ShellFrame(props: ShellFrameProps) {
  const isMerchant = props.variant === 'merchant';
  const main = (
    <main
      id="main-content"
      tabIndex={-1}
      className={`min-h-0 min-w-0 flex-1 overflow-y-auto focus:outline-none ${
        props.canvasMode === 'immersive' ? 'flex flex-col overflow-hidden' : ''
      }`}
    >
      {props.children}
    </main>
  );

  return (
    <TooltipProvider>
      <div
        className={`flex h-screen min-h-0 flex-col overflow-hidden text-content ${
          isMerchant ? 'bg-app-backdrop' : 'bg-admin-backdrop'
        }`}
      >
        <SkipLink />
        {props.topbar}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {props.aside}
          <div
            className={
              isMerchant
                ? 'mr-1.5 mb-1.5 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-canvas border bg-canvas-stage min-[601px]:mr-3 min-[601px]:mb-2'
                : 'flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden'
            }
          >
            {props.topBanner ? <div className="shrink-0">{props.topBanner}</div> : null}
            {main}
          </div>
        </div>
      </div>
    </TooltipProvider>
  );
}
