import { useEffect, useRef } from 'react';

export const BADGE_TONE_CLS = {
  orange: 'bg-warning-subtle text-warning',
  blue: 'bg-surface-selected text-brand-action',
  gray: 'bg-surface-subtle text-content-muted',
  red: 'bg-danger-subtle text-danger',
} as const;

export function readStoredCollapsed(storageKey: string | undefined): boolean {
  if (!storageKey) return false;
  try {
    return globalThis.localStorage?.getItem(storageKey) === '1';
  } catch {
    return false;
  }
}

export function writeStoredCollapsed(storageKey: string | undefined, collapsed: boolean): void {
  if (!storageKey) return;
  try {
    globalThis.localStorage?.setItem(storageKey, collapsed ? '1' : '0');
  } catch {
    // 隐私模式或存储受限时优雅降级
  }
}

export function isNavItemActive(activePath: string, itemPath: string): boolean {
  return activePath === itemPath || activePath.startsWith(`${itemPath}/`);
}

export function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest('[contenteditable="true"], [contenteditable=""]'));
}

/** 全局搜索快捷键 ⌘K / Ctrl+K：输入态或弹层打开时跳过，防止冲突 */
export function useSearchShortcut(onTrigger: (() => void) | undefined): void {
  const ref = useRef(onTrigger);
  ref.current = onTrigger;
  const enabled = Boolean(onTrigger);

  useEffect(() => {
    if (!enabled) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'k') return;
      if (isEditableTarget(event.target)) return;
      if (document.querySelector('[role="dialog"]')) return;
      event.preventDefault();
      ref.current?.();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [enabled]);
}
