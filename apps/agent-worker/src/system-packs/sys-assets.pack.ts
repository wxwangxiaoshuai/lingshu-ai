import { z } from 'zod';
import {
  AssetIdSchema,
  AssetListSchema,
  AssetPickerCardSchema,
  AssetUnderstandCardSchema,
  DesktopAssetFolderIdSchema,
  DesktopAssetSyncCardPropsSchema,
  DesktopSyncUnderstandModeSchema,
  IdFactory,
  StoreIdSchema,
  type A2UIV1Message,
  type DesktopAssetFolderId,
  type DesktopAssetSyncBatchId,
  type DesktopSyncUnderstandMode,
  type StoreId,
  type TenantContext,
} from '@lingshu/shared';
import type {
  AsyncHandsDispatchMarker,
  SystemCapabilityPack,
  ToolA2uiResultMarker,
  ToolSpec,
} from '@lingshu/agent-runtime';
import type { createAssetDistribution, createAssetService } from '@lingshu/core-domains/assets';
import { buildDeepLinkNavSurfaceMessage } from './sys-nav.pack.js';

export interface DesktopAssetSyncDispatchPort {
  dispatchFolderSync(
    ctx: TenantContext,
    input: {
      readonly executionId: string;
      readonly turnId: string;
      readonly folderId?: DesktopAssetFolderId;
      readonly storeId?: StoreId;
      readonly understandMode: DesktopSyncUnderstandMode;
    },
  ): Promise<
    | {
        readonly dispatched: true;
        readonly desktopExecutionId: string;
        readonly batchId: DesktopAssetSyncBatchId;
        readonly folderId: DesktopAssetFolderId;
        readonly deviceName: string;
        readonly folderName: string;
      }
    | { readonly dispatched: false; readonly reasonZh: string }
  >;
}

const searchParams = AssetListSchema.pick({
  q: true,
  mediaType: true,
  shotRole: true,
  aspectRatio: true,
  anchorSlot: true,
  storeId: true,
})
  .extend({ anchors: z.boolean().optional(), understandAssetId: AssetIdSchema.optional() })
  .strict();

const syncDesktopParams = z
  .object({
    folderId: DesktopAssetFolderIdSchema.optional(),
    storeId: StoreIdSchema.optional(),
    understandMode: DesktopSyncUnderstandModeSchema.default('LATEST_20'),
  })
  .strict();

function buildSyncCardSurface(props: z.input<typeof DesktopAssetSyncCardPropsSchema>): A2UIV1Message {
  return {
    version: '1.0',
    updateComponents: {
      surfaceId: IdFactory.surface(),
      components: [
        {
          id: 'desktop_asset_sync',
          component: 'desktop_asset_sync_card',
          props: DesktopAssetSyncCardPropsSchema.parse(props),
        },
      ],
    },
  };
}

export function createSysAssetsPack(
  port: ReturnType<typeof createAssetDistribution>,
  service: ReturnType<typeof createAssetService>,
  desktopSyncPort?: DesktopAssetSyncDispatchPort,
): SystemCapabilityPack {
  const searchTool: ToolSpec<typeof searchParams> = {
    name: 'sys_assets_search',
    displayName: '从素材库选取',
    description:
      '按关键词、媒体类型或镜头角色搜索可用素材，查询品牌锚点缺口，或传 understandAssetId 查看素材理解进度并由商家确认补全。',
    parameters: searchParams,
    requiredPermission: 'workspace.chat',
    executionMode: 'SYNC',
    isReadOnly: true,
    timeoutMs: 5000,
    retryable: true,
    async execute(ctx, { anchors, understandAssetId, ...filters }): Promise<ToolA2uiResultMarker> {
      if (understandAssetId) {
        const { id, revision, title, analysis, light, status } = await service.detail(ctx, understandAssetId);
        if (status !== 'ACTIVE') return { data: { status }, __a2uiSurfaces: [] };
        const props = AssetUnderstandCardSchema.parse({ id, revision, title, analysis, light });
        return {
          data: props,
          __a2uiSurfaces: [
            {
              version: '1.0',
              updateComponents: {
                surfaceId: IdFactory.surface(),
                components: [{ id: 'asset_understand', component: 'asset_understand_card', props }],
              },
            },
          ],
        };
      }
      if (anchors) {
        const slots = await port.getBrandAnchors(ctx.tenantId, ctx, filters.storeId);
        const missing = slots.filter((row) => !row.assetId).map((row) => row.slot);
        return {
          data: { slots, missing },
          __a2uiSurfaces: [
            buildDeepLinkNavSurfaceMessage({
              pageKey: 'assets_anchors',
              pageTitle: '品牌视觉锚点',
              reason: missing.length ? '部分品牌锚点尚未就绪' : '查看品牌视觉锚点',
              routePath: '/assets?view=anchors',
              ctaLabel: '查看锚点',
            }),
          ],
        };
      }
      const result = await port.searchAssetsForAgent(
        ctx.tenantId,
        ctx,
        AssetListSchema.parse({ ...filters, limit: 3 }),
        { passOnly: true },
      );
      const items = result.items.map(({ assetId, title, mediaType, light, aspectRatio, durationMs, leads }) => ({
        assetId,
        title,
        mediaType,
        light: light === 'WARNING' ? ('WARNING' as const) : ('PASS' as const),
        aspectRatio,
        durationMs,
        leads,
      }));
      const surface: A2UIV1Message = items.length
        ? {
            version: '1.0',
            updateComponents: {
              surfaceId: IdFactory.surface(),
              components: [{ id: 'asset_picker', component: 'asset_picker_card', props: AssetPickerCardSchema.parse({ items }) }],
            },
          }
        : buildDeepLinkNavSurfaceMessage({
            pageKey: 'assets_library',
            pageTitle: '素材库',
            reason: '暂无匹配且已通过合规体检的素材',
            routePath: '/assets',
            ctaLabel: '前往素材库',
          });
      return { data: { items, keywordOnly: result.keywordOnly }, __a2uiSurfaces: [surface] };
    },
  };

  const syncDesktopTool: ToolSpec<typeof syncDesktopParams> = {
    name: 'sys_assets_sync_desktop',
    displayName: '同步电脑本地素材目录',
    description:
      '通知商家已绑定的在线畅营家桌面端，对其已授权白名单本地素材目录执行增量去重同步入 932 素材库（严禁传递本地路径）。',
    parameters: syncDesktopParams,
    requiredPermission: 'workspace.chat',
    executionMode: 'ASYNC_HANDS',
    isReadOnly: false,
    timeoutMs: 15_000,
    retryable: false,
    async execute(ctx, args, _signal, execCtx): Promise<ToolA2uiResultMarker | AsyncHandsDispatchMarker> {
      if (!desktopSyncPort) {
        const card = buildSyncCardSurface({
          state: 'OFFLINE_GUIDANCE',
          summaryZh: '桌面端同步网关尚未开启，请前往桌面端设置检查绑定状态。',
          guidanceActionPath: '/settings/desktop',
        });
        return { data: { dispatched: false }, __a2uiSurfaces: [card] };
      }
      const executionId = execCtx?.executionId ?? IdFactory.agentLedgerEntry();
      const turnId = execCtx?.turnId ?? IdFactory.agentTurn();
      const res = await desktopSyncPort.dispatchFolderSync(ctx, {
        executionId,
        turnId,
        folderId: args.folderId,
        storeId: args.storeId,
        understandMode: args.understandMode,
      });
      if (!res.dispatched) {
        const card = buildSyncCardSurface({
          state: 'OFFLINE_GUIDANCE',
          summaryZh: res.reasonZh,
          guidanceActionPath: '/settings/desktop',
        });
        return { data: { dispatched: false, reasonZh: res.reasonZh }, __a2uiSurfaces: [card] };
      }
      const card = buildSyncCardSurface({
        state: 'SYNCING',
        executionId,
        batchId: res.batchId,
        deviceName: res.deviceName,
        folderName: res.folderName,
        folderId: res.folderId,
        summaryZh: `正在从「${res.deviceName}」的「${res.folderName}」增量同步门店实拍，完成后将原地更新结果。`,
      });
      return {
        __asyncDispatched: true,
        externalJobId: res.desktopExecutionId,
        billingHoldId: null,
        timeoutMs: 15 * 60_000,
        a2uiCard: card,
      };
    },
  };

  return {
    packCode: 'sys_assets',
    displayName: '素材库',
    description: '查找商家图片、音视频与品牌视觉锚点，并支持触发已绑定电脑的授权素材目录增量同步',
    executionMode: 'async_hands',
    preload: false,
    requiredPermissions: ['workspace.chat'],
    minPlanCode: 'TRIAL',
    usageGuide: '创作前选取已通过体检的商家素材；当商家提到把电脑里新拍的图/视频同步进来时调用 sys_assets_sync_desktop。',
    tools: [searchTool, syncDesktopTool],
  };
}
