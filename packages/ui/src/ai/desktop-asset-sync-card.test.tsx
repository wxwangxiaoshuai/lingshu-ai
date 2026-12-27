// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { IdFactory } from '@lingshu/shared';
import { LiquidActionProvider } from './liquid-action-button.js';
import { DesktopAssetSyncCard } from './desktop-asset-sync-card.js';

describe('DesktopAssetSyncCard (922)', () => {
  it('COMPLETED 态展示统计、预览项并触发 AGENT_CONTINUE 与 INSPECT_NAV', () => {
    const onAgentContinue = vi.fn().mockResolvedValue(undefined);
    const onSafeNavigate = vi.fn();
    const assetId = IdFactory.asset();

    render(
      <LiquidActionProvider
        surfaceId="sfc_test01"
        catalogId="lingshu.business"
        adapter={{ onAgentContinue, onSafeNavigate }}
      >
        <DesktopAssetSyncCard
          batchId={IdFactory.desktopAssetSyncBatch()}
          state="COMPLETED"
          deviceName="收银台 Mac"
          folderName="灵枢素材箱"
          stats={{ uploaded: 3, dedupSkipped: 1, filterSkipped: 0, quotaBlocked: 0, complianceBlocked: 0 }}
          previewAssets={[{ assetId, title: '门店招牌菜.jpg', mediaType: 'IMAGE', light: 'PASS' }]}
          passAssetIds={[assetId]}
          summaryZh="本次成功入库 3 份实拍素材"
        />
      </LiquidActionProvider>,
    );

    expect(screen.getByText('桌面素材同步 · 灵枢素材箱')).toBeTruthy();
    expect(screen.getByText('门店招牌菜.jpg')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '用这批新图写追爆' }));
    expect(onAgentContinue).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '前往素材库查看' }));
    expect(onSafeNavigate).toHaveBeenCalledWith('/assets?source=DESKTOP_SYNC');
  });

  it('OFFLINE_GUIDANCE 与 FAILED 态呈现对应恢复按钮', () => {
    const triggerSync = vi.fn().mockResolvedValue({});
    const { rerender } = render(
      <LiquidActionProvider
        surfaceId="sfc_test02"
        catalogId="lingshu.business"
        adapter={{ directApiHandlers: { 'desktop.trigger_folder_sync': triggerSync } }}
      >
        <DesktopAssetSyncCard
          state="OFFLINE_GUIDANCE"
          previewAssets={[]}
          passAssetIds={[]}
          summaryZh="电脑当前离线"
          guidanceActionPath="/settings/desktop"
        />
      </LiquidActionProvider>,
    );
    expect(screen.getByRole('button', { name: '查看桌面端绑定与授权' })).toBeTruthy();

    rerender(
      <LiquidActionProvider
        surfaceId="sfc_test02"
        catalogId="lingshu.business"
        adapter={{ directApiHandlers: { 'desktop.trigger_folder_sync': triggerSync } }}
      >
        <DesktopAssetSyncCard
          state="FAILED"
          folderId={IdFactory.desktopAssetFolder()}
          previewAssets={[]}
          passAssetIds={[]}
          summaryZh="同步超时"
        />
      </LiquidActionProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: '重新触发同步' }));
    expect(triggerSync).toHaveBeenCalledTimes(1);
  });
});
