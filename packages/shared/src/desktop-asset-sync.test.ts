import { describe, expect, it } from 'vitest';
import {
  A2UI_BUSINESS_COMPONENTS,
  A2UI_DIRECT_API_KEYS,
  AssetSourceSchema,
  DesktopAssetFolderIdSchema,
  DesktopAssetSyncBatchIdSchema,
  DesktopAssetSyncCardPropsSchema,
  DesktopFolderSyncDispatchArgsSchema,
  DesktopPreprocessBinStatusSchema,
  DesktopPreprocessStageSchema,
  DraftChatPayloadSchema,
  IdFactory,
  OverlengthVideoDecisionSchema,
  PreprocessPreferencesSchema,
  ProactiveBriefPropsSchema,
  RedisKeys,
  validateA2UIMessage,
  type TenantId,
} from './index.js';

describe('922 桌面素材同步共享契约（SSOT）', () => {
  it('Branded ID 与 RedisKeys 前缀规范正确', () => {
    const folderId = IdFactory.desktopAssetFolder();
    const batchId = IdFactory.desktopAssetSyncBatch();
    expect(DesktopAssetFolderIdSchema.parse(folderId)).toBe(folderId);
    expect(DesktopAssetSyncBatchIdSchema.parse(batchId)).toBe(batchId);
    expect(AssetSourceSchema.parse('DESKTOP_SYNC')).toBe('DESKTOP_SYNC');

    const tenantId = 'tn_demo001' as TenantId;
    expect(RedisKeys.desktopAssetSyncAgg(tenantId, 'st_01')).toBe('ls:tn_demo001:desktop-sync:agg:st_01');
    expect(RedisKeys.desktopAssetSyncBriefDaily(tenantId, 'st_01', '20261227')).toBe(
      'ls:tn_demo001:desktop-sync:brief-daily:st_01:20261227',
    );
  });

  it('WSS folder.sync 载荷严格禁止路径等未知字段', () => {
    const valid = DesktopFolderSyncDispatchArgsSchema.safeParse({
      actionScope: 'DEVICE_LOCAL',
      actionCode: 'folder.sync',
      batchId: IdFactory.desktopAssetSyncBatch(),
      folderId: IdFactory.desktopAssetFolder(),
      understandMode: 'LATEST_20',
      triggerSource: 'AGENT_CHAT',
    });
    expect(valid.success).toBe(true);

    const withPath = DesktopFolderSyncDispatchArgsSchema.safeParse({
      actionScope: 'DEVICE_LOCAL',
      actionCode: 'folder.sync',
      batchId: IdFactory.desktopAssetSyncBatch(),
      folderId: null,
      triggerSource: 'WEB_REMOTE',
      path: '/Users/boss/Desktop',
    });
    expect(withPath.success).toBe(false);
  });

  it('A2UI desktop_asset_sync_card 与 ProactiveBrief 最小扩展校验通过', () => {
    expect(A2UI_BUSINESS_COMPONENTS).toContain('desktop_asset_sync_card');
    expect(A2UI_DIRECT_API_KEYS).toContain('desktop.trigger_folder_sync');

    const props = DesktopAssetSyncCardPropsSchema.parse({
      batchId: IdFactory.desktopAssetSyncBatch(),
      executionId: 'aldg_test001',
      state: 'COMPLETED',
      deviceName: '前厅收银台 Mac',
      folderName: '灵枢素材箱',
      stats: { uploaded: 5, dedupSkipped: 2, filterSkipped: 0, quotaBlocked: 0, complianceBlocked: 0 },
      previewAssets: [],
      passAssetIds: [],
      summaryZh: '已同步 5 份新实拍素材进入创意素材库',
    });
    expect(props.state).toBe('COMPLETED');

    const msgRes = validateA2UIMessage(
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 'sfc_test01',
          components: [{ id: 'card_1', component: 'desktop_asset_sync_card', props }],
        },
      },
      { allowServerBusinessCatalog: true },
    );
    expect(msgRes.ok).toBe(true);

    const draft = DraftChatPayloadSchema.parse({
      broadcastId: 'pbc_001',
      briefTitle: '新同步实拍扩客机会',
      briefSummary: '摘要',
      draftPrompt: '请基于刚同步的实拍起草小红书内容',
    });
    expect(draft.draftPrompt).toContain('小红书');

    const brief = ProactiveBriefPropsSchema.parse({
      broadcastKind: 'BRIEF',
      title: '门店新实拍已入库',
      timestampLabel: '10:30',
      allowDraftChat: true,
      draftChatLabel: '一键生成追爆内容',
      draftPrompt: '帮我用刚入库的视频生成同城追爆内容',
    });
    expect(brief.draftChatLabel).toBe('一键生成追爆内容');
  });

  it('921 本机大文件预处理共享契约校验与默认值正确', () => {
    expect(DesktopPreprocessStageSchema.parse('COMPRESSING')).toBe('COMPRESSING');
    expect(DesktopPreprocessStageSchema.safeParse('UNKNOWN').success).toBe(false);
    expect(OverlengthVideoDecisionSchema.parse('TRIM_HEAD')).toBe('TRIM_HEAD');
    expect(OverlengthVideoDecisionSchema.parse('SKIP')).toBe('SKIP');
    expect(DesktopPreprocessBinStatusSchema.parse('READY')).toBe('READY');

    // 默认偏好：视频压缩开，图片压缩关（严格遵守 BR-03）
    const defaults = PreprocessPreferencesSchema.parse({});
    expect(defaults).toEqual({ compressVideo: true, compressImage: false });

    // 严格模式拒绝未知字段
    expect(PreprocessPreferencesSchema.safeParse({ compressVideo: true, crf: 23 }).success).toBe(false);
  });
});
