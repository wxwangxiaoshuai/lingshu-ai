import { z } from 'zod';
import type {
  AsyncHandsDispatchMarker,
  ToolA2uiResultMarker,
  ToolSpec,
} from '@lingshu/agent-runtime';
import {
  COMMENT_PLATFORMS,
  COMMENT_PLATFORM_LABELS,
  COMMENT_SCAN_MODES,
  IdFactory,
  type A2UIV1Message,
  type CommentLeadRadarCardProps,
  type DesktopExecutionId,
  type DesktopSlotId,
} from '@lingshu/shared';
import type { CommentMiningService } from '@lingshu/core-domains/comment-mining';
import { buildDesktopExecutionCard, DESKTOP_INTEL_COPY } from './open-desktop.cards.js';

const ONLINE_WAIT_TIMEOUT_MS = 10 * 60 * 1000;

const DesktopCommentsScanInputSchema = z.object({
  mode: z.enum(COMMENT_SCAN_MODES).default('OWN_WORKS'),
  platform: z.enum(COMMENT_PLATFORMS).optional(),
  workUrl: z.string().trim().max(1000).optional(),
  maxComments: z.number().int().min(10).max(300).optional(),
  slotId: z.string().trim().min(1).optional(),
});

export interface CreateDesktopCommentsScanToolDeps {
  readonly commentMiningService: CommentMiningService;
}

export function buildCommentLeadRadarCardMessage(props: CommentLeadRadarCardProps): A2UIV1Message[] {
  const surfaceId = IdFactory.surface();
  return [
    {
      version: '1.0',
      createSurface: {
        surfaceId,
        catalogId: 'lingshu.business',
        catalogVersion: '1.0',
      },
    },
    {
      version: '1.0',
      updateComponents: {
        surfaceId,
        components: [
          {
            id: 'root',
            component: 'comment_lead_radar',
            props: props as unknown as Record<string, unknown>,
          },
        ],
      },
    },
  ];
}

/**
 * Feature 924：工作台公域评论区只读巡检工具（desktop_comments_scan）
 * - 权限：workspace.chat + lead.follow（不误挡运营专员，对齐 US-03/BR-08）
 * - 0 额外工具费（meterKey: null），仅 AI 分析阶段按 model-runtime 正常计量
 * - 异步结算后由 job-worker 确定性写入 comment_lead_radar 卡片再唤醒 Turn（F-01 消除竞态）
 */
export function createDesktopCommentsScanTool(
  deps: CreateDesktopCommentsScanToolDeps,
): ToolSpec<typeof DesktopCommentsScanInputSchema> {
  return {
    name: 'desktop_comments_scan',
    displayName: '公域评论区找客户',
    description:
      '通过商家本地桌面执行端只读巡检抖音/小红书/视频号/知乎评论区（支持自家作品自动盯梢与同行/同城爆款单条深挖），自动识别问价/问地址/求链接/预约等高意向评论并生成防吞评人工回复话术。严守不封号红线，绝不自动回复或群发私信。',
    parameters: DesktopCommentsScanInputSchema,
    requiredPermission: 'lead.follow',
    isReadOnly: true,
    isWriteExternal: false,
    hitlLevel: 'L1_AUTO',
    executionMode: 'ASYNC_HANDS',
    recoveryPolicy: 'SAFE_RETRY',
    defaultTimeoutMs: ONLINE_WAIT_TIMEOUT_MS,
    meterKey: null,
    async execute(ctx, args, _signal, execCtx): Promise<AsyncHandsDispatchMarker | ToolA2uiResultMarker> {
      const res = await deps.commentMiningService.precheckAndDispatchScan(ctx, {
        mode: args.mode,
        platform: args.platform,
        workUrl: args.workUrl,
        maxComments: args.maxComments,
        slotId: args.slotId as DesktopSlotId | undefined,
        triggerSource: 'MANUAL',
        turnId: execCtx?.turnId,
        executionId: execCtx?.executionId as unknown as DesktopExecutionId | undefined,
      });

      if (res.status === 'COLD_START_DEMO') {
        return {
          __a2uiSurfaces: buildCommentLeadRadarCardMessage(res.demoCard),
          data: {
            mode: 'DEMO_DRILL',
            summary: '尚未绑定桌面执行端，先为您展示一条行业模拟评论挖掘演练卡（本次 0 积分消耗）。',
          },
        } satisfies ToolA2uiResultMarker;
      }

      if (res.status === 'QUOTA_BLOCKED') {
        const platform = args.platform ?? 'douyin';
        return {
          __a2uiSurfaces: buildCommentLeadRadarCardMessage({
            cardMode: 'QUOTA_BLOCKED',
            scanMode: args.mode,
            platform,
            platformLabel: COMMENT_PLATFORM_LABELS[platform],
            workTitle: args.mode === 'OWN_WORKS' ? '自家作品评论区巡检' : '同行爆款评论区深挖',
            totalScanned: 0,
            highIntentCount: 0,
            localHighCount: 0,
            showLocalFilter: false,
            riskCircuitOpen: false,
            replyMode: 'LIGHT_COPY',
            canTogglePrefill: false,
            lockedCount: 0,
            quotaBlockReasonZh: res.reasonZh,
            items: [],
          }),
          data: { mode: 'QUOTA_BLOCKED', reasonZh: res.reasonZh },
        } satisfies ToolA2uiResultMarker;
      }

      if (res.status === 'INSUFFICIENT_CREDITS') {
        return {
          __a2uiSurfaces: [],
          data: {
            mode: 'INSUFFICIENT_CREDITS',
            summary: `当前可用能量点仅剩 ${res.availablePoints} 点（单次评论区 AI 意向分析需至少 ${res.requiredMinPoints} 点），本次未发起采集且未扣费，请充值后再试。`,
          },
        } satisfies ToolA2uiResultMarker;
      }

      if (res.status === 'REJECTED') {
        return {
          __a2uiSurfaces: [],
          data: { mode: 'REJECTED', code: res.code, summary: res.messageZh },
        } satisfies ToolA2uiResultMarker;
      }

      const platformLabel = COMMENT_PLATFORM_LABELS[res.platform] ?? res.platform;
      const taskTitle =
        args.mode === 'OWN_WORKS'
          ? `在${platformLabel}只读巡检自家作品评论区`
          : `在${platformLabel}只读深挖作品评论区线索`;

      return {
        __asyncDispatched: true,
        externalJobId: res.desktopExecutionId,
        billingHoldId: null,
        timeoutMs: ONLINE_WAIT_TIMEOUT_MS,
        a2uiCard: buildDesktopExecutionCard({
          executionId: res.desktopExecutionId,
          actionCode: 'comments.scan',
          lifecycle: 'RUNNING',
          taskTitle,
          deviceName: '本地桌面执行端',
          slotLabel: `${platformLabel}账号槽位`,
          stepLabel: '正在通过本地桌面端只读浏览评论区…',
          collapsedWhenCompleted: true,
          safetyHint: DESKTOP_INTEL_COPY.SAFETY_HINT,
        }),
      };
    },
  };
}
