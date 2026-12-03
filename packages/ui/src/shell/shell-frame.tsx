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
  children: ReactNode;
}

/** 灰底板 + 白色圆角主画布：所有布局共用的外框 */
export function ShellFrame(props: ShellFrameProps) {
  const main = (
    <main
      id="main-content"
      tabIndex={-1}
      className={`min-h-0 min-w-0 flex-1 overflow-y-auto focus:outline-none ${
        props.canvasMode === 'immersive' ? 'flex flex-col' : ''
      }`}
    >
      {props.children}
    </main>
  );

  return (
    <TooltipProvider>
      <div className="flex h-screen min-h-0 flex-col overflow-hidden bg-app-backdrop text-content">
        <SkipLink />
        {props.topbar}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {props.aside}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-canvas-stage min-[1000px]:mb-2 min-[1000px]:mr-2 min-[1000px]:rounded-lg min-[1000px]:border min-[1000px]:border-outline/70 min-[1000px]:shadow-xs">
            {props.topBanner ? <div className="shrink-0">{props.topBanner}</div> : null}
            {main}
          </div>
        </div>
      </div>
    </TooltipProvider>
  );
}
