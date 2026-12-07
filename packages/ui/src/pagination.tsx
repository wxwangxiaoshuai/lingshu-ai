import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from './button.js';
import { SelectInput } from './select.js';

export const DEFAULT_PAGE_SIZE = 10;
export const DEFAULT_PAGE_SIZE_OPTIONS = [10, 20, 50] as const;

export interface PaginationProps {
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
  readonly onPageChange: (page: number) => void;
  /** 可选：提供后显示每页条数下拉选择器（默认选项 10 / 20 / 50 条/页） */
  readonly onPageSizeChange?: (pageSize: number) => void;
  readonly pageSizeOptions?: readonly number[];
  readonly 'aria-label'?: string;
}

/** 生成页码窗口：首页、末页与当前页前后各 1 页，其余折叠为 '…' */
export function buildPageWindow(page: number, pageCount: number): (number | '…')[] {
  const wanted = new Set([1, pageCount, page - 1, page, page + 1].filter((p) => p >= 1 && p <= pageCount));
  const sorted = [...wanted].sort((a, b) => a - b);
  const result: (number | '…')[] = [];
  sorted.forEach((p, i) => {
    const prev = sorted[i - 1];
    if (prev !== undefined && p - prev > 1) result.push('…');
    result.push(p);
  });
  return result;
}

/** 分页器：总数摘要（等宽数字）+ 可选每页条数切换 + 上一页 / 页码 / 下一页 */
export function Pagination({
  page,
  pageSize,
  total,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions = DEFAULT_PAGE_SIZE_OPTIONS,
  ...rest
}: PaginationProps) {
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.min(Math.max(1, page), pageCount);
  const normalizedOptions = pageSizeOptions.includes(pageSize)
    ? pageSizeOptions
    : [...pageSizeOptions, pageSize].sort((a, b) => a - b);

  return (
    <nav aria-label={rest['aria-label'] ?? '分页'} className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <span className="num text-label text-content-muted">
          共 {total} 条，第 {current} / {pageCount} 页
        </span>
        {onPageSizeChange ? (
          <div className="w-32 shrink-0">
            <SelectInput
              controlSize="md"
              aria-label="每页显示条数"
              className="whitespace-nowrap"
              value={String(pageSize)}
              onValueChange={(v) => {
                const next = Number(v);
                if (Number.isFinite(next) && next > 0) {
                  onPageSizeChange(next);
                }
              }}
              options={normalizedOptions.map((n) => ({ value: String(n), label: `${n} 条/页` }))}
            />
          </div>
        ) : null}
      </div>
      <div className="flex items-center gap-1">
        <Button size="sm" variant="secondary" aria-label="上一页" disabled={current <= 1} onClick={() => onPageChange(current - 1)}>
          <ChevronLeft className="size-4" strokeWidth={1.75} aria-hidden="true" />
        </Button>
        {buildPageWindow(current, pageCount).map((item, index) =>
          item === '…' ? (
            <span key={`gap-${index}`} aria-hidden="true" className="px-1 text-content-subtle">
              …
            </span>
          ) : (
            <Button
              key={item}
              size="sm"
              variant={item === current ? 'primary' : 'text'}
              aria-label={`第 ${item} 页`}
              aria-current={item === current ? 'page' : undefined}
              className="num min-w-7 px-2"
              onClick={() => onPageChange(item)}
            >
              {item}
            </Button>
          ),
        )}
        <Button size="sm" variant="secondary" aria-label="下一页" disabled={current >= pageCount} onClick={() => onPageChange(current + 1)}>
          <ChevronRight className="size-4" strokeWidth={1.75} aria-hidden="true" />
        </Button>
      </div>
    </nav>
  );
}
