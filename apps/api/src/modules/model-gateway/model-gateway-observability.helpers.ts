import {
  AppError,
  PLATFORM_TENANT_ID,
  type FileId,
  type ModelAsyncCapabilityFamily,
  type ModelAsyncJobId,
  type ModelAsyncJobStatus,
  type ModelBillingMode,
  type ModelInvocationLogId,
  type ModelInvocationStatus,
  type TenantContext,
  type TenantId,
} from '@lingshu/shared';
import {
  auditRepository,
  modelAsyncJobRepository,
  modelInvocationLogRepository,
  withPlatformAdminTransaction,
  type LingShuDb,
} from '@lingshu/db';
import { toAsyncJobSnapshot, type ModelRuntimeClient } from '@lingshu/model-runtime';
import type { FileQueryPort } from '@lingshu/core-domains/file';
import {
  DIRECT_MODEL_PROFILE_LABEL,
  loadReadableNameResolver,
} from './model-gateway-bff.helpers.js';

export function createModelGatewayObservabilityOps(deps: {
  readonly db: LingShuDb;
  readonly runtimeClient: ModelRuntimeClient;
  readonly fileQueryPort?: FileQueryPort;
}) {
  async function writeAudit(
    ctx: TenantContext,
    action: string,
    targetType: string,
    targetId: string,
    metadata: Record<string, unknown>,
  ) {
    await withPlatformAdminTransaction(deps.db, async (tx) => {
      await auditRepository.append(tx, {
        tenantId: PLATFORM_TENANT_ID,
        actorUserId: ctx.userId,
        action,
        targetType,
        targetId,
        traceId: ctx.traceId,
        afterSnapshot: metadata,
      });
    });
  }

  return {
    async getOverviewMetrics(input: {
      readonly window: '24h' | '7d' | '30d';
      readonly trafficSource: 'all' | 'merchant' | 'platform';
    }) {
      const hours = input.window === '24h' ? 24 : input.window === '7d' ? 168 : 720;
      const since = new Date(Date.now() - hours * 60 * 60 * 1000);
      const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const [rows, activeAsyncJobsCount, async24h] = await withPlatformAdminTransaction(deps.db, (tx) =>
        Promise.all([
          modelInvocationLogRepository.listMetricsWindowPlatform(tx, {
            since,
            trafficSource: input.trafficSource,
          }),
          modelAsyncJobRepository.countActivePlatform(tx),
          modelAsyncJobRepository.getSuccessRate24hPlatform(tx, since24h),
        ]),
      );

      const totalCalls = rows.length;
      const succeededCalls = rows.filter((r) => r.status === 'SUCCEEDED').length;
      const fallbackCalls = rows.filter((r) => r.fallbackCount > 0).length;
      const totalCostMicros = rows.reduce((sum, r) => sum + r.costCnyMicros, 0);
      const totalDirectChargedPoints = rows.reduce((sum, r) => sum + r.chargedPoints, 0);
      const totalAggregatedComputedPoints = rows.reduce((sum, r) => sum + (r.computedPoints ?? 0), 0);
      const totalChargedPoints = totalDirectChargedPoints + totalAggregatedComputedPoints;

      const latencies = rows.map((r) => r.totalLatencyMs).sort((a, b) => a - b);
      const p95LatencyMs = latencies.length > 0 ? latencies[Math.floor(latencies.length * 0.95)] ?? 0 : 0;

      const byModel = new Map<string, { calls: number; costMicros: number; tokens: number }>();
      const byProfile = new Map<
        string,
        { calls: number; costMicros: number; points: number; directPoints: number; aggregatedPoints: number }
      >();
      const byBucket = new Map<string, { calls: number; fallbacks: number }>();
      const byCapability = new Map<string, { calls: number; costMicros: number; points: number }>();

      for (const r of rows) {
        const cap = byCapability.get(r.capabilityFamily) ?? { calls: 0, costMicros: 0, points: 0 };
        cap.calls += 1;
        cap.costMicros += r.costCnyMicros;
        cap.points += r.chargedPoints + (r.computedPoints ?? 0);
        byCapability.set(r.capabilityFamily, cap);

        const m = byModel.get(r.modelKey) ?? { calls: 0, costMicros: 0, tokens: 0 };
        m.calls += 1;
        m.costMicros += r.costCnyMicros;
        m.tokens += r.inputUncachedTokens + r.inputCachedTokens + r.outputTokens;
        byModel.set(r.modelKey, m);

        const pk = r.profileKey ?? DIRECT_MODEL_PROFILE_LABEL;
        const p = byProfile.get(pk) ?? { calls: 0, costMicros: 0, points: 0, directPoints: 0, aggregatedPoints: 0 };
        p.calls += 1;
        p.costMicros += r.costCnyMicros;
        p.directPoints += r.chargedPoints;
        p.aggregatedPoints += r.computedPoints ?? 0;
        p.points += r.chargedPoints + (r.computedPoints ?? 0);
        byProfile.set(pk, p);

        const bucketKey = r.createdAt.toISOString().slice(0, input.window === '24h' ? 13 : 10);
        const b = byBucket.get(bucketKey) ?? { calls: 0, fallbacks: 0 };
        b.calls += 1;
        if (r.fallbackCount > 0) b.fallbacks += 1;
        byBucket.set(bucketKey, b);
      }

      const nameResolver = await loadReadableNameResolver(deps.db, {
        needModels: true,
        needProfiles: true,
      });

      return {
        kpis: {
          totalCalls,
          successRateBps: totalCalls > 0 ? Math.round((succeededCalls / totalCalls) * 10_000) : 10_000,
          p95LatencyMs,
          totalCostCnyMicros: totalCostMicros,
          totalChargedPoints,
          totalDirectChargedPoints,
          totalAggregatedComputedPoints,
          fallbackRateBps: totalCalls > 0 ? Math.round((fallbackCalls / totalCalls) * 10_000) : 0,
          activeAsyncJobsCount,
          asyncSuccessRate24h: async24h.successRate,
          asyncFinished24h: async24h.totalFinished,
        },
        capabilityCostBreakdown: [...byCapability.entries()]
          .map(([capabilityFamily, v]) => ({ capabilityFamily, ...v }))
          .sort((a, b) => b.costMicros - a.costMicros),
        modelDistribution: [...byModel.entries()]
          .map(([modelKey, v]) => ({
            modelKey,
            ...nameResolver.resolveRequiredModel(modelKey),
            ...v,
          }))
          .sort((a, b) => b.calls - a.calls)
          .slice(0, 6),
        profileRanking: [...byProfile.entries()]
          .map(([profileKey, v]) => ({
            profileKey,
            ...nameResolver.resolveOverviewProfile(profileKey),
            ...v,
          }))
          .sort((a, b) => b.costMicros - a.costMicros)
          .slice(0, 8),
        trend: [...byBucket.entries()]
          .map(([bucket, v]) => ({ bucket, ...v }))
          .sort((a, b) => a.bucket.localeCompare(b.bucket)),
      };
    },

    async listInvocations(filter: {
      readonly page: number;
      readonly pageSize: number;
      readonly window?: '24h' | '7d' | '30d';
      readonly trafficSource?: 'all' | 'merchant' | 'platform';
      readonly profileKey?: string;
      readonly modelKey?: string;
      readonly status?: ModelInvocationStatus;
      readonly traceId?: string;
      readonly capabilityFamily?: string;
      readonly billingMode?: ModelBillingMode;
      readonly parentBizKey?: string;
      readonly parentHoldId?: string;
    }) {
      const hours = filter.window === '24h' ? 24 : filter.window === '7d' ? 168 : filter.window === '30d' ? 720 : null;
      const since = hours ? new Date(Date.now() - hours * 60 * 60 * 1000) : undefined;
      const pageRes = await withPlatformAdminTransaction(deps.db, (tx) =>
        modelInvocationLogRepository.listPlatform(tx, { ...filter, since }),
      );
      const nameResolver = await loadReadableNameResolver(deps.db, {
        needModels: true,
        needProfiles: true,
        tenantIds: pageRes.items.map((r) => r.tenantId),
      });
      return {
        total: pageRes.total,
        items: pageRes.items.map((r) => ({
          ...r,
          ...nameResolver.resolveRequiredModel(r.modelKey),
          ...nameResolver.resolveProfile(r.profileKey),
          tenantName: nameResolver.resolveTenant(r.tenantId),
        })),
      };
    },

    async getInvocationDetail(id: ModelInvocationLogId) {
      const row = await withPlatformAdminTransaction(deps.db, (tx) =>
        modelInvocationLogRepository.findByIdPlatform(tx, id),
      );
      if (!row) throw AppError.notFound('调用记录不存在');
      const nameResolver = await loadReadableNameResolver(deps.db, {
        needModels: true,
        needProfiles: true,
        tenantIds: [row.tenantId],
      });
      return {
        ...row,
        ...nameResolver.resolveRequiredModel(row.modelKey),
        ...nameResolver.resolveProfile(row.profileKey),
        tenantName: nameResolver.resolveTenant(row.tenantId),
      };
    },

    async listAsyncJobs(filter: {
      readonly page: number;
      readonly pageSize: number;
      readonly status?: ModelAsyncJobStatus;
      readonly activeOnly?: boolean;
      readonly capabilityFamily?: ModelAsyncCapabilityFamily;
      readonly tenantId?: string;
      readonly jobId?: string;
    }) {
      const { items, total } = await withPlatformAdminTransaction(deps.db, (tx) =>
        modelAsyncJobRepository.listPagePlatform(tx, filter),
      );
      const snapshots = items.map(toAsyncJobSnapshot);
      const nameResolver = await loadReadableNameResolver(deps.db, {
        needModels: true,
        needProfiles: true,
        tenantIds: snapshots.map((s) => s.tenantId),
      });
      return {
        items: snapshots.map((s) => ({
          ...s,
          ...nameResolver.resolveModel(s.modelKey),
          ...nameResolver.resolveProfile(s.profileKey),
          tenantName: nameResolver.resolveTenant(s.tenantId),
        })),
        total,
      };
    },

    async getAsyncJobDetail(ctx: TenantContext, jobId: ModelAsyncJobId) {
      const row = await withPlatformAdminTransaction(deps.db, (tx) =>
        modelAsyncJobRepository.findByIdPlatform(tx, jobId),
      );
      if (!row) {
        throw AppError.of({ code: 'MODEL_ASYNC_JOB_NOT_FOUND', httpStatus: 404, message: '异步模型作业不存在' });
      }
      const snapshot = toAsyncJobSnapshot(row);
      const [previewFiles, nameResolver] = await Promise.all([
        Promise.all(
          snapshot.outputFiles.map(async (f) => {
            if (!deps.fileQueryPort) return { ...f, previewUrl: null as string | null };
            try {
              const signed = await deps.fileQueryPort.getSignedReadUrl(row.tenantId as TenantId, f.fileId as FileId, 300);
              return { ...f, previewUrl: signed.url };
            } catch {
              return { ...f, previewUrl: null as string | null };
            }
          }),
        ),
        loadReadableNameResolver(deps.db, {
          needModels: true,
          needProfiles: true,
          tenantIds: [snapshot.tenantId],
        }),
      ]);
      if (previewFiles.some((f) => f.previewUrl !== null)) {
        await writeAudit(ctx, 'model_gateway.async_job.preview', 'model_async_job', row.id, {
          targetTenantId: row.tenantId,
          fileCount: previewFiles.length,
        });
      }
      return {
        ...snapshot,
        ...nameResolver.resolveModel(snapshot.modelKey),
        ...nameResolver.resolveProfile(snapshot.profileKey),
        tenantName: nameResolver.resolveTenant(snapshot.tenantId),
        outputFiles: previewFiles,
      };
    },

    async retryAsyncJob(ctx: TenantContext, jobId: ModelAsyncJobId) {
      const handle = await deps.runtimeClient.asyncOps.retryJobPlatform(jobId, {
        userId: ctx.userId,
        traceId: ctx.traceId,
      });
      await writeAudit(ctx, 'model_gateway.async_job.retry', 'model_async_job', jobId, {
        newJobId: handle.jobId,
      });
      return handle;
    },

    async releaseAsyncJobHold(ctx: TenantContext, jobId: ModelAsyncJobId, reason?: string) {
      const updated = await deps.runtimeClient.asyncOps.releaseStuckHoldPlatform(jobId, {
        userId: ctx.userId,
        traceId: ctx.traceId,
        reason,
      });
      await writeAudit(ctx, 'model_gateway.async_job.release_hold', 'model_async_job', jobId, {
        targetTenantId: updated.tenantId,
        holdId: updated.holdId,
        reason: reason ?? '管理员人工释放预扣',
      });
      return updated;
    },
  };
}
