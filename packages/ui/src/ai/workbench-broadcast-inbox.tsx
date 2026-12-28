import { ChartSpline, ChevronRight, SendHorizontal, ShieldCheck } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../utils/cn.js';

export interface WorkbenchBroadcastInboxItem {
  readonly id: string;
  readonly title: string;
  readonly timeLabel: string;
  readonly summary: string;
  readonly actionLabel: string;
  readonly tone?: 'brand' | 'warning';
  readonly kind?: 'approval' | 'compliance' | 'brief';
}

export interface WorkbenchBroadcastInboxProps {
  readonly pending: readonly WorkbenchBroadcastInboxItem[];
  readonly updates: readonly WorkbenchBroadcastInboxItem[];
  readonly loading?: boolean;
  readonly empty?: ReactNode;
  readonly onOpen: (id: string) => void;
}

function BriefIcon({ kind }: { readonly kind?: WorkbenchBroadcastInboxItem['kind'] }) {
  if (kind === 'compliance') return <ShieldCheck className="size-4" aria-hidden="true" />;
  if (kind === 'brief') return <ChartSpline className="size-4" aria-hidden="true" />;
  return <SendHorizontal className="size-4" aria-hidden="true" />;
}

function BriefRow({
  item,
  onOpen,
}: {
  readonly item: WorkbenchBroadcastInboxItem;
  readonly onOpen: (id: string) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onOpen(item.id)}
      className="workbench-brief-row focus-visible:outline-2 focus-visible:outline-focus"
    >
      <span
        className={cn('workbench-brief-tile', item.tone === 'warning' && 'workbench-brief-tile-warn')}
        aria-hidden="true"
      >
        <BriefIcon kind={item.kind} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-body font-medium text-content">
          {item.title}
          <span className="ml-1.5 text-label font-normal text-content-muted">{item.timeLabel}</span>
        </span>
        <span className="mt-0.5 block truncate text-label text-content-muted">{item.summary}</span>
      </span>
      <span className="workbench-brief-action">{item.actionLabel}</span>
      <ChevronRight className="size-3.5 shrink-0 text-content-subtle" aria-hidden="true" />
    </button>
  );
}

/** 管家播报居中弹窗列表：待处理与经营动态分组，对齐 steward-review 播报稿。 */
export function WorkbenchBroadcastInbox({
  pending,
  updates,
  loading = false,
  empty,
  onOpen,
}: WorkbenchBroadcastInboxProps) {
  if (loading) {
    return (
      <p className="px-2 py-10 text-center text-body text-content-muted">正在加载管家播报…</p>
    );
  }
  if (pending.length === 0 && updates.length === 0) {
    return <>{empty}</>;
  }
  return (
    <div className="workbench-brief-list">
      {pending.length > 0 ? (
        <>
          <h3 className="workbench-brief-heading">待处理 · {pending.length}</h3>
          {pending.map((item) => (
            <BriefRow key={item.id} item={item} onOpen={onOpen} />
          ))}
        </>
      ) : null}
      {updates.length > 0 ? (
        <>
          <h3 className={cn('workbench-brief-heading', pending.length > 0 && 'workbench-brief-heading-follow')}>
            经营动态
          </h3>
          {updates.map((item) => (
            <BriefRow key={item.id} item={item} onOpen={onOpen} />
          ))}
        </>
      ) : null}
    </div>
  );
}
