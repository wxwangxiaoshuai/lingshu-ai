import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from './button.js';

export interface PaginationProps {
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
  readonly onPageChange: (page: number) => void;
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

/** 分页器：总数摘要（等宽数字）+ 上一页 / 页码 / 下一页 */
export function Pagination({ page, pageSize, total, onPageChange, ...rest }: PaginationProps) {
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.min(Math.max(1, page), pageCount);
  return (
    <nav aria-label={rest['aria-label'] ?? '分页'} className="flex flex-wrap items-center justify-between gap-3">
      <span className="num text-label text-content-muted">
        共 {total} 条，第 {current} / {pageCount} 页
      </span>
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
