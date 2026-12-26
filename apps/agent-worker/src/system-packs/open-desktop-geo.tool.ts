import { z } from 'zod';
import type {
  AsyncHandsDispatchMarker,
  ToolA2uiResultMarker,
  ToolSpec,
} from '@lingshu/agent-runtime';
import { AppError, type DesktopSlotId } from '@lingshu/shared';
import type { DesktopPackDispatcherPort } from './open-desktop.pack.js';
import {
  buildDesktopExecutionCard,
  buildGeoRealtimeProbeCardMessage,
  DESKTOP_INTEL_COPY,
} from './open-desktop.cards.js';

const ONLINE_WAIT_TIMEOUT_MS = 15 * 60 * 1000 + 2 * 60 * 1000;

const GeoProbeInputSchema = z.object({
  keyword: z.string().trim().min(1, '请输入 AI 搜店实测词').max(120),
  engines: z.array(z.enum(['DOUBAO', 'DEEPSEEK', 'YUANBAO'])).min(1).max(3).default(['DOUBAO', 'DEEPSEEK']),
  slotId: z.string().trim().min(1).optional(),
});

export function createDesktopGeoProbeTool(
  dispatcher: DesktopPackDispatcherPort,
): ToolSpec<typeof GeoProbeInputSchema> {
  return {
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
      const quota = await dispatcher.checkAndReserveGeoProbeQuota(ctx);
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

      // 2. 自动选槽（优先 generic，兜底任意在线健康槽位）；离线或冻结门店不入 24h 队列并回补频控
      const selected = await dispatcher.selectSlot(ctx, {
        purpose: 'geo_probe',
        explicitSlotId: args.slotId as DesktopSlotId | undefined,
      });
      if (!selected.matched) {
        await dispatcher.refundGeoProbeQuota(quota.key);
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
        await dispatcher.refundGeoProbeQuota(quota.key);
        throw AppError.internal('缺少异步执行上下文，无法提交 AI 搜店实测任务');
      }

      try {
        const res = await dispatcher.dispatchIntelAction(ctx, {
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
        await dispatcher.refundGeoProbeQuota(quota.key);
        throw err;
      }
    },
  };
}
