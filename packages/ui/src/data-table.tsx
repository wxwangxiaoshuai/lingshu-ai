import type { ReactNode } from 'react';
import { ArrowDown, ArrowUp, ChevronsUpDown } from 'lucide-react';
import { Button } from './button.js';
import { Skeleton } from './skeleton.js';
import { LightTable } from './surfaces.js';
import { cn } from './utils/cn.js';

export type SortDirection = 'asc' | 'desc';
export interface SortState {
  readonly key: string;
  readonly direction: SortDirection;
}

export interface DataTableColumn<Row> {
  readonly key: string;
  readonly header: ReactNode;
  readonly cell: (row: Row) => ReactNode;
  readonly sortable?: boolean;
  readonly align?: 'left' | 'right';
  /** 数字列：等宽数字 + 右对齐 */
  readonly numeric?: boolean;
  /** 横向滚动时固定首列或操作列（left 固定在左侧，right 固定在右侧） */
  readonly sticky?: 'left' | 'right';
}

export interface DataTableProps<Row> {
  readonly label: string;
  readonly columns: readonly DataTableColumn<Row>[];
  readonly rows: readonly Row[];
  readonly getRowKey: (row: Row) => string;
  /** 行级语义强调（待复审=warning / 异常=danger），颜色收口在本组件内满足 U4 */
  readonly getRowTone?: (row: Row) => 'warning' | 'danger' | undefined;
  /** 整行点击回调（自动忽略来自 button / a / input / checkbox 等交互子元素的冒泡点击） */
  readonly onRowClick?: (row: Row) => void;
  readonly sort?: SortState;
  readonly onSortChange?: (next: SortState) => void;
  readonly loading?: boolean;
  /** 出错：显示错误文案与重试按钮（与「空」严格区分） */
  readonly error?: string;
  readonly onRetry?: () => void;
  readonly emptyText?: string;
}

const SORT_LABEL: Record<SortDirection, 'ascending' | 'descending'> = { asc: 'ascending', desc: 'descending' };

function nextDirection(sort: SortState | undefined, key: string): SortDirection {
  return sort?.key === key && sort.direction === 'asc' ? 'desc' : 'asc';
}

function SortHeader({ active, direction, onClick, children }: { active: boolean; direction?: SortDirection; onClick: () => void; children: ReactNode }) {
  const Icon = !active ? ChevronsUpDown : direction === 'desc' ? ArrowDown : ArrowUp;
  return (
    <button type="button" onClick={onClick} className="inline-flex items-center gap-1 rounded-xs font-medium text-content-muted transition-colors duration-fast hover:text-content">
      {children}
      <Icon className={cn('size-3.5', active ? 'text-brand' : 'text-content-subtle')} strokeWidth={1.75} aria-hidden="true" />
    </button>
  );
}

function StatusRow({ span, children }: { span: number; children: ReactNode }) {
  return (
    <tr>
      <td colSpan={span} className="py-10 text-center text-body text-content-muted">
        {children}
      </td>
    </tr>
  );
}

/** 数据表格：在 LightTable 之上提供列定义、排序态、加载 / 错误 / 空态与行悬停，保持语义化 <table> */
export function DataTable<Row>({
  label,
  columns,
  rows,
  getRowKey,
  getRowTone,
  onRowClick,
  sort,
  onSortChange,
  loading,
  error,
  onRetry,
  emptyText = '暂无数据',
}: DataTableProps<Row>) {
  const alignCls = (c: DataTableColumn<Row>) => (c.numeric || c.align === 'right' ? 'text-right' : undefined);
  const stickyHeaderCls = (c: DataTableColumn<Row>) =>
    c.sticky === 'left'
      ? 'sticky left-0 z-10 bg-surface'
      : c.sticky === 'right'
        ? 'sticky right-0 z-10 bg-surface'
        : undefined;
  // sticky 单元格用 bg-inherit，才能透出行级 tone 底色
  const stickyCellCls = (c: DataTableColumn<Row>) =>
    c.sticky === 'left'
      ? 'sticky left-0 z-10 bg-inherit'
      : c.sticky === 'right'
        ? 'sticky right-0 z-10 bg-inherit shadow-xs'
        : undefined;
  const rowToneCls = (tone: 'warning' | 'danger' | undefined) =>
    tone === 'warning'
      ? 'bg-warning-subtle hover:bg-warning-subtle'
      : tone === 'danger'
        ? 'bg-danger-subtle/70 hover:bg-danger-subtle'
        : undefined;
  return (
    <LightTable label={label}>
      <thead>
        <tr>
          {columns.map((c) => (
            <th
              key={c.key}
              scope="col"
              aria-sort={c.sortable ? (sort?.key === c.key ? SORT_LABEL[sort.direction] : 'none') : undefined}
              className={cn('whitespace-nowrap', alignCls(c), stickyHeaderCls(c))}
            >
              {c.sortable && onSortChange ? (
                <SortHeader
                  active={sort?.key === c.key}
                  direction={sort?.direction}
                  onClick={() => onSortChange({ key: c.key, direction: nextDirection(sort, c.key) })}
                >
                  {c.header}
                </SortHeader>
              ) : (
                c.header
              )}
            </th>
          ))}
        </tr>
      </thead>
      <tbody aria-busy={loading || undefined}>
        {loading
          ? Array.from({ length: 4 }, (_, i) => (
              <tr key={`sk-${i}`}>
                {columns.map((c) => (
                  <td key={c.key}>
                    <Skeleton className="h-4 w-3/4" />
                  </td>
                ))}
              </tr>
            ))
          : error
            ? (
              <StatusRow span={columns.length}>
                <span role="alert" className="text-danger">
                  {error}
                </span>
                {onRetry ? (
                  <Button size="sm" variant="secondary" className="ml-3" onClick={onRetry}>
                    重试
                  </Button>
                ) : null}
              </StatusRow>
            )
            : rows.length === 0
              ? <StatusRow span={columns.length}>{emptyText}</StatusRow>
              : rows.map((row) => (
                  <tr
                    key={getRowKey(row)}
                    tabIndex={onRowClick ? 0 : undefined}
                    onClick={
                      onRowClick
                        ? (e) => {
                            const target = e.target as HTMLElement | null;
                            if (
                              target?.closest(
                                'button, a, input, select, textarea, [role="checkbox"], [data-stop-row-click]',
                              )
                            ) {
                              return;
                            }
                            onRowClick(row);
                          }
                        : undefined
                    }
                    onKeyDown={
                      onRowClick
                        ? (e) => {
                            if (e.key !== 'Enter' && e.key !== ' ') return;
                            const target = e.target as HTMLElement | null;
                            if (
                              target?.closest(
                                'button, a, input, select, textarea, [role="checkbox"], [data-stop-row-click]',
                              )
                            ) {
                              return;
                            }
                            e.preventDefault();
                            onRowClick(row);
                          }
                        : undefined
                    }
                    className={cn(
                      'group/row bg-surface',
                      onRowClick &&
                        'cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand',
                      rowToneCls(getRowTone?.(row)),
                    )}
                  >
                    {columns.map((c) => (
                      <td key={c.key} className={cn(alignCls(c), c.numeric && 'num', stickyCellCls(c))}>
                        {c.cell(row)}
                      </td>
                    ))}
                  </tr>
                ))}
      </tbody>
    </LightTable>
  );
}
