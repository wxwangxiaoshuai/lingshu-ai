import { and, asc, desc, eq, gt, inArray, isNull, lte, ne, or, sql, type SQL } from 'drizzle-orm';
import {
  IdFactory,
  type DesktopSlotId,
  type StoreId,
  type TenantId,
  type UserId,
  type ViralApprovalId,
  type ViralDraftId,
  type ViralGeneId,
  type ViralMonitorId,
  type ViralPlatform,
  type ViralPublishItemId,
  type ViralPublishItemStatus,
  type ViralRadarItemId,
  type ViralRenderJobId,
  type ViralTaskId,
} from '@lingshu/shared';
import type { PlatformTx, TenantTx } from '../client.js';
import { createTenantScope, tenantWhere } from '../tenant-scope.js';
import {
  viralApprovals,
  viralAssetReservations,
  viralAudioTracks,
  viralDrafts,
  viralGenes,
  viralMetricsSnapshots,
  viralMetricsSyncBaselines,
  viralMonitors,
  viralPublishItems,
  viralRadarItems,
  viralReconcileAudits,
  viralRenderJobs,
  viralTasks,
  viralTrialPublishLedgers,
} from '../schema/viral.js';

/**
 * Feature 931 追爆内容工厂统一仓储（全方法强制显式 tenantId: TenantId + TenantTx，Platform 扫描强制 *Platform + PlatformTx）
 */
export interface ViralApprovalListFilter {
  readonly storeId?: StoreId | null;
  readonly status?: 'PENDING' | 'APPROVED' | 'REJECTED' | 'SUPERSEDED' | 'CANCELLED';
  readonly requesterUserId?: UserId;
  readonly keyword?: string;
  readonly limit?: number;
  /** true 时按创建时间升序（等价于按过期时间最近优先） */
  readonly oldestFirst?: boolean;
}

export const viralRepository = {
  /** PG 事务咨询锁：串行校验全租户监控配额（AC-02） */
  async acquireQuotaLock(tx: TenantTx, tenantId: TenantId): Promise<void> {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('viral_quota:' || ${tenantId}))`);
  },

  /** PG 事务咨询锁：串行校验 TRIAL 体验周期 3 次发布上限（AC-22） */
  async acquireTrialLock(tx: TenantTx, tenantId: TenantId): Promise<void> {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('viral_trial:' || ${tenantId}))`);
  },

  async listMonitors(tx: TenantTx, tenantId: TenantId, storeId?: StoreId | null) {
    const scope = createTenantScope(tx, tenantId);
    const conds: SQL[] = [isNull(viralMonitors.deletedAt)];
    if (storeId) conds.push(eq(viralMonitors.storeId, storeId));
    return scope.selectFrom(viralMonitors, ...conds).orderBy(asc(viralMonitors.createdAt));
  },

  /** 925 R2-P1-1：按 ID 查询单条监控配置（供对标巡检终态读取 sensitivity） */
  async findMonitorById(tx: TenantTx, tenantId: TenantId, monitorId: ViralMonitorId) {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .selectFrom(viralMonitors, eq(viralMonitors.id, monitorId), isNull(viralMonitors.deletedAt))
      .limit(1);
    return row ?? null;
  },

  /** 925 R2-P1-1：查询同门店同平台近 7 天对标巡检历史样本，还原 EngagementSample 供 931 peers 评分 */
  async listRecentBenchmarkSamples(
    tx: TenantTx,
    tenantId: TenantId,
    storeId: StoreId,
    platform: ViralPlatform,
    now: Date = new Date(),
  ): Promise<
    Array<{
      readonly workId: string;
      readonly authorId: string | null;
      readonly publishedAtMs: number;
      readonly likes: number | null;
      readonly collects: number | null;
      readonly comments: number | null;
    }>
  > {
    const cutoff = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(
        viralRadarItems,
        eq(viralRadarItems.storeId, storeId),
        eq(viralRadarItems.platform, platform),
        eq(viralRadarItems.sourceType, 'RADAR_BENCHMARK'),
        gt(viralRadarItems.createdAt, cutoff),
      )
      .orderBy(desc(viralRadarItems.createdAt))
      .limit(200);
    return rows.map((r) => {
      const m = (r.metricsJson ?? {}) as Record<string, unknown>;
      const toNum = (v: unknown): number | null =>
        typeof v === 'number' && Number.isFinite(v) ? v : null;
      return {
        workId: r.sourceExternalId ?? r.canonicalDedupKey,
        authorId: typeof m['authorId'] === 'string' && m['authorId'].trim() ? m['authorId'].trim() : null,
        publishedAtMs: r.publishedAt ? r.publishedAt.getTime() : r.createdAt.getTime(),
        likes: toNum(m['likes']),
        collects: toNum(m['collects']),
        comments: toNum(m['comments']),
      };
    });
  },

  async countActiveMonitorsByType(
    tx: TenantTx,
    tenantId: TenantId,
    monitorType: 'KEYWORD' | 'BENCHMARK_ACCOUNT',
  ): Promise<number> {
    const rows = await tx
      .select({ cnt: sql<number>`COUNT(*)::int` })
      .from(viralMonitors)
      .where(
        tenantWhere(
          viralMonitors,
          tenantId,
          eq(viralMonitors.monitorType, monitorType),
          eq(viralMonitors.status, 'ACTIVE'),
          isNull(viralMonitors.deletedAt),
        ),
      );
    return Number(rows[0]?.cnt ?? 0);
  },

  async upsertMonitor(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly id?: ViralMonitorId;
      readonly storeId: StoreId;
      readonly monitorType: 'KEYWORD' | 'BENCHMARK_ACCOUNT';
      readonly platform: ViralPlatform | null;
      readonly targetValue: string;
      readonly displayName: string;
      readonly sensitivity: 'LOOSE' | 'STANDARD' | 'STRICT';
      readonly status: 'ACTIVE' | 'PAUSED_OVER_QUOTA' | 'DISABLED';
      readonly createdBy: UserId;
    },
  ) {
    const id = input.id ?? IdFactory.viralMonitor();
    const now = new Date();
    const rows = await tx
      .insert(viralMonitors)
      .values({
        id,
        tenantId,
        storeId: input.storeId,
        monitorType: input.monitorType,
        platform: input.platform,
        targetValue: input.targetValue,
        displayName: input.displayName,
        sensitivity: input.sensitivity,
        status: input.status,
        createdBy: input.createdBy,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: viralMonitors.id,
        set: {
          displayName: input.displayName,
          sensitivity: input.sensitivity,
          status: input.status,
          updatedAt: now,
        },
        setWhere: tenantWhere(viralMonitors, tenantId),
      })
      .returning();
    return rows[0]!;
  },

  /** 套餐降级保护：按 created_at DESC 将超出新套餐上限的 ACTIVE 监控置为 PAUSED_OVER_QUOTA（保留配置不物理删除） */
  async pauseOverQuotaMonitors(
    tx: TenantTx,
    tenantId: TenantId,
    limits: { readonly maxKeywords: number; readonly maxBenchmarkAccounts: number },
  ): Promise<{ readonly pausedKeywords: number; readonly pausedAccounts: number }> {
    const pauseType = async (type: 'KEYWORD' | 'BENCHMARK_ACCOUNT', limit: number): Promise<number> => {
      const active = await createTenantScope(tx, tenantId)
        .selectFrom(
          viralMonitors,
          eq(viralMonitors.monitorType, type),
          eq(viralMonitors.status, 'ACTIVE'),
          isNull(viralMonitors.deletedAt),
        )
        .orderBy(desc(viralMonitors.createdAt));
      if (active.length <= limit) return 0;
      const toPause = active.slice(0, active.length - limit).map((r) => r.id);
      await createTenantScope(tx, tenantId).update(
        viralMonitors,
        { status: 'PAUSED_OVER_QUOTA', updatedAt: new Date() },
        inArray(viralMonitors.id, toPause),
      );
      return toPause.length;
    };
    const [pausedKeywords, pausedAccounts] = await Promise.all([
      pauseType('KEYWORD', limits.maxKeywords),
      pauseType('BENCHMARK_ACCOUNT', limits.maxBenchmarkAccounts),
    ]);
    return { pausedKeywords, pausedAccounts };
  },

  async upsertRadarItem(
    tx: TenantTx,
    tenantId: TenantId,
    input: typeof viralRadarItems.$inferInsert,
  ) {
    const now = new Date();
    const rows = await tx
      .insert(viralRadarItems)
      .values({ ...input, tenantId, updatedAt: now })
      .onConflictDoUpdate({
        target: [viralRadarItems.tenantId, viralRadarItems.storeId, viralRadarItems.canonicalDedupKey],
        set: {
          metricsJson: input.metricsJson,
          isHighPotential: sql`${viralRadarItems.isHighPotential} OR excluded.is_high_potential`,
          highPotentialReason: sql`COALESCE(excluded.high_potential_reason, ${viralRadarItems.highPotentialReason})`,
          updatedAt: now,
        },
        setWhere: tenantWhere(viralRadarItems, tenantId),
      })
      .returning();
    return rows[0]!;
  },

  /** 原子抢占高潜播报权（仅首次 broadcasted_at IS NULL 成功，防止重复推送 946 播报卡） */
  async claimRadarBroadcast(tx: TenantTx, tenantId: TenantId, radarIds: readonly ViralRadarItemId[]): Promise<number> {
    if (radarIds.length === 0) return 0;
    const rows = await tx
      .update(viralRadarItems)
      .set({ broadcastedAt: new Date(), updatedAt: new Date() })
      .where(
        tenantWhere(
          viralRadarItems,
          tenantId,
          inArray(viralRadarItems.id, [...radarIds]),
          eq(viralRadarItems.isHighPotential, true),
          isNull(viralRadarItems.broadcastedAt),
        ),
      )
      .returning({ id: viralRadarItems.id });
    return rows.length;
  },

  async listRadarItems(
    tx: TenantTx,
    tenantId: TenantId,
    filter: { readonly storeId?: StoreId | null; readonly includeIgnored?: boolean; readonly limit?: number },
  ) {
    const scope = createTenantScope(tx, tenantId);
    const conds: SQL[] = [];
    if (filter.storeId) conds.push(eq(viralRadarItems.storeId, filter.storeId));
    if (!filter.includeIgnored) conds.push(ne(viralRadarItems.status, 'IGNORED'));
    return scope
      .selectFrom(viralRadarItems, ...conds)
      .orderBy(desc(viralRadarItems.isHighPotential), desc(viralRadarItems.createdAt))
      .limit(filter.limit ?? 50);
  },

  async updateRadarStatus(
    tx: TenantTx,
    tenantId: TenantId,
    radarId: ViralRadarItemId,
    status: 'NEW' | 'IGNORED' | 'CONVERTED',
  ) {
    const rows = await createTenantScope(tx, tenantId)
      .update(viralRadarItems, { status, updatedAt: new Date() }, eq(viralRadarItems.id, radarId))
      .returning();
    return rows[0] ?? null;
  },

  async createTask(tx: TenantTx, tenantId: TenantId, input: Omit<typeof viralTasks.$inferInsert, 'tenantId'>) {
    const rows = await tx
      .insert(viralTasks)
      .values({ ...input, tenantId })
      .returning();
    return rows[0]!;
  },

  async findTaskById(tx: TenantTx, tenantId: TenantId, taskId: ViralTaskId) {
    const rows = await createTenantScope(tx, tenantId)
      .selectFrom(viralTasks, eq(viralTasks.id, taskId))
      .limit(1);
    return rows[0] ?? null;
  },

  async listTasks(tx: TenantTx, tenantId: TenantId, storeId?: StoreId | null, limit = 50) {
    const conds: SQL[] = [];
    if (storeId) conds.push(eq(viralTasks.storeId, storeId));
    return createTenantScope(tx, tenantId)
      .selectFrom(viralTasks, ...conds)
      .orderBy(desc(viralTasks.updatedAt))
      .limit(limit);
  },

  async updateTask(
    tx: TenantTx,
    tenantId: TenantId,
    taskId: ViralTaskId,
    patch: Partial<Omit<typeof viralTasks.$inferInsert, 'id' | 'tenantId'>>,
  ) {
    const rows = await createTenantScope(tx, tenantId)
      .update(viralTasks, { ...patch, updatedAt: new Date() }, eq(viralTasks.id, taskId))
      .returning();
    return rows[0] ?? null;
  },

  async upsertDraft(tx: TenantTx, tenantId: TenantId, input: Omit<typeof viralDrafts.$inferInsert, 'tenantId'>) {
    const rows = await tx
      .insert(viralDrafts)
      .values({ ...input, tenantId })
      .onConflictDoUpdate({
        target: [viralDrafts.tenantId, viralDrafts.taskId, viralDrafts.platform, viralDrafts.contentFormat],
        set: {
          version: sql`${viralDrafts.version} + 1`,
          contentSnapshotHash: input.contentSnapshotHash,
          title: input.title,
          bodyText: input.bodyText,
          sectionsJson: input.sectionsJson,
          hashtagsJson: input.hashtagsJson,
          scriptText: input.scriptText,
          storyboardJson: input.storyboardJson,
          videoPackJson: input.videoPackJson,
          complianceStatus: input.complianceStatus,
          complianceResultJson: input.complianceResultJson,
          diffCheckStatus: input.diffCheckStatus,
          diffSummary: input.diffSummary,
          updatedAt: new Date(),
        },
        setWhere: tenantWhere(viralDrafts, tenantId),
      })
      .returning();
    return rows[0]!;
  },

  async findDraftById(tx: TenantTx, tenantId: TenantId, draftId: ViralDraftId) {
    const rows = await createTenantScope(tx, tenantId)
      .selectFrom(viralDrafts, eq(viralDrafts.id, draftId))
      .limit(1);
    return rows[0] ?? null;
  },

  /** 批量按 ID 列表查询草稿（消除 ROI 汇总 N+1 查询，P1-6） */
  async findDraftsByIds(tx: TenantTx, tenantId: TenantId, draftIds: readonly ViralDraftId[]) {
    const uniqueIds = [...new Set(draftIds)];
    if (uniqueIds.length === 0) return [];
    return createTenantScope(tx, tenantId).selectFrom(viralDrafts, inArray(viralDrafts.id, uniqueIds));
  },

  async lockDraftForUpdate(tx: TenantTx, tenantId: TenantId, draftId: ViralDraftId) {
    const rows = await createTenantScope(tx, tenantId)
      .selectFrom(viralDrafts, eq(viralDrafts.id, draftId))
      .for('update')
      .limit(1);
    return rows[0] ?? null;
  },

  async listDraftsByTask(tx: TenantTx, tenantId: TenantId, taskId: ViralTaskId) {
    return createTenantScope(tx, tenantId)
      .selectFrom(viralDrafts, eq(viralDrafts.taskId, taskId))
      .orderBy(asc(viralDrafts.createdAt));
  },

  /** 任务列表页批量拉取草稿，避免按任务 N+1 查询形态/合规列 */
  async listDraftsByTaskIds(tx: TenantTx, tenantId: TenantId, taskIds: readonly ViralTaskId[]) {
    const uniqueIds = [...new Set(taskIds)];
    if (uniqueIds.length === 0) return [];
    return createTenantScope(tx, tenantId)
      .selectFrom(viralDrafts, inArray(viralDrafts.taskId, uniqueIds))
      .orderBy(asc(viralDrafts.createdAt));
  },

  async updateDraftWithVersion(
    tx: TenantTx,
    tenantId: TenantId,
    draftId: ViralDraftId,
    expectedVersion: number,
    patch: Partial<Omit<typeof viralDrafts.$inferInsert, 'id' | 'tenantId'>>,
  ) {
    const rows = await createTenantScope(tx, tenantId)
      .update(
        viralDrafts,
        { ...patch, updatedAt: new Date() },
        eq(viralDrafts.id, draftId),
        eq(viralDrafts.version, expectedVersion),
      )
      .returning();
    return rows[0] ?? null;
  },

  async updateDraftDiffBatch(
    tx: TenantTx,
    tenantId: TenantId,
    updates: readonly { readonly draftId: ViralDraftId; readonly status: 'PASS' | 'BLOCKED'; readonly summary: string | null }[],
  ): Promise<void> {
    for (const u of updates) {
      await createTenantScope(tx, tenantId).update(
        viralDrafts,
        { diffCheckStatus: u.status, diffSummary: u.summary, updatedAt: new Date() },
        eq(viralDrafts.id, u.draftId),
      );
    }
  },

  async createApproval(tx: TenantTx, tenantId: TenantId, input: Omit<typeof viralApprovals.$inferInsert, 'tenantId'>) {
    const rows = await tx
      .insert(viralApprovals)
      .values({ ...input, tenantId })
      .returning();
    return rows[0]!;
  },

  async findApprovalById(tx: TenantTx, tenantId: TenantId, approvalId: ViralApprovalId) {
    const rows = await createTenantScope(tx, tenantId)
      .selectFrom(viralApprovals, eq(viralApprovals.id, approvalId))
      .limit(1);
    return rows[0] ?? null;
  },

  async findApprovalByIdempotencyKey(tx: TenantTx, tenantId: TenantId, idempotencyKey: string) {
    const rows = await createTenantScope(tx, tenantId)
      .selectFrom(viralApprovals, eq(viralApprovals.idempotencyKey, idempotencyKey))
      .limit(1);
    return rows[0] ?? null;
  },

  /** 审批单查询条件构造（列表与计数共用，保证 total 与分页口径一致） */
  buildApprovalConds(filter?: ViralApprovalListFilter): SQL[] {
    const conds: SQL[] = [];
    if (filter?.storeId) conds.push(eq(viralApprovals.storeId, filter.storeId));
    if (filter?.status) conds.push(eq(viralApprovals.status, filter.status));
    if (filter?.requesterUserId) conds.push(eq(viralApprovals.requesterUserId, filter.requesterUserId));
    if (filter?.keyword) {
      // 转义 LIKE 通配符，避免用户输入 % / _ 造成误匹配
      const kw = `%${filter.keyword.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      conds.push(
        sql`(${viralApprovals.id} ILIKE ${kw} OR ${viralApprovals.platform} ILIKE ${kw} OR COALESCE(${viralApprovals.decisionNote}, '') ILIKE ${kw})`,
      );
    }
    return conds;
  },

  /** 按创建时间倒序取前 limit 条（默认 100）；调用方分页需传 offset + pageSize */
  async listApprovals(tx: TenantTx, tenantId: TenantId, filter?: ViralApprovalListFilter) {
    return createTenantScope(tx, tenantId)
      .selectFrom(viralApprovals, ...viralRepository.buildApprovalConds(filter))
      .orderBy(...(filter?.oldestFirst ? [asc(viralApprovals.createdAt), asc(viralApprovals.id)] : [desc(viralApprovals.createdAt), desc(viralApprovals.id)]))
      .limit(Math.max(1, filter?.limit ?? 100));
  },

  /** 审批单精确计数（不受列表 limit 影响） */
  async countApprovals(tx: TenantTx, tenantId: TenantId, filter?: ViralApprovalListFilter): Promise<number> {
    const rows = await tx
      .select({ cnt: sql<number>`COUNT(*)::int` })
      .from(viralApprovals)
      .where(tenantWhere(viralApprovals, tenantId, ...viralRepository.buildApprovalConds(filter)));
    return Number(rows[0]?.cnt ?? 0);
  },

  /** 原子条件转出审批单（仅 PENDING 允许转移，防并发双批） */
  async transitionApprovalIfPending(
    tx: TenantTx,
    tenantId: TenantId,
    approvalId: ViralApprovalId,
    input: { readonly nextStatus: 'APPROVED' | 'REJECTED'; readonly decidedBy: UserId; readonly decisionNote: string | null },
  ) {
    const rows = await createTenantScope(tx, tenantId)
      .update(
        viralApprovals,
        {
          status: input.nextStatus,
          decidedBy: input.decidedBy,
          decidedAt: new Date(),
          decisionNote: input.decisionNote,
        },
        eq(viralApprovals.id, approvalId),
        eq(viralApprovals.status, 'PENDING'),
      )
      .returning();
    return rows[0] ?? null;
  },

  async supersedePendingApprovalsForDraft(tx: TenantTx, tenantId: TenantId, draftId: ViralDraftId): Promise<number> {
    const rows = await createTenantScope(tx, tenantId)
      .update(
        viralApprovals,
        { status: 'SUPERSEDED' },
        eq(viralApprovals.draftId, draftId),
        eq(viralApprovals.status, 'PENDING'),
      )
      .returning({ id: viralApprovals.id });
    return rows.length;
  },

  async findAudioTracksByHashes(tx: TenantTx, tenantId: TenantId, hashes: readonly string[]) {
    if (hashes.length === 0) return [];
    return createTenantScope(tx, tenantId).selectFrom(
      viralAudioTracks,
      inArray(viralAudioTracks.audioHash, [...hashes]),
    );
  },

  async insertAudioTrackIfAbsent(
    tx: TenantTx,
    tenantId: TenantId,
    input: { readonly audioHash: string; readonly voiceId: string; readonly cosFileId: string; readonly durationMs: number },
  ): Promise<boolean> {
    const rows = await tx
      .insert(viralAudioTracks)
      .values({
        id: IdFactory.viralAudioTrack(),
        tenantId,
        audioHash: input.audioHash,
        voiceId: input.voiceId,
        cosFileId: input.cosFileId,
        durationMs: input.durationMs,
      })
      .onConflictDoNothing({ target: [viralAudioTracks.tenantId, viralAudioTracks.audioHash] })
      .returning({ id: viralAudioTracks.id });
    return rows.length > 0;
  },

  async createRenderJob(tx: TenantTx, tenantId: TenantId, input: Omit<typeof viralRenderJobs.$inferInsert, 'tenantId'>) {
    const rows = await tx
      .insert(viralRenderJobs)
      .values({ ...input, tenantId })
      .returning();
    return rows[0]!;
  },

  /** 按 (tenant_id, idempotency_key) 查重，防止客户端重试生成多条渲染任务共享同一 Hold（R2-P1-4） */
  async findRenderJobByIdempotencyKey(tx: TenantTx, tenantId: TenantId, idempotencyKey: string) {
    const rows = await createTenantScope(tx, tenantId)
      .selectFrom(viralRenderJobs, eq(viralRenderJobs.idempotencyKey, idempotencyKey))
      .limit(1);
    return rows[0] ?? null;
  },

  /** 并发安全创建渲染任务：命中 (tenant_id, idempotency_key) 唯一冲突时复用既有记录 */
  async createRenderJobIdempotent(
    tx: TenantTx,
    tenantId: TenantId,
    input: Omit<typeof viralRenderJobs.$inferInsert, 'tenantId'> & { readonly idempotencyKey: string },
  ) {
    const inserted = await tx
      .insert(viralRenderJobs)
      .values({ ...input, tenantId })
      .onConflictDoNothing()
      .returning();
    if (inserted[0]) {
      return { job: inserted[0], created: true as const };
    }
    const existing = await this.findRenderJobByIdempotencyKey(tx, tenantId, input.idempotencyKey);
    if (!existing) {
      throw new Error('VIRAL_RENDER_JOB_IDEMPOTENT_LOOKUP_FAILED');
    }
    return { job: existing, created: false as const };
  },

  async findRenderJobById(tx: TenantTx, tenantId: TenantId, renderJobId: ViralRenderJobId) {
    const rows = await createTenantScope(tx, tenantId)
      .selectFrom(viralRenderJobs, eq(viralRenderJobs.id, renderJobId))
      .limit(1);
    return rows[0] ?? null;
  },

  /** 按草稿 ID 批量查询每个草稿最新一条渲染任务（显式租户隔离 + 去重） */
  async listLatestRenderJobsByDraftIds(
    tx: TenantTx,
    tenantId: TenantId,
    draftIds: readonly ViralDraftId[],
  ) {
    const uniqueIds = [...new Set(draftIds)];
    if (uniqueIds.length === 0) return [];
    const rows = await createTenantScope(tx, tenantId)
      .selectFrom(viralRenderJobs, inArray(viralRenderJobs.draftId, uniqueIds))
      .orderBy(desc(viralRenderJobs.createdAt));
    const latestByDraft = new Map<string, (typeof rows)[number]>();
    for (const row of rows) {
      if (!latestByDraft.has(row.draftId)) {
        latestByDraft.set(row.draftId, row);
      }
    }
    return [...latestByDraft.values()];
  },

  async updateRenderJob(
    tx: TenantTx,
    tenantId: TenantId,
    renderJobId: ViralRenderJobId,
    patch: Partial<Omit<typeof viralRenderJobs.$inferInsert, 'id' | 'tenantId'>>,
  ) {
    const rows = await createTenantScope(tx, tenantId)
      .update(viralRenderJobs, patch, eq(viralRenderJobs.id, renderJobId))
      .returning();
    return rows[0] ?? null;
  },

  /** Platform 扫描：查询产物已落库但尚未完成聚合结算的渲染任务（P0-1 补结，支持游标分页防饿死） */
  async listPendingSettlementRenderJobsPlatform(
    tx: PlatformTx,
    limit = 50,
    cursor?: { readonly afterTs: Date; readonly afterId: string },
  ) {
    const conds: SQL[] = [
      eq(viralRenderJobs.status, 'SUCCEEDED'),
      eq(viralRenderJobs.settlementStatus, 'PENDING'),
    ];
    if (cursor) {
      conds.push(
        sql`(${viralRenderJobs.finishedAt}, ${viralRenderJobs.id}) > (${cursor.afterTs}, ${cursor.afterId})`,
      );
    }
    return tx
      .select()
      .from(viralRenderJobs)
      .where(and(...conds))
      .orderBy(asc(viralRenderJobs.finishedAt), asc(viralRenderJobs.id))
      .limit(limit);
  },

  async insertPublishItem(tx: TenantTx, tenantId: TenantId, input: Omit<typeof viralPublishItems.$inferInsert, 'tenantId'>) {
    const rows = await tx
      .insert(viralPublishItems)
      .values({ ...input, tenantId })
      .returning();
    return rows[0]!;
  },

  async findPublishItemById(tx: TenantTx, tenantId: TenantId, itemId: ViralPublishItemId) {
    const rows = await createTenantScope(tx, tenantId)
      .selectFrom(viralPublishItems, eq(viralPublishItems.id, itemId))
      .limit(1);
    return rows[0] ?? null;
  },

  async findPublishItemByIdempotencyKey(tx: TenantTx, tenantId: TenantId, idempotencyKey: string) {
    const rows = await createTenantScope(tx, tenantId)
      .selectFrom(viralPublishItems, eq(viralPublishItems.idempotencyKey, idempotencyKey))
      .limit(1);
    return rows[0] ?? null;
  },

  async findPublishItemByDesktopExecutionId(tx: TenantTx, tenantId: TenantId, desktopExecutionId: string) {
    const rows = await createTenantScope(tx, tenantId)
      .selectFrom(viralPublishItems, eq(viralPublishItems.desktopExecutionId, desktopExecutionId))
      .limit(1);
    return rows[0] ?? null;
  },

  async listPublishItemsByTask(tx: TenantTx, tenantId: TenantId, taskId: ViralTaskId) {
    return createTenantScope(tx, tenantId)
      .selectFrom(viralPublishItems, eq(viralPublishItems.taskId, taskId))
      .orderBy(asc(viralPublishItems.createdAt));
  },

  /** 任务列表页批量拉取发布明细，供「继续发布 / 核实」动作定位条目 */
  async listPublishItemsByTaskIds(tx: TenantTx, tenantId: TenantId, taskIds: readonly ViralTaskId[]) {
    const uniqueIds = [...new Set(taskIds)];
    if (uniqueIds.length === 0) return [];
    return createTenantScope(tx, tenantId)
      .selectFrom(viralPublishItems, inArray(viralPublishItems.taskId, uniqueIds))
      .orderBy(asc(viralPublishItems.createdAt));
  },

  async listPublishedWorks(tx: TenantTx, tenantId: TenantId, storeId?: StoreId | null, limit = 100) {
    const conds: SQL[] = [eq(viralPublishItems.status, 'PUBLISHED')];
    if (storeId) conds.push(eq(viralPublishItems.storeId, storeId));
    return createTenantScope(tx, tenantId)
      .selectFrom(viralPublishItems, ...conds)
      .orderBy(desc(viralPublishItems.publishedAt))
      .limit(limit);
  },

  async updatePublishItem(
    tx: TenantTx,
    tenantId: TenantId,
    itemId: ViralPublishItemId,
    patch: Partial<Omit<typeof viralPublishItems.$inferInsert, 'id' | 'tenantId'>>,
  ) {
    const rows = await createTenantScope(tx, tenantId)
      .update(viralPublishItems, { ...patch, updatedAt: new Date() }, eq(viralPublishItems.id, itemId))
      .returning();
    return rows[0] ?? null;
  },

  async cancelScheduledItemsForDraft(tx: TenantTx, tenantId: TenantId, draftId: ViralDraftId) {
    return createTenantScope(tx, tenantId)
      .update(
        viralPublishItems,
        { status: 'CANCELLED', updatedAt: new Date() },
        eq(viralPublishItems.draftId, draftId),
        eq(viralPublishItems.status, 'SCHEDULED'),
      )
      .returning();
  },

  /** 原子占位全部关联素材（依赖部分唯一索引 uq_viral_asset_reservations_active 防并发撞车） */
  async reserveAssetsAll(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly storeId: StoreId;
      readonly publishItemId: ViralPublishItemId;
      readonly platform: ViralPlatform;
      readonly accountSlotId: DesktopSlotId;
      readonly assetIds: readonly string[];
    },
  ): Promise<void> {
    const uniqueIds = [...new Set(input.assetIds)].sort();
    if (uniqueIds.length === 0) return;
    await tx.insert(viralAssetReservations).values(
      uniqueIds.map((assetId) => ({
        id: IdFactory.viralAssetReservation(),
        tenantId,
        storeId: input.storeId,
        publishItemId: input.publishItemId,
        platform: input.platform,
        accountSlotId: input.accountSlotId,
        assetId,
        status: 'ACTIVE' as const,
      })),
    );
  },

  async releaseAssetReservations(
    tx: TenantTx,
    tenantId: TenantId,
    publishItemId: ViralPublishItemId,
    nextStatus: 'RELEASED' | 'CONVERTED_COOLDOWN',
  ) {
    return createTenantScope(tx, tenantId)
      .update(
        viralAssetReservations,
        { status: nextStatus, releasedAt: new Date() },
        eq(viralAssetReservations.publishItemId, publishItemId),
        eq(viralAssetReservations.status, 'ACTIVE'),
      )
      .returning();
  },

  async countTrialUsedInPeriod(
    tx: TenantTx,
    tenantId: TenantId,
    periodStart: Date,
    periodEnd: Date,
  ): Promise<{ readonly used: number; readonly hasOverflowAnomaly: boolean }> {
    const rows = await createTenantScope(tx, tenantId).selectFrom(
      viralTrialPublishLedgers,
      eq(viralTrialPublishLedgers.periodStart, periodStart),
      eq(viralTrialPublishLedgers.periodEnd, periodEnd),
      inArray(viralTrialPublishLedgers.status, ['RESERVED', 'CONSUMED', 'OVERFLOW_ANOMALY']),
    );
    return {
      used: rows.filter((r) => r.status === 'RESERVED' || r.status === 'CONSUMED').length,
      hasOverflowAnomaly: rows.some((r) => r.status === 'OVERFLOW_ANOMALY'),
    };
  },

  async insertTrialLedger(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly storeId: StoreId;
      readonly publishItemId: ViralPublishItemId;
      readonly periodStart: Date;
      readonly periodEnd: Date;
    },
  ) {
    const rows = await tx
      .insert(viralTrialPublishLedgers)
      .values({
        id: IdFactory.viralTrialPublishLedger(),
        tenantId,
        storeId: input.storeId,
        publishItemId: input.publishItemId,
        periodStart: input.periodStart,
        periodEnd: input.periodEnd,
        status: 'RESERVED',
      })
      .returning();
    return rows[0]!;
  },

  async updateTrialLedgerStatus(
    tx: TenantTx,
    tenantId: TenantId,
    publishItemId: ViralPublishItemId,
    status: 'CONSUMED' | 'RELEASED' | 'OVERFLOW_ANOMALY',
  ) {
    return createTenantScope(tx, tenantId)
      .update(
        viralTrialPublishLedgers,
        { status, updatedAt: new Date() },
        eq(viralTrialPublishLedgers.publishItemId, publishItemId),
      )
      .returning();
  },

  async insertMetricsSnapshot(
    tx: TenantTx,
    tenantId: TenantId,
    input: Omit<typeof viralMetricsSnapshots.$inferInsert, 'tenantId'>,
  ) {
    const rows = await tx
      .insert(viralMetricsSnapshots)
      .values({ ...input, tenantId })
      .returning();
    return rows[0]!;
  },

  async listMetricsSnapshots(tx: TenantTx, tenantId: TenantId, publishItemId: ViralPublishItemId) {
    return createTenantScope(tx, tenantId)
      .selectFrom(viralMetricsSnapshots, eq(viralMetricsSnapshots.publishItemId, publishItemId))
      .orderBy(desc(viralMetricsSnapshots.collectedAt), desc(viralMetricsSnapshots.revision));
  },

  async upsertGeneMetricBaselineAndApplyDelta(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly storeId: StoreId;
      readonly publishItemId: ViralPublishItemId;
      readonly geneId: ViralGeneId;
      readonly metricKey: 'LEAD' | 'DEAL';
      readonly absoluteValue: number;
    },
  ): Promise<number> {
    const safeVal = Math.max(0, Math.trunc(input.absoluteValue));
    const existingRows = await createTenantScope(tx, tenantId)
      .selectFrom(
        viralMetricsSyncBaselines,
        eq(viralMetricsSyncBaselines.publishItemId, input.publishItemId),
        eq(viralMetricsSyncBaselines.geneId, input.geneId),
        eq(viralMetricsSyncBaselines.metricKey, input.metricKey),
      )
      .for('update')
      .limit(1);
    const prevVal = Number(existingRows[0]?.confirmedValue ?? 0);
    const delta = safeVal - prevVal;
    const now = new Date();
    await tx
      .insert(viralMetricsSyncBaselines)
      .values({
        id: IdFactory.viralMetricsSyncBaseline(),
        tenantId,
        storeId: input.storeId,
        publishItemId: input.publishItemId,
        geneId: input.geneId,
        metricKey: input.metricKey,
        confirmedValue: safeVal,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [
          viralMetricsSyncBaselines.tenantId,
          viralMetricsSyncBaselines.publishItemId,
          viralMetricsSyncBaselines.geneId,
          viralMetricsSyncBaselines.metricKey,
        ],
        set: { confirmedValue: safeVal, updatedAt: now },
        setWhere: tenantWhere(viralMetricsSyncBaselines, tenantId),
      });
    if (delta !== 0) {
      if (input.metricKey === 'LEAD') {
        await tx
          .update(viralGenes)
          .set({
            totalLeadsAttributed: sql`GREATEST(0, ${viralGenes.totalLeadsAttributed} + ${delta})`,
            updatedAt: now,
          })
          .where(tenantWhere(viralGenes, tenantId, eq(viralGenes.id, input.geneId)));
      } else {
        await tx
          .update(viralGenes)
          .set({
            totalDealsWon: sql`GREATEST(0, ${viralGenes.totalDealsWon} + ${delta})`,
            updatedAt: now,
          })
          .where(tenantWhere(viralGenes, tenantId, eq(viralGenes.id, input.geneId)));
      }
    }
    return delta;
  },

  async createGene(tx: TenantTx, tenantId: TenantId, input: Omit<typeof viralGenes.$inferInsert, 'tenantId'>) {
    const rows = await tx
      .insert(viralGenes)
      .values({ ...input, tenantId })
      .returning();
    return rows[0]!;
  },

  async listGenes(tx: TenantTx, tenantId: TenantId, storeId?: StoreId | null) {
    const conds: SQL[] = [isNull(viralGenes.deletedAt)];
    if (storeId) {
      conds.push(sql`(${viralGenes.scope} = 'BRAND_SHARED' OR ${viralGenes.storeId} = ${storeId})`);
    }
    return createTenantScope(tx, tenantId)
      .selectFrom(viralGenes, ...conds)
      .orderBy(desc(viralGenes.totalDealsWon), desc(viralGenes.reuseCount), desc(viralGenes.createdAt));
  },

  async insertReconcileAudit(
    tx: TenantTx,
    tenantId: TenantId,
    input: Omit<typeof viralReconcileAudits.$inferInsert, 'tenantId'>,
  ) {
    const rows = await tx
      .insert(viralReconcileAudits)
      .values({ ...input, tenantId })
      .returning();
    return rows[0]!;
  },

  /** Platform 两段式扫描：待超时收敛的发布明细（SQL 层过滤真实超时阈值 + 游标分页，防正常在途任务饿死） */
  async listTimedOutPublishCandidatesPlatform(
    tx: PlatformTx,
    limit = 100,
    options?: {
      readonly now?: Date;
      readonly cursor?: { readonly afterTs: Date; readonly afterId: string };
    },
  ) {
    const now = options?.now ?? new Date();
    // R2-P1-1：严格按 931 契约区分三段超时阈值：DISPATCHING(30s) / NEED_HUMAN(15m) / PUBLISHING(30m)
    const cutoff30s = new Date(now.getTime() - 30_000);
    const cutoff15m = new Date(now.getTime() - 15 * 60_000);
    const cutoff30m = new Date(now.getTime() - 30 * 60_000);
    const conds: SQL[] = [
      or(
        and(
          eq(viralPublishItems.status, 'DISPATCHING'),
          lte(viralPublishItems.stageStartedAt, cutoff30s),
        ),
        and(
          eq(viralPublishItems.status, 'NEED_HUMAN'),
          lte(viralPublishItems.stageStartedAt, cutoff15m),
        ),
        and(
          eq(viralPublishItems.status, 'PUBLISHING'),
          lte(viralPublishItems.stageStartedAt, cutoff30m),
        ),
      )!,
    ];
    if (options?.cursor) {
      conds.push(
        sql`(${viralPublishItems.stageStartedAt}, ${viralPublishItems.id}) > (${options.cursor.afterTs}, ${options.cursor.afterId})`,
      );
    }
    return tx
      .select({
        tenantId: viralPublishItems.tenantId,
        id: viralPublishItems.id,
        status: viralPublishItems.status,
        stageStartedAt: viralPublishItems.stageStartedAt,
      })
      .from(viralPublishItems)
      .where(and(...conds))
      .orderBy(asc(viralPublishItems.stageStartedAt), asc(viralPublishItems.id))
      .limit(limit);
  },

  /** Platform 两段式扫描：待衰减回采的已发作品（支持游标分页防饿死） */
  async listDueMetricsCollectCandidatesPlatform(
    tx: PlatformTx,
    now: Date,
    limit = 100,
    cursor?: { readonly afterTs: Date; readonly afterId: string },
  ) {
    const conds: SQL[] = [
      eq(viralPublishItems.status, 'PUBLISHED'),
      eq(viralPublishItems.metricsStatus, 'SCHEDULED'),
      lte(viralPublishItems.nextCollectDueAt, now),
    ];
    if (cursor) {
      conds.push(
        sql`(${viralPublishItems.nextCollectDueAt}, ${viralPublishItems.id}) > (${cursor.afterTs}, ${cursor.afterId})`,
      );
    }
    return tx
      .select({
        tenantId: viralPublishItems.tenantId,
        id: viralPublishItems.id,
        nextCollectWindow: viralPublishItems.nextCollectWindow,
        nextCollectDueAt: viralPublishItems.nextCollectDueAt,
      })
      .from(viralPublishItems)
      .where(and(...conds))
      .orderBy(asc(viralPublishItems.nextCollectDueAt), asc(viralPublishItems.id))
      .limit(limit);
  },

  /** Platform 两段式扫描：到点待派发的排期明细（支持游标分页防饿死） */
  async listDueScheduledPublishCandidatesPlatform(
    tx: PlatformTx,
    now: Date,
    limit = 100,
    cursor?: { readonly afterTs: Date; readonly afterId: string },
  ) {
    const conds: SQL[] = [
      eq(viralPublishItems.status, 'SCHEDULED'),
      lte(viralPublishItems.scheduledAt, now),
    ];
    if (cursor) {
      conds.push(
        sql`(${viralPublishItems.scheduledAt}, ${viralPublishItems.id}) > (${cursor.afterTs}, ${cursor.afterId})`,
      );
    }
    return tx
      .select({
        tenantId: viralPublishItems.tenantId,
        id: viralPublishItems.id,
        scheduledAt: viralPublishItems.scheduledAt,
      })
      .from(viralPublishItems)
      .where(and(...conds))
      .orderBy(asc(viralPublishItems.scheduledAt), asc(viralPublishItems.id))
      .limit(limit);
  },

  /** Platform 两段式扫描：944 归因规则待补录作品（支持游标分页防饿死） */
  async listAttributionRetryCandidatesPlatform(
    tx: PlatformTx,
    limit = 100,
    cursor?: { readonly afterTs: Date; readonly afterId: string },
  ) {
    const conds: SQL[] = [
      eq(viralPublishItems.status, 'PUBLISHED'),
      inArray(viralPublishItems.attributionSyncStatus, ['PENDING', 'FAILED']),
    ];
    if (cursor) {
      conds.push(
        sql`(${viralPublishItems.updatedAt}, ${viralPublishItems.id}) > (${cursor.afterTs}, ${cursor.afterId})`,
      );
    }
    return tx
      .select({
        tenantId: viralPublishItems.tenantId,
        id: viralPublishItems.id,
        updatedAt: viralPublishItems.updatedAt,
      })
      .from(viralPublishItems)
      .where(and(...conds))
      .orderBy(asc(viralPublishItems.updatedAt), asc(viralPublishItems.id))
      .limit(limit);
  },

  /** 按 attributionSourceObjectId 列表查关联作品（供 944 归因迁移冲正事件定位受影响作品） */
  async findPublishedItemsByAttributionSourceObjectIds(
    tx: TenantTx,
    tenantId: TenantId,
    sourceObjectIds: readonly string[],
  ) {
    const uniqueIds = [...new Set(sourceObjectIds.filter(Boolean))];
    if (uniqueIds.length === 0) return [];
    const drafts = await createTenantScope(tx, tenantId).selectFrom(
      viralDrafts,
      inArray(viralDrafts.attributionSourceObjectId, uniqueIds),
    );
    if (drafts.length === 0) return [];
    const draftIds = drafts.map((d) => d.id);
    const items = await createTenantScope(tx, tenantId).selectFrom(
      viralPublishItems,
      inArray(viralPublishItems.draftId, draftIds),
      eq(viralPublishItems.status, 'PUBLISHED'),
    );
    const draftById = new Map(drafts.map((d) => [d.id, d]));
    return items.map((item) => ({ item, draft: draftById.get(item.draftId)! })).filter((x) => Boolean(x.draft));
  },
};

export type ViralPublishItemStatusType = ViralPublishItemStatus;
