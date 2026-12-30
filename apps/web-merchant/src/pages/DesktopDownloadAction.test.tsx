import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { DesktopReleaseLatestDto } from '@lingshu/shared';
import { DesktopDownloadAction } from './DesktopDownloadAction';
import { detectPreferredDesktopTarget, formatInstallerSize } from './desktop-release';

const MOCK_RELEASE: DesktopReleaseLatestDto = {
  available: true,
  baseUrl: 'https://cdn.cyjhub.com/desktop-releases',
  manifest: {
    version: '0.1.0',
    publishedAt: '2026-12-30T12:00:00.000Z',
    artifacts: [
      {
        target: 'macos-arm64',
        label: 'macOS（Apple 芯片）',
        fileName: 'ChangYingJia-0.1.0-arm64.dmg',
        downloadUrl: 'https://cdn.cyjhub.com/desktop-releases/v0.1.0/ChangYingJia-0.1.0-arm64.dmg',
        sizeBytes: 104_857_600,
        sha256: 'a'.repeat(64),
      },
      {
        target: 'windows-x64',
        label: 'Windows（64 位）',
        fileName: 'ChangYingJia-0.1.0-x64.exe',
        downloadUrl: 'https://cdn.cyjhub.com/desktop-releases/v0.1.0/ChangYingJia-0.1.0-x64.exe',
        sizeBytes: 98_566_144,
        sha256: 'b'.repeat(64),
      },
    ],
  },
};

afterEach(() => {
  cleanup();
});

describe('desktop-release utils & DesktopDownloadAction', () => {
  it('按 UA 准确识别 Windows 与 macOS 推荐架构并格式化体积', () => {
    expect(detectPreferredDesktopTarget('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Win32')).toBe('windows-x64');
    expect(detectPreferredDesktopTarget('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 'MacIntel')).toBe('macos-arm64');
    expect(formatInstallerSize(104_857_600)).toBe('100.0 MB');
  });

  it('toolbar 形态在清单可用时渲染下载与切换其他系统按钮', () => {
    render(<DesktopDownloadAction release={MOCK_RELEASE} variant="toolbar" />);
    expect(screen.getByRole('button', { name: /下载桌面端/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /更多系统版本与复制下载链接/ })).toBeTruthy();
  });

  it('inline-guide 形态点击下载后展示未签名首次打开信任指引', () => {
    render(<DesktopDownloadAction release={MOCK_RELEASE} variant="inline-guide" />);
    expect(screen.getByText('还没安装畅营家桌面端？')).toBeTruthy();
    expect(screen.getByText(/最新版本 v0\.1\.0/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /下载 / }));
    expect(screen.getByRole('status').textContent).toMatch(/首次打开|首次安装/);
  });

  it('清单不可用时温和降级为禁用态安装包准备中', () => {
    render(
      <DesktopDownloadAction
        release={{
          available: false,
          baseUrl: 'https://cdn.cyjhub.com/desktop-releases',
          manifest: null,
          unavailableReason: '安装包正在发布准备中',
        }}
        variant="toolbar"
      />,
    );
    const btn = screen.getByRole('button', { name: /安装包准备中/ });
    expect((btn as HTMLButtonElement).disabled).toBe(true);
  });
});
