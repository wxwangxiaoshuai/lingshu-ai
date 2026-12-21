import { and, asc, desc, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
import {
  DESKTOP_PROBE_ENGINES,
  IdFactory,
  type DesktopProbeEngine,
  type GeoKeywordCategory,
  type GeoKeywordId,
  type GeoProbeEngine,
  type GeoProbeMode,
  type GeoProbeResultId,
  type GeoProbeRunId,
  type GeoProbeRunStatus,
  type GeoProbeTriggerSource,
  type StoreId,
  type TenantId,
} from '@lingshu/shared';
import type { TenantTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import {
  geoIntentKeywords,
  geoMonthlyQuotas,
  geoProbeResults,
  geoProbeRuns,
  geoTenantStates,
  type GeoIntentKeywordRow,
  type GeoMonthlyQuotaRow,
  type GeoProbeResultRow,
  type GeoProbeRunRow,
  type GeoTenantStateRow,
} from '../schema/geo.js';

/**
 * GEO 租户状态、月度词次账本、意图词库与双模探针仓储（强制显式 tenantId + TenantTx）
 */
export const geoProbeRepository = {
  /** 锁或懒创建租户 GEO 状态行（用于 TRIAL 计数防并发超领、单槽位 claim 防 READ COMMITTED 双 claim） */
  async lockOrCreateTenantState(tx: TenantTx, tenantId: TenantId): Promise<GeoTenantStateRow> {
    const scope = createTenantScope(tx, tenantId);
    await tx
      .insert(geoTenantStates)
      .values({ tenantId })
      .onConflictDoNothing({ target: geoTenantStates.tenantId });
    const [row] = await scope.selectFrom(geoTenantStates).for('update').limit(1);
    return row!;
  },

  async findTenantState(tx: TenantTx, tenantId: TenantId): Promise<GeoTenantStateRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope.selectFrom(geoTenantStates).limit(1);
    return row ?? null;
  },

  async updateTenantState(
    tx: TenantTx,
    tenantId: TenantId,
    patch: Partial<Omit<typeof geoTenantStates.$inferInsert, 'tenantId'>>,
  ): Promise<GeoTenantStateRow> {
    const scope = createTenantScope(tx, tenantId);
    await this.lockOrCreateTenantState(tx, tenantId);
    const [row] = await scope
      .update(geoTenantStates, { ...patch, updatedAt: new Date() })
      .returning();
    return row!;
  },

  /** 统一锁序第 1 步：先锁 geo_monthly_quotas（INSERT ON CONFLICT DO NOTHING + FOR UPDATE） */
  async lockOrCreateMonthlyQuota(
    tx: TenantTx,
    tenantId: TenantId,
    periodYm: string,
  ): Promise<GeoMonthlyQuotaRow> {
    const scope = createTenantScope(tx, tenantId);
    await tx
      .insert(geoMonthlyQuotas)
      .values({
        id: IdFactory.geoMonthlyQuota(),
        tenantId,
        periodYm,
      })
      .onConflictDoNothing({ target: [geoMonthlyQuotas.tenantId, geoMonthlyQuotas.periodYm] });
    const [row] = await scope
      .selectFrom(geoMonthlyQuotas, eq(geoMonthlyQuotas.periodYm, periodYm))
      .for('update')
      .limit(1);
    return row!;
  },

  async findMonthlyQuota(
    tx: TenantTx,
    tenantId: TenantId,
    periodYm: string,
  ): Promise<GeoMonthlyQuotaRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .selectFrom(geoMonthlyQuotas, eq(geoMonthlyQuotas.periodYm, periodYm))
      .limit(1);
    return row ?? null;
  },

  async incrementReservedWords(
    tx: TenantTx,
    tenantId: TenantId,
    periodYm: string,
    delta: number,
  ): Promise<void> {
    const scope = createTenantScope(tx, tenantId);
    await scope.update(
      geoMonthlyQuotas,
      {
        desktopProbeReserved: sql`${geoMonthlyQuotas.desktopProbeReserved} + ${delta}`,
        updatedAt: new Date(),
      },
      eq(geoMonthlyQuotas.periodYm, periodYm),
    );
  },

  async releaseReservedWords(
    tx: TenantTx,
    tenantId: TenantId,
    periodYm: string,
    delta: number,
  ): Promise<void> {
    const scope = createTenantScope(tx, tenantId);
    await scope.update(
      geoMonthlyQuotas,
      {
        desktopProbeReserved: sql`GREATEST(0, ${geoMonthlyQuotas.desktopProbeReserved} - ${delta})`,
        updatedAt: new Date(),
      },
      eq(geoMonthlyQuotas.periodYm, periodYm),
    );
  },

  async commitReservedWords(
    tx: TenantTx,
    tenantId: TenantId,
    periodYm: string,
    delta: number,
  ): Promise<void> {
    const scope = createTenantScope(tx, tenantId);
    await scope.update(
      geoMonthlyQuotas,
      {
        desktopProbeReserved: sql`GREATEST(0, ${geoMonthlyQuotas.desktopProbeReserved} - ${delta})`,
        desktopProbeUsed: sql`${geoMonthlyQuotas.desktopProbeUsed} + ${delta}`,
        updatedAt: new Date(),
      },
      eq(geoMonthlyQuotas.periodYm, periodYm),
    );
  },

  // ── 意图词库 ──────────────────────────────────────────────────────────────────

  async listKeywords(
    tx: TenantTx,
    tenantId: TenantId,
    opts?: { readonly status?: 'ACTIVE' | 'ARCHIVED' },
  ): Promise<GeoIntentKeywordRow[]> {
    const scope = createTenantScope(tx, tenantId);
    const conds = [isNull(geoIntentKeywords.deletedAt)];
    if (opts?.status) conds.push(eq(geoIntentKeywords.status, opts.status));
    return scope
      .selectFrom(geoIntentKeywords, ...conds)
      .orderBy(asc(geoIntentKeywords.priorityOrder), asc(geoIntentKeywords.createdAt));
  },

  async countActiveKeywords(tx: TenantTx, tenantId: TenantId): Promise<number> {
    const scope = createTenantScope(tx, tenantId);
    const [res] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(geoIntentKeywords)
      .where(
        scope.where(
          geoIntentKeywords,
          eq(geoIntentKeywords.status, 'ACTIVE'),
          isNull(geoIntentKeywords.deletedAt),
        ),
      );
    return res?.count ?? 0;
  },

  async filterActiveKeywordsWithinPlanWindow(
    tx: TenantTx,
    tenantId: TenantId,
    requestedIds: readonly GeoKeywordId[],
    maxWindow: number,
  ): Promise<GeoIntentKeywordRow[]> {
    if (requestedIds.length === 0 || maxWindow <= 0) return [];
    const scope = createTenantScope(tx, tenantId);
    const activeWindow = await scope
      .selectFrom(
        geoIntentKeywords,
        eq(geoIntentKeywords.status, 'ACTIVE'),
        isNull(geoIntentKeywords.deletedAt),
      )
      .orderBy(asc(geoIntentKeywords.priorityOrder), asc(geoIntentKeywords.createdAt))
      .limit(maxWindow);
    const reqSet = new Set<string>(requestedIds);
    return activeWindow.filter((k) => reqSet.has(k.id));
  },

  async createKeyword(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly storeId?: StoreId | null;
      readonly keyword: string;
      readonly category: GeoKeywordCategory;
      readonly competitorNames?: readonly string[];
      readonly priorityOrder?: number;
    },
  ): Promise<GeoIntentKeywordRow> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope.tx
      .insert(geoIntentKeywords)
      .values({
        id: IdFactory.geoKeyword(),
        tenantId,
        storeId: input.storeId ?? null,
        keyword: input.keyword.trim(),
        category: input.category,
        competitorNames: [...(input.competitorNames ?? [])],
        priorityOrder: input.priorityOrder ?? 100,
      })
      .returning();
    return row!;
  },

  async updateKeyword(
    tx: TenantTx,
    tenantId: TenantId,
    keywordId: GeoKeywordId,
    patch: Partial<Omit<typeof geoIntentKeywords.$inferInsert, 'id' | 'tenantId'>>,
  ): Promise<GeoIntentKeywordRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .update(
        geoIntentKeywords,
        { ...patch, updatedAt: new Date() },
        eq(geoIntentKeywords.id, keywordId),
        isNull(geoIntentKeywords.deletedAt),
      )
      .returning();
    return row ?? null;
  },

  // ── 探针批次与单槽位串行接力结果 ───────────────────────────────────────────────

  async findProbeRunByIdempotencyKey(
    tx: TenantTx,
    tenantId: TenantId,
    idempotencyKey: string,
  ): Promise<GeoProbeRunRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .selectFrom(geoProbeRuns, eq(geoProbeRuns.idempotencyKey, idempotencyKey))
      .limit(1);
    return row ?? null;
  },

  async findProbeRunById(
    tx: TenantTx,
    tenantId: TenantId,
    probeRunId: GeoProbeRunId,
  ): Promise<GeoProbeRunRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .selectFrom(geoProbeRuns, eq(geoProbeRuns.id, probeRunId))
      .limit(1);
    return row ?? null;
  },

  async findKeywordById(
    tx: TenantTx,
    tenantId: TenantId,
    keywordId: GeoKeywordId,
  ): Promise<GeoIntentKeywordRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .selectFrom(geoIntentKeywords, eq(geoIntentKeywords.id, keywordId), isNull(geoIntentKeywords.deletedAt))
      .limit(1);
    return row ?? null;
  },

  async lockProbeRun(
    tx: TenantTx,
    tenantId: TenantId,
    probeRunId: GeoProbeRunId,
  ): Promise<GeoProbeRunRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .selectFrom(geoProbeRuns, eq(geoProbeRuns.id, probeRunId))
      .for('update')
      .limit(1);
    return row ?? null;
  },

  async createProbeRunAndPendingResults(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly idempotencyKey: string;
      readonly requestFingerprint: string;
      readonly probeMode: GeoProbeMode;
      readonly triggerSource: GeoProbeTriggerSource;
      readonly keywordIds: readonly GeoKeywordId[];
      readonly engines: readonly (DesktopProbeEngine | GeoProbeEngine)[];
      readonly wordCreditsReserved: number;
    },
  ): Promise<{ readonly run: GeoProbeRunRow; readonly results: GeoProbeResultRow[] }> {
    const scope = createTenantScope(tx, tenantId);
    const runId = IdFactory.geoProbeRun();
    const [run] = await scope.tx
      .insert(geoProbeRuns)
      .values({
        id: runId,
        tenantId,
        probeMode: input.probeMode,
        triggerSource: input.triggerSource,
        status: 'RUNNING',
        wordCreditsReserved: input.wordCreditsReserved,
        idempotencyKey: input.idempotencyKey,
        requestFingerprint: input.requestFingerprint,
      })
      .returning();

    const rowsToInsert = input.keywordIds.flatMap((keywordId) =>
      input.engines.map((engine) => ({
        id: IdFactory.geoProbeResult(),
        tenantId,
        probeRunId: runId,
        keywordId,
        engine,
        status: 'PENDING',
        wordSettled: false,
      })),
    );
    const results =
      rowsToInsert.length > 0 ? await tx.insert(geoProbeResults).values(rowsToInsert).returning() : [];
    return { run: run!, results };
  },

  /** 单槽位串行接力 claim：先锁 geo_tenant_states 防 READ COMMITTED 双 claim，若无在途则原子切 PENDING -> DISPATCHING */
  async claimNextPendingProbeResultIfSlotIdle(
    tx: TenantTx,
    tenantId: TenantId,
  ): Promise<(GeoProbeResultRow & { readonly keywordText: string }) | null> {
    await this.lockOrCreateTenantState(tx, tenantId);
    const scope = createTenantScope(tx, tenantId);
    const [inFlight] = await scope
      .selectFrom(
        geoProbeResults,
        inArray(geoProbeResults.engine, [...DESKTOP_PROBE_ENGINES]),
        inArray(geoProbeResults.status, ['DISPATCHING', 'RUNNING']),
      )
      .limit(1);
    if (inFlight) return null;

    const [candidate] = await scope
      .selectFrom(
        geoProbeResults,
        inArray(geoProbeResults.engine, [...DESKTOP_PROBE_ENGINES]),
        eq(geoProbeResults.status, 'PENDING'),
      )
      .orderBy(asc(geoProbeResults.createdAt), asc(geoProbeResults.id))
      .limit(1);
    if (!candidate) return null;

    const [claimed] = await scope
      .update(
        geoProbeResults,
        { status: 'DISPATCHING', updatedAt: new Date() },
        eq(geoProbeResults.id, candidate.id),
        eq(geoProbeResults.status, 'PENDING'),
      )
      .returning();
    if (!claimed) return null;

    const [kw] = await scope
      .selectFrom(geoIntentKeywords, eq(geoIntentKeywords.id, claimed.keywordId))
      .limit(1);
    return { ...claimed, keywordText: kw?.keyword ?? '' };
  },

  async bindDesktopExecutionId(
    tx: TenantTx,
    tenantId: TenantId,
    probeResultId: GeoProbeResultId,
    desktopExecutionId: string,
  ): Promise<void> {
    const scope = createTenantScope(tx, tenantId);
    // 仅当结果仍处于 DISPATCHING 时推进为 RUNNING，防止早到终态回执被倒退覆写锁死单槽位
    await scope.update(
      geoProbeResults,
      { desktopExecutionId, status: 'RUNNING', updatedAt: new Date() },
      eq(geoProbeResults.id, probeResultId),
      eq(geoProbeResults.status, 'DISPATCHING'),
    );
  },

  async findProbeResultById(
    tx: TenantTx,
    tenantId: TenantId,
    probeResultId: GeoProbeResultId,
  ): Promise<GeoProbeResultRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .selectFrom(geoProbeResults, eq(geoProbeResults.id, probeResultId))
      .limit(1);
    return row ?? null;
  },

  async findProbeResultByDesktopExecOrId(
    tx: TenantTx,
    tenantId: TenantId,
    desktopExecutionId?: string | null,
    fallbackProbeResultId?: GeoProbeResultId | null,
  ): Promise<GeoProbeResultRow | null> {
    const scope = createTenantScope(tx, tenantId);
    if (desktopExecutionId) {
      const [row] = await scope
        .selectFrom(geoProbeResults, eq(geoProbeResults.desktopExecutionId, desktopExecutionId))
        .limit(1);
      if (row) return row;
    }
    if (fallbackProbeResultId) {
      return this.findProbeResultById(tx, tenantId, fallbackProbeResultId);
    }
    return null;
  },

  async markProbeResultTerminal(
    tx: TenantTx,
    tenantId: TenantId,
    probeResultId: GeoProbeResultId,
    patch: {
      readonly status: 'SUCCEEDED' | 'FAILED' | 'CANCELLED';
      readonly errorCode?: string | null;
      readonly brandMentioned?: boolean | null;
      readonly brandRank?: number | null;
      readonly answerSummary?: string | null;
      readonly citedDomains?: string[];
      readonly citedUrlsJson?: Array<{ title?: string; url: string; domain: string }>;
      readonly competitorsMentioned?: string[];
      readonly screenshotCosKey?: string | null;
    },
  ): Promise<GeoProbeResultRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .update(
        geoProbeResults,
        { ...patch, updatedAt: new Date() },
        eq(geoProbeResults.id, probeResultId),
        inArray(geoProbeResults.status, ['PENDING', 'DISPATCHING', 'RUNNING']),
      )
      .returning();
    return row ?? null;
  },

  async listProbeResultsForRun(
    tx: TenantTx,
    tenantId: TenantId,
    probeRunId: GeoProbeRunId,
  ): Promise<GeoProbeResultRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope.selectFrom(geoProbeResults, eq(geoProbeResults.probeRunId, probeRunId));
  },

  async updateProbeRunStatus(
    tx: TenantTx,
    tenantId: TenantId,
    probeRunId: GeoProbeRunId,
    status: GeoProbeRunStatus,
  ): Promise<void> {
    const scope = createTenantScope(tx, tenantId);
    await scope.update(
      geoProbeRuns,
      { status, updatedAt: new Date() },
      eq(geoProbeRuns.id, probeRunId),
    );
  },

  async listProbeResultsForKeyword(
    tx: TenantTx,
    tenantId: TenantId,
    probeRunId: GeoProbeRunId,
    keywordId: GeoKeywordId,
  ): Promise<GeoProbeResultRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope.selectFrom(
      geoProbeResults,
      eq(geoProbeResults.probeRunId, probeRunId),
      eq(geoProbeResults.keywordId, keywordId),
    );
  },

  async markKeywordSettled(
    tx: TenantTx,
    tenantId: TenantId,
    probeRunId: GeoProbeRunId,
    keywordId: GeoKeywordId,
    delta: { readonly refunded: number; readonly charged: number },
  ): Promise<void> {
    const scope = createTenantScope(tx, tenantId);
    await scope.update(
      geoProbeResults,
      { wordSettled: true, updatedAt: new Date() },
      eq(geoProbeResults.probeRunId, probeRunId),
      eq(geoProbeResults.keywordId, keywordId),
    );
    await scope.update(
      geoProbeRuns,
      {
        wordCreditsRefunded: sql`${geoProbeRuns.wordCreditsRefunded} + ${delta.refunded}`,
        wordCreditsCharged: sql`${geoProbeRuns.wordCreditsCharged} + ${delta.charged}`,
        updatedAt: new Date(),
      },
      eq(geoProbeRuns.id, probeRunId),
    );
  },

  async listRecentProbeResults(
    tx: TenantTx,
    tenantId: TenantId,
    limit = 100,
  ): Promise<GeoProbeResultRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope
      .selectFrom(geoProbeResults)
      .orderBy(desc(geoProbeResults.createdAt))
      .limit(limit);
  },

  async listStaleDispatchingResults(
    tx: TenantTx,
    tenantId: TenantId,
    olderThan: Date,
  ): Promise<GeoProbeResultRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope.selectFrom(
      geoProbeResults,
      eq(geoProbeResults.status, 'DISPATCHING'),
      isNull(geoProbeResults.desktopExecutionId),
      lte(geoProbeResults.updatedAt, olderThan),
    );
  },

  /** 933：查询租户近 N 天内所有已成功探针结果的引用 URL（供探针结算与 30 天补标幂等重算赋值） */
  async listRecentSucceededProbeResultsForCitationMatch(
    tx: TenantTx,
    tenantId: TenantId,
    since: Date,
    limit = 2000,
  ): Promise<
    Array<{
      readonly id: string;
      readonly engine: string;
      readonly citedUrlsJson: Array<{ title?: string; url: string; domain: string }>;
      readonly createdAt: Date;
    }>
  > {
    const scope = createTenantScope(tx, tenantId);
    const rows = await tx
      .select({
        id: geoProbeResults.id,
        engine: geoProbeResults.engine,
        citedUrlsJson: geoProbeResults.citedUrlsJson,
        createdAt: geoProbeResults.createdAt,
      })
      .from(geoProbeResults)
      .where(
        scope.where(
          geoProbeResults,
          eq(geoProbeResults.status, 'SUCCEEDED'),
          gte(geoProbeResults.createdAt, since),
        ),
      )
      .orderBy(desc(geoProbeResults.createdAt))
      .limit(limit);
    return rows.map((r) => ({
      id: r.id,
      engine: r.engine,
      citedUrlsJson: Array.isArray(r.citedUrlsJson) ? r.citedUrlsJson : [],
      createdAt: r.createdAt,
    }));
  },
};
