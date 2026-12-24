import { renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useContextSync } from './context-boundary';

afterEach(() => {
  document.documentElement.style.visibility = '';
  vi.restoreAllMocks();
});

function setDocumentHidden(hidden: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
}

it('页签回到前台时立即恢复可见，不等待会话刷新结束', async () => {
  let finishRefresh: (() => void) | undefined;
  const refresh = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finishRefresh = resolve;
      }),
  );
  const { unmount } = renderHook(() => useContextSync(true, refresh));

  document.documentElement.style.visibility = 'hidden';
  setDocumentHidden(false);
  document.dispatchEvent(new Event('visibilitychange'));

  expect(document.documentElement.style.visibility).toBe('');
  expect(refresh).toHaveBeenCalledTimes(1);
  finishRefresh?.();
  unmount();
});

it('页签进入后台时保持页面可见', () => {
  const refresh = vi.fn(async () => undefined);
  const { unmount } = renderHook(() => useContextSync(true, refresh));

  setDocumentHidden(true);
  document.dispatchEvent(new Event('visibilitychange'));

  expect(document.documentElement.style.visibility).toBe('');
  expect(refresh).not.toHaveBeenCalled();
  unmount();
});
