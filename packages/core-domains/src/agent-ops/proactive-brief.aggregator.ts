import {
  proactiveMetricsRepository,
  withTenantTransaction,
  type LingShuDb,
  type ProactiveRoutineRow,
} from '@lingshu/db';
import {
  formatChinaShortDateTime,
  hasPermission,
  type ProactiveBriefMetric,
  type ProactiveBriefProps,
  type TenantContext,
} from '@lingshu/shared';
import type { DesktopStatusQueryPort } from './desktop-status.port.js';
import type { ProactiveCreditQueryPort } from './proactive-routine.service.js';
import { computeBriefNaturalPeriodRange } from './proactive-schedule.domain.js';
import type { WeatherIntelService } from './weather-intel.service.js';

/** 经营简报单轮只读总结模型窄端口（供 apps/api 与 apps/job-worker 注入各自 modelRuntime） */
export interface BriefSummaryModelPort {
  generateBriefSummary(input: {
    readonly ctx: TenantContext;
    readonly routineName: string;
    readonly periodLabel: string;
    readonly factsPrompt: string;
  }): Promise<{
    readonly bullets: readonly string[];
    readonly summaryText: string;
    readonly consumedPoints: number;
  }>;
}

export interface BusinessBriefAggregatorDeps {
  readonly db: LingShuDb;
  readonly creditQueryPort: ProactiveCreditQueryPort;
  readonly desktopStatusPort: DesktopStatusQueryPort;
  readonly briefModelPort?: BriefSummaryModelPort;
  readonly weatherIntelService?: WeatherIntelService;
}

export interface BusinessBriefRunOutput {
  readonly consumedPoints: number;
  readonly summaryText: string;
  readonly broadcastTitle: string;
  readonly cardPayload: ProactiveBriefProps;
}

/**
 * 经营简报聚合器（BUSINESS_BRIEF）：
 * 1. 按东八区自然日/周/月区间执行确定性 SQL 聚合；
 * 2. 新租户全零指标冷启动直接 0 积分输出可点击引导建议卡；
 * 3. 非冷启动调用单轮只读模型生成 3~5 条经营建议（若未注入模型端口则降级确定性模板）。
 */
export function createProactiveBriefAggregator(deps: BusinessBriefAggregatorDeps) {
  return {
    async runBusinessBrief(
      ownerCtx: TenantContext,
      routine: ProactiveRoutineRow,
      now: Date = new Date(),
    ): Promise<BusinessBriefRunOutput> {
      const briefPeriod =
        routine.scheduleConfigJson?.briefPeriod ?? routine.scheduleConfigJson?.cadence ?? 'WEEKLY';
      const { startUtc, endUtc, periodLabel } = computeBriefNaturalPeriodRange(briefPeriod, now);
      const canViewBilling = hasPermission(ownerCtx.role, 'billing.view');
      const storeId = routine.scope === 'STORE' ? routine.storeId : null;
      const filterUserId = routine.scope === 'USER' ? ownerCtx.userId : undefined;

      const [stats, creditSummary, desktopStatus, weatherSnapshot] = await Promise.all([
        withTenantTransaction(deps.db, ownerCtx.tenantId, (tx) =>
          proactiveMetricsRepository.getPeriodBriefStats(tx, ownerCtx.tenantId, {
            startUtc,
            endUtc,
            storeId,
            ownerUserId: filterUserId,
            includeCredits: canViewBilling,
          }),
        ),
        canViewBilling
          ? deps.creditQueryPort.getAccountSummary(ownerCtx)
          : Promise.resolve(null),
        deps.desktopStatusPort.getDesktopStatus({
          tenantId: ownerCtx.tenantId,
          storeId,
          userId: filterUserId,
        }),
        deps.weatherIntelService
          ? deps.weatherIntelService.getWeatherForContext(ownerCtx, { storeId }).catch(() => null)
          : Promise.resolve(null),
      ]);

      const desktopMetricValue =
        desktopStatus.status === 'NOT_CONNECTED_YET'
          ? '数据接入中'
          : `${desktopStatus.onlineCount}/${desktopStatus.totalBoundCount} 在线`;

      // 新租户全零冷启动判定：跳过 LLM，零积分输出可点击冷启动引导卡
      const isColdStart =
        stats.periodConsumedPoints === 0 &&
        stats.pendingApprovalsCount === 0 &&
        stats.kbUpdatedCount === 0;

      if (isColdStart) {
        const title = `${routine.name} · ${periodLabel}`;
        const summaryText =
          '近期尚未产生经营活动数据，已为你准备好冷启动引导建议（本次 0 积分消耗）。';
        const cardPayload: ProactiveBriefProps = {
          broadcastKind: 'BRIEF',
          routineId: routine.id,
          routineType: routine.routineType,
          routineName: routine.name,
          title,
          timestampLabel: formatChinaShortDateTime(now),
          metaHint: '冷启动引导 · 0 积分',
          tone: 'brand',
          summaryText,
          bullets: [
            '上传首份门店知识库或商品介绍，让 AI 总管家更懂你的业务',
            '在「管家设置 → 经营画像」补充行业与客群特点，提升内容准确度',
            '需要定时关注积分或审批时，可再开启 0 积分阈值巡检',
          ],
          primaryNavPath: '/knowledge',
          primaryNavLabel: '去上传知识库',
          allowDraftChat: true,
          allowPauseRoutine: true,
        };
        return {
          consumedPoints: 0,
          summaryText,
          broadcastTitle: title,
          cardPayload,
        };
      }

      const metrics: ProactiveBriefMetric[] = [];
      if (canViewBilling && creditSummary) {
        metrics.push({
          label: '可用能量点',
          value: creditSummary.signedNetAvailablePoints.toLocaleString('zh-CN'),
          delta: `本周期消耗 ${stats.periodConsumedPoints.toLocaleString('zh-CN')}`,
          tone: creditSummary.signedNetAvailablePoints < 500 ? 'warning' : 'brand',
        });
      }
      metrics.push({
        label: '待处理审批',
        value: `${stats.pendingApprovalsCount} 项`,
        tone: stats.pendingApprovalsCount > 0 ? 'warning' : 'success',
      });
      metrics.push({
        label: '知识库更新',
        value: `${stats.kbUpdatedCount} 篇`,
        tone: 'neutral',
      });
      if (metrics.length < 4) {
        metrics.push({
          label: '桌面端在线',
          value: desktopMetricValue,
          tone: 'neutral',
        });
      }

      const factsLines = [
        `统计周期：${periodLabel}`,
        canViewBilling && creditSummary
          ? `当前可用能量点：${creditSummary.signedNetAvailablePoints} 点，本周期消耗：${stats.periodConsumedPoints} 点`
          : '财务能量点：按当前角色权限隐藏',
        `当前待办审批：${stats.pendingApprovalsCount} 项`,
        `本周期知识库更新文档：${stats.kbUpdatedCount} 篇`,
        `桌面端状态：${desktopMetricValue}`,
        ...(weatherSnapshot ? [`门店天气与预警：${weatherSnapshot.businessTip}`] : []),
      ];

      let bullets: string[];
      let summaryText: string;
      let consumedPoints = 0;

      if (deps.briefModelPort) {
        const aiRes = await deps.briefModelPort.generateBriefSummary({
          ctx: ownerCtx,
          routineName: routine.name,
          periodLabel,
          factsPrompt: factsLines.join('\n'),
        });
        bullets = [...aiRes.bullets].slice(0, 5);
        summaryText = aiRes.summaryText;
        consumedPoints = aiRes.consumedPoints;
      } else {
        bullets = [
          canViewBilling && creditSummary
            ? `${periodLabel}累计消耗 ${stats.periodConsumedPoints} 能量点，当前可用余额 ${creditSummary.signedNetAvailablePoints} 点`
            : `${periodLabel}经营概况已整理完成`,
          stats.pendingApprovalsCount > 0
            ? `当前有 ${stats.pendingApprovalsCount} 项待审批事项，建议优先处理避免超时`
            : '当前暂无积压审批，流转顺畅',
          stats.kbUpdatedCount > 0
            ? `本周期更新了 ${stats.kbUpdatedCount} 篇知识库资料，沉淀进度良好`
            : '本周期暂无知识库更新，可定期补充最新活动与话术',
          ...(weatherSnapshot ? [weatherSnapshot.businessTip] : []),
        ];
        summaryText = `${periodLabel}经营简报已生成：待处理审批 ${stats.pendingApprovalsCount} 项，知识库更新 ${stats.kbUpdatedCount} 篇。`;
      }

      const title = `${routine.name} · ${periodLabel}`;
      const cardPayload: ProactiveBriefProps = {
        broadcastKind: 'BRIEF',
        routineId: routine.id,
        routineType: routine.routineType,
        routineName: routine.name,
        title,
        timestampLabel: formatChinaShortDateTime(now),
        metaHint: consumedPoints > 0 ? `消耗 ${consumedPoints} 能量点` : '经营简报',
        tone: 'brand',
        summaryText,
        metrics: metrics.slice(0, 3),
        bullets,
        allowDraftChat: true,
        allowPauseRoutine: true,
      };
      return {
        consumedPoints,
        summaryText,
        broadcastTitle: title,
        cardPayload,
      };
    },
  };
}

export type ProactiveBriefAggregator = ReturnType<typeof createProactiveBriefAggregator>;
