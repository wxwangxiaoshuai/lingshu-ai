import { describe, expect, it } from 'vitest';
import {
  A2UI_PROTOCOL_VERSION,
  BUSINESS_PROFILE_KEYS,
  HITL_CONVERGEABLE_CARD_COMPONENTS,
  IdFactory,
  ROUTINE_TYPES,
  SurfaceIdSchema,
  validateA2UIMessage,
  type A2UIV1Message,
  type AgentSessionDetailDto,
  type FileId,
} from '@lingshu/shared';
import { applyCardStateEvent, applyTurnStateEvent } from './workbench-sse-reducer.js';

function createSessionWithMediaCard(
  propsOverride: Record<string, unknown> = {},
): AgentSessionDetailDto {
  const card: A2UIV1Message = {
    version: A2UI_PROTOCOL_VERSION,
    updateComponents: {
      surfaceId: SurfaceIdSchema.parse('sfc_media_test_1'),
      rootComponentId: 'media_card_1',
      components: [
        {
          id: 'media_card_1',
          component: 'media_generation',
          props: {
            mediaKind: 'video',
            status: 'AWAITING_CONFIRM',
            approvalId: 'hitl_video_01',
            promptSummary: '探店宣传短视频',
            canDecide: true,
            compliancePassed: true,
            ...propsOverride,
          },
        },
      ],
    },
  };

  return {
    id: 'sess_test_1',
    agentCode: 'orchestrator',
    title: '视频生成测试',
    status: 'ACTIVE',
    createdAt: '2026-12-17T00:00:00.000Z',
    updatedAt: '2026-12-17T00:00:00.000Z',
    primaryThreadId: 'th_test_1',
    snapshotSeq: 10,
    oldestSeq: 1,
    hasEarlier: false,
    activeTurn: null,
    queuedTurns: [],
    asyncInboxItems: [],
    asyncInboxCount: 0,
    hasPendingApproval: true,
    hasActiveRun: false,
    messages: [
      {
        seq: 2,
        role: 'assistant',
        content: '请确认生成视频',
        createdAt: '2026-12-17T00:00:00.000Z',
        a2uiSurfaces: [card],
      },
    ],
  } as unknown as AgentSessionDetailDto;
}

function getMediaCardProps(detail: AgentSessionDetailDto): Record<string, unknown> {
  const surface = detail.messages[0]!.a2uiSurfaces![0] as Extract<
    A2UIV1Message,
    { updateComponents: unknown }
  >;
  return surface.updateComponents.components[0]!.props as Record<string, unknown>;
}

describe('workbench-sse-reducer: applyCardStateEvent for media_generation', () => {
  it('收到 media_generation + mediaPatch(REJECTED→CANCELLED) 时原地收敛并关闭 canDecide', () => {
    const prev = createSessionWithMediaCard();
    const next = applyCardStateEvent(prev, {
      cardKind: 'media_generation',
      refId: 'hitl_video_01',
      status: 'REJECTED',
      mediaPatch: {
        status: 'CANCELLED',
        chargedPoints: 0,
        resolvedAt: '2026-12-17T10:00:00.000Z',
      },
    });
    const props = getMediaCardProps(next);
    expect(props['status']).toBe('CANCELLED');
    expect(props['canDecide']).toBe(false);
    expect(props['chargedPoints']).toBe(0);
    expect(props['resolvedAt']).toBe('2026-12-17T10:00:00.000Z');
  });

  it('收到 media_generation + mediaPatch(APPROVED→GENERATING) 时原地切换为生成中并禁用确认按钮', () => {
    const prev = createSessionWithMediaCard();
    const next = applyCardStateEvent(prev, {
      cardKind: 'media_generation',
      refId: 'hitl_video_01',
      status: 'APPROVED',
      mediaPatch: { status: 'GENERATING' },
    });
    const props = getMediaCardProps(next);
    expect(props['status']).toBe('GENERATING');
    expect(props['canDecide']).toBe(false);
  });

  it('审批超时清扫发出 cardKind=hitl_approval(EXPIRED) 时兜底将 media_generation 收敛为 CANCELLED', () => {
    const prev = createSessionWithMediaCard();
    const next = applyCardStateEvent(prev, {
      cardKind: 'hitl_approval',
      refId: 'hitl_video_01',
      status: 'EXPIRED',
      resolvedState: {
        status: 'EXPIRED',
        decidedAt: '2026-12-17T10:30:00.000Z',
      },
    });
    const props = getMediaCardProps(next);
    expect(props['status']).toBe('CANCELLED');
    expect(props['canDecide']).toBe(false);
    expect(props['chargedPoints']).toBe(0);
    expect(props['resolvedAt']).toBe('2026-12-17T10:30:00.000Z');
  });

  it('兜底兼容 cardKind=hitl_approval(REJECTED / APPROVED) 收敛 media_generation 卡片', () => {
    const prev = createSessionWithMediaCard();
    const rejected = applyCardStateEvent(prev, {
      cardKind: 'hitl_approval',
      refId: 'hitl_video_01',
      status: 'REJECTED',
      resolvedState: { status: 'REJECTED', decidedAt: '2026-12-17T10:31:00.000Z' },
    });
    expect(getMediaCardProps(rejected)['status']).toBe('CANCELLED');
    expect(getMediaCardProps(rejected)['canDecide']).toBe(false);

    const approved = applyCardStateEvent(prev, {
      cardKind: 'hitl_approval',
      refId: 'hitl_video_01',
      status: 'APPROVED',
    });
    expect(getMediaCardProps(approved)['status']).toBe('GENERATING');
    expect(getMediaCardProps(approved)['canDecide']).toBe(false);
  });

  it('按 executionId 收到 COMPLETED mediaPatch 时更新成品与实扣积分', () => {
    const prev = createSessionWithMediaCard({
      status: 'GENERATING',
      executionId: 'led_exec_01',
      canDecide: false,
    });
    const next = applyCardStateEvent(prev, {
      cardKind: 'media_generation',
      refId: 'led_exec_01',
      status: 'COMPLETED',
      mediaPatch: {
        status: 'COMPLETED',
        executionId: 'led_exec_01',
        chargedPoints: 60,
        outputAssets: [{ fileId: 'file_01hqvideo' as FileId, mimeType: 'video/mp4', durationSeconds: 5 }],
      },
    });
    const props = getMediaCardProps(next);
    expect(props['status']).toBe('COMPLETED');
    expect(props['chargedPoints']).toBe(60);
    expect(Array.isArray(props['outputAssets'])).toBe(true);
  });

  it('全部审批卡经 applyCardStateEvent（含 hitl_approval 超时兜底）收敛后均通过严格 A2UI 校验，且不误覆 RECEIPT 回执卡', () => {
    const cards: Array<{ readonly component: string; readonly approvalId: string; readonly surface: A2UIV1Message }> = [
      {
        component: 'hitl_approval',
        approvalId: 'hitl_c01',
        surface: {
          version: A2UI_PROTOCOL_VERSION,
          updateComponents: {
            surfaceId: SurfaceIdSchema.parse('sfc_c01'),
            components: [{ id: 'c01', component: 'hitl_approval', props: { approvalId: 'hitl_c01', level: 'L2_INLINE_CONFIRM', title: '确认操作', summary: '摘要', canDecide: true } }],
          },
        },
      },
      {
        component: 'temp_hire_confirm',
        approvalId: 'hitl_c02',
        surface: {
          version: A2UI_PROTOCOL_VERSION,
          updateComponents: {
            surfaceId: SurfaceIdSchema.parse('sfc_c02'),
            components: [{ id: 'c02', component: 'temp_hire_confirm', props: { approvalId: 'hitl_c02', agentCode: 'private_domain_advisor', agentName: '私域顾问', estimatedCreditPoints: 10, canDecide: true } }],
          },
        },
      },
      {
        component: 'kb_chunk_edit_confirm',
        approvalId: 'hitl_c03',
        surface: {
          version: A2UI_PROTOCOL_VERSION,
          updateComponents: {
            surfaceId: SurfaceIdSchema.parse('sfc_c03'),
            components: [{ id: 'c03', component: 'kb_chunk_edit_confirm', props: { approvalId: 'hitl_c03', kbId: 'kb_1', kbName: '门店库', docTitle: '退款政策', chunkId: 'chk_1', beforeContent: '旧', afterContent: '新', hitlLevel: 'L2_INLINE_CONFIRM', canDecide: true } }],
          },
        },
      },
      {
        component: 'system_op_confirm',
        approvalId: 'hitl_c04',
        surface: {
          version: A2UI_PROTOCOL_VERSION,
          updateComponents: {
            surfaceId: SurfaceIdSchema.parse('sfc_c04'),
            components: [{ id: 'c04', component: 'system_op_confirm', props: { mode: 'CONFIRM', approvalId: 'hitl_c04', level: 'L2_INLINE_CONFIRM', operationTitle: '生成邀请', canDecide: true } }],
          },
        },
      },
      {
        component: 'business_profile_update',
        approvalId: 'hitl_c05',
        surface: {
          version: A2UI_PROTOCOL_VERSION,
          updateComponents: {
            surfaceId: SurfaceIdSchema.parse('sfc_c05'),
            components: [{ id: 'c05', component: 'business_profile_update', props: { approvalId: 'hitl_c05', scope: 'STORE', items: [{ key: BUSINESS_PROFILE_KEYS[0], label: '品牌定位', beforeValue: null, afterValue: '品质服务', maxLength: 200 }], canDecide: true } }],
          },
        },
      },
      {
        component: 'routine_config_confirm',
        approvalId: 'hitl_c06',
        surface: {
          version: A2UI_PROTOCOL_VERSION,
          updateComponents: {
            surfaceId: SurfaceIdSchema.parse('sfc_c06'),
            components: [{ id: 'c06', component: 'routine_config_confirm', props: { approvalId: 'hitl_c06', mode: 'CREATE', routineType: ROUTINE_TYPES[0], routineName: '早报', ruleSummaryZh: '每天 09:00', costAndSafetyHint: '仅读不外发', canDecide: true } }],
          },
        },
      },
      {
        component: 'geo_anchor_sync_card',
        approvalId: 'hitl_c07',
        surface: {
          version: A2UI_PROTOCOL_VERSION,
          updateComponents: {
            surfaceId: SurfaceIdSchema.parse('sfc_c07'),
            components: [{ id: 'c07', component: 'geo_anchor_sync_card', props: { anchorPageId: 'ganch_1', storeName: '二店', publicUrl: 'https://example.com/p/s1', diffFields: [], compliancePassed: true, approvalId: 'hitl_c07', canDecide: true } }],
          },
        },
      },
      {
        component: 'geo_publish_approval_card',
        approvalId: 'hitl_c08',
        surface: {
          version: A2UI_PROTOCOL_VERSION,
          updateComponents: {
            surfaceId: SurfaceIdSchema.parse('sfc_c08'),
            components: [{ id: 'c08', component: 'geo_publish_approval_card', props: { contentId: 'gcnt_1', channel: 'ZHIHU', title: '稿件', summaryPreview: '摘要', compliancePassed: true, approvalId: 'hitl_c08', canDecide: true } }],
          },
        },
      },
      {
        component: 'geo_multi_syndicate',
        approvalId: 'hitl_c09',
        surface: {
          version: A2UI_PROTOCOL_VERSION,
          updateComponents: {
            surfaceId: SurfaceIdSchema.parse('sfc_c09'),
            components: [{ id: 'c09', component: 'geo_multi_syndicate', props: { approvalId: 'hitl_c09', batchGroupId: 'gbatch_1', recommendationReason: '理由', effectiveWeightTier: 'PRIOR_FALLBACK', totalChargedPoints: 0, variants: [{ contentId: IdFactory.geoSyndicateContent(), keywordId: IdFactory.geoKeyword(), keywordText: '本地探店', channel: 'ZHIHU', channelLabel: '知乎', title: '知乎稿件', summaryPreview: '摘要', publishMode: 'AUTO_DRAFT', complianceState: 'PASS', complianceReasons: [], mediaSource: 'NONE', mediaCount: 0, slotId: null, slotLabel: null, slotOnline: true, todayPublishedCount: 0, dailySoftLimit: 5, overDailyLimit: false, expectedUpdatedAt: '2026-12-24T05:00:00.000Z' }], failedChannels: [], canPublishFormal: true, canDecide: true } }],
          },
        },
      },
      {
        component: 'viral_draft_card',
        approvalId: 'hitl_c10',
        surface: {
          version: A2UI_PROTOCOL_VERSION,
          updateComponents: {
            surfaceId: SurfaceIdSchema.parse('sfc_c10'),
            components: [{ id: 'c10', component: 'viral_draft_card', props: { taskId: IdFactory.viralTask(), draftId: IdFactory.viralDraft(), draftVersion: 1, platform: 'douyin', platformLabel: '抖音', contentFormat: 'LIGHT_VIDEO', title: '爆款', summaryPreview: '摘要', complianceStatus: 'PASS', diffCheckStatus: 'PASS', storyboardThumbs: [], approvalId: 'hitl_c10', canDecide: true } }],
          },
        },
      },
      {
        component: 'wecom_code_confirm',
        approvalId: 'hitl_c11',
        surface: {
          version: A2UI_PROTOCOL_VERSION,
          updateComponents: {
            surfaceId: SurfaceIdSchema.parse('sfc_c11'),
            components: [{ id: 'c11', component: 'wecom_code_confirm', props: { approvalId: 'hitl_c11', canDecide: true, name: '活码', entryType: 'CONTACT_WAY', storeId: 'st_1', storeName: '二店', sourceChannel: 'DOUYIN', kfAccountId: null, servicerWecomUserIds: ['u1'], targetServicerName: '顾问', promisedOffer: null } }],
          },
        },
      },
      {
        component: 'wecom_ops_confirm',
        approvalId: 'hitl_c12',
        surface: {
          version: A2UI_PROTOCOL_VERSION,
          updateComponents: {
            surfaceId: SurfaceIdSchema.parse('sfc_c12'),
            components: [{ id: 'c12', component: 'wecom_ops_confirm', props: { approvalId: 'hitl_c12', canDecide: true, opKind: 'HANDBACK_SESSION', targetLabel: '交回托管', sessionId: 'wsess_1', reasonSummary: '测试' } }],
          },
        },
      },
      ...[
        { component: 'wecom_wakeup_confirm', data: {
          campaignId: IdFactory.wecomWakeupCampaign(), campaignTitle: '周末回访', eligibleCount: 1,
          skippedCount: 0, groupSummaries: [], quotaRemainingAfter: 5,
        } },
        { component: 'wecom_moments_confirm', data: {
          taskId: IdFactory.wecomMomentsTask(), taskTitle: '周末预告', scheduledDate: '2026-12-26',
          rhythmLabel: '晚间', contentPreview: '周末预约开放', assetCount: 0, targetStaffNames: ['小林'],
        } },
        { component: 'wecom_group_code_confirm', data: {
          name: '预约群', storeId: IdFactory.store(), storeName: '总店', sourceChannel: '门店',
          groupChatIds: ['group1'], groupNames: ['预约群'], autoCreateRoom: false,
        } },
        { component: 'wecom_group_broadcast_confirm', data: {
          broadcastId: IdFactory.wecomGroupBroadcast(), title: '预约', contentText: '预约开放',
          targetGroupCount: 1, targetGroupNames: ['预约群'], ownerCount: 1,
          quotaRemainingAfter: 5, skippedDailyLimitCount: 0, assets: [],
        } },
      ].map(({ component, data }, index) => {
        const id = `c${13 + index}`;
        const approvalId = `hitl_${id}`;
        const surface: A2UIV1Message = {
          version: A2UI_PROTOCOL_VERSION,
          updateComponents: {
            surfaceId: SurfaceIdSchema.parse(`sfc_${id}`),
            components: [{ id, component, props: { ...data, approvalId, canDecide: true } }],
          },
        };
        return { component, approvalId, surface };
      }),
    ];
    const receiptSurface: A2UIV1Message = {
      version: A2UI_PROTOCOL_VERSION,
      updateComponents: {
        surfaceId: SurfaceIdSchema.parse('sfc_receipt_keep'),
        components: [
          {
            id: 'rcpt_1',
            component: 'system_op_confirm',
            props: {
              mode: 'RECEIPT',
              approvalId: 'hitl_c04',
              operationTitle: '已生成邀请链接',
              receiptSummary: '有效期至 2026-12-25 13:30',
              inviteId: 'inv_keep_1',
            },
          },
        ],
      },
    };

    expect(new Set(cards.map((c) => c.component))).toEqual(HITL_CONVERGEABLE_CARD_COMPONENTS);

    let state = {
      ...createSessionWithMediaCard(),
      messages: [
        {
          seq: 2,
          role: 'assistant' as const,
          content: '审批卡集合',
          createdAt: '2026-12-24T00:00:00.000Z',
          a2uiSurfaces: [...cards.map((c) => c.surface), receiptSurface],
        },
      ],
    } as unknown as AgentSessionDetailDto;

    for (const item of cards) {
      state = applyCardStateEvent(state, {
        cardKind: 'hitl_approval',
        refId: item.approvalId,
        status: 'EXPIRED',
        resolvedState: { status: 'EXPIRED', decidedAt: '2026-12-24T08:00:00.000Z' },
      });
    }

    const updatedSurfaces = state.messages[0]!.a2uiSurfaces!;
    for (let i = 0; i < cards.length; i += 1) {
      const surface = updatedSurfaces[i]!;
      const verdict = validateA2UIMessage(surface, { allowServerBusinessCatalog: true });
      expect(verdict.ok, `${cards[i]!.component}: ${JSON.stringify(verdict)}`).toBe(true);
      if ('updateComponents' in surface) {
        const props = surface.updateComponents.components[0]!.props as Record<string, unknown>;
        expect(props['canDecide']).toBe(false);
        expect(props['resolvedState']).toBeDefined();
      }
    }
    // RECEIPT 回执卡不得被 hitl_c04 的终态覆盖
    const keptReceipt = updatedSurfaces[cards.length]!;
    if ('updateComponents' in keptReceipt) {
      const props = keptReceipt.updateComponents.components[0]!.props as Record<string, unknown>;
      expect(props['mode']).toBe('RECEIPT');
      expect(props['resolvedState']).toBeUndefined();
      expect(props['inviteId']).toBe('inv_keep_1');
    }
  });

  it('applyTurnStateEvent 同轮 QUEUED 清除 WAITING 与 deadlineAt', () => {
    const waitingSession = {
      ...createSessionWithMediaCard(),
      activeTurn: {
        turnId: 'turn_wait_01',
        threadId: 'th_test_1',
        status: 'WAITING',
        waitKind: 'HITL_APPROVAL',
        deadlineAt: '2026-12-24T12:00:00.000Z',
        pendingSteersCount: 0,
        errorCode: null,
      },
      hasActiveRun: true,
    } as unknown as AgentSessionDetailDto;

    const next = applyTurnStateEvent(waitingSession, {
      turnId: 'turn_wait_01' as import('@lingshu/shared').AgentTurnId,
      threadId: 'th_test_1' as import('@lingshu/shared').AgentThreadId,
      status: 'QUEUED',
    });
    expect(next.activeTurn?.status).toBe('QUEUED');
    expect(next.activeTurn?.waitKind).toBeNull();
    expect(next.activeTurn?.deadlineAt).toBeNull();
  });
});
