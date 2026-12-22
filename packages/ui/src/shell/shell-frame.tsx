import type { ReactNode } from 'react';
import { TooltipProvider } from '../overlays.js';
import { SkipLink } from './skip-link.js';

export interface ShellFrameProps {
  /** 左侧导航，桌面端可见 */
  aside: ReactNode;
  /** 顶栏 */
  topbar: ReactNode;
  sidebarIdentity?:boolean;
  topBanner?: ReactNode;
  canvasMode?: 'standard' | 'immersive';
  variant?: 'merchant' | 'admin';
  children: ReactNode;
}

/** 商家端渐变底板 + 纯白圆角画布 / 管理端冷灰蓝平铺底板 */
export function ShellFrame(props: ShellFrameProps) {
  const isMerchant = props.variant === 'merchant';
  // 沉浸式工作台横幅浮在画布上，避免把首屏输入区往下挤；普通页（企业设置等）横幅占一行，避免盖住页签
  const floatBanner = props.canvasMode === 'immersive';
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
        {props.sidebarIdentity?<div className="min-[601px]:hidden">{props.topbar}</div>:props.topbar}
        <div className={'flex min-h-0 flex-1 overflow-hidden '+(props.sidebarIdentity?'library-frame':'')}>
          {props.aside}
          <div
            className={
              isMerchant
                ? 'relative mr-1.5 mb-1.5 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-canvas border bg-canvas-stage min-[601px]:mr-3 min-[601px]:mb-2'
                : 'relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden'
            }
          >
            {props.topBanner && floatBanner ? (
              <div className="pointer-events-none absolute inset-x-0 top-0 z-30 [&_[role=alert]]:pointer-events-auto [&_[role=status]]:pointer-events-auto">
                {props.topBanner}
              </div>
            ) : null}
            {props.topBanner && !floatBanner ? (
              <div className="shrink-0">{props.topBanner}</div>
            ) : null}
            {main}
          </div>
        </div>
      </div>
    </TooltipProvider>
  );
}
