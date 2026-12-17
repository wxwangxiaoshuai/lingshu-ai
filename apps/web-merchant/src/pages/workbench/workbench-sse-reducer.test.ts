import { describe, expect, it } from 'vitest';
import {
  A2UI_PROTOCOL_VERSION,
  SurfaceIdSchema,
  type A2UIV1Message,
  type AgentSessionDetailDto,
  type FileId,
} from '@lingshu/shared';
import { applyCardStateEvent } from './workbench-sse-reducer.js';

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
});
