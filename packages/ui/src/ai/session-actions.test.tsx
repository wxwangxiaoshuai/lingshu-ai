import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { SessionListItem } from './workbench-primitives.js';

afterEach(cleanup);

it('键盘打开会话菜单，选中当前权限，运行中禁止删除且切换可见性不跳转会话', async () => {
  const onSelect = vi.fn();
  const onVisibility = vi.fn();
  render(
    <SessionListItem title="经营日报" active hasActiveRun onSelect={onSelect}
      menu={{
        visibility: 'PRIVATE',
        options: [{ value: 'PRIVATE', label: '仅自己可见' }, { value: 'TENANT_SHARED', label: '团队共享' }],
        onVisibility,
        onRename: vi.fn(),
        onArchive: vi.fn(),
        onDelete: vi.fn(),
      }} />,
  );
  expect(screen.getByTitle('经营日报').getAttribute('aria-current')).toBe('true');
  fireEvent.keyDown(screen.getByRole('button', { name: '管理会话 经营日报' }), { key: 'Enter' });
  const checked = await screen.findByRole('menuitemradio', { name: '仅自己可见' });
  expect(checked.getAttribute('aria-checked')).toBe('true');
  expect(screen.getByRole('menuitem', { name: '删除会话' }).getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(screen.getByRole('menuitemradio', { name: '团队共享' }));
  expect(onVisibility).toHaveBeenCalledWith('TENANT_SHARED');
  expect(onSelect).not.toHaveBeenCalled();
});
