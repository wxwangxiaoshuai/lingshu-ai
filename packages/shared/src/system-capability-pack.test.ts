import { describe, expect, it } from 'vitest';
import {
  DeepLinkNavCardPropsSchema,
  KbChunkEditConfirmCardPropsSchema,
  KbIngestSummaryCardPropsSchema,
  MERCHANT_DEEP_LINK_REGISTRY,
  PlanBoardCardPropsSchema,
  buildMerchantDeepLink,
  hasAllPermissions,
} from './index.js';

describe('hasAllPermissions', () => {
  it('空权限列表默认放行，多权限需全部满足', () => {
    expect(hasAllPermissions('store_operator', [])).toBe(true);
    expect(hasAllPermissions('store_operator', undefined)).toBe(true);
    expect(hasAllPermissions('tenant_owner', ['kb.manage', 'billing.view'])).toBe(true);
    expect(hasAllPermissions('store_operator', ['workspace.chat', 'kb.manage'])).toBe(false);
  });
});

describe('buildMerchantDeepLink', () => {
  it('生成白名单路径并自动过滤未声明 query 与非法控制字符', () => {
    expect(
      buildMerchantDeepLink('knowledge_detail', {
        kbId: 'kb_01',
        subView: 'QA',
        evil: '1',
      }),
    ).toBe('/knowledge?kbId=kb_01&subView=QA');

    expect(buildMerchantDeepLink('approvals_pending')).toBe('/approvals?tab=pending&status=PENDING');
    expect(buildMerchantDeepLink('settings_billing', { tab: 'hack' })).toBe('/settings/billing');
    expect(buildMerchantDeepLink('growth_geo', { tab: 'keywords' })).toBe('/geo?tab=keywords');
    expect(buildMerchantDeepLink('viral_center')).toBe('/viral');
    expect(buildMerchantDeepLink('viral_task_detail', { taskId: 'vtsk_1' })).toBe('/viral?tab=tasks&taskId=vtsk_1');
    expect(buildMerchantDeepLink('viral_roi')).toBe('/viral?tab=roi');
    expect(buildMerchantDeepLink('assets_anchors')).toBe('/assets?view=anchors');
    expect(buildMerchantDeepLink('assets_library',{tab:'TRASHED',token:'x'})).toBe('/assets?tab=TRASHED');
    expect(Object.keys(MERCHANT_DEEP_LINK_REGISTRY)).toHaveLength(24);
  });
});

describe('4 张新增 A2UI 业务卡 Props Schema', () => {
  it('校验 plan_board / kb_ingest_summary / kb_chunk_edit_confirm / deep_link_nav 合法载荷', () => {
    expect(
      PlanBoardCardPropsSchema.safeParse({
        planId: 'plan_1',
        goal: '诊断并修复门店退款政策切片',
        steps: [
          {
            stepId: 's1',
            title: '检索当前命中切片',
            ownerLabel: 'AI 总管家',
            status: 'completed',
            summary: '定位到 1 条过期切片',
          },
        ],
        collapsedByDefault: true,
      }).success,
    ).toBe(true);

    expect(
      KbIngestSummaryCardPropsSchema.safeParse({
        status: 'INGESTED',
        kbId: 'kb_1',
        kbName: '静安店 FAQ',
        sourceKind: 'QA',
        itemCount: 2,
        previewItems: [{ title: '营业时间', subtitle: '09:00-22:00' }],
        targetRoutePath: '/knowledge?kbId=kb_1&subView=QA',
      }).success,
    ).toBe(true);

    expect(
      KbChunkEditConfirmCardPropsSchema.safeParse({
        approvalId: 'hitl_01',
        kbId: 'kb_1',
        kbName: '静安店 FAQ',
        docTitle: '2026 退款政策.md',
        chunkId: 'chk_01',
        chunkLocation: '第 2 段',
        beforeContent: '7 天无理由退款',
        afterContent: '15 天无理由退款',
        hitlLevel: 'L2_INLINE_CONFIRM',
        estimatedCredits: 2,
        resolvedState: {
          status: 'APPROVED_WITH_EDITS',
          decidedAt: '2026-12-17T09:00:00.000Z',
          decidedByName: '张老板',
        },
      }).success,
    ).toBe(true);

    expect(
      DeepLinkNavCardPropsSchema.safeParse({
        pageKey: 'approvals_pending',
        pageTitle: '待处理审批',
        contextBadge: '待处理 8 条',
        reason: '超出对话流单次展示上限，请前往审批中心查看全部',
        ctaLabel: '前往审批中心',
        routePath: '/approvals?tab=pending&status=PENDING',
      }).success,
    ).toBe(true);
  });

  it('拒绝非法外链与多余未声明字段', () => {
    expect(
      DeepLinkNavCardPropsSchema.safeParse({
        pageKey: 'approvals_pending',
        pageTitle: '待处理审批',
        reason: 'test',
        ctaLabel: '前往',
        routePath: 'https://evil.example.com',
      }).success,
    ).toBe(false);

    expect(
      KbIngestSummaryCardPropsSchema.safeParse({
        status: 'INGESTED',
        kbId: 'kb_1',
        kbName: '静安店 FAQ',
        sourceKind: 'QA',
        itemCount: 1,
        previewItems: [],
        targetRoutePath: '/admin/tenants',
      }).success,
    ).toBe(false);
  });
});
