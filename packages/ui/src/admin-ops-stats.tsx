import type { ReactNode } from 'react';
import { cn } from './utils/cn.js';

export interface OpsStatItem {
  readonly key: string;
  readonly label: string;
  readonly value: ReactNode;
}

/** 管理端运营详情顶部渐变 KPI 条（对齐原型 `.opStats`） */
export function OpsStatsStrip(props: {
  readonly items: readonly OpsStatItem[];
  readonly className?: string;
  readonly ariaLabel?: string;
}) {
  return (
    <div
      className={cn('admin-ops-stats', props.className)}
      role="group"
      aria-label={props.ariaLabel ?? '关键指标'}
    >
      {props.items.map((item) => (
        <div key={item.key} className="admin-ops-stat">
          <span className="admin-ops-stat-label">{item.label}</span>
          <span className="admin-ops-stat-value">{item.value}</span>
        </div>
      ))}
    </div>
  );
}

/** 管理端运营详情键值行（对齐原型 `.kv`） */
export function OpsKvRow(props: {
  readonly label: ReactNode;
  readonly value: ReactNode;
  readonly mono?: boolean;
  readonly className?: string;
}) {
  return (
    <div className={cn('admin-ops-kv', props.className)}>
      <span>{props.label}</span>
      <b className={props.mono ? 'font-mono tabular-nums' : undefined}>{props.value}</b>
    </div>
  );
}
