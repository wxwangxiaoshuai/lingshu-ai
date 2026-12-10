import type { ReactNode } from 'react';

export interface PageContainerProps {
  mode?: 'standard' | 'immersive';
  /** default 为阅读宽度；workspace 铺满画布，给表格和主从布局留出操作空间 */
  width?: 'default' | 'workspace';
  title?: string;
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
}

export function PageContainer(props: PageContainerProps) {
  if (props.mode === 'immersive') {
    return <div className="flex min-h-full min-w-0 flex-1 flex-col">{props.children}</div>;
  }

  const widthClass = props.width === 'workspace' ? 'max-w-none' : 'max-w-[1200px]';

  return (
    <div className={`mx-auto w-full ${widthClass} space-y-6 px-6 py-6 lg:px-8`}>
      {props.title || props.description || props.actions ? (
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-1">
            {props.title ? (
              <h1 className="text-metric font-semibold tracking-tight text-content">{props.title}</h1>
            ) : null}
            {props.description ? <p className="text-body text-content-muted/90">{props.description}</p> : null}
          </div>
          {props.actions ? <div className="flex shrink-0 items-center gap-2">{props.actions}</div> : null}
        </div>
      ) : null}
      {props.children}
    </div>
  );
}
