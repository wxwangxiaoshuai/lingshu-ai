import { sql, and, count, desc, eq, gte, inArray, lt, lte, or } from 'drizzle-orm';
import type {
  ModelAsyncCapabilityFamily,
  ModelAsyncJobId,
  ModelAsyncJobStatus,
  TenantId,
} from '@lingshu/shared';
import type { TenantTx, AnyDbTx, PlatformTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import { modelAsyncJobs, type ModelAsyncJobRow } from '../schema/model-runtime.js';

const ACTIVE_STATUSES: ModelAsyncJobStatus[] = ['QUEUED', 'RUNNING', 'TRANSFERRING'];
const NON_TERMINAL_STATUSES: ModelAsyncJobStatus[] = ['PENDING', 'QUEUED', 'RUNNING', 'TRANSFERRING'];

/**
 * 范式 B 异步模型作业仓储（model_async_jobs）
 * - 租户侧方法一律强制必填 tenantId: TenantId + createTenantScope(tx, tenantId)
 * - 平台/Worker 跨租户方法统一 *Platform(tx: PlatformTx, ...) 且状态跃迁强制 CAS 防并发覆盖
 */
export const modelAsyncJobRepository = {
  /** 租户侧：按幂等键查询既有作业（防重复提交） */
  async findByIdempotencyKey(
    tx: AnyDbTx,
    tenantId: TenantId,
    idempotencyKey: string,
  ): Promise<ModelAsyncJobRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .selectFrom(modelAsyncJobs, eq(modelAsyncJobs.idempotencyKey, idempotencyKey))
      .limit(1);
    return row ?? null;
  },

  /** 租户侧：按 ID 查询（跨租户自动返回 null，由上层抛 404） */
  async findById(
    tx: AnyDbTx,
    tenantId: TenantId,
    jobId: ModelAsyncJobId,
  ): Promise<ModelAsyncJobRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .selectFrom(modelAsyncJobs, eq(modelAsyncJobs.id, jobId))
      .limit(1);
    return row ?? null;
  },

  /**
   * 租户侧：按 bizType + bizRefIds 批量查询（供会话快照批量水合 media_generation 终态，零循环单查）
   * 因 createModelAsyncHandsAdapter 固定令 idempotencyKey = bizRefId = executionId，
   * 查询直接以 inArray(idempotencyKey, bizRefIds) 命中既有唯一索引 uq_majob_tenant_idem。
   */
  async findByBizRefs(
    tx: AnyDbTx,
    tenantId: TenantId,
    bizType: string,
    bizRefIds: readonly string[],
  ): Promise<ModelAsyncJobRow[]> {
    const uniqueRefs = [...new Set(bizRefIds.filter(Boolean))];
    if (uniqueRefs.length === 0) return [];
    const scope = createTenantScope(tx, tenantId);
    return scope.selectFrom(
      modelAsyncJobs,
      and(
        eq(modelAsyncJobs.bizType, bizType),
        inArray(modelAsyncJobs.idempotencyKey, uniqueRefs),
      ),
    );
  },

  /** 租户侧：两阶段提交第 1 步——先落 PENDING 占位，借 uq_majob_tenant_idem 串行化并发请求 */
  async createPendingPlaceholder(
    tx: AnyDbTx,
    tenantId: TenantId,
    values: typeof modelAsyncJobs.$inferInsert,
  ): Promise<ModelAsyncJobRow> {
    const [row] = await tx
      .insert(modelAsyncJobs)
      .values({ ...values, tenantId, status: 'PENDING' })
      .returning();
    return row!;
  },

  /** 派发认领与独立冻结绑定共用事务。旧行无阶段时一律不推断为未发送。 */
  async claimDispatch(tx: TenantTx, tenantId: TenantId, jobId: ModelAsyncJobId,
    patch: Partial<Pick<ModelAsyncJobRow, 'providerId' | 'protocol' | 'modelKey' | 'holdId' | 'billingMode' | 'dispatchState'>>) {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope.update(modelAsyncJobs, { ...patch, updatedAt: new Date() },
      eq(modelAsyncJobs.id, jobId), eq(modelAsyncJobs.status, 'PENDING'),
      eq(modelAsyncJobs.cancelRequested, false),
      sql`${modelAsyncJobs.dispatchState}->>'phase' in ('READY', 'REJECTED')`,
      sql`${modelAsyncJobs.expiresAt} > clock_timestamp()`,
    ).returning();
    return row ?? null;
  },

  /** 备渠道只能替换当前发送代次，防止旧执行覆盖接管者的冻结与回执。 */
  async claimBackup(tx: TenantTx, tenantId: TenantId, jobId: ModelAsyncJobId, previousClaim: string,
    patch: Pick<ModelAsyncJobRow, 'providerId' | 'protocol' | 'modelKey' | 'holdId' | 'billingMode' |
      'dispatchState' | 'freeOnFailure' | 'billingMultiplierBps'>) {
    const [row] = await createTenantScope(tx, tenantId).update(modelAsyncJobs, { ...patch, updatedAt: new Date() },
      eq(modelAsyncJobs.id, jobId), eq(modelAsyncJobs.status, 'RUNNING'), eq(modelAsyncJobs.cancelRequested, false),
      sql`${modelAsyncJobs.dispatchState}->>'phase' = 'SENDING'`,
      sql`${modelAsyncJobs.dispatchState}->>'claimId' = ${previousClaim}`,
      sql`${modelAsyncJobs.expiresAt} > clock_timestamp()`).returning();
    return row ?? null;
  },

  async claimDeferred(tx: TenantTx, tenantId: TenantId, jobId: ModelAsyncJobId,
    dispatchState: NonNullable<ModelAsyncJobRow['dispatchState']>, previousClaim: string) {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope.update(modelAsyncJobs, {
      status: 'RUNNING', dispatchState, updatedAt: new Date(), pollCount: 1,
    }, eq(modelAsyncJobs.id, jobId), eq(modelAsyncJobs.status, 'QUEUED'),
    eq(modelAsyncJobs.cancelRequested, false),
    sql`${modelAsyncJobs.dispatchState}->>'phase' = 'READY'`,
    sql`${modelAsyncJobs.dispatchState}->>'claimId' = ${previousClaim}`,
    sql`${modelAsyncJobs.expiresAt} > clock_timestamp()`).returning();
    return row ?? null;
  },

  /** 租户侧：标记业务侧已请求取消（上游不可取消时静默停止推送但后台继续追踪防资损） */
  async markCancelRequested(
    tx: AnyDbTx,
    tenantId: TenantId,
    jobId: ModelAsyncJobId,
  ): Promise<ModelAsyncJobRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [updated] = await scope
      .update(modelAsyncJobs, { cancelRequested: true, updatedAt: new Date() }, eq(modelAsyncJobs.id, jobId))
      .returning();
    return updated ?? null;
  },

  /** 平台/Worker 侧：按作业 ID 读取（不受租户会话过滤限制） */
  async findByIdPlatform(
    tx: PlatformTx,
    jobId: ModelAsyncJobId,
  ): Promise<ModelAsyncJobRow | null> {
    const [row] = await tx
      .select()
      .from(modelAsyncJobs)
      .where(eq(modelAsyncJobs.id, jobId))
      .limit(1);
    return row ?? null;
  },

  /** 平台/Worker 侧：CAS 条件状态跃迁，杜绝终态逆转与并发覆写（BR-02） */
  async transitionStatusPlatform(
    tx: PlatformTx,
    input: {
      readonly jobId: ModelAsyncJobId;
      readonly expectedClaim?: string;
      readonly expectedStatuses: readonly ModelAsyncJobStatus[];
      readonly nextStatus: ModelAsyncJobStatus;
      readonly patch?: Partial<typeof modelAsyncJobs.$inferInsert>;
    },
  ): Promise<ModelAsyncJobRow | null> {
    const [updated] = await tx
      .update(modelAsyncJobs)
      .set({ ...(input.patch ?? {}), status: input.nextStatus, updatedAt: new Date() })
      .where(
        and(
          eq(modelAsyncJobs.id, input.jobId),
          inArray(modelAsyncJobs.status, [...input.expectedStatuses]),
          input.expectedClaim ? sql`${modelAsyncJobs.dispatchState}->>'claimId' = ${input.expectedClaim}` : undefined,
          input.nextStatus === 'CANCELLED' || (input.nextStatus === 'FAILED' && input.expectedStatuses.length === 1 && input.expectedStatuses[0] === 'PENDING')
            ? sql`${modelAsyncJobs.dispatchState}->>'phase' in ('READY', 'REJECTED')` : undefined,
        ),
      )
      .returning();
    return updated ?? null;
  },

  /** 平台/Worker 侧：不改状态或仅在非终态保存进度补丁（如 TRANSFERRED 成品与 settlement 凭据） */
  async saveProgressPatchPlatform(
    tx: PlatformTx,
    input: {
      readonly jobId: ModelAsyncJobId;
      readonly expectedStatuses: readonly ModelAsyncJobStatus[];
      readonly expectedClaim?: string;
      readonly patch: Partial<typeof modelAsyncJobs.$inferInsert>;
    },
  ): Promise<ModelAsyncJobRow | null> {
    const [updated] = await tx
      .update(modelAsyncJobs)
      .set({ ...input.patch, updatedAt: new Date() })
      .where(
        and(
          eq(modelAsyncJobs.id, input.jobId),
          inArray(modelAsyncJobs.status, [...input.expectedStatuses]),
          input.expectedClaim ? sql`${modelAsyncJobs.dispatchState}->>'claimId' = ${input.expectedClaim}` : undefined,
        ),
      )
      .returning();
    return updated ?? null;
  },

  /** 租户侧：为 TIMEOUT 作业原子记录上游迟到终态证据（严禁逆转 TIMEOUT 终态） */
  async recordLateOutcome(
    tx: TenantTx,
    tenantId: TenantId,
    jobId: ModelAsyncJobId,
    lateOutcome: NonNullable<ModelAsyncJobRow['dispatchState']>['lateOutcome'],
  ): Promise<ModelAsyncJobRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [updated] = await scope
      .update(
        modelAsyncJobs,
        {
          dispatchState: sql`jsonb_set(coalesce(${modelAsyncJobs.dispatchState}, '{}'::jsonb), '{lateOutcome}', ${JSON.stringify(lateOutcome)}::jsonb, true)`,
          updatedAt: new Date(),
        },
        eq(modelAsyncJobs.id, jobId),
        eq(modelAsyncJobs.status, 'TIMEOUT'),
        sql`${modelAsyncJobs.dispatchState}->'lateOutcome' IS NULL`,
      )
      .returning();
    return updated ?? null;
  },

  /**
   * 平台管理员受控裁决专用 CAS 更新（与自动化 transitionStatusPlatform 物理隔离）：
   * 仅允许 SENDING / UNKNOWN / 已有 lateOutcome 的作业进入裁决，防止自动化路径绕过限制释冻。
   */
  async resolveUnknownDispatchPlatform(
    tx: PlatformTx,
    input: {
      readonly jobId: ModelAsyncJobId;
      readonly expectedStatuses: readonly ModelAsyncJobStatus[];
      readonly nextStatus: ModelAsyncJobStatus;
      readonly patch: Partial<typeof modelAsyncJobs.$inferInsert>;
    },
  ): Promise<ModelAsyncJobRow | null> {
    const [updated] = await tx
      .update(modelAsyncJobs)
      .set({ ...input.patch, status: input.nextStatus, updatedAt: new Date() })
      .where(
        and(
          eq(modelAsyncJobs.id, input.jobId),
          inArray(modelAsyncJobs.status, [...input.expectedStatuses]),
          sql`(
            ${modelAsyncJobs.dispatchState} IS NULL
            OR ${modelAsyncJobs.dispatchState}->>'phase' IN ('SENDING', 'UNKNOWN')
            OR ${modelAsyncJobs.dispatchState}->'lateOutcome' IS NOT NULL
          )`,
          sql`${modelAsyncJobs.dispatchState}->'manualResolution' IS NULL`,
        ),
      )
      .returning();
    return updated ?? null;
  },

  /** 平台/Worker 侧：扫描已超过模态最大生存期的非终态作业 */
  async listExpiredActiveJobsPlatform(
    tx: PlatformTx,
    now: Date,
    limit = 100,
  ): Promise<ModelAsyncJobRow[]> {
    return tx
      .select()
      .from(modelAsyncJobs)
      .where(
        and(
          inArray(modelAsyncJobs.status, NON_TERMINAL_STATUSES),
          lte(modelAsyncJobs.expiresAt, now),
        ),
      )
      .orderBy(modelAsyncJobs.expiresAt)
      .limit(limit);
  },

  /** 平台/Worker 侧：扫描异常滞留的 PENDING 占位（提交进程崩溃残留） */
  async listStalePendingJobsPlatform(
    tx: PlatformTx,
    staleBefore: Date,
    limit = 100,
  ): Promise<ModelAsyncJobRow[]> {
    return tx
      .select()
      .from(modelAsyncJobs)
      .where(
        and(
          eq(modelAsyncJobs.status, 'PENDING'),
          sql`${modelAsyncJobs.dispatchState}->>'phase' in ('READY','REJECTED')`,
          lt(modelAsyncJobs.createdAt, staleBefore),
        ),
      )
      .orderBy(modelAsyncJobs.createdAt)
      .limit(limit);
  },

  /** 平台/Worker 侧：扫描崩溃残留的未知派发，禁止把 SENDING/UNKNOWN 当成未发送清理。 */
  async listUnresolvedDispatchJobsPlatform(
    tx: PlatformTx,
    staleBefore: Date,
    limit = 100,
  ): Promise<ModelAsyncJobRow[]> {
    return tx
      .select()
      .from(modelAsyncJobs)
      .where(
        and(
          inArray(modelAsyncJobs.status, ['PENDING', 'RUNNING']),
          sql`(${modelAsyncJobs.dispatchState} IS NULL OR ${modelAsyncJobs.dispatchState}->>'phase' IN ('SENDING','UNKNOWN'))`,
          sql`${modelAsyncJobs.vendorTaskId} IS NULL`,
          lt(modelAsyncJobs.updatedAt, staleBefore),
        ),
      )
      .orderBy(modelAsyncJobs.updatedAt)
      .limit(limit);
  },

  /** 平台/Worker 侧：扫描未超期但超过预期轮询时间仍失联的活跃作业 */
  async listStaleActiveJobsPlatform(
    tx: PlatformTx,
    now: Date,
    staleBefore: Date,
    limit = 100,
  ): Promise<ModelAsyncJobRow[]> {
    return tx
      .select()
      .from(modelAsyncJobs)
      .where(
        and(
          inArray(modelAsyncJobs.status, ACTIVE_STATUSES),
          lt(modelAsyncJobs.nextPollAt, staleBefore),
          gte(modelAsyncJobs.expiresAt, now),
        ),
      )
      .orderBy(modelAsyncJobs.nextPollAt)
      .limit(limit);
  },

  /** 管理端跨租户分页查询（严禁透出 workerPayloadJson 内部执行参数） */
  async listPagePlatform(
    tx: PlatformTx,
    filter: {
      readonly page: number;
      readonly pageSize: number;
      readonly status?: ModelAsyncJobStatus;
      readonly activeOnly?: boolean;
      readonly capabilityFamily?: ModelAsyncCapabilityFamily;
      readonly tenantId?: string;
      readonly jobId?: string;
    },
  ): Promise<{ readonly items: ModelAsyncJobRow[]; readonly total: number }> {
    const offset = Math.max(0, (filter.page - 1) * filter.pageSize);
    const conditions = [];
    if (filter.activeOnly) {
      conditions.push(inArray(modelAsyncJobs.status, NON_TERMINAL_STATUSES));
    } else if (filter.status) {
      conditions.push(eq(modelAsyncJobs.status, filter.status));
    }
    if (filter.capabilityFamily) {
      conditions.push(eq(modelAsyncJobs.capabilityFamily, filter.capabilityFamily));
    }
    if (filter.tenantId) {
      conditions.push(eq(modelAsyncJobs.tenantId, filter.tenantId));
    }
    if (filter.jobId) {
      conditions.push(
        or(
          eq(modelAsyncJobs.id, filter.jobId),
          eq(modelAsyncJobs.vendorTaskId, filter.jobId),
        ),
      );
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
    const [items, totalRows] = await Promise.all([
      tx
        .select()
        .from(modelAsyncJobs)
        .where(whereClause)
        .orderBy(desc(modelAsyncJobs.createdAt))
        .limit(filter.pageSize)
        .offset(offset),
      tx.select({ value: count() }).from(modelAsyncJobs).where(whereClause),
    ]);
    return { items, total: Number(totalRows[0]?.value ?? 0) };
  },

  /** 管理端运行纵览：统计全平台当前在途异步作业数 */
  async countActivePlatform(tx: PlatformTx): Promise<number> {
    const rows = await tx
      .select({ value: count() })
      .from(modelAsyncJobs)
      .where(inArray(modelAsyncJobs.status, NON_TERMINAL_STATUSES));
    return Number(rows[0]?.value ?? 0);
  },

  /** 管理端运行纵览：统计近 24 小时终态异步作业成功率 */
  async getSuccessRate24hPlatform(
    tx: PlatformTx,
    since: Date,
  ): Promise<{ readonly totalFinished: number; readonly succeeded: number; readonly successRate: number }> {
    const terminalStatuses: ModelAsyncJobStatus[] = ['SUCCEEDED', 'FAILED', 'TIMEOUT'];
    const [totalRows, succeededRows] = await Promise.all([
      tx
        .select({ value: count() })
        .from(modelAsyncJobs)
        .where(
          and(
            gte(modelAsyncJobs.createdAt, since),
            inArray(modelAsyncJobs.status, terminalStatuses),
          ),
        ),
      tx
        .select({ value: count() })
        .from(modelAsyncJobs)
        .where(
          and(
            gte(modelAsyncJobs.createdAt, since),
            eq(modelAsyncJobs.status, 'SUCCEEDED'),
          ),
        ),
    ]);
    const totalFinished = Number(totalRows[0]?.value ?? 0);
    const succeeded = Number(succeededRows[0]?.value ?? 0);
    const successRate = totalFinished > 0 ? Math.round((succeeded / totalFinished) * 10_000) / 10_000 : 1;
    return { totalFinished, succeeded, successRate };
  },
};
