import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { merchantFetch } from '../api-client';
import { SettingsDesktopPage } from './SettingsDesktopPage';

vi.mock('../api-client', () => ({ merchantFetch: vi.fn() }));
vi.mock('../session/merchant-session', () => ({
  useMerchantSession: () => ({ user: { role: 'tenant_owner' } }),
}));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

function show(active: boolean, bound = false) {
  vi.mocked(merchantFetch).mockResolvedValueOnce({
    subscriptionActive: active,
    quota: { usedSocialAccounts: 0, maxSocialAccounts: 3, maxDesktopNodes: 2 },
    onlineCount: 0,
    devices: bound ? [{ id: 'front', deviceName: '前台电脑', slots: [], slotCount: 0, online: false }] : [],
  }).mockResolvedValueOnce([]);
  render(<MemoryRouter><SettingsDesktopPage /></MemoryRouter>);
}

it('无订阅时保留套餐入口，不展示配对操作', async () => {
  show(false);
  expect(await screen.findByText('暂无有效订阅')).toBeTruthy();
  expect(screen.getByText('查看订阅套餐')).toBeTruthy();
  expect(screen.queryByText('获取配对码')).toBeNull();
});

it('有效订阅尚未绑定电脑时只显示首次配对入口', async () => {
  show(true);
  expect(await screen.findByText('获取配对码')).toBeTruthy();
  expect(screen.queryByText('绑定新电脑')).toBeNull();
});

it('已绑定但暂无账号时可切回电脑列表', async () => {
  show(true, true);
  fireEvent.click(await screen.findByText('按平台账号'));
  expect(screen.getByText('还没有平台账号')).toBeTruthy();
  fireEvent.click(screen.getByText('查看电脑'));
  expect(screen.getByText('前台电脑')).toBeTruthy();
});

it('订阅失效时仍能排查已绑定电脑', async () => {
  show(false, true);
  expect(await screen.findByText('排查离线')).toBeTruthy();
  expect(screen.queryByText('绑定新电脑')).toBeNull();
});

it('离线排查只展示一次电脑名称，重新检查后反馈结果', async () => {
  show(false, true);
  fireEvent.click(await screen.findByText('排查离线'));
  const dialog = screen.getByRole('dialog');
  expect(dialog.textContent?.match(/前台电脑/g)).toHaveLength(1);
  expect(dialog.textContent).toContain('检查网络');
  vi.mocked(merchantFetch).mockResolvedValueOnce({
    subscriptionActive: false, quota: {},
    devices: [{ id: 'front', deviceName: '前台电脑', slots: [], slotCount: 0, online: false }],
  }).mockResolvedValueOnce([]);
  fireEvent.click(screen.getByText('重新检查'));
  expect(await screen.findByText(/电脑仍离线/)).toBeTruthy();
});
