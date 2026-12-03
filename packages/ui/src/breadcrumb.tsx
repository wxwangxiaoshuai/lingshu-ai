import type { ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';

export interface BreadcrumbItem {
  readonly label: string;
  /** 缺省表示当前页（不可点击，aria-current="page"） */
  readonly path?: string;
}

export interface BreadcrumbProps {
  readonly items: readonly BreadcrumbItem[];
  readonly 'aria-label'?: string;
  /** 由应用注入路由链接（避免 ui 依赖 react-router） */
  readonly renderLink?: (item: BreadcrumbItem, children: ReactNode) => ReactNode;
}

/** 面包屑：最后一项为当前页 */
export function Breadcrumb({ items, renderLink, ...rest }: BreadcrumbProps) {
  return (
    <nav aria-label={rest['aria-label'] ?? '面包屑'}>
      <ol className="flex flex-wrap items-center gap-1 text-label text-content-muted">
        {items.map((item, index) => {
          const last = index === items.length - 1;
          const linkCls = 'rounded-xs transition-colors duration-fast hover:text-brand';
          return (
            <li key={`${item.label}-${index}`} className="inline-flex items-center gap-1">
              {last || !item.path ? (
                <span aria-current={last ? 'page' : undefined} className={last ? 'font-medium text-content' : undefined}>
                  {item.label}
                </span>
              ) : renderLink ? (
                renderLink(item, item.label)
              ) : (
                <a href={item.path} className={linkCls}>
                  {item.label}
                </a>
              )}
              {last ? null : <ChevronRight className="size-3.5 text-content-subtle" strokeWidth={1.75} aria-hidden="true" />}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
