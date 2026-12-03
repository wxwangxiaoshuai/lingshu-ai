import { Search } from 'lucide-react';
import type { ReactNode } from 'react';
import { isMacPlatform } from './utils.js';

export interface TopbarProps {
  /** 左侧：抽屉触发、品牌、折叠按钮、页面标题等 */
  leading: ReactNode;
  trailing?: ReactNode;
  searchPlaceholder?: string;
  onSearchTrigger?: () => void;
}

/** 顶栏：三段式平衡布局（左侧品牌/折叠 · 居中微凹槽命令栏 · 右侧操作区） */
export function Topbar(props: TopbarProps) {
  const shortcutLabel = isMacPlatform() ? '⌘K' : 'Ctrl K';
  return (
    <header className="z-20 flex h-12 shrink-0 items-center justify-between gap-3 bg-transparent px-4 md:grid md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
      <div className="flex min-w-0 items-center gap-2">{props.leading}</div>
      {props.onSearchTrigger ? (
        <div className="hidden justify-center md:flex">
          <button
            type="button"
            onClick={props.onSearchTrigger}
            aria-label={props.searchPlaceholder ?? '全局搜索'}
            className="inline-flex h-8 w-64 items-center justify-between gap-2 rounded-md border border-outline/80 bg-surface/75 px-3 text-label text-content-subtle transition-[background-color,border-color,color,box-shadow] duration-fast hover:border-control-outline hover:bg-surface hover:text-content-muted hover:shadow-xs lg:w-72"
          >
            <span className="flex min-w-0 items-center gap-2">
              <Search className="h-3.5 w-3.5 shrink-0 text-content-subtle" strokeWidth={1.75} aria-hidden="true" />
              <span className="truncate">{props.searchPlaceholder ?? '全局搜索…'}</span>
            </span>
            <kbd className="shrink-0 rounded-xs border border-outline/80 bg-canvas px-1.5 py-0.5 font-mono text-label leading-none text-content-muted">
              {shortcutLabel}
            </kbd>
          </button>
        </div>
      ) : (
        <div className="hidden md:block" aria-hidden="true" />
      )}
      <div className="flex min-w-0 shrink-0 items-center justify-end gap-1.5">
        {props.trailing}
      </div>
    </header>
  );
}
