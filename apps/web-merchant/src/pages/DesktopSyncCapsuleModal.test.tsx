// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { DesktopSyncCapsuleModal } from './DesktopSyncCapsuleModal';

vi.mock('../api-client', () => ({
  merchantFetch: vi.fn().mockResolvedValue({ executionId: 'aldg_1', batchId: 'dsync_1', status: 'SYNCING' }),
}));

describe('DesktopSyncCapsuleModal (922)', () => {
  it('未绑定状态展示连接引导胶囊并在居中弹窗中呈现指引', () => {
    const onGoSettings = vi.fn();
    render(
      <DesktopSyncCapsuleModal
        overview={{ planCode: 'TRIAL', devices: [], recentBatches: [] }}
        onGoDesktopSettings={onGoSettings}
        onSyncTriggered={vi.fn()}
      />,
    );

    const btn = screen.getByRole('button', { name: /打开桌面素材箱详情/ });
    expect(btn.textContent).toContain('连接桌面素材箱');
    fireEvent.click(btn);
    expect(screen.getByText('桌面素材箱与本机同步')).toBeTruthy();
    expect(screen.getByText(/尚未绑定门店桌面助手/)).toBeTruthy();
  });

  it('在线设备与目录可触发远程立即同步', () => {
    render(
      <DesktopSyncCapsuleModal
        overview={{
          planCode: 'PRO',
          devices: [
            {
              deviceId: 'ddev_01',
              deviceName: '前厅收银台 Mac',
              storeName: '总店',
              online: true,
              paused: false,
              appVersion: '0.2.0',
              folders: [
                {
                  folderId: 'dfld_01',
                  displayName: '灵枢素材箱',
                  locationHint: '电脑桌面 → 灵枢素材箱',
                  storeName: '总店',
                  autoWatchEffective: true,
                  status: 'ACTIVE',
                  lastSyncAt: null,
                },
              ],
            },
          ],
          recentBatches: [],
        }}
        onGoDesktopSettings={vi.fn()}
        onSyncTriggered={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /打开桌面素材箱详情/ }));
    expect(screen.getByText('前厅收银台 Mac')).toBeTruthy();
    expect(screen.getByText('灵枢素材箱')).toBeTruthy();
    expect(screen.getByRole('button', { name: '立即同步' })).toBeTruthy();
  });
});
