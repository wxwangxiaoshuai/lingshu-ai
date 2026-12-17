import {
  agentEventRepository,
  agentLedgerRepository,
  agentSignalRepository,
  modelAsyncJobRepository,
  withTenantTransaction,
  type LingShuDb,
  type ModelAsyncJobRow,
} from '@lingshu/db';
import { AGENT_HANDS_BIZ_TYPE, type HandsDispatchPort } from '@lingshu/agent-runtime';
import type { RedisHandle } from '@lingshu/redis';
import {
  AppError,
  RedisKeys,
  SignalKeys,
  type AgentLedgerEntryId,
  type FileId,
  type MediaGenerationCardPatch,
  type MediaOutputAsset,
  type TenantContext,
} from '@lingshu/shared';

export interface AgentMediaCancelServiceDeps {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly handsDispatcher?: HandsDispatchPort;
}

/** 从 model_async_jobs 行提取标准化成品资产列表（仅保留私有 COS fileId） */
export function extractMediaOutputAssetsFromJob(job: ModelAsyncJobRow | null): MediaOutputAsset[] {
  const rawFiles = job?.outputFilesJson;
  if (!Array.isArray(rawFiles)) return [];
  const assets: MediaOutputAsset[] = [];
  for (const item of rawFiles) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    if (typeof obj['fileId'] !== 'string' || typeof obj['mimeType'] !== 'string') continue;
    assets.push({
      fileId: obj['fileId'] as FileId,
      mimeType: obj['mimeType'],
      ...(typeof obj['width'] === 'number' && obj['width'] > 0 ? { width: Math.trunc(obj['width']) } : {}),
      ...(typeof obj['height'] === 'number' && obj['height'] > 0 ? { height: Math.trunc(obj['height']) } : {}),
      ...(typeof obj['durationSeconds'] === 'number' && obj['durationSeconds'] > 0
        ? { durationSeconds: obj['durationSeconds'] }
        : {}),
    });
  }
  return assets.slice(0, 4);
}

/** 从 model_async_jobs 行提取已实扣积分 */
export function extractChargedPointsFromJob(job: ModelAsyncJobRow | null): number | undefined {
  const summary = job?.billingSummaryJson as Record<string, unknown> | null | undefined;
  if (!summary) return undefined;
  const pts = summary['chargedPoints'] ?? summary['actualPoints'];
  return typeof pts === 'number' && Number.isFinite(pts) && pts >= 0 ? Math.trunc(pts) : undefined;
}

function buildCompletedMediaPatch(
  executionId: AgentLedgerEntryId,
  job: ModelAsyncJobRow | null,
): MediaGenerationCardPatch {
  const outputAssets = extractMediaOutputAssetsFromJob(job);
  const chargedPoints = extractChargedPointsFromJob(job);
  return {
    status: 'COMPLETED',
    executionId,
    ...(outputAssets.length > 0 ? { outputAssets } : {}),
    ...(chargedPoints !== undefined ? { chargedPoints } : {}),
    resolvedAt: job?.finishedAt?.toISOString() ?? new Date().toISOString(),
  };
}

/**
 * 商家端取消进行中的异步媒资生成任务服务（945 · CODE_DESIGN §4）
 * - 独立短事务校验租户归属（防越权，跨租户 404）；
 * - 事务外调用 handsDispatcher.cancelExecution（铁律：事务外 I/O）；
 * - ALREADY_COMPLETED 竞态回传权威成品 Patch，绝不覆盖为 CANCELLED；
 * - 取消成功或 CANCELLING 时同事务 signalTurn + card/state_updated（带 sig.applied 幂等守卫）。
 */
export function createAgentMediaCancelService(deps: AgentMediaCancelServiceDeps) {
  async function queryJobByBizRef(
    tenantId: TenantContext['tenantId'],
    executionId: AgentLedgerEntryId,
  ): Promise<ModelAsyncJobRow | null> {
    const rows = await withTenantTransaction(deps.db, tenantId, (tx) =>
      modelAsyncJobRepository.findByBizRefs(tx, tenantId, AGENT_HANDS_BIZ_TYPE, [executionId]),
    );
    return rows[0] ?? null;
  }

  return {
    async cancelMediaGenerationJob(
      ctx: TenantContext,
      executionId: AgentLedgerEntryId,
      idempotencyKey: string,
    ): Promise<{
      readonly status: 'CANCELLED' | 'ALREADY_COMPLETED';
      readonly mediaPatch: MediaGenerationCardPatch;
    }> {
      // 1. 租户归属校验（独立短事务，严禁跨租户取消）
      const entry = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        agentLedgerRepository.findById(tx, ctx.tenantId, executionId),
      );
      if (!entry) {
        throw AppError.of({
          code: 'MODEL_ASYNC_JOB_NOT_FOUND',
          httpStatus: 404,
          message: '未找到对应的媒资生成任务',
        });
      }
      if (!deps.handsDispatcher) {
        throw AppError.of({
          code: 'AGENT_WORKER_UNAVAILABLE',
          httpStatus: 503,
          message: '媒资任务控制服务暂不可用，请稍后重试',
        });
      }

      // 2. 事务外调用 HandsDispatchPort.cancelExecution
      const cancelRes = await deps.handsDispatcher.cancelExecution(ctx, executionId, 'USER_CANCELLED');
      if (cancelRes.status === 'UNREACHABLE') {
        throw AppError.of({
          code: 'AGENT_WORKER_UNAVAILABLE',
          httpStatus: 503,
          message: '取消请求暂时未响应，请稍后重试',
          retryable: true,
        });
      }

      // 3. 竞态收敛：上游已完成的严禁覆盖为 CANCELLED，回传真实成品 Patch
      if (cancelRes.status === 'ALREADY_COMPLETED') {
        const job = await queryJobByBizRef(ctx.tenantId, executionId);
        return {
          status: 'ALREADY_COMPLETED',
          mediaPatch: buildCompletedMediaPatch(executionId, job),
        };
      }

      // 4. 取消成功或 CANCELLING：单事务内 signalTurn(CANCELLED)，仅在 sig.applied 时落盘 card/state_updated
      const cancelledPatch: MediaGenerationCardPatch = {
        status: 'CANCELLED',
        executionId,
        chargedPoints: 0,
        resolvedAt: new Date().toISOString(),
      };
      const txRes = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const sig = await agentSignalRepository.signalTurn(tx, ctx.tenantId, {
          signalKey: SignalKeys.exec(executionId),
          idempotencyKey: `media_cancel:${executionId}:${idempotencyKey}`,
          targetStatus: 'CANCELLED',
          resultJson: { ok: false, cancelledByUser: true, message: '用户已取消生成' },
        });
        if (!sig.applied || !sig.sessionId || !sig.threadId || !sig.turnId) {
          return { applied: false as const };
        }
        const seqs = await agentEventRepository.appendEventsAtomic(tx, ctx.tenantId, {
          sessionId: sig.sessionId,
          threadId: sig.threadId,
          turnId: sig.turnId,
          runId: sig.runId ?? null,
          events: [
            {
              eventType: 'card/state_updated',
              payloadJson: {
                cardKind: 'media_generation',
                refId: executionId,
                status: 'CANCELLED',
                mediaPatch: cancelledPatch,
              },
              ignorable: true,
            },
          ],
        });
        return {
          applied: true as const,
          lastSeq: seqs[seqs.length - 1],
          shouldWake: sig.shouldPublishWake,
          turnId: sig.turnId,
          sessionId: sig.sessionId,
        };
      });

      if (!txRes.applied) {
        // 幂等重入或终态回调已先落地：查询权威态返回，不抛错、不重复写事件
        const job = await queryJobByBizRef(ctx.tenantId, executionId);
        if (job?.status === 'SUCCEEDED') {
          return {
            status: 'ALREADY_COMPLETED',
            mediaPatch: buildCompletedMediaPatch(executionId, job),
          };
        }
        return { status: 'CANCELLED', mediaPatch: cancelledPatch };
      }

      if (txRes.lastSeq !== undefined) {
        await deps.redis
          .publish(
            RedisKeys.agentSessionCommittedChannel(ctx.tenantId, txRes.sessionId),
            String(txRes.lastSeq),
          )
          .catch(() => {});
      }
      if (txRes.shouldWake) {
        await deps.redis.publish(RedisKeys.agentTurnWakeChannel(), txRes.turnId).catch(() => {});
      }
      return { status: 'CANCELLED', mediaPatch: cancelledPatch };
    },
  };
}

export type AgentMediaCancelService = ReturnType<typeof createAgentMediaCancelService>;
