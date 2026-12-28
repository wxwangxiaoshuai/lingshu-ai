import {
  getLeadSourceChannelLabel,
  LEAD_INVALID_REASON_LABELS,
  LEAD_LOST_REASON_LABELS,
  type LeadAttributionGroupRowDto,
  type LeadAttributionSummaryDto,
  type LeadInvalidReason,
  type LeadLostReason,
  type StoreId,
} from '@lingshu/shared';
import {
  leadRepository,
  storeRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import { resolveScopedStoreIds } from './domain/lead-lifecycle.domain.js';
import type { LeadAttributionQueryPort, ViralAttributionSummary } from './ports.js';

function resolveGroupLabel(
  groupBy: 'sourceChannel' | 'sourceObject' | 'sourceEngine' | 'intentTag' | 'storeId',
  groupKey: string,
  dbLabel: string | null,
  storeNameMap: Map<string, string>,
): string {
  if (groupBy === 'sourceChannel') return getLeadSourceChannelLabel(groupKey);
  if (groupBy === 'sourceObject') return dbLabel || (groupKey === 'UNSPECIFIED' ? '未关联具体对象' : groupKey);
  if (groupBy === 'sourceEngine') return groupKey === 'UNSPECIFIED' ? '未识别引擎' : groupKey;
  if (groupBy === 'intentTag') return groupKey === 'UNSPECIFIED' ? '未标注意图' : groupKey;
  return storeNameMap.get(groupKey) ?? '默认门店';
}

function calcRate(wonCount: number, validCount: number): number {
  if (validCount <= 0) return 0;
  return Math.round((wonCount / validCount) * 10000) / 10000;
}

export function createLeadAttributionQueryService(deps: { readonly db: LingShuDb }): LeadAttributionQueryPort {
  return {
    async queryAttributionSummary(ctx, query): Promise<LeadAttributionSummaryDto> {
      const storeIds = resolveScopedStoreIds(ctx, query.storeId);
      const dateFrom = query.dateFromIso ? new Date(query.dateFromIso) : null;
      const dateTo = query.dateToIso ? new Date(query.dateToIso) : null;

      const { agg, storeNameMap } = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const [aggregate, storeRows] = await Promise.all([
          leadRepository.aggregateAttributionSummary(tx, ctx.tenantId, {
            storeIds,
            dateFrom,
            dateTo,
            attributionModel: query.attributionModel,
            groupBy: query.groupBy,
            sourceChannels: query.sourceChannels,
          }),
          query.groupBy === 'storeId' ? storeRepository.listByTenant(tx, ctx.tenantId) : Promise.resolve([]),
        ]);
        return {
          agg: aggregate,
          storeNameMap: new Map<string, string>(storeRows.map((s) => [s.id as StoreId, s.name])),
        };
      });

      let totalCount = 0;
      let validCount = 0;
      let qualifiedCount = 0;
      let wonCount = 0;
      let pricedWonCount = 0;
      let totalDealAmountCents = 0;
      let degradedCount = 0;
      let overdueCount = 0;
      let needsAttentionCount = 0;

      const groups: LeadAttributionGroupRowDto[] = agg.groups
        .map((g) => {
          totalCount += g.totalCount;
          validCount += g.validCount;
          qualifiedCount += g.qualifiedCount;
          wonCount += g.wonCount;
          pricedWonCount += g.pricedWonCount;
          totalDealAmountCents += g.totalDealAmountCents;
          degradedCount += g.degradedCount;
          overdueCount += g.overdueCount;
          needsAttentionCount += g.needsAttentionCount;

          return {
            groupKey: g.groupKey,
            groupLabel: resolveGroupLabel(query.groupBy, g.groupKey, g.groupLabel, storeNameMap),
            totalCount: g.totalCount,
            validCount: g.validCount,
            qualifiedCount: g.qualifiedCount,
            wonCount: g.wonCount,
            pricedWonCount: g.pricedWonCount,
            totalDealAmountCents: g.totalDealAmountCents,
            validConversionRate: calcRate(g.wonCount, g.validCount),
          };
        })
        .sort(
          (a, b) =>
            b.totalDealAmountCents - a.totalDealAmountCents ||
            b.wonCount - a.wonCount ||
            b.totalCount - a.totalCount,
        );

      const lostReasons = agg.lostReasons.map((r) => ({
        reason: r.reason,
        label: LEAD_LOST_REASON_LABELS[r.reason as LeadLostReason] ?? r.reason,
        count: r.count,
      }));

      const invalidReasons = agg.invalidReasons.map((r) => ({
        reason: r.reason,
        label: LEAD_INVALID_REASON_LABELS[r.reason as LeadInvalidReason] ?? r.reason,
        count: r.count,
      }));

      return {
        totals: {
          totalCount,
          validCount,
          qualifiedCount,
          wonCount,
          pricedWonCount,
          totalDealAmountCents,
          degradedCount,
          overdueCount,
          needsAttentionCount,
          validConversionRate: calcRate(wonCount, validCount),
        },
        groups,
        lostReasons,
        invalidReasons,
      };
    },

    async queryViralAttributionMetrics(tx, tenantId, input): Promise<Map<string, ViralAttributionSummary>> {
      const rows = await leadRepository.queryViralAttributionMetricsBatch(tx, tenantId, {
        storeId: input.storeId,
        sourceObjectIds: input.sourceObjectIds,
        publishedWindows: input.publishedWindows,
      });
      const result = new Map<string, ViralAttributionSummary>();
      for (const id of input.sourceObjectIds) {
        result.set(id, {
          sourceObjectId: id,
          leadCount: 0,
          qualifiedCount: 0,
          intentACount: 0,
          wonDealCount: 0,
          wonAmountCents: null,
          historyIncomplete: false,
        });
      }
      for (const row of rows) {
        result.set(row.sourceObjectId, {
          sourceObjectId: row.sourceObjectId,
          leadCount: row.leadCount,
          qualifiedCount: row.qualifiedCount,
          intentACount: row.intentACount,
          wonDealCount: row.wonDealCount,
          wonAmountCents: row.wonAmountCents,
          historyIncomplete: false,
        });
      }
      return result;
    },
  };
}
