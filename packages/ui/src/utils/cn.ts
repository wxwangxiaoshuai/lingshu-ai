import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

const customTwMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      h: [{ h: ['control-sm', 'control-md', 'control-lg', 'control-auth'] }],
    },
  },
});

/** 样式合并函数：去重 Tailwind 冲突类（含自定义控件高度 Token） */
export function cn(...inputs: ClassValue[]): string {
  return customTwMerge(clsx(inputs));
}
