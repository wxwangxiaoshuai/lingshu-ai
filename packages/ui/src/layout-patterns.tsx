import type { ReactNode } from 'react';
import { cn } from './utils/cn.js';

export interface SplitComparePane {
  readonly title: string;
  readonly subtitle?: string;
  readonly badge?: ReactNode;
  readonly actions?: ReactNode;
  readonly content: ReactNode;
}

export interface SplitCompareLayoutProps {
  /** 左栏（通常为输入、原文或证照原件） */
  readonly left: SplitComparePane;
  /** 右栏（通常为结果、改写建议或申报资料） */
  readonly right: SplitComparePane;
  /** 可选比例：等宽 1:1 或 左侧窄/右侧宽 5:7 */
  readonly ratio?: 'equal' | 'narrow-left';
  readonly className?: string;
}

/**
 * 对照工作区双栏容器（宽屏左右对照，窄屏自动上下堆叠）：
 * 复用于知识库检索沙箱、合规实时检测、管理端 KYB 证照/申报对照、合规改写进化对照。
 */
export function SplitCompareLayout(props: SplitCompareLayoutProps) {
  const gridCls =
    props.ratio === 'narrow-left'
      ? 'grid grid-cols-1 gap-4 lg:grid-cols-12'
      : 'grid grid-cols-1 gap-4 lg:grid-cols-2';
  const leftSpan = props.ratio === 'narrow-left' ? 'lg:col-span-5' : '';
  const rightSpan = props.ratio === 'narrow-left' ? 'lg:col-span-7' : '';

  return (
    <div className={cn(gridCls, props.className)}>
      <ComparePaneCard pane={props.left} className={leftSpan} />
      <ComparePaneCard pane={props.right} className={rightSpan} />
    </div>
  );
}

function ComparePaneCard({ pane, className }: { readonly pane: SplitComparePane; readonly className?: string }) {
  return (
    <section
      aria-label={pane.title}
      className={cn(
        'flex min-w-0 flex-col rounded-lg border border-outline/70 bg-surface shadow-xs',
        className,
      )}
    >
      <header className="flex flex-wrap items-start justify-between gap-2 border-b border-hairline px-4 py-3">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-section font-semibold text-content">{pane.title}</h3>
            {pane.badge}
          </div>
          {pane.subtitle ? <p className="text-label text-content-muted">{pane.subtitle}</p> : null}
        </div>
        {pane.actions ? <div className="flex shrink-0 items-center gap-2">{pane.actions}</div> : null}
      </header>
      <div className="min-w-0 flex-1 p-4">{pane.content}</div>
    </section>
  );
}

export interface MasterDetailLayoutProps {
  /** 左栏主列表（如书架、三层词库目录） */
  readonly master: ReactNode;
  /** 右栏详情内容区 */
  readonly detail: ReactNode;
  /** 左栏桌面端宽度档位 */
  readonly masterWidth?: 'sm' | 'md' | 'lg';
  readonly masterAriaLabel?: string;
  readonly detailAriaLabel?: string;
  readonly className?: string;
}

const MASTER_WIDTH_CLS: Record<NonNullable<MasterDetailLayoutProps['masterWidth']>, string> = {
  sm: 'lg:w-64',
  md: 'lg:w-72',
  lg: 'lg:w-80',
};

/**
 * 主从双栏布局（桌面左右分栏，窄屏上下堆叠）：
 * 复用于管理端合规三层词库、商家端知识库书架与文档详情。
 */
export function MasterDetailLayout(props: MasterDetailLayoutProps) {
  const widthCls = MASTER_WIDTH_CLS[props.masterWidth ?? 'md'];
  return (
    <div className={cn('flex flex-col gap-4 lg:flex-row lg:items-start', props.className)}>
      <aside
        aria-label={props.masterAriaLabel ?? '列表导航'}
        className={cn('w-full shrink-0', widthCls)}
      >
        {props.master}
      </aside>
      <section aria-label={props.detailAriaLabel ?? '详细内容'} className="min-w-0 flex-1">
        {props.detail}
      </section>
    </div>
  );
}

export interface KeyValueItem {
  readonly key: string;
  readonly label: string;
  readonly value: ReactNode;
  /** 等宽数字或标识展示 */
  readonly mono?: boolean;
  /** 是否在多列布局中跨满整行 */
  readonly fullWidth?: boolean;
}

export interface KeyValueListProps {
  readonly items: readonly KeyValueItem[];
  readonly columns?: 1 | 2 | 3;
  readonly emptyLabel?: string;
  readonly className?: string;
}

const KV_COLS_CLS: Record<NonNullable<KeyValueListProps['columns']>, string> = {
  1: 'grid-cols-1',
  2: 'grid-cols-1 sm:grid-cols-2',
  3: 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3',
};

/**
 * 结构化键值摘要列表：
 * 替代运营视图中的裸 JSON 与散落手写样式，统一标签/等宽值排版与空值占位。
 */
export function KeyValueList(props: KeyValueListProps) {
  const empty = props.emptyLabel ?? '—';
  if (props.items.length === 0) {
    return (
      <div className={cn('rounded-md border border-hairline bg-surface-subtle/50 px-3 py-4 text-center text-label text-content-muted', props.className)}>
        {empty}
      </div>
    );
  }

  return (
    <dl className={cn('grid gap-x-6 gap-y-3', KV_COLS_CLS[props.columns ?? 2], props.className)}>
      {props.items.map((item) => {
        const isEmpty = item.value === null || item.value === undefined || item.value === '';
        return (
          <div
            key={item.key}
            className={cn(
              'min-w-0 space-y-0.5',
              item.fullWidth ? 'sm:col-span-2 lg:col-span-3' : '',
            )}
          >
            <dt className="text-label text-content-muted">{item.label}</dt>
            <dd
              className={cn(
                'break-words text-body text-content',
                item.mono ? 'num font-mono' : '',
              )}
            >
              {isEmpty ? <span className="text-content-subtle">{empty}</span> : item.value}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
