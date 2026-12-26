import { z } from 'zod';
import type {
  AsyncHandsDispatchMarker,
  ToolA2uiResultMarker,
  ToolBillingGatePort,
  ToolSpec,
} from '@lingshu/agent-runtime';
import type { CreditQueryPort } from '@lingshu/core-domains/credit';
import {
  AppError,
  CONTENT_INTEL_PLATFORMS,
  DESKTOP_PLATFORM_LABELS,
  hasPermission,
  isSafeExternalHttpUrl,
  PLATFORM_TENANT_ID,
  type ContentIntelPlatform,
  type DesktopSlotId,
  type PublicContentIntelItem,
} from '@lingshu/shared';
import type { WebSearchProviderPort } from '../infra/web-search/index.js';
import type { DesktopPackDispatcherPort } from './open-desktop.pack.js';
import {
  buildContentInspectCardMessage,
  buildDesktopExecutionCard,
  buildGeoRealtimeProbeCardMessage,
  buildPublicContentIntelCardMessage,
  DESKTOP_INTEL_COPY,
  detectContentIntelPlatformFromUrl,
  extractDesktopExecutionData,
} from './open-desktop.cards.js';

const ONLINE_WAIT_TIMEOUT_MS = 15 * 60 * 1000 + 2 * 60 * 1000;

const ContentSearchInputSchema = z.object({
  keyword: z.string().trim().min(1, '请输入搜索关键词').max(100),
  platform: z.enum(CONTENT_INTEL_PLATFORMS).optional(),
  sortBy: z.enum(['general', 'latest', 'most_liked']).default('general'),
  maxItems: z.number().int().min(1).max(10).default(10),
  slotId: z.string().trim().min(1).optional(),
});

const ContentInspectInputSchema = z.object({
  url: z.string().trim().min(1).max(2048).refine(isSafeExternalHttpUrl, '仅支持 http/https 作品链接'),
  slotId: z.string().trim().min(1).optional(),
});

const PresentInspectCardInputSchema = z.object({
  executionId: z.string().trim().min(1, '缺少桌面执行 ID'),
  hookSummary: z.string().trim().max(400).optional(),
  structureSummary: z.string().trim().max(800).optional(),
  commentPainPoints: z.array(z.string().trim().min(1).max(80)).max(8).optional(),
});

const GeoProbeInputSchema = z.object({
  keyword: z.string().trim().min(1, '请输入 AI 搜店实测词').max(120),
  engines: z.array(z.enum(['DOUBAO', 'DEEPSEEK', 'YUANBAO'])).min(1).max(3).default(['DOUBAO', 'DEEPSEEK']),
  slotId: z.string().trim().min(1).optional(),
});

export interface CreateOpenDesktopIntelToolsDeps {
  readonly dispatcher: DesktopPackDispatcherPort;
  readonly webSearchProvider?: WebSearchProviderPort | null;
  readonly creditQueryPort?: CreditQueryPort;
  readonly toolBillingGate?: ToolBillingGatePort;
}

export function createOpenDesktopIntelTools(deps: CreateOpenDesktopIntelToolsDeps) {
  const desktopContentSearchTool: ToolSpec<typeof ContentSearchInputSchema> = {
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

      // 降级分支：无桌面权限或无在线桌面端 -> 尝试真实 open_web（遵循 BR-03 独立计费 tool.web_search.bocha：逾额预检/预冻结最前置 -> 搜索 -> Commit/Release）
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
          const summary = await deps.creditQueryPort.getAccountSummary(ctx).catch(() => null);
          if (summary && summary.availablePoints <= 0) {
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
              .catch(() => {});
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

  const desktopContentInspectTool: ToolSpec<typeof ContentInspectInputSchema> = {
    name: 'desktop_content_inspect',
    displayName: '深挖爆款作品',
    description: '通过商家本地桌面端读取抖音/小红书/知乎单条爆款正文、真实互动明细与前排高赞评论',
    parameters: ContentInspectInputSchema,
    requiredPermission: 'desktop.operate',
    isReadOnly: true,
    isWriteExternal: false,
    hitlLevel: 'L1_AUTO',
    executionMode: 'ASYNC_HANDS',
    recoveryPolicy: 'SAFE_RETRY',
    defaultTimeoutMs: ONLINE_WAIT_TIMEOUT_MS,
    meterKey: null,
    async execute(ctx, args, _signal, execCtx): Promise<AsyncHandsDispatchMarker | Record<string, unknown>> {
      const platform = detectContentIntelPlatformFromUrl(args.url);
      if (!platform) {
        return {
          ok: false,
          message: '暂仅支持抖音、小红书与知乎作品链接深挖，暂不支持视频号或未知域名链接。',
        };
      }
      const selected = await deps.dispatcher.selectSlot(ctx, {
        purpose: 'content_inspect',
        preferredPlatform: platform,
        explicitSlotId: args.slotId as DesktopSlotId | undefined,
      });
      if (!selected.matched) {
        return {
          ok: false,
          gapReason: selected.gapReason,
          message: `${selected.messageZh}。请先在「设置 -> 桌面执行端」绑定并开启在线电脑后重试。`,
        };
      }
      if (!execCtx?.executionId || !execCtx.turnId) {
        throw AppError.internal('缺少异步执行上下文，无法提交单条深挖任务');
      }
      const platformLabel = DESKTOP_PLATFORM_LABELS[platform];
      const res = await deps.dispatcher.dispatchIntelAction(ctx, {
        executionId: execCtx.executionId,
        turnId: execCtx.turnId,
        slotId: selected.slotId,
        actionCode: 'content.inspect',
        taskTitle: `深挖${platformLabel}作品详情`,
        args: { platform, url: args.url },
      });
      return {
        __asyncDispatched: true,
        externalJobId: res.desktopExecutionId,
        billingHoldId: null,
        timeoutMs: ONLINE_WAIT_TIMEOUT_MS,
        a2uiCard: buildDesktopExecutionCard({
          executionId: execCtx.executionId,
          actionCode: 'content.inspect',
          lifecycle: 'RUNNING',
          taskTitle: `深挖${platformLabel}作品详情`,
          deviceName: res.deviceName,
          slotLabel: res.slotLabel,
          storeName: res.storeName,
          stepLabel: `正在读取${platformLabel}作品正文与高赞评论`,
          collapsedWhenCompleted: true,
          safetyHint: DESKTOP_INTEL_COPY.SAFETY_HINT,
        }),
      };
    },
  };

  const desktopPresentInspectCardTool: ToolSpec<typeof PresentInspectCardInputSchema> = {
    name: 'desktop_present_inspect_card',
    displayName: '整理爆款深挖报告',
    description:
      '在 content.inspect 桌面采集完成后，结合服务端回查的真实互动数字与提炼的钩子/结构/痛点渲染受信任的单条爆款深挖卡',
    parameters: PresentInspectCardInputSchema,
    requiredPermission: 'workspace.chat',
    isReadOnly: true,
    isWriteExternal: false,
    hitlLevel: 'L1_AUTO',
    executionMode: 'SYNC',
    meterKey: null,
    async execute(ctx, args): Promise<ToolA2uiResultMarker> {
      const execRow = await deps.dispatcher.findExecutionResultData(ctx, args.executionId);
      const data = extractDesktopExecutionData(execRow?.resultJson);
      const rawPlatform = String(data?.['platform'] ?? 'douyin');
      const platform: ContentIntelPlatform = (CONTENT_INTEL_PLATFORMS as readonly string[]).includes(rawPlatform)
        ? (rawPlatform as ContentIntelPlatform)
        : 'douyin';
      const platformLabel = DESKTOP_PLATFORM_LABELS[platform];
      const rawUrl = String(data?.['url'] ?? execRow?.argsJson?.['url'] ?? '');
      const safeUrl = isSafeExternalHttpUrl(rawUrl) ? rawUrl : 'https://www.douyin.com';
      const unavailable = data?.['visibility'] === 'UNAVAILABLE' || !data;

      const toNullableInt = (val: unknown): number | null =>
        typeof val === 'number' && Number.isFinite(val) && val >= 0 ? Math.trunc(val) : null;

      const card = buildContentInspectCardMessage({
        status: unavailable ? 'UNAVAILABLE' : 'READY',
        platform,
        platformLabel,
        title: String(data?.['title'] ?? '爆款作品详情').slice(0, 200),
        url: safeUrl,
        authorName: String(data?.['authorName'] ?? '未知作者').slice(0, 80),
        ...(typeof data?.['authorProfileUrl'] === 'string' && isSafeExternalHttpUrl(data['authorProfileUrl'])
          ? { authorProfileUrl: data['authorProfileUrl'] }
          : {}),
        ...(typeof data?.['publishedAtLabel'] === 'string' ? { publishedAtLabel: data['publishedAtLabel'].slice(0, 40) } : {}),
        metrics: {
          plays: toNullableInt(data?.['plays']),
          likes: toNullableInt(data?.['likes']),
          collects: toNullableInt(data?.['collects']),
          comments: toNullableInt(data?.['comments']),
        },
        ...(args.hookSummary ? { hookSummary: args.hookSummary } : {}),
        ...(args.structureSummary ? { structureSummary: args.structureSummary } : {}),
        ...(args.commentPainPoints?.length ? { commentPainPoints: args.commentPainPoints } : {}),
        ...(typeof data?.['bodyText'] === 'string' && data['bodyText'].trim()
          ? { bodyText: data['bodyText'].slice(0, 4000) }
          : {}),
        ...(unavailable ? { unavailableReason: '该作品已删除、设为私密或暂无法读取完整详情' } : {}),
      });

      return {
        __a2uiSurfaces: [card],
        data: { presented: true, status: unavailable ? 'UNAVAILABLE' : 'READY' },
      } satisfies ToolA2uiResultMarker;
    },
  };

  const desktopGeoProbeTool: ToolSpec<typeof GeoProbeInputSchema> = {
    name: 'desktop_geo_probe',
    displayName: 'AI 搜店真机实测',
    description: '通过商家本地在线桌面端在豆包/DeepSeek/元宝真机实测搜索词品牌曝光情况（受套餐频控，0 额外工具费）',
    parameters: GeoProbeInputSchema,
    requiredPermission: 'desktop.operate',
    isReadOnly: true,
    isWriteExternal: false,
    hitlLevel: 'L1_AUTO',
    executionMode: 'ASYNC_HANDS',
    recoveryPolicy: 'SAFE_RETRY',
    defaultTimeoutMs: ONLINE_WAIT_TIMEOUT_MS,
    meterKey: null,
    async execute(ctx, args, _signal, execCtx): Promise<AsyncHandsDispatchMarker | ToolA2uiResultMarker> {
      // 1. 套餐软频控最前置校验（BR-03，北京时间自然日）
      const quota = await deps.dispatcher.checkAndReserveGeoProbeQuota(ctx);
      if (!quota.allowed) {
        const notice = quota.isTrial
          ? `体验期即兴 AI 搜店真机实测已达 ${quota.limit} 次上限，升级套餐即可解锁更多真机实测，或先使用云端快检。`
          : `今日即兴 AI 搜店真机实测已达 ${quota.limit} 次上限，明日 0 点自动恢复，您也可以先使用云端快检。`;
        return {
          __a2uiSurfaces: [
            buildGeoRealtimeProbeCardMessage({
              mode: 'QUOTA_EXCEEDED',
              keyword: args.keyword,
              results: [],
              noticeMessage: notice,
              showBindDesktopCta: false,
              showCloudQuickCheckCta: true,
            }),
          ],
          data: { mode: 'QUOTA_EXCEEDED', limit: quota.limit },
        } satisfies ToolA2uiResultMarker;
      }

      // 2. 自动选槽（优先 generic，兜底任意在线健康槽位）；离线不入 24h 队列并回补频控
      const selected = await deps.dispatcher.selectSlot(ctx, {
        purpose: 'geo_probe',
        explicitSlotId: args.slotId as DesktopSlotId | undefined,
      });
      if (!selected.matched) {
        await deps.dispatcher.refundGeoProbeQuota(quota.key);
        if (selected.gapReason === 'STORE_FROZEN') {
          return {
            __a2uiSurfaces: [
              buildGeoRealtimeProbeCardMessage({
                mode: 'UNAVAILABLE',
                keyword: args.keyword,
                results: [],
                noticeMessage: selected.messageZh,
                showBindDesktopCta: false,
                showCloudQuickCheckCta: false,
              }),
            ],
            data: { mode: 'UNAVAILABLE', gapReason: 'STORE_FROZEN' },
          } satisfies ToolA2uiResultMarker;
        }
        return {
          __a2uiSurfaces: [
            buildGeoRealtimeProbeCardMessage({
              mode: 'DESKTOP_OFFLINE',
              keyword: args.keyword,
              results: [],
              noticeMessage: DESKTOP_INTEL_COPY.GEO_OFFLINE,
              showBindDesktopCta: true,
              showCloudQuickCheckCta: true,
            }),
          ],
          data: { mode: 'DESKTOP_OFFLINE', gapReason: selected.gapReason },
        } satisfies ToolA2uiResultMarker;
      }

      if (!execCtx?.executionId || !execCtx.turnId) {
        await deps.dispatcher.refundGeoProbeQuota(quota.key);
        throw AppError.internal('缺少异步执行上下文，无法提交 AI 搜店实测任务');
      }

      try {
        const res = await deps.dispatcher.dispatchIntelAction(ctx, {
          executionId: execCtx.executionId,
          turnId: execCtx.turnId,
          slotId: selected.slotId,
          actionCode: 'geo.probe.batch',
          taskTitle: `AI 搜店实测：${args.keyword}`,
          args: { keyword: args.keyword, engines: args.engines },
        });
        return {
          __asyncDispatched: true,
          externalJobId: res.desktopExecutionId,
          billingHoldId: null,
          timeoutMs: ONLINE_WAIT_TIMEOUT_MS,
          a2uiCard: buildDesktopExecutionCard({
            executionId: execCtx.executionId,
            actionCode: 'geo.probe.batch',
            lifecycle: 'RUNNING',
            taskTitle: `AI 搜店实测：${args.keyword}`,
            deviceName: res.deviceName,
            slotLabel: res.slotLabel,
            storeName: res.storeName,
            stepLabel: `正在依次实测 ${args.engines.length} 个 AI 引擎`,
            collapsedWhenCompleted: true,
            safetyHint: DESKTOP_INTEL_COPY.SAFETY_HINT,
          }),
        };
      } catch (err) {
        await deps.dispatcher.refundGeoProbeQuota(quota.key);
        throw err;
      }
    },
  };

  return [
    desktopContentSearchTool,
    desktopContentInspectTool,
    desktopPresentInspectCardTool,
    desktopGeoProbeTool,
  ];
}
