import { useState } from 'react';
import { Checkbox } from './checkbox.js';
import { StatusBadge } from './tag.js';
import { cn } from './utils/cn.js';

export interface VersionDiffRow {
  readonly key: string;
  readonly label: string;
  readonly before: string;
  readonly after: string;
  readonly changed: boolean;
  readonly mono?: boolean;
}

export interface VersionDiffTableProps {
  readonly fromVersionLabel: string;
  readonly toVersionLabel: string;
  readonly rows: readonly VersionDiffRow[];
  /** 是否默认仅展示有变更的字段 */
  readonly onlyChangedDefault?: boolean;
  readonly className?: string;
}

/**
 * 运营结构化版本前后字段对照表：
 * - 高亮展示变更行，杜绝在运营审计视图直接裸露 JSON.stringify
 * - 支持一键切换「仅看变更字段」；若全部字段一致则给出清晰空变更提示
 */
export function VersionDiffTable({
  fromVersionLabel,
  toVersionLabel,
  rows,
  onlyChangedDefault = false,
  className,
}: VersionDiffTableProps) {
  const [onlyChanged, setOnlyChanged] = useState(onlyChangedDefault);
  const changedCount = rows.filter((r) => r.changed).length;
  const visibleRows = onlyChanged ? rows.filter((r) => r.changed) : rows;

  return (
    <div className={cn('space-y-3', className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-label text-content-muted">
          <span>
            共 <span className="font-mono font-medium text-content tabular-nums">{rows.length}</span> 项配置，
            其中 <span className="font-mono font-medium text-brand-action tabular-nums">{changedCount}</span> 项变更
          </span>
        </div>
        {changedCount > 0 ? (
          <Checkbox
            checked={onlyChanged}
            onCheckedChange={(checked) => setOnlyChanged(checked === true)}
            label="仅看变更字段"
          />
        ) : null}
      </div>

      {changedCount === 0 ? (
        <div
          role="status"
          className="rounded-lg border border-hairline bg-surface-subtle/60 px-4 py-5 text-center text-body text-content-muted"
        >
          两个版本关键配置完全一致
        </div>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-hairline bg-surface">
          <table className="w-full border-collapse text-left text-body">
            <thead>
              <tr className="border-b border-hairline bg-surface-subtle/70 text-label font-medium text-content-muted">
                <th scope="col" className="px-3.5 py-2.5">配置项</th>
                <th scope="col" className="px-3.5 py-2.5">{fromVersionLabel}</th>
                <th scope="col" className="px-3.5 py-2.5">{toVersionLabel}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-hairline">
              {visibleRows.map((row) => {
                const valueCls = row.mono ? 'font-mono tabular-nums break-all' : 'break-words';
                return (
                  <tr
                    key={row.key}
                    className={row.changed ? 'bg-surface-selected/50' : undefined}
                  >
                    <th scope="row" className="px-3.5 py-2.5 align-top font-medium text-content">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span>{row.label}</span>
                        {row.changed ? <StatusBadge tone="blue">变更</StatusBadge> : null}
                      </div>
                    </th>
                    <td
                      className={cn(
                        'px-3.5 py-2.5 align-top text-label',
                        row.changed ? 'text-content-muted line-through' : 'text-content-muted',
                        valueCls,
                      )}
                    >
                      {row.before || '—'}
                    </td>
                    <td
                      className={cn(
                        'px-3.5 py-2.5 align-top text-label',
                        row.changed ? 'font-medium text-content' : 'text-content-muted',
                        valueCls,
                      )}
                    >
                      {row.after || '—'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
