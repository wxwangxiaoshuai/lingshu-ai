import { describe, expect, it } from 'vitest';
import {
  A2UI_PROTOCOL_VERSION,
  BUSINESS_PROFILE_KEYS,
  createStreamingInviteRedactor,
  HITL_CONVERGEABLE_CARD_COMPONENTS,
  IdFactory,
  ROUTINE_TYPES,
  SurfaceIdSchema,
  validateA2UIMessage,
  type A2UIV1Message,
  type ProjectedSessionMessage,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import type { AgentSessionRow, HitlApprovalRow } from '@lingshu/db';
import { mergeReplayCardStates } from './agent-session-snapshot.service.js';

function makeOwnerCtx(): TenantContext {
  return {
    tenantId: 'ten_test_snap' as TenantId,
    userId: 'usr_owner_1' as UserId,
    role: 'tenant_owner',
    traceId: 'trc_test_snap' as TraceId,
  };
}

describe('agent-session-snapshot: 12 张审批卡经真实 mergeReplayCardStates 收敛 + 双轨脱敏防串文', () => {
  it('全部 12 张审批卡经 mergeReplayCardStates 收敛终态后均通过严格 A2UI 校验，且不覆盖 RECEIPT 回执卡', () => {
    const ctx = makeOwnerCtx();
    const session = {
      id: 'sess_snap_1',
      tenantId: ctx.tenantId,
      createdBy: ctx.userId,
    } as unknown as AgentSessionRow;

    const specs: Array<{ readonly component: string; readonly approvalId: string; readonly surface: A2UIV1Message }> = [
      {
        component: 'hitl_approval',
        approvalId: 'hitl_m01',
        surface: {
          version: A2UI_PROTOCOL_VERSION,
          updateComponents: {
            surfaceId: SurfaceIdSchema.parse('sfc_m01'),
            components: [{ id: 'm01', component: 'hitl_approval', props: { approvalId: 'hitl_m01', level: 'L2_INLINE_CONFIRM', title: '确认', summary: '摘要', canDecide: true } }],
          },
        },
      },
      {
        component: 'temp_hire_confirm',
        approvalId: 'hitl_m02',
        surface: {
          version: A2UI_PROTOCOL_VERSION,
          updateComponents: {
            surfaceId: SurfaceIdSchema.parse('sfc_m02'),
            components: [{ id: 'm02', component: 'temp_hire_confirm', props: { approvalId: 'hitl_m02', agentCode: 'private_domain_advisor', agentName: '私域顾问', estimatedCreditPoints: 5, canDecide: true } }],
          },
        },
      },
      {
        component: 'kb_chunk_edit_confirm',
        approvalId: 'hitl_m03',
        surface: {
          version: A2UI_PROTOCOL_VERSION,
          updateComponents: {
            surfaceId: SurfaceIdSchema.parse('sfc_m03'),
            components: [{ id: 'm03', component: 'kb_chunk_edit_confirm', props: { approvalId: 'hitl_m03', kbId: 'kb_1', kbName: '门店库', docTitle: 'FAQ', chunkId: 'chk_1', beforeContent: '旧', afterContent: '新', hitlLevel: 'L2_INLINE_CONFIRM', canDecide: true } }],
          },
        },
      },
      {
        component: 'system_op_confirm',
        approvalId: 'hitl_m04',
        surface: {
          version: A2UI_PROTOCOL_VERSION,
          updateComponents: {
            surfaceId: SurfaceIdSchema.parse('sfc_m04'),
            components: [{ id: 'm04', component: 'system_op_confirm', props: { mode: 'CONFIRM', approvalId: 'hitl_m04', level: 'L2_INLINE_CONFIRM', operationTitle: '生成邀请', canDecide: true } }],
          },
        },
      },
      {
        component: 'business_profile_update',
        approvalId: 'hitl_m05',
        surface: {
          version: A2UI_PROTOCOL_VERSION,
          updateComponents: {
            surfaceId: SurfaceIdSchema.parse('sfc_m05'),
            components: [{ id: 'm05', component: 'business_profile_update', props: { approvalId: 'hitl_m05', scope: 'STORE', items: [{ key: BUSINESS_PROFILE_KEYS[0], label: '品牌定位', beforeValue: null, afterValue: '品质服务', maxLength: 200 }], canDecide: true } }],
          },
        },
      },
      {
        component: 'routine_config_confirm',
        approvalId: 'hitl_m06',
        surface: {
          version: A2UI_PROTOCOL_VERSION,
          updateComponents: {
            surfaceId: SurfaceIdSchema.parse('sfc_m06'),
            components: [{ id: 'm06', component: 'routine_config_confirm', props: { approvalId: 'hitl_m06', mode: 'CREATE', routineType: ROUTINE_TYPES[0], routineName: '巡检', ruleSummaryZh: '每天 09:00', costAndSafetyHint: '仅读不外发', canDecide: true } }],
          },
        },
      },
      {
        component: 'geo_anchor_sync_card',
        approvalId: 'hitl_m07',
        surface: {
          version: A2UI_PROTOCOL_VERSION,
          updateComponents: {
            surfaceId: SurfaceIdSchema.parse('sfc_m07'),
            components: [{ id: 'm07', component: 'geo_anchor_sync_card', props: { anchorPageId: 'ganch_1', storeName: '二店', publicUrl: 'https://example.com/p/s1', diffFields: [], compliancePassed: true, approvalId: 'hitl_m07', canDecide: true } }],
          },
        },
      },
      {
        component: 'geo_publish_approval_card',
        approvalId: 'hitl_m08',
        surface: {
          version: A2UI_PROTOCOL_VERSION,
          updateComponents: {
            surfaceId: SurfaceIdSchema.parse('sfc_m08'),
            components: [{ id: 'm08', component: 'geo_publish_approval_card', props: { contentId: 'gcnt_1', channel: 'ZHIHU', title: '知乎文章', summaryPreview: '摘要', compliancePassed: true, approvalId: 'hitl_m08', canDecide: true } }],
          },
        },
      },
      {
        component: 'geo_multi_syndicate',
        approvalId: 'hitl_m09',
        surface: {
          version: A2UI_PROTOCOL_VERSION,
          updateComponents: {
            surfaceId: SurfaceIdSchema.parse('sfc_m09'),
            components: [{ id: 'm09', component: 'geo_multi_syndicate', props: { approvalId: 'hitl_m09', batchGroupId: 'gbatch_1', recommendationReason: '理由', effectiveWeightTier: 'PRIOR_FALLBACK', totalChargedPoints: 0, variants: [{ contentId: IdFactory.geoSyndicateContent(), keywordId: IdFactory.geoKeyword(), keywordText: '本地探店', channel: 'ZHIHU', channelLabel: '知乎', title: '知乎稿件', summaryPreview: '摘要', publishMode: 'AUTO_DRAFT', complianceState: 'PASS', complianceReasons: [], mediaSource: 'NONE', mediaCount: 0, slotId: null, slotLabel: null, slotOnline: true, todayPublishedCount: 0, dailySoftLimit: 5, overDailyLimit: false, expectedUpdatedAt: '2026-12-24T05:00:00.000Z' }], failedChannels: [], canPublishFormal: true, canDecide: true } }],
          },
        },
      },
      {
        component: 'viral_draft_card',
        approvalId: 'hitl_m10',
        surface: {
          version: A2UI_PROTOCOL_VERSION,
          updateComponents: {
            surfaceId: SurfaceIdSchema.parse('sfc_m10'),
            components: [{ id: 'm10', component: 'viral_draft_card', props: { taskId: IdFactory.viralTask(), draftId: IdFactory.viralDraft(), draftVersion: 1, platform: 'douyin', platformLabel: '抖音', contentFormat: 'LIGHT_VIDEO', title: '爆款', summaryPreview: '摘要', complianceStatus: 'PASS', diffCheckStatus: 'PASS', storyboardThumbs: [], approvalId: 'hitl_m10', canDecide: true } }],
          },
        },
      },
      {
        component: 'wecom_code_confirm',
        approvalId: 'hitl_m11',
        surface: {
          version: A2UI_PROTOCOL_VERSION,
          updateComponents: {
            surfaceId: SurfaceIdSchema.parse('sfc_m11'),
            components: [{ id: 'm11', component: 'wecom_code_confirm', props: { approvalId: 'hitl_m11', canDecide: true, name: '活码', entryType: 'CONTACT_WAY', storeId: 'st_1', storeName: '二店', sourceChannel: 'DOUYIN', kfAccountId: null, servicerWecomUserIds: ['u1'], targetServicerName: '顾问', promisedOffer: null } }],
          },
        },
      },
      {
        component: 'wecom_ops_confirm',
        approvalId: 'hitl_m12',
        surface: {
          version: A2UI_PROTOCOL_VERSION,
          updateComponents: {
            surfaceId: SurfaceIdSchema.parse('sfc_m12'),
            components: [{ id: 'm12', component: 'wecom_ops_confirm', props: { approvalId: 'hitl_m12', canDecide: true, opKind: 'HANDBACK_SESSION', targetLabel: '交回托管', sessionId: 'wsess_1', reasonSummary: '测试' } }],
          },
        },
      },
    ];

    const receiptSurface: A2UIV1Message = {
      version: A2UI_PROTOCOL_VERSION,
      updateComponents: {
        surfaceId: SurfaceIdSchema.parse('sfc_receipt_01'),
        components: [
          {
            id: 'rcpt_1',
            component: 'system_op_confirm',
            props: {
              mode: 'RECEIPT',
              approvalId: 'hitl_m04',
              operationTitle: '已生成邀请链接',
              receiptSummary: '有效期至 2026-12-25 13:30',
              inviteId: 'inv_m04',
            },
          },
        ],
      },
    };

    const approvals: HitlApprovalRow[] = specs.map((s) => ({
      id: s.approvalId,
      tenantId: ctx.tenantId,
      storeId: null,
      sessionId: session.id,
      status: 'APPROVED',
      requiredPermission: 'team.manage',
      decidedBy: ctx.userId,
      decidedAt: new Date('2026-12-24T06:00:00.000Z'),
      decisionReason: '同意执行',
      expiresAt: new Date('2026-12-25T06:00:00.000Z'),
      updatedAt: new Date('2026-12-24T06:00:00.000Z'),
    })) as unknown as HitlApprovalRow[];

    const rawMessages: ProjectedSessionMessage[] = [
      {
        seq: 1,
        role: 'assistant',
        content: '审批卡片列表',
        createdAt: '2026-12-24T05:00:00.000Z',
        a2uiSurfaces: [...specs.map((s) => s.surface), receiptSurface],
      },
    ];

    const merged = mergeReplayCardStates({
      ctx,
      session,
      rawMessages,
      authStatusMap: new Map(),
      approvals,
      reconcileEntries: [],
      turnTriggeredByMap: new Map(),
      userNames: new Map([[ctx.userId, '王老板']]),
    });

    expect(new Set(specs.map((s) => s.component)).size).toBe(HITL_CONVERGEABLE_CARD_COMPONENTS.size);
    const surfaces = merged[0]!.a2uiSurfaces!;
    for (let i = 0; i < specs.length; i += 1) {
      const surface = surfaces[i]!;
      const verdict = validateA2UIMessage(surface, { allowServerBusinessCatalog: true });
      expect(verdict.ok, `${specs[i]!.component}: ${JSON.stringify(verdict)}`).toBe(true);
      if ('updateComponents' in surface) {
        const props = surface.updateComponents.components[0]!.props as Record<string, unknown>;
        expect(props['canDecide']).toBe(false);
        expect(props['resolvedState']).toBeDefined();
      }
    }
    const receipt = surfaces[specs.length]!;
    if ('updateComponents' in receipt) {
      const props = receipt.updateComponents.components[0]!.props as Record<string, unknown>;
      expect(props['mode']).toBe('RECEIPT');
      expect(props['resolvedState']).toBeUndefined();
      expect(props['inviteId']).toBe('inv_m04');
    }
  });

  it('独立 thinkingPreviewRedactor 与 textPreviewRedactor 不会在 thinking 结尾滞留 / 时串文到正文', () => {
    const token = 'DualTrackTok_1234567890';
    const thinkingRedactor = createStreamingInviteRedactor(() => [token]);
    const textRedactor = createStreamingInviteRedactor(() => [token]);

    const t1 = thinkingRedactor.push('思考路径：检查 /');
    const txt1 = textRedactor.push('已为您生成二店邀请链接。');
    expect(t1).toBe('思考路径：检查 ');
    expect(txt1).toBe('已为您生成二店邀请链接。');
    expect(txt1).not.toContain('/');
    thinkingRedactor.discardPending();
    textRedactor.discardPending();
  });
});
