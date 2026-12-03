import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

/** shadcn/ui 标准样式合并函数：去重 Tailwind 冲突类并保留语义 Token */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
