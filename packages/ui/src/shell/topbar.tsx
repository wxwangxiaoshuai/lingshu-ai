import { Search } from 'lucide-react';
import type { ReactNode } from 'react';
import { isMacPlatform } from './utils.js';

export interface TopbarProps {
  variant?: 'merchant' | 'admin';
  collapsed?: boolean;
  /** 左侧品牌与折叠按钮区（商家端宽对齐侧栏 194px/78px） */
  identity?: ReactNode;
  /** 品牌右侧上下文区：当前位置 / 总管家控制栏 */
  leading?: ReactNode;
  trailing?: ReactNode;
  searchPlaceholder?: string;
  onSearchTrigger?: () => void;
}

/** 顶栏：商家端 58px 透明融入蓝青底板，管理端 56px 纯白带底边线 */
export function Topbar(props: TopbarProps) {
  const isMerchant = props.variant === 'merchant';
  const shortcutLabel = isMacPlatform() ? '⌘K' : 'Ctrl K';

  const searchButton = props.onSearchTrigger ? (
    <button
      type="button"
      onClick={props.onSearchTrigger}
      aria-label={props.searchPlaceholder ?? '全局搜索'}
      className={
        isMerchant
          ? 'inline-flex h-8 w-8 items-center justify-center gap-2 rounded-md border border-transparent bg-transparent text-label text-content-muted transition-[background-color,border-color,color] duration-fast hover:bg-surface hover:text-brand-action min-[1001px]:w-[clamp(210px,23vw,350px)] min-[1001px]:justify-between min-[1001px]:border-brand/15 min-[1001px]:bg-brand-subtle/40 min-[1001px]:px-2.5 min-[1001px]:hover:border-brand/40'
          : 'inline-flex h-8 w-8 items-center justify-center gap-2 rounded-md border border-transparent bg-transparent text-label text-content-subtle transition-[background-color,border-color,color] duration-fast hover:bg-surface-subtle hover:text-content md:w-64 md:justify-between md:border-outline/80 md:bg-surface-subtle md:px-2.5 md:hover:border-brand/40 md:hover:bg-surface lg:w-80'
      }
    >
      <span className="flex min-w-0 items-center gap-2">
        <Search className="h-[18px] w-[18px] shrink-0 text-content-subtle" strokeWidth={1.75} aria-hidden="true" />
        <span className={isMerchant ? 'hidden truncate min-[1001px]:inline' : 'hidden truncate md:inline'}>
          {props.searchPlaceholder ?? '全局搜索…'}
        </span>
      </span>
      <kbd
        className={
          isMerchant
            ? 'hidden shrink-0 rounded-xs border border-outline/70 bg-surface-subtle px-1.5 py-0.5 font-mono text-label leading-none text-content-muted min-[1001px]:inline'
            : 'hidden shrink-0 rounded-xs border border-outline/70 bg-surface-subtle px-1.5 py-0.5 font-mono text-label leading-none text-content-muted md:inline'
        }
      >
        {shortcutLabel}
      </kbd>
    </button>
  ) : null;

  if (isMerchant) {
    return (
      <header className="z-20 flex h-[58px] shrink-0 items-center gap-4 merchant-header pr-2 max-[600px]:h-[50px] max-[600px]:gap-1 max-[600px]:pr-1.5 min-[601px]:pr-4">
        <div
          className={`flex shrink-0 items-center justify-between gap-2 pl-0 max-[600px]:pl-1.5 ${
            props.collapsed ? 'min-[601px]:w-[78px] min-[601px]:justify-center min-[601px]:px-0' : 'min-[601px]:w-[194px] min-[601px]:pl-5 min-[601px]:pr-3'
          }`}
        >
          {props.identity}
        </div>
        <div className="flex min-w-0 items-center gap-1.5">{props.leading}</div>
        <div className="ml-auto flex min-w-0 shrink-0 items-center gap-1 min-[601px]:gap-2.5">
          {searchButton}
          {props.trailing}
        </div>
      </header>
    );
  }

  return (
    <header className="z-20 flex h-14 shrink-0 items-center gap-4 border-b border-outline/70 bg-surface px-5">
      <div className="flex shrink-0 items-center gap-2.5">{props.identity}</div>
      {props.leading ? <div className="flex min-w-0 items-center gap-2">{props.leading}</div> : null}
      {searchButton}
      <div className="ml-auto flex min-w-0 shrink-0 items-center gap-2">{props.trailing}</div>
    </header>
  );
}
