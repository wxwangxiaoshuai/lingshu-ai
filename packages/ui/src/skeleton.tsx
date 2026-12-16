import { cn } from './utils/cn.js';

/** 骨架占位块：用于列表 / 卡片加载态；对读屏隐藏，容器负责 aria-busy */
export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden="true" className={cn('rounded-sm bg-surface-subtle motion-safe:animate-pulse', className)} />;
}
