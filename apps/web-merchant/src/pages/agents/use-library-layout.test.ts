// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { useLibraryLayout } from './use-library-layout.js';

it('技能与连接器视图按账号、企业隔离，返回后恢复偏好', () => {
  const view = renderHook(({ scope, tab }: { scope: string; tab: 'skills' | 'connectors' }) =>
    useLibraryLayout(scope, tab), { initialProps: { scope: 'a:u', tab: 'skills' as 'skills' | 'connectors' } });
  try {
    act(() => view.result.current[1]('rows'));
    view.rerender({ scope: 'a:u', tab: 'connectors' });
    expect(view.result.current[0]).toBe('cards');
    view.rerender({ scope: 'b:u', tab: 'skills' });
    expect(view.result.current[0]).toBe('cards');
    view.rerender({ scope: 'a:u', tab: 'skills' });
    expect(view.result.current[0]).toBe('rows');
  } finally {
    view.unmount();
    localStorage.removeItem('ls:layout:a:u:skills');
  }
});
