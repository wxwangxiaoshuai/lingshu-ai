import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

const customTwMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      // 显式注册自定义字号与控件尺寸 Token，防止 tailwind-merge 漏合并或误判颜色类
      'font-size': [{ text: ['label', 'caption', 'body', 'section', 'heading', 'metric', 'auth-note', 'viral-tab', 'viral-section', 'viral-kpi', 'viral-modal'] }],
      h: [{ h: ['control-sm', 'control-md', 'control-lg', 'control-auth', 'control-viral', 'control-viral-cta', 'control-viral-select', 'control-viral-footer', 'control-viral-feed', 'viral-tab-bar'] }],
      size: [{ size: ['control-sm', 'control-md', 'control-lg', 'control-auth'] }],
    },
  },
});

/** 样式合并函数：去重 Tailwind 冲突类（完整兼容自定义字号与控件高度 Token） */
export function cn(...inputs: ClassValue[]): string {
  return customTwMerge(clsx(inputs));
}
