import { z } from 'zod';
import type {
  AsyncHandsDispatchMarker,
  ToolA2uiResultMarker,
  ToolBillingGatePort,
  ToolSpec,
} from '@lingshu/agent-runtime';
import type { CreditQueryPort } from '@lingshu/core-domains/credit';
import {
  CONTENT_INTEL_PLATFORMS,
  createLogger,
  DESKTOP_PLATFORM_LABELS,
  hasPermission,
  isSafeExternalHttpUrl,
  PLATFORM_TENANT_ID,
  type DesktopSlotId,
  type PublicContentIntelItem,
} from '@lingshu/shared';
import type { WebSearchProviderPort } from '../infra/web-search/index.js';
import type { DesktopPackDispatcherPort } from './open-desktop.pack.js';
import {
  buildDesktopExecutionCard,
  buildPublicContentIntelCardMessage,
  DESKTOP_INTEL_COPY,
} from './open-desktop.cards.js';

const logger = createLogger('open-desktop-search');
const ONLINE_WAIT_TIMEOUT_MS = 15 * 60 * 1000 + 2 * 60 * 1000;

const ContentSearchInputSchema = z.object({
  keyword: z.string().trim().min(1, '请输入搜索关键词').max(100),
  platform: z.enum(CONTENT_INTEL_PLATFORMS).optional(),
  sortBy: z.enum(['general', 'latest', 'most_liked']).default('general'),
  maxItems: z.number().int().min(1).max(10).default(10),
  slotId: z.string().trim().min(1).optional(),
});

export interface CreateDesktopContentSearchToolDeps {
  readonly dispatcher: DesktopPackDispatcherPort;
  readonly webSearchProvider?: WebSearchProviderPort | null;
  readonly creditQueryPort?: CreditQueryPort;
  readonly toolBillingGate?: ToolBillingGatePort;
}

export function createDesktopContentSearchTool(
  deps: CreateDesktopContentSearchToolDeps,
): ToolSpec<typeof ContentSearchInputSchema> {
  return {
    name: 'desktop_content_search',
    displayName: '站内搜爆款',
    description:
      '通过商家本地在线桌面端抓取抖音/小红书/知乎站内真实爆款；无在线桌面端或无桌面操作权限时自动平滑降级至公开网页检索并附引导',
    parameters: ContentSearchInputSchema,
    requiredPermission: 'workspace.chat',
    isReadOnly: true,
    isWriteExternal: false,
    hitlLevel: 'L1_AUTO',
    executionMode: 'ASYNC_HANDS',
    recoveryPolicy: 'SAFE_RETRY',
    defaultTimeoutMs: ONLINE_WAIT_TIMEOUT_MS,
    meterKey: null,
    async execute(ctx, args, signal, execCtx): Promise<AsyncHandsDispatchMarker | ToolA2uiResultMarker> {
      const canOperateDesktop = hasPermission(ctx.role, 'desktop.operate');
      const selected = canOperateDesktop
        ? await deps.dispatcher.selectSlot(ctx, {
            purpose: 'content_search',
            preferredPlatform: args.platform,
            explicitSlotId: args.slotId as DesktopSlotId | undefined,
          })
        : null;

      if (selected?.matched && execCtx?.executionId && execCtx.turnId) {
        const platformLabel = DESKTOP_PLATFORM_LABELS[selected.platform] ?? selected.platform;
        const res = await deps.dispatcher.dispatchIntelAction(ctx, {
          executionId: execCtx.executionId,
          turnId: execCtx.turnId,
          slotId: selected.slotId,
          actionCode: 'content.search',
          taskTitle: `在${platformLabel}搜「${args.keyword}」爆款`,
          args: {
            platform: selected.platform,
            keyword: args.keyword,
            sortBy: args.sortBy,
            maxItems: args.maxItems,
            otherOnlinePlatforms: selected.otherOnlinePlatforms,
            accountLabel: selected.accountLabel,
          },
        });
        return {
          __asyncDispatched: true,
          externalJobId: res.desktopExecutionId,
          billingHoldId: null,
          timeoutMs: ONLINE_WAIT_TIMEOUT_MS,
          a2uiCard: buildDesktopExecutionCard({
            executionId: execCtx.executionId,
            actionCode: 'content.search',
            lifecycle: 'RUNNING',
            taskTitle: `在${platformLabel}搜「${args.keyword}」爆款`,
            deviceName: res.deviceName,
            slotLabel: res.slotLabel,
            storeName: res.storeName,
            stepLabel: `正在${platformLabel}站内检索高赞内容`,
            collapsedWhenCompleted: true,
            safetyHint: DESKTOP_INTEL_COPY.SAFETY_HINT,
          }),
        };
      }

      // BR-01：冻结门店立即早退拦截，不走 open_web 降级，也不展示绑定引导
      if (selected && !selected.matched && selected.gapReason === 'STORE_FROZEN') {
        const frozenCard = buildPublicContentIntelCardMessage({
          mode: 'UNAVAILABLE',
          keyword: args.keyword,
          platform: args.platform,
          platformLabel: args.platform ? DESKTOP_PLATFORM_LABELS[args.platform] : undefined,
          items: [],
          degradedNotice: selected.messageZh,
          showBindDesktopCta: false,
        });
        return {
          __a2uiSurfaces: [frozenCard],
          data: { mode: 'UNAVAILABLE', reason: 'STORE_FROZEN', count: 0 },
        } satisfies ToolA2uiResultMarker;
      }

      // 降级分支：无桌面权限或无在线桌面端 -> 尝试真实 open_web（遵循 BR-03 独立计费 tool.web_search.bocha）
      if (deps.webSearchProvider) {
        const idemScope = execCtx?.executionId ?? `${execCtx?.turnId ?? ctx.traceId}:desktop_content_search_web`;
        const shouldBillBocha = ctx.tenantId !== PLATFORM_TENANT_ID && Boolean(deps.toolBillingGate);
        let activeHoldId: string | null = null;

        if (shouldBillBocha && deps.toolBillingGate) {
          const hold = await deps.toolBillingGate.holdCredits({
            ctx,
            meterKey: 'tool.web_search.bocha',
            idempotencyKey: `tool_hold:${idemScope}`,
            connectorId: 'open_web',
            rawToolName: 'web_search',
            toolName: 'desktop_content_search',
          });
          if (!hold.ok) {
            const card = buildPublicContentIntelCardMessage({
              mode: 'UNAVAILABLE',
              keyword: args.keyword,
              platform: args.platform,
              platformLabel: args.platform ? DESKTOP_PLATFORM_LABELS[args.platform] : undefined,
              items: [],
              degradedNotice:
                hold.message ??
                '当前企业可用积分不足，暂无法调用公开联网检索。绑定在线桌面端可 0 额外工具费直抓站内真爆款。',
              showBindDesktopCta: canOperateDesktop,
            });
            return {
              __a2uiSurfaces: [card],
              data: { mode: 'UNAVAILABLE', reason: 'CREDIT_INSUFFICIENT', count: 0 },
            } satisfies ToolA2uiResultMarker;
          }
          activeHoldId = hold.holdId || null;
        } else if (deps.creditQueryPort) {
          const spendable = await deps.creditQueryPort.getSpendableSummary(ctx).catch(() => null);
          if (spendable && (spendable.status !== 'ACTIVE' || spendable.spendableNetAvailablePoints <= 0)) {
            const card = buildPublicContentIntelCardMessage({
              mode: 'UNAVAILABLE',
              keyword: args.keyword,
              platform: args.platform,
              platformLabel: args.platform ? DESKTOP_PLATFORM_LABELS[args.platform] : undefined,
              items: [],
              degradedNotice: '当前企业可用积分不足，暂无法调用公开联网检索。绑定在线桌面端可 0 额外工具费直抓站内真爆款。',
              showBindDesktopCta: canOperateDesktop,
            });
            return {
              __a2uiSurfaces: [card],
              data: { mode: 'UNAVAILABLE', reason: 'CREDIT_INSUFFICIENT', count: 0 },
            } satisfies ToolA2uiResultMarker;
          }
        }

        const platformPrefix = args.platform ? `${DESKTOP_PLATFORM_LABELS[args.platform]} ` : '';
        let webRes: Awaited<ReturnType<WebSearchProviderPort['search']>>;
        try {
          webRes = await deps.webSearchProvider.search({
            query: `${platformPrefix}${args.keyword}`.trim(),
            limit: args.maxItems,
            signal,
          });
        } catch (err) {
          if (activeHoldId && deps.toolBillingGate) {
            await deps.toolBillingGate
              .releaseHold(ctx, {
                holdId: activeHoldId,
                idempotencyKey: `tool_release:${idemScope}`,
                reason: 'OPEN_WEB_FALLBACK_FAILED',
                forceCancel: true,
              })
              .catch((releaseErr) => {
                logger.warn(
                  { traceId: ctx.traceId, tenantId: ctx.tenantId, holdId: activeHoldId, err: releaseErr },
                  '降级博查搜索失败后释放积分预冻结失败，待对账巡检补偿',
                );
              });
          }
          throw err;
        }
        if (activeHoldId && deps.toolBillingGate) {
          await deps.toolBillingGate.commitHold(ctx, {
            holdId: activeHoldId,
            idempotencyKey: `tool_commit:${idemScope}`,
          });
        }
        const items: PublicContentIntelItem[] = webRes.items
          .filter((item) => isSafeExternalHttpUrl(item.url))
          .slice(0, args.maxItems)
          .map((item, idx) => ({
            workId: `web_${idx + 1}`,
            title: item.title.slice(0, 200),
            url: item.url,
            authorName: item.siteName.slice(0, 80) || '公开网页',
            publishedAtLabel: item.publishedAt,
            likes: null,
            collects: null,
            comments: null,
          }));
        const card = buildPublicContentIntelCardMessage({
          mode: 'DEGRADED_OPEN_WEB',
          keyword: args.keyword,
          platform: args.platform,
          platformLabel: args.platform ? DESKTOP_PLATFORM_LABELS[args.platform] : undefined,
          items,
          degradedNotice: DESKTOP_INTEL_COPY.DEGRADED_OPEN_WEB,
          showBindDesktopCta: canOperateDesktop,
        });
        return {
          __a2uiSurfaces: [card],
          data: { mode: 'DEGRADED_OPEN_WEB', count: items.length, items: items.slice(0, 5) },
        } satisfies ToolA2uiResultMarker;
      }

      const unavailableCard = buildPublicContentIntelCardMessage({
        mode: 'UNAVAILABLE',
        keyword: args.keyword,
        platform: args.platform,
        platformLabel: args.platform ? DESKTOP_PLATFORM_LABELS[args.platform] : undefined,
        items: [],
        degradedNotice: DESKTOP_INTEL_COPY.OPEN_WEB_UNAVAILABLE,
        showBindDesktopCta: canOperateDesktop,
      });
      return {
        __a2uiSurfaces: [unavailableCard],
        data: { mode: 'UNAVAILABLE', reason: 'NO_WEB_SEARCH_PROVIDER', count: 0 },
      } satisfies ToolA2uiResultMarker;
    },
  };
}
