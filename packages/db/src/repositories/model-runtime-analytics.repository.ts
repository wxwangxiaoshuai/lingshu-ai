import { sql } from 'drizzle-orm';
import { PLATFORM_TENANT_ID, type ModelTrafficLane, type RoutingMode } from '@lingshu/shared';
import type { PlatformTx } from '../client.js';

export interface OverviewAggregateFilter {
  readonly since: Date;
  readonly trafficSource: 'all' | 'merchant' | 'platform';
  readonly profileKey?: string;
  readonly modelKey?: string;
  readonly bucketBy: 'hour' | 'day';
}

export interface OverviewCoreAggregateRow {
  readonly totalCalls: number;
  readonly succeededCalls: number;
  readonly failedCalls: number;
  readonly totalCostMicros: number;
  readonly totalDirectPoints: number;
  readonly totalAggregatedPoints: number;
  readonly p95LatencyMs: number;
  readonly ttftP50Ms: number | null;
  readonly ttftP95Ms: number | null;
  readonly tpotP50TokensPerSec: number | null;
  readonly totalCachedTokens: bigint;
  readonly totalInputTokens: bigint;
  readonly stickyHitCalls: number;
  readonly stickyEligibleCalls: number;
  readonly autoTierCalls: number;
  readonly fastCalls: number;
  readonly proCalls: number;
  readonly jevTotalCalls: number;
  readonly jevFastCalls: number;
  readonly jevProCalls: number;
  readonly jevFallbackCalls: number;
  readonly jevP95LatencyMs: number | null;
  readonly primaryFallbackCalls: number;
  readonly canaryTotalCalls: number;
  readonly canaryFallbackCalls: number;
  readonly jsonEligibleCalls: number;
  readonly jsonRepairedCalls: number;
  readonly jsonL1Calls: number;
  readonly jsonL2Calls: number;
  readonly jsonL3Calls: number;
}

export interface OverviewModelAggregateRow {
  readonly modelKey: string;
  readonly calls: number;
  readonly costCnyMicros: number;
  readonly totalTokens: number;
  readonly cachedTokens: bigint;
  readonly cacheWriteTokens: bigint;
  readonly callsWithCache: number;
}

export interface OverviewProfileAggregateRow {
  readonly profileKey: string;
  readonly calls: number;
  readonly costCnyMicros: number;
  readonly points: number;
  readonly ttftP95Ms: number | null;
  readonly cachedTokens: bigint;
  readonly inputTokens: bigint;
  readonly routingMode: RoutingMode | null;
}

export interface OverviewTrendAggregateRow {
  readonly bucket: string;
  readonly calls: number;
  readonly fallbacks: number;
}

export interface OverviewCapabilityCostRow {
  readonly capabilityFamily: string;
  readonly calls: number;
  readonly costCnyMicros: number;
  readonly directPoints: number;
  readonly aggregatedPoints: number;
}

export interface OverviewAggregateResult {
  readonly core: OverviewCoreAggregateRow;
  readonly models: readonly OverviewModelAggregateRow[];
  readonly profiles: readonly OverviewProfileAggregateRow[];
  readonly trend: readonly OverviewTrendAggregateRow[];
  readonly capabilities: readonly OverviewCapabilityCostRow[];
}

export interface CanaryLaneAggregateRow {
  readonly trafficLane: ModelTrafficLane;
  readonly calls: number;
  readonly succeededCalls: number;
  readonly ttftP95Ms: number | null;
  readonly tpotP50TokensPerSec: number | null;
  readonly cachedTokens: bigint;
  readonly inputTokens: bigint;
  readonly jsonEligibleCalls: number;
  readonly jsonRepairedCalls: number;
  readonly totalCostMicros: number;
  readonly canaryFallbackCalls: number;
}

export interface SessionInvocationSummaryRow {
  readonly totalCalls: number;
  readonly cachedTokens: bigint;
  readonly totalInputTokens: bigint;
  readonly totalOutputTokens: number;
  readonly totalCostCnyMicros: number;
  readonly totalChargedPoints: number;
}

function buildWhereSql(filter: {
  readonly since?: Date;
  readonly trafficSource?: 'all' | 'merchant' | 'platform';
  readonly profileKey?: string;
  readonly modelKey?: string;
}) {
  const parts = [sql`1 = 1`];
  if (filter.since) parts.push(sql`created_at >= ${filter.since}`);
  if (filter.trafficSource === 'platform') {
    parts.push(sql`tenant_id = ${PLATFORM_TENANT_ID}`);
  } else if (filter.trafficSource === 'merchant') {
    parts.push(sql`tenant_id <> ${PLATFORM_TENANT_ID}`);
  }
  if (filter.profileKey) parts.push(sql`profile_key = ${filter.profileKey}`);
  if (filter.modelKey) parts.push(sql`model_key = ${filter.modelKey}`);
  return sql.join(parts, sql` AND `);
}

function toNullableNumber(val: unknown): number | null {
  if (val === null || val === undefined) return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function toBigInt(val: unknown): bigint {
  if (val === null || val === undefined) return 0n;
  if (typeof val === 'bigint') return val;
  return BigInt(String(val));
}

/**
 * 955 模型网关精细观测 PG SQL 原生聚合仓储（平台管理员事务专属）：
 * 全部统计在数据库侧完成，严禁将明细行拉入 Node 内存遍历（BR-08 / BR-09 / NFR-02）。
 */
export const modelInvocationAnalyticsRepository = {
  /** 5 条窄 SQL 顺序聚合运行大盘全部核心、体验、治理、分布与趋势指标（避免单事务连接并发查询触发 pg@9.0 废弃警告） */
  async getOverviewAggregatePlatform(
    tx: PlatformTx,
    filter: OverviewAggregateFilter,
  ): Promise<OverviewAggregateResult> {
    const whereSql = buildWhereSql(filter);
    const truncUnit = filter.bucketBy === 'hour' ? 'hour' : 'day';
    const bucketFmt = filter.bucketBy === 'hour' ? 'MM-DD HH24:00' : 'MM-DD';

    const coreRes = await tx.execute(sql`
        SELECT
          COUNT(*)::int AS total_calls,
          COUNT(*) FILTER (WHERE status = 'SUCCEEDED')::int AS succeeded_calls,
          COUNT(*) FILTER (WHERE status = 'FAILED')::int AS failed_calls,
          COALESCE(SUM(cost_cny_micros), 0)::bigint AS total_cost_micros,
          COALESCE(SUM(charged_points), 0)::bigint AS total_direct_points,
          COALESCE(SUM(COALESCE(computed_points, 0)), 0)::bigint AS total_aggregated_points,
          COALESCE(percentile_cont(0.95) WITHIN GROUP (ORDER BY total_latency_ms), 0) AS p95_latency_ms,
          percentile_cont(0.50) WITHIN GROUP (ORDER BY ttft_ms)
            FILTER (WHERE status = 'SUCCEEDED' AND ttft_ms IS NOT NULL AND ttft_ms > 0) AS ttft_p50_ms,
          percentile_cont(0.95) WITHIN GROUP (ORDER BY ttft_ms)
            FILTER (WHERE status = 'SUCCEEDED' AND ttft_ms IS NOT NULL AND ttft_ms > 0) AS ttft_p95_ms,
          percentile_cont(0.50) WITHIN GROUP (
            ORDER BY ((output_tokens + COALESCE(reasoning_tokens, 0))::double precision
              / ((total_latency_ms - ttft_ms)::double precision / 1000.0))
          ) FILTER (
            WHERE status = 'SUCCEEDED'
              AND ttft_ms IS NOT NULL AND ttft_ms > 0
              AND (output_tokens + COALESCE(reasoning_tokens, 0)) >= 2
              AND (total_latency_ms - ttft_ms) >= 50
          ) AS tpot_p50,
          COALESCE(SUM(input_cached_tokens), 0)::bigint AS total_cached_tokens,
          COALESCE(SUM(input_uncached_tokens + input_cached_tokens), 0)::bigint AS total_input_tokens,
          COUNT(*) FILTER (WHERE sticky_hit IS TRUE)::int AS sticky_hit_calls,
          COUNT(*) FILTER (WHERE sticky_hit IS NOT NULL)::int AS sticky_eligible_calls,
          COUNT(*) FILTER (WHERE routing_mode = 'auto_tier')::int AS auto_tier_calls,
          COUNT(*) FILTER (WHERE routing_mode = 'auto_tier' AND resolved_tier = 'fast')::int AS fast_calls,
          COUNT(*) FILTER (WHERE routing_mode = 'auto_tier' AND resolved_tier = 'pro')::int AS pro_calls,
          COUNT(*) FILTER (WHERE tier_decision_source IN ('custom_router', 'custom_router_fallback'))::int AS jev_total_calls,
          COUNT(*) FILTER (WHERE tier_decision_source = 'custom_router' AND resolved_tier = 'fast')::int AS jev_fast_calls,
          COUNT(*) FILTER (WHERE tier_decision_source = 'custom_router' AND resolved_tier = 'pro')::int AS jev_pro_calls,
          COUNT(*) FILTER (WHERE tier_decision_source = 'custom_router_fallback')::int AS jev_fallback_calls,
          percentile_cont(0.95) WITHIN GROUP (ORDER BY tier_decision_latency_ms)
            FILTER (WHERE tier_decision_latency_ms IS NOT NULL) AS jev_p95_latency_ms,
          COUNT(*) FILTER (
            WHERE traffic_lane = 'primary'
              AND jsonb_array_length(COALESCE(fallback_trace_json, '[]'::jsonb)) > 1
          )::int AS primary_fallback_calls,
          COUNT(*) FILTER (WHERE traffic_lane = 'canary')::int AS canary_total_calls,
          COUNT(*) FILTER (WHERE canary_fallback IS TRUE)::int AS canary_fallback_calls,
          COUNT(*) FILTER (WHERE json_repair_level IS NOT NULL)::int AS json_eligible_calls,
          COUNT(*) FILTER (WHERE json_repair_level IN ('L1', 'L2', 'L3'))::int AS json_repaired_calls,
          COUNT(*) FILTER (WHERE json_repair_level = 'L1')::int AS json_l1_calls,
          COUNT(*) FILTER (WHERE json_repair_level = 'L2')::int AS json_l2_calls,
          COUNT(*) FILTER (WHERE json_repair_level = 'L3')::int AS json_l3_calls
      FROM model_invocation_logs
      WHERE ${whereSql}
    `);

    const modelRes = await tx.execute(sql`
        SELECT
          model_key,
          COUNT(*)::int AS calls,
          COALESCE(SUM(cost_cny_micros), 0)::bigint AS cost_cny_micros,
          COALESCE(SUM(input_uncached_tokens + input_cached_tokens + output_tokens), 0)::bigint AS total_tokens,
          COALESCE(SUM(input_cached_tokens), 0)::bigint AS cached_tokens,
          COALESCE(SUM(cache_write_tokens), 0)::bigint AS cache_write_tokens,
          COUNT(*) FILTER (WHERE input_cached_tokens > 0 OR cache_write_tokens > 0)::int AS calls_with_cache
        FROM model_invocation_logs
        WHERE ${whereSql}
      GROUP BY model_key
      ORDER BY calls DESC
    `);

    const profileRes = await tx.execute(sql`
        SELECT
          COALESCE(profile_key, 'direct_model') AS profile_key,
          COUNT(*)::int AS calls,
          COALESCE(SUM(cost_cny_micros), 0)::bigint AS cost_cny_micros,
          COALESCE(SUM(charged_points), 0)::bigint AS points,
          percentile_cont(0.95) WITHIN GROUP (ORDER BY ttft_ms)
            FILTER (WHERE status = 'SUCCEEDED' AND ttft_ms IS NOT NULL AND ttft_ms > 0) AS ttft_p95_ms,
          COALESCE(SUM(input_cached_tokens), 0)::bigint AS cached_tokens,
          COALESCE(SUM(input_uncached_tokens + input_cached_tokens), 0)::bigint AS input_tokens,
          MAX(routing_mode) AS routing_mode
        FROM model_invocation_logs
        WHERE ${whereSql}
        GROUP BY COALESCE(profile_key, 'direct_model')
      ORDER BY calls DESC
      LIMIT 12
    `);

    const trendRes = await tx.execute(sql`
        SELECT
          to_char(date_trunc(${truncUnit}, created_at AT TIME ZONE 'Asia/Shanghai'), ${bucketFmt}) AS bucket,
          COUNT(*)::int AS calls,
          COALESCE(SUM(GREATEST(jsonb_array_length(COALESCE(fallback_trace_json, '[]'::jsonb)) - 1, 0)), 0)::int AS fallbacks
        FROM model_invocation_logs
        WHERE ${whereSql}
      GROUP BY 1
      ORDER BY MIN(created_at) ASC
    `);

    const capRes = await tx.execute(sql`
        SELECT
          capability_family,
          COUNT(*)::int AS calls,
          COALESCE(SUM(cost_cny_micros), 0)::bigint AS cost_cny_micros,
          COALESCE(SUM(charged_points), 0)::bigint AS direct_points,
          COALESCE(SUM(COALESCE(computed_points, 0)), 0)::bigint AS aggregated_points
        FROM model_invocation_logs
        WHERE ${whereSql}
      GROUP BY capability_family
      ORDER BY cost_cny_micros DESC
    `);

    const c = (coreRes.rows[0] ?? {}) as Record<string, unknown>;
    const core: OverviewCoreAggregateRow = {
      totalCalls: Number(c.total_calls ?? 0),
      succeededCalls: Number(c.succeeded_calls ?? 0),
      failedCalls: Number(c.failed_calls ?? 0),
      totalCostMicros: Number(c.total_cost_micros ?? 0),
      totalDirectPoints: Number(c.total_direct_points ?? 0),
      totalAggregatedPoints: Number(c.total_aggregated_points ?? 0),
      p95LatencyMs: Math.round(Number(c.p95_latency_ms ?? 0)),
      ttftP50Ms: toNullableNumber(c.ttft_p50_ms) !== null ? Math.round(Number(c.ttft_p50_ms)) : null,
      ttftP95Ms: toNullableNumber(c.ttft_p95_ms) !== null ? Math.round(Number(c.ttft_p95_ms)) : null,
      tpotP50TokensPerSec:
        toNullableNumber(c.tpot_p50) !== null ? Math.round(Number(c.tpot_p50) * 10) / 10 : null,
      totalCachedTokens: toBigInt(c.total_cached_tokens),
      totalInputTokens: toBigInt(c.total_input_tokens),
      stickyHitCalls: Number(c.sticky_hit_calls ?? 0),
      stickyEligibleCalls: Number(c.sticky_eligible_calls ?? 0),
      autoTierCalls: Number(c.auto_tier_calls ?? 0),
      fastCalls: Number(c.fast_calls ?? 0),
      proCalls: Number(c.pro_calls ?? 0),
      jevTotalCalls: Number(c.jev_total_calls ?? 0),
      jevFastCalls: Number(c.jev_fast_calls ?? 0),
      jevProCalls: Number(c.jev_pro_calls ?? 0),
      jevFallbackCalls: Number(c.jev_fallback_calls ?? 0),
      jevP95LatencyMs:
        toNullableNumber(c.jev_p95_latency_ms) !== null ? Math.round(Number(c.jev_p95_latency_ms)) : null,
      primaryFallbackCalls: Number(c.primary_fallback_calls ?? 0),
      canaryTotalCalls: Number(c.canary_total_calls ?? 0),
      canaryFallbackCalls: Number(c.canary_fallback_calls ?? 0),
      jsonEligibleCalls: Number(c.json_eligible_calls ?? 0),
      jsonRepairedCalls: Number(c.json_repaired_calls ?? 0),
      jsonL1Calls: Number(c.json_l1_calls ?? 0),
      jsonL2Calls: Number(c.json_l2_calls ?? 0),
      jsonL3Calls: Number(c.json_l3_calls ?? 0),
    };

    const models: OverviewModelAggregateRow[] = (modelRes.rows as Record<string, unknown>[]).map((r) => ({
      modelKey: String(r.model_key),
      calls: Number(r.calls ?? 0),
      costCnyMicros: Number(r.cost_cny_micros ?? 0),
      totalTokens: Number(r.total_tokens ?? 0),
      cachedTokens: toBigInt(r.cached_tokens),
      cacheWriteTokens: toBigInt(r.cache_write_tokens),
      callsWithCache: Number(r.calls_with_cache ?? 0),
    }));

    const profiles: OverviewProfileAggregateRow[] = (profileRes.rows as Record<string, unknown>[]).map((r) => ({
      profileKey: String(r.profile_key),
      calls: Number(r.calls ?? 0),
      costCnyMicros: Number(r.cost_cny_micros ?? 0),
      points: Number(r.points ?? 0),
      ttftP95Ms: toNullableNumber(r.ttft_p95_ms) !== null ? Math.round(Number(r.ttft_p95_ms)) : null,
      cachedTokens: toBigInt(r.cached_tokens),
      inputTokens: toBigInt(r.input_tokens),
      routingMode: (r.routing_mode as RoutingMode | null) ?? null,
    }));

    const trend: OverviewTrendAggregateRow[] = (trendRes.rows as Record<string, unknown>[]).map((r) => ({
      bucket: String(r.bucket),
      calls: Number(r.calls ?? 0),
      fallbacks: Number(r.fallbacks ?? 0),
    }));

    const capabilities: OverviewCapabilityCostRow[] = (capRes.rows as Record<string, unknown>[]).map((r) => ({
      capabilityFamily: String(r.capability_family),
      calls: Number(r.calls ?? 0),
      costCnyMicros: Number(r.cost_cny_micros ?? 0),
      directPoints: Number(r.direct_points ?? 0),
      aggregatedPoints: Number(r.aggregated_points ?? 0),
    }));

    return { core, models, profiles, trend, capabilities };
  },

  /** 955 FR-06：按策略与档位对比主链 vs 灰度核心体验与成本指标（受 canaryStartedAt 隔离） */
  async getCanaryComparePlatform(
    tx: PlatformTx,
    input: {
      readonly profileKey: string;
      readonly tier: 'fixed' | 'fast' | 'pro';
      readonly since: Date;
      readonly trafficSource: 'all' | 'merchant' | 'platform';
    },
  ): Promise<readonly CanaryLaneAggregateRow[]> {
    const parts = [
      sql`created_at >= ${input.since}`,
      sql`profile_key = ${input.profileKey}`,
    ];
    if (input.trafficSource === 'platform') {
      parts.push(sql`tenant_id = ${PLATFORM_TENANT_ID}`);
    } else if (input.trafficSource === 'merchant') {
      parts.push(sql`tenant_id <> ${PLATFORM_TENANT_ID}`);
    }
    if (input.tier === 'fixed') {
      parts.push(sql`(routing_mode = 'fixed' OR resolved_tier IS NULL)`);
    } else {
      parts.push(sql`resolved_tier = ${input.tier}`);
    }
    const whereSql = sql.join(parts, sql` AND `);

    const res = await tx.execute(sql`
      SELECT
        traffic_lane,
        COUNT(*)::int AS calls,
        COUNT(*) FILTER (WHERE status = 'SUCCEEDED')::int AS succeeded_calls,
        percentile_cont(0.95) WITHIN GROUP (ORDER BY ttft_ms)
          FILTER (WHERE status = 'SUCCEEDED' AND ttft_ms IS NOT NULL AND ttft_ms > 0) AS ttft_p95_ms,
        percentile_cont(0.50) WITHIN GROUP (
          ORDER BY ((output_tokens + COALESCE(reasoning_tokens, 0))::double precision
            / ((total_latency_ms - ttft_ms)::double precision / 1000.0))
        ) FILTER (
          WHERE status = 'SUCCEEDED'
            AND ttft_ms IS NOT NULL AND ttft_ms > 0
            AND (output_tokens + COALESCE(reasoning_tokens, 0)) >= 2
            AND (total_latency_ms - ttft_ms) >= 50
        ) AS tpot_p50,
        COALESCE(SUM(input_cached_tokens), 0)::bigint AS cached_tokens,
        COALESCE(SUM(input_uncached_tokens + input_cached_tokens), 0)::bigint AS input_tokens,
        COUNT(*) FILTER (WHERE json_repair_level IS NOT NULL)::int AS json_eligible_calls,
        COUNT(*) FILTER (WHERE json_repair_level IN ('L1', 'L2', 'L3'))::int AS json_repaired_calls,
        COALESCE(SUM(cost_cny_micros), 0)::bigint AS total_cost_micros,
        COUNT(*) FILTER (WHERE canary_fallback IS TRUE)::int AS canary_fallback_calls
      FROM model_invocation_logs
      WHERE ${whereSql}
      GROUP BY traffic_lane
    `);

    return (res.rows as Record<string, unknown>[]).map((r) => ({
      trafficLane: (r.traffic_lane === 'canary' ? 'canary' : 'primary') as ModelTrafficLane,
      calls: Number(r.calls ?? 0),
      succeededCalls: Number(r.succeeded_calls ?? 0),
      ttftP95Ms: toNullableNumber(r.ttft_p95_ms) !== null ? Math.round(Number(r.ttft_p95_ms)) : null,
      tpotP50TokensPerSec:
        toNullableNumber(r.tpot_p50) !== null ? Math.round(Number(r.tpot_p50) * 10) / 10 : null,
      cachedTokens: toBigInt(r.cached_tokens),
      inputTokens: toBigInt(r.input_tokens),
      jsonEligibleCalls: Number(r.json_eligible_calls ?? 0),
      jsonRepairedCalls: Number(r.json_repaired_calls ?? 0),
      totalCostMicros: Number(r.total_cost_micros ?? 0),
      canaryFallbackCalls: Number(r.canary_fallback_calls ?? 0),
    }));
  },

  /** 955 FR-05：列出窗口内存在灰度流量的策略 Key（用于大盘第 3 层按需显隐） */
  async listCanaryActiveProfileKeysPlatform(
    tx: PlatformTx,
    input: { readonly since: Date; readonly trafficSource: 'all' | 'merchant' | 'platform' },
  ): Promise<string[]> {
    const parts = [
      sql`traffic_lane = 'canary'`,
      sql`created_at >= ${input.since}`,
      sql`profile_key IS NOT NULL`,
    ];
    if (input.trafficSource === 'platform') {
      parts.push(sql`tenant_id = ${PLATFORM_TENANT_ID}`);
    } else if (input.trafficSource === 'merchant') {
      parts.push(sql`tenant_id <> ${PLATFORM_TENANT_ID}`);
    }
    const res = await tx.execute(sql`
      SELECT DISTINCT profile_key
      FROM model_invocation_logs
      WHERE ${sql.join(parts, sql` AND `)}
    `);
    return (res.rows as Record<string, unknown>[]).map((r) => String(r.profile_key));
  },

  /** 955 FR-08：按 sessionId 或 turnId 精准聚合单会话/单轮次消耗摘要 */
  async getSessionSummaryPlatform(
    tx: PlatformTx,
    input: {
      readonly matchType: 'session' | 'turn';
      readonly matchValue: string;
      readonly since?: Date;
      readonly trafficSource?: 'all' | 'merchant' | 'platform';
    },
  ): Promise<SessionInvocationSummaryRow> {
    const parts = [
      input.matchType === 'session'
        ? sql`agent_trace_json->>'sessionId' = ${input.matchValue}`
        : sql`agent_trace_json->>'turnId' = ${input.matchValue}`,
    ];
    if (input.since) parts.push(sql`created_at >= ${input.since}`);
    if (input.trafficSource === 'platform') {
      parts.push(sql`tenant_id = ${PLATFORM_TENANT_ID}`);
    } else if (input.trafficSource === 'merchant') {
      parts.push(sql`tenant_id <> ${PLATFORM_TENANT_ID}`);
    }
    const res = await tx.execute(sql`
      SELECT
        COUNT(*)::int AS total_calls,
        COALESCE(SUM(input_cached_tokens), 0)::bigint AS cached_tokens,
        COALESCE(SUM(input_uncached_tokens + input_cached_tokens), 0)::bigint AS total_input_tokens,
        COALESCE(SUM(output_tokens), 0)::bigint AS total_output_tokens,
        COALESCE(SUM(cost_cny_micros), 0)::bigint AS total_cost_cny_micros,
        COALESCE(SUM(charged_points), 0)::bigint AS total_charged_points
      FROM model_invocation_logs
      WHERE ${sql.join(parts, sql` AND `)}
    `);
    const r = (res.rows[0] ?? {}) as Record<string, unknown>;
    return {
      totalCalls: Number(r.total_calls ?? 0),
      cachedTokens: toBigInt(r.cached_tokens),
      totalInputTokens: toBigInt(r.total_input_tokens),
      totalOutputTokens: Number(r.total_output_tokens ?? 0),
      totalCostCnyMicros: Number(r.total_cost_cny_micros ?? 0),
      totalChargedPoints: Number(r.total_charged_points ?? 0),
    };
  },
};
