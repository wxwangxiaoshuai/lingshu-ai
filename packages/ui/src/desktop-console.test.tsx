import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DesktopAction } from './desktop-art.js';
import { DesktopIdentity, DesktopRemoveMenu, DesktopRunState, DesktopWorkspace } from './desktop-console.js';

afterEach(cleanup);

function Workspace({ dragging = false }: { dragging?: boolean }) {
  const [value, onChange] = useState<'accounts' | 'assets'>('assets');
  return <DesktopWorkspace value={value} onChange={onChange} accountCount={1} dragging={dragging}
    header={<DesktopIdentity tenant="晨曦咖啡" store="晨曦咖啡（河西店）" />} capacity="素材库空间"
    assets="选择文件" accounts="添加账号" queue="队列中有 2 个文件" />;
}

describe('桌面执行端', () => {
  it('键盘切换只替换正文，门店和同步进度常驻', async () => {
    render(<Workspace />);
    const assets = screen.getByRole('tab', { name: '素材投递' });
    assets.focus();
    expect(screen.getByRole('heading', { name: '晨曦咖啡' })).toBeTruthy();
    expect(screen.getByText('河西店')).toBeTruthy();
    expect(screen.getByRole('tabpanel').textContent).toBe('选择文件');
    fireEvent.keyDown(assets, { key: 'ArrowDown' });
    await waitFor(() => expect(screen.getByRole('tabpanel').textContent).toBe('添加账号'));
    expect(screen.getByRole('tab', { name: '平台账号' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText('队列中有 2 个文件')).toBeTruthy();
    expect(screen.getByText('登录凭据仅存本机')).toBeTruthy();
  });

  it('拖入时显示清晰的全窗提示', () => {
    render(<Workspace dragging />);
    expect(screen.getByRole('status').textContent).toContain('松开即可投递素材');
  });

  it('文件选择支持多选并且每批只回调一次', () => {
    const onPick = vi.fn();
    const { container } = render(<DesktopAction title="素材投递" hint="选择图片" kind="assets" onPick={onPick} />);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const picker = vi.spyOn(input, 'click');
    fireEvent.click(screen.getByRole('button', { name: '选择文件' }));
    expect(picker).toHaveBeenCalledOnce();
    expect(input.multiple).toBe(true);
    const files = [new File([], 'a.jpg'), new File([], 'b.mp4')];
    fireEvent.change(input, { target: { files } });
    expect(onPick).toHaveBeenCalledWith(files);
    expect(onPick).toHaveBeenCalledOnce();
  });

  it('账号入口离线时禁用，恢复后可以添加', () => {
    const onAdd = vi.fn();
    const action = (disabled: boolean) => <DesktopAction kind="accounts" compact title="平台账号" hint="本机"
      onAdd={onAdd} disabled={disabled} />;
    const { rerender } = render(action(true));
    const button = screen.getByRole('button', { name: '添加账号' });
    fireEvent.click(button);
    expect(onAdd).not.toHaveBeenCalled();
    rerender(action(false));
    fireEvent.click(button);
    expect(onAdd).toHaveBeenCalledOnce();
  });

  it('危险操作支持键盘取消并把焦点归还到菜单按钮', async () => {
    const onConfirm = vi.fn();
    render(<DesktopRemoveMenu name="总店" action="解除授权" title="解除文件夹授权？"
      description="保留本机文件。" onConfirm={onConfirm} />);
    const menu = screen.getByRole('button', { name: '更多操作 总店' });
    menu.focus();
    fireEvent.keyDown(menu, { key: 'Enter' });
    fireEvent.click(await screen.findByRole('menuitem'));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('总店');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(menu));
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it.each([
    [true, false, 0, false, '在线接单中'],
    [true, false, 1, false, '执行中 · 1 个任务'],
    [true, false, 1, true, '等待验证'],
    [true, true, 1, false, '已暂停接单'],
    [false, true, 0, false, '离线重连中'],
  ] as const)('状态 %s / %s / %i / %s 显示 %s', (connected, paused, running, needsHuman, label) => {
    const onToggle = vi.fn();
    render(<DesktopRunState {...{ connected, paused, running, needsHuman, onToggle }} pending={false} />);
    expect(screen.getByRole('status').textContent).toBe(label);
    fireEvent.click(screen.getByRole('button', { name: paused ? '恢复接单' : '暂停接单' }));
    expect(onToggle).toHaveBeenCalledOnce();
  });
});
