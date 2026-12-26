import { z } from 'zod';
import {
  DESKTOP_ZHIHU_ARTICLE_ARGS_SCHEMA,
  type AsyncHandsDispatchMarker,
  type HitlCustomCardBuilder,
  type SystemCapabilityPack,
  type ToolBillingGatePort,
  type ToolSpec,
} from '@lingshu/agent-runtime';
import type { ComplianceGuardService } from '@lingshu/compliance';
import type { DesktopSlotSelector } from '@lingshu/core-domains/agent-ops';
import type { CommentMiningService } from '@lingshu/core-domains/comment-mining';
import type { CreditQueryPort } from '@lingshu/core-domains/credit';
import {
  AppError,
  assertPermission,
  hasPermission,
  isSafeExternalHttpUrl,
  type DesktopSlotId,
  type TenantContext,
} from '@lingshu/shared';
import type { WebSearchProviderPort } from '../infra/web-search/index.js';
import { buildDesktopExecutionCard } from './open-desktop.cards.js';
import { createOpenDesktopIntelTools } from './open-desktop-intel.tools.js';

export { buildDesktopExecutionCard } from './open-desktop.cards.js';

const OFFLINE_WAIT_TIMEOUT_MS = 24 * 60 * 60 * 1000 + 15 * 60 * 1000;
const ONLINE_WAIT_TIMEOUT_MS = 15 * 60 * 1000 + 2 * 60 * 1000;

export const WebProbeInputSchema = z.object({
  slotId: z.string().trim().min(1).optional(),
  url: z.string().trim().min(1).max(2048).refine(isSafeExternalHttpUrl, '仅允许 http/https 目标网址'),
  taskTitle: z.string().trim().max(160).optional(),
});

export interface DesktopDispatchResult {
  readonly desktopExecutionId: string;
  readonly queuedOffline: boolean;
  readonly deviceName: string;
  readonly slotLabel: string;
  readonly storeName?: string;
}

export interface DesktopPackDispatcherPort {
  dispatchOrQueueProbe(
    ctx: TenantContext,
    input: {
      readonly executionId: string;
      readonly turnId: string;
      readonly slotId: string;
      readonly url: string;
      readonly allowOfflineQueue: boolean;
    },
  ): Promise<DesktopDispatchResult>;
  dispatchOrQueueApproved(
    ctx: TenantContext,
    input: {
      readonly executionId: string;
      readonly turnId: string;
      readonly slotId: string;
      readonly actionCode: 'zhihu.article';
      readonly args: Record<string, unknown>;
    },
  ): Promise<DesktopDispatchResult>;
  dispatchIntelAction(
    ctx: TenantContext,
    input: {
      readonly executionId: string;
      readonly turnId: string;
      readonly slotId: string;
      readonly actionCode: 'content.search' | 'content.inspect' | 'geo.probe.batch';
      readonly taskTitle: string;
      readonly args: Record<string, unknown>;
    },
  ): Promise<DesktopDispatchResult>;
  selectSlot: DesktopSlotSelector['selectSlot'];
  checkAndReserveGeoProbeQuota(
    ctx: TenantContext,
  ): Promise<
    | { readonly allowed: true; readonly key: string }
    | { readonly allowed: false; readonly limit: number; readonly isTrial: boolean }
  >;
  refundGeoProbeQuota(key: string): Promise<void>;
  findExecutionResultData(
    ctx: TenantContext,
    executionId: string,
  ): Promise<{
    readonly argsJson: Record<string, unknown> | null;
    readonly resultJson: Record<string, unknown> | null;
  } | null>;
  assertSlotAccessible(ctx: TenantContext, slotId: string): Promise<void>;
  getSlotDisplayMeta(
    ctx: TenantContext,
    slotId: string,
  ): Promise<{ readonly deviceName: string; readonly accountLabel: string; readonly storeName?: string } | null>;
}

export interface CreateOpenDesktopPackDeps {
  readonly dispatcher: DesktopPackDispatcherPort;
  readonly complianceGuard: ComplianceGuardService;
  readonly webSearchProvider?: WebSearchProviderPort | null;
  readonly creditQueryPort?: CreditQueryPort;
  readonly toolBillingGate?: ToolBillingGatePort;
  readonly commentMiningService?: CommentMiningService;
}

/** 构造 AI 总管家 open_desktop 纯净 async_hands 能力包 */
export function createOpenDesktopPack(deps: CreateOpenDesktopPackDeps): SystemCapabilityPack {
  const desktopWebProbeTool: ToolSpec<typeof WebProbeInputSchema> = {
    name: 'desktop_web_probe',
    displayName: '本机网页探测与存证',
    description: '通过商家本地指纹浏览器打开指定网页提取正文并留存全页截图',
    parameters: WebProbeInputSchema,
    requiredPermission: 'desktop.operate',
    isReadOnly: true,
    isWriteExternal: false,
    hitlLevel: 'L1_AUTO',
    executionMode: 'ASYNC_HANDS',
    recoveryPolicy: 'SAFE_RETRY',
    defaultTimeoutMs: ONLINE_WAIT_TIMEOUT_MS,
    meterKey: null,
    async execute(ctx, args, _signal, execCtx): Promise<AsyncHandsDispatchMarker> {
      if (!execCtx?.executionId || !execCtx.turnId) {
        throw AppError.internal('缺少异步执行上下文，无法提交桌面端探测任务');
      }
      const allowOfflineQueue = Boolean(execCtx.isHeadless);
      let resolvedSlotId = args.slotId;
      if (!resolvedSlotId) {
        const picked = await deps.dispatcher.selectSlot(ctx, {
          purpose: 'general',
          allowOffline: allowOfflineQueue,
        });
        if (!picked.matched) {
          throw AppError.desktopOffline(picked.messageZh);
        }
        resolvedSlotId = picked.slotId;
      }
      const res = await deps.dispatcher.dispatchOrQueueProbe(ctx, {
        executionId: execCtx.executionId,
        turnId: execCtx.turnId,
        slotId: resolvedSlotId as DesktopSlotId,
        url: args.url,
        allowOfflineQueue,
      });
      return {
        __asyncDispatched: true,
        externalJobId: res.desktopExecutionId,
        billingHoldId: null,
        timeoutMs: res.queuedOffline ? OFFLINE_WAIT_TIMEOUT_MS : ONLINE_WAIT_TIMEOUT_MS,
        ...(res.queuedOffline
          ? { evidenceRefs: { desktopOfflineQueued: true, desktopExecutionId: res.desktopExecutionId } }
          : {}),
        a2uiCard: buildDesktopExecutionCard({
          executionId: execCtx.executionId,
          actionCode: 'web.probe',
          lifecycle: res.queuedOffline ? 'QUEUED_OFFLINE' : 'RUNNING',
          taskTitle: args.taskTitle ?? `探测网页：${args.url}`,
          deviceName: res.deviceName,
          slotLabel: res.slotLabel,
          storeName: res.storeName,
        }),
      };
    },
  };

  const desktopZhihuArticleTool: ToolSpec<typeof DESKTOP_ZHIHU_ARTICLE_ARGS_SCHEMA> = {
    name: 'desktop_zhihu_article',
    displayName: '知乎图文草稿/发布',
    description: '通过商家本地桌面执行端将合规图文保存至知乎草稿箱或直接发布',
    parameters: DESKTOP_ZHIHU_ARTICLE_ARGS_SCHEMA,
    requiredPermission: 'content.publish',
    isReadOnly: false,
    isWriteExternal: true,
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'desktop.zhihu_article',
    executionMode: 'ASYNC_HANDS',
    recoveryPolicy: 'VERIFY_BEFORE_RETRY',
    defaultTimeoutMs: ONLINE_WAIT_TIMEOUT_MS,
    meterKey: null,
    async beforeHitlGuard(ctx, args) {
      assertPermission(ctx, 'content.publish');
      assertPermission(ctx, 'desktop.operate');
      const compliance = await deps.complianceGuard.checkFields(ctx, {
        channel: 'GENERAL',
        scene: args.mode === 'PUBLISH' ? 'public_publish' : 'internal_draft',
        fields: { title: args.title, body: args.bodyMarkdown },
      });
      if (compliance.decision === 'BLOCK') {
        const words = [
          ...new Set(
            compliance.fields
              .flatMap((f) => f.hits)
              .filter((h) => h.severity === 'BLOCK')
              .map((h) => h.word),
          ),
        ].slice(0, 5);
        throw AppError.complianceBlocked(
          words.length > 0
            ? `内容包含违禁词「${words.join('、')}」，请调整后再试`
            : '内容触发广告法或平台合规拦截，请调整后再试',
          { compliance },
        );
      }
      await deps.dispatcher.assertSlotAccessible(ctx, args.slotId);
    },
    async execute(ctx, args, _signal, execCtx): Promise<AsyncHandsDispatchMarker> {
      if (!execCtx?.executionId || !execCtx.turnId) {
        throw AppError.internal('缺少异步执行上下文，无法提交桌面端任务');
      }
      const res = await deps.dispatcher.dispatchOrQueueApproved(ctx, {
        executionId: execCtx.executionId,
        turnId: execCtx.turnId,
        slotId: args.slotId,
        actionCode: 'zhihu.article',
        args: {
          mode: args.mode,
          title: args.title,
          bodyMarkdown: args.bodyMarkdown,
          imageFileIds: args.imageFileIds,
        },
      });
      const approvalId = execCtx.approvedHitlContext?.approvalId;
      const lifecycle = res.queuedOffline ? 'QUEUED_OFFLINE' : 'RUNNING';
      const stepLabel = res.queuedOffline
        ? '已入 24h 待领队列，电脑上线后自动执行'
        : '已下发至本地电脑，正在启动槽位';
      return {
        __asyncDispatched: true,
        externalJobId: res.desktopExecutionId,
        billingHoldId: null,
        timeoutMs: res.queuedOffline ? OFFLINE_WAIT_TIMEOUT_MS : ONLINE_WAIT_TIMEOUT_MS,
        ...(res.queuedOffline
          ? { evidenceRefs: { desktopOfflineQueued: true, desktopExecutionId: res.desktopExecutionId } }
          : {}),
        ...(approvalId
          ? {
              cardStateUpdate: {
                cardKind: 'desktop_execution',
                refId: approvalId,
                status: lifecycle,
                desktopPatch: { executionId: execCtx.executionId, lifecycle, stepLabel },
              },
            }
          : {
              a2uiCard: buildDesktopExecutionCard({
                executionId: execCtx.executionId,
                actionCode: 'zhihu.article',
                publishMode: args.mode,
                lifecycle,
                taskTitle: args.title,
                deviceName: res.deviceName,
                slotLabel: res.slotLabel,
                storeName: res.storeName,
                stepLabel,
              }),
            }),
      };
    },
  };

  const intelTools = createOpenDesktopIntelTools({
    dispatcher: deps.dispatcher,
    webSearchProvider: deps.webSearchProvider,
    creditQueryPort: deps.creditQueryPort,
    toolBillingGate: deps.toolBillingGate,
    commentMiningService: deps.commentMiningService,
  });

  return {
    packCode: 'open_desktop',
    displayName: '本地桌面执行端',
    description: '通过商家本地电脑指纹浏览器执行站内搜爆款、单条爆款深挖、AI 搜店真机实测、网页探测存证与知乎图文草稿/发布',
    executionMode: 'async_hands',
    preload: false,
    requiredPermissions: ['workspace.chat'],
    minPlanCode: 'TRIAL',
    usageGuide:
      '1) 站内搜爆款调用 desktop_content_search（无需先问 slotId，系统自动隐形选槽并在离线时平滑降级）；2) 单条深挖调用 desktop_content_inspect，收到 content.inspect 终态内容提炼完钩子/结构/痛点后，必须立即调用 desktop_present_inspect_card 呈现结构化卡片，严禁在正文中手写长表；3) 即兴 AI 搜店实测调用 desktop_geo_probe。',
    tools: [desktopWebProbeTool, desktopZhihuArticleTool, ...intelTools],
  };
}

/** 构造 L2 知乎发布自定义 HITL 确认卡构建器 */
export function createOpenDesktopCardBuilders(
  deps: Pick<CreateOpenDesktopPackDeps, 'dispatcher'>,
): ReadonlyArray<readonly [string, HitlCustomCardBuilder]> {
  const zhihuBuilder: HitlCustomCardBuilder = async (ctx, input) => {
    const parsed = DESKTOP_ZHIHU_ARTICLE_ARGS_SCHEMA.safeParse(input.args);
    const slotInfo = parsed.success
      ? await deps.dispatcher.getSlotDisplayMeta(ctx, parsed.data.slotId)
      : null;
    return buildDesktopExecutionCard({
      approvalId: input.approvalId,
      actionCode: 'zhihu.article',
      publishMode: parsed.success ? parsed.data.mode : 'DRAFT',
      lifecycle: 'AWAITING_CONFIRM',
      taskTitle: parsed.success ? parsed.data.title : '知乎图文发布',
      deviceName: slotInfo?.deviceName ?? '本地电脑',
      slotLabel: slotInfo?.accountLabel ?? '知乎账号槽位',
      storeName: slotInfo?.storeName,
      compliancePassed: true,
      canDecide: hasPermission(ctx.role, 'desktop.operate'),
    });
  };
  return [['desktop_zhihu_article', zhihuBuilder]];
}
