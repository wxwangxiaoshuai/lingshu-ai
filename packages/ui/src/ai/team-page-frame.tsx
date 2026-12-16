import type { ReactNode } from 'react';

export interface TeamPageFrameProps {
  readonly title: string;
  readonly action?: ReactNode;
  /** 省略时只保留标题，供无页签的经营页复用同一字阶 */
  readonly tabs?: ReactNode;
  readonly className?: string;
  readonly children: ReactNode;
}

/** 经营页页头：23px 标题与可选下划线页签，避免再套一层说明文案 */
export function TeamPageFrame({ title, action, tabs, className, children }: TeamPageFrameProps) {
  return (
    <div className={className ? `team-page ${className}` : 'team-page'}>
      <header className="team-heading">
        <div className="team-headline">
          <h1>{title}</h1>
          {action ? <div className="team-headline-action">{action}</div> : null}
        </div>
        {tabs ? <div className="team-tabs">{tabs}</div> : null}
      </header>
      {children}
    </div>
  );
}
