import { CheckCircle2, MinusCircle } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../utils/cn.js';
import { A2uiCardGlyph, useA2uiCardName } from './a2ui-card-glyphs.js';

export type LiquidSurfaceState = 'skeleton' | 'streaming' | 'interactive' | 'converged';

export interface LiquidSurfaceFrameProps {
  readonly state: LiquidSurfaceState;
  readonly title?: string;
  readonly headerExtra?: ReactNode;
  readonly children?: ReactNode;
  /** 唯一底部操作栏槽位（结构上杜绝双排操作栏与卡片套卡片） */
  readonly footerActions?: ReactNode;
  /** 收敛态单行摘要与轻操作 */
  readonly convergedSummary?: ReactNode;
  readonly convergedAction?: ReactNode;
  /** 收敛态图标语义：'success'（默认绿对勾）或 'neutral'（取消等中性灰图标） */
  readonly convergedTone?: 'success' | 'neutral';
  readonly className?: string;
  /** 嵌入详情抽屉时去掉卡片外框与重复标题，只保留正文和单行操作 */
  readonly plain?: boolean;
  /** 紧凑胶囊模式（供 WebSourcesCard 折叠态使用） */
  readonly compact?: boolean;
}

function ExhibitGlyph() {
  const name = useA2uiCardName();
  if (!name) return null;
  return <A2uiCardGlyph name={name} />;
}

/** 统一液态画布容器：托管 4 态（skeleton / streaming / interactive / converged）与唯一底部操作栏 */
export function LiquidSurfaceFrame({
  state,
  title,
  headerExtra,
  children,
  footerActions,
  convergedSummary,
  convergedAction,
  convergedTone = 'success',
  className,
  plain = false,
  compact = false,
}: LiquidSurfaceFrameProps) {
  const cardName = useA2uiCardName();
  const attributes = { 'data-business-card': cardName ?? undefined, 'data-phase': state };
  if (state === 'skeleton') {
    return (
      <div
        {...attributes}
        role="status"
        aria-label="正在生成交互卡片"
        aria-busy="true"
        className={cn('workbench-surface a2ui-loading', className)}
      >
        <div className="a2ui-exhibit-title">
          <span /><span /><span />
        </div>
        <div className="a2ui-exhibit-body">
          <div /><div /><div />
        </div>
      </div>
    );
  }

  if (state === 'converged') {
    return (
      <div
        {...attributes}
        role="status"
        className={cn(
          plain
            ? 'ops-hitl text-label text-content-muted'
            : cn('a2ui-receipt', convergedTone === 'neutral' && 'a2ui-receipt-neutral'),
          className,
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          {convergedTone === 'neutral' ? (
            <MinusCircle className="h-5 w-5 shrink-0 text-content-muted" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="h-5 w-5 shrink-0 text-success" aria-hidden="true" />
          )}
          <div className="min-w-0">
            <div className="font-medium">{convergedSummary ?? title ?? '已完成'}</div>
          </div>
        </div>
        {convergedAction ? <div className="ml-auto flex shrink-0 items-center gap-2">{convergedAction}</div> : null}
      </div>
    );
  }

  if (compact && !plain) {
    return (
      <section {...attributes} className={cn('a2ui-capsule text-label transition-opacity duration-200', className)}>
        <div className="min-w-0 flex-1 space-y-2">{children}</div>
      </section>
    );
  }

  return (
    <section
      {...attributes}
      aria-busy={state === 'streaming'}
      className={cn(
        plain ? 'ops-hitl text-body' : 'workbench-surface text-body transition-opacity duration-200',
        !plain && state === 'streaming' && 'border-brand/35',
        className,
      )}
    >
      {!plain && (title || headerExtra) ? (
        <header className="a2ui-exhibit-title">
          <ExhibitGlyph />
          {title ? <h3 className="a2ui-exhibit-heading">{title}</h3> : <span className="flex-1" />}
          {headerExtra ? <div className="ml-auto flex shrink-0 items-center gap-2">{headerExtra}</div> : null}
        </header>
      ) : null}
      <div className={cn(!plain && 'a2ui-exhibit-body', 'space-y-3')}>{children}</div>
      {footerActions ? (
        <footer
          className={cn(
            plain
              ? 'mt-3.5 flex flex-wrap items-center justify-end gap-2 border-t border-hairline pt-3 [&_button]:min-h-control-md'
              : 'a2ui-exhibit-footer',
          )}
        >
          {footerActions}
        </footer>
      ) : null}
    </section>
  );
}
