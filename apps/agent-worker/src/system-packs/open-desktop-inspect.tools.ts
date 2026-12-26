import { z } from 'zod';
import type {
  AsyncHandsDispatchMarker,
  ToolA2uiResultMarker,
  ToolSpec,
} from '@lingshu/agent-runtime';
import {
  AppError,
  CONTENT_INTEL_PLATFORMS,
  DESKTOP_PLATFORM_LABELS,
  isSafeExternalHttpUrl,
  type ContentIntelPlatform,
  type DesktopSlotId,
} from '@lingshu/shared';
import type { DesktopPackDispatcherPort } from './open-desktop.pack.js';
import {
  buildContentInspectCardMessage,
  buildDesktopExecutionCard,
  DESKTOP_INTEL_COPY,
  detectContentIntelPlatformFromUrl,
  extractDesktopExecutionData,
} from './open-desktop.cards.js';

const ONLINE_WAIT_TIMEOUT_MS = 15 * 60 * 1000 + 2 * 60 * 1000;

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

export function createDesktopContentInspectTools(dispatcher: DesktopPackDispatcherPort) {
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
      const selected = await dispatcher.selectSlot(ctx, {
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
      const res = await dispatcher.dispatchIntelAction(ctx, {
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
      const execRow = await dispatcher.findExecutionResultData(ctx, args.executionId);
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

  return [desktopContentInspectTool, desktopPresentInspectCardTool];
}
