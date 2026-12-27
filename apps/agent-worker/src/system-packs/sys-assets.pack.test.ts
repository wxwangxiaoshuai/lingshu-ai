import { describe, expect, it } from 'vitest';
import { IdFactory, type DesktopAssetFolderId, type TenantContext } from '@lingshu/shared';
import type { AsyncHandsDispatchMarker } from '@lingshu/agent-runtime';
import { createSysAssetsPack, type DesktopAssetSyncDispatchPort } from './sys-assets.pack.js';

describe('sys_assets_sync_desktop (P1-3 folderId propagation)', () => {
  it('自然语言触发未显式指定 folderId 时，SYNCING 卡片 props 仍携带解析后的 folderId 以支持失败重试', async () => {
    const resolvedFolderId = IdFactory.desktopAssetFolder();
    const resolvedBatchId = IdFactory.desktopAssetSyncBatch();
    const mockDispatchPort: DesktopAssetSyncDispatchPort = {
      async dispatchFolderSync() {
        return {
          dispatched: true,
          desktopExecutionId: 'dexec_01',
          batchId: resolvedBatchId,
          folderId: resolvedFolderId,
          deviceName: '收银台 Mac',
          folderName: '灵枢素材箱',
        };
      },
    };

    const pack = createSysAssetsPack({} as never, {} as never, mockDispatchPort);
    const tool = pack.tools.find((t) => t.name === 'sys_assets_sync_desktop')!;
    const ctx: TenantContext = {
      traceId: IdFactory.trace(),
      tenantId: IdFactory.tenant(),
      userId: IdFactory.user(),
      role: 'tenant_owner',
    };

    const result = (await tool.execute(
      ctx,
      { understandMode: 'LATEST_20' },
      new AbortController().signal,
      { executionId: IdFactory.agentLedgerEntry(), turnId: IdFactory.agentTurn() },
    )) as AsyncHandsDispatchMarker;

    expect(result.__asyncDispatched).toBe(true);
    expect(result.a2uiCard && 'updateComponents' in result.a2uiCard).toBe(true);
    const cardComponent =
      result.a2uiCard && 'updateComponents' in result.a2uiCard
        ? result.a2uiCard.updateComponents.components[0]
        : undefined;
    expect(cardComponent?.component).toBe('desktop_asset_sync_card');
    expect((cardComponent?.props as { folderId?: DesktopAssetFolderId })?.folderId).toBe(resolvedFolderId);
  });
});
