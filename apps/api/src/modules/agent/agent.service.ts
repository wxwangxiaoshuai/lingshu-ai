import type { PlanAgentAccessPolicy } from '@lingshu/billing';
import type { CreditQueryPort } from '@lingshu/core-domains/credit';
import type { FileQueryPort } from '@lingshu/core-domains/file';
import {
  agentRunRepository,
  agentSessionRepository,
  withTenantTransaction,
  type AgentRunRow,
  type AgentSessionRow,
  type LingShuDb,
} from '@lingshu/db';
import {
  buildImmediateSessionTitle,
  createAgentCircuitBreaker,
  createRedisAgentCoordinator,
  type PresetResolverPort,
  type RedisAgentCoordinator,
} from '@lingshu/agent-runtime';
import type { RedisHandle } from '@lingshu/redis';
import {
  AGENT_KERNEL_INVARIANTS,
  AppError,
  evaluateA2UIActionGuard,
  IdFactory,
  resolveHarnessRunPolicy,
  type A2UIUserAction,
  type AgentRunId,
  type AgentSessionDetailDto,
  type AgentSessionDto,
  type AgentThinkingMode,
  type FileId,
  type Logger,
  type PlanCode,
  type SendMessageReceiptDto,
  type SessionId,
  type SessionQueuePolicy,
  type TenantContext,
} from '@lingshu/shared';
import { createMerchantAgentSessionOperations } from './agent-session.service.js';
import type { AgentWorkerClient } from './agent-worker.client.js';

export type { AgentSessionDetailDto, AgentSessionDto, SendMessageReceiptDto };

export interface MerchantAgentServiceDeps {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly fileQueryPort: FileQueryPort;
  readonly creditQueryPort: CreditQueryPort;
  readonly workerClient: AgentWorkerClient;
  readonly presetResolver?: PresetResolverPort;
  readonly resolvePresetVersion?: (tenantId: TenantContext['tenantId'], agentCode: string) => Promise<number>;
  readonly getPlanAgentPolicy?: (planCode: PlanCode) => Promise<PlanAgentAccessPolicy>;
  readonly logger: Logger;
}

/** 商家端 Agent 会话控制面、入口预检与并发调度服务 */
export function createMerchantAgentService(deps: MerchantAgentServiceDeps) {
  const coordinator: RedisAgentCoordinator = createRedisAgentCoordinator(deps.redis);
  const circuitBreaker = createAgentCircuitBreaker(deps.redis);
  const sessionOps = createMerchantAgentSessionOperations({
    db: deps.db,
    redis: deps.redis,
    fileQueryPort: deps.fileQueryPort,
    presetResolver: deps.presetResolver,
    resolvePresetVersion: deps.resolvePresetVersion,
    getPlanAgentPolicy: deps.getPlanAgentPolicy,
  });

  return {
    createSession: sessionOps.createSession,
    listSessions: sessionOps.listSessions,
    getSessionDetail: sessionOps.getSessionDetail,
    updateSession: sessionOps.updateSession,
    archiveSession: sessionOps.archiveSession,
    unarchiveSession: sessionOps.unarchiveSession,
    deleteSession: sessionOps.deleteSession,

    async sendMessage(
      ctx: TenantContext,
      sessionId: SessionId,
      input: {
        readonly content: string;
        readonly fileIds?: readonly FileId[];
        readonly selectedConnectorIds?: readonly string[];
        readonly selectedSkillCodes?: readonly string[];
        readonly a2uiAction?: A2UIUserAction;
        readonly thinkingMode?: AgentThinkingMode;
        readonly sessionQueuePolicy?: SessionQueuePolicy;
        readonly idempotencyKey: string;
      },
    ): Promise<SendMessageReceiptDto> {
      if (input.a2uiAction) {
        const guard = evaluateA2UIActionGuard(input.a2uiAction.actionName, input.a2uiAction.formValues);
        if (guard.decision === 'BLOCK_INJECTION') {
          throw AppError.validation({ a2uiAction: [guard.reason] }, guard.reason);
        }
        if (guard.decision === 'ESCALATE_TO_TRACK_A') {
          throw AppError.forbidden(guard.reason);
        }
      }

      const session = await sessionOps.requireWritableSession(ctx, sessionId);
      await circuitBreaker.assertNotCircuitOpen(ctx.tenantId, session.agentCode);
      if (session.status === 'ARCHIVED') {
        throw AppError.of({
          code: 'AGENT_SESSION_ARCHIVED',
          httpStatus: 409,
          message: '该会话已归档，仅支持只读查看',
        });
      }

      const existingRun = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        agentRunRepository.findByIdempotencyKey(tx, ctx.tenantId, input.idempotencyKey),
      );
      if (existingRun) {
        return { mode: 'DISPATCHED', runId: existingRun.id as AgentRunId };
      }

      const balance = await deps.creditQueryPort.getAccountSummary(ctx);
      if (balance.status === 'FROZEN') {
        throw AppError.of({
          code: 'CREDIT_ACCOUNT_FROZEN',
          httpStatus: 403,
          message: '积分账户已冻结，暂无法发起对话',
        });
      }
      if (balance.signedNetAvailablePoints <= 0) {
        throw AppError.insufficientCredits('算力积分不足，请先充值后再发起对话');
      }

      const fileIds = input.fileIds ?? [];
      for (const fid of fileIds) {
        await deps.fileQueryPort.getConfirmedFile(ctx.tenantId, fid);
      }

      if (session.title === '新对话' && session.titleSource === 'TRUNCATED') {
        const immediateTitle = buildImmediateSessionTitle(input.content);
        await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          agentSessionRepository.updateImmediateTitleIfDefault(tx, ctx.tenantId, sessionId, immediateTitle),
        );
      }

      const policy = resolveHarnessRunPolicy({
        thinkingMode: input.thinkingMode ?? 'AUTO',
        sessionQueuePolicy: input.sessionQueuePolicy ?? 'QUEUE_COALESCE',
        outputComplianceMode: 'POST_AUDIT_ANNOTATE',
      });
      const candidateRunId = IdFactory.agentRun();

      const acquireRes = await coordinator.acquireOrEnqueue({
        tenantId: ctx.tenantId,
        sessionId,
        candidateRunId,
        policy: policy.sessionQueuePolicy,
        payload: {
          kind: 'USER_MESSAGE',
          idempotencyKey: input.idempotencyKey,
          triggeredBy: ctx.userId,
          role: ctx.role,
          traceId: ctx.traceId,
          content: input.content,
          fileIds,
          ...(input.selectedConnectorIds !== undefined ? { selectedConnectorIds: input.selectedConnectorIds } : {}),
          ...(input.selectedSkillCodes?.length ? { selectedSkillCodes: input.selectedSkillCodes } : {}),
          ...(input.a2uiAction ? { a2uiAction: input.a2uiAction } : {}),
          thinkingMode: policy.thinkingMode,
          enqueuedAtIso: new Date().toISOString(),
          ...(session.presetVersion != null ? { presetVersion: session.presetVersion } : {}),
        },
      });

      if (acquireRes.outcome === 'QUEUED' || acquireRes.outcome === 'QUEUED_DUPLICATE') {
        return {
          mode: 'QUEUED',
          activeRunId: acquireRes.activeRunId,
          queuePosition: acquireRes.queuePosition,
        };
      }
      if (acquireRes.outcome === 'BUSY') {
        throw AppError.of({
          code: 'AGENT_SESSION_BUSY',
          httpStatus: 409,
          message: '当前会话正在处理上一条消息，请稍候',
        });
      }
      if (acquireRes.outcome === 'QUEUE_FULL') {
        throw AppError.of({
          code: 'AGENT_SESSION_QUEUE_FULL',
          httpStatus: 429,
          message: '当前会话排队消息已达上限（5 条），请等待当前回复完成',
          retryable: true,
        });
      }

      const concLimit =
        ctx.entitlements?.cloudConcurrencyLimit ?? AGENT_KERNEL_INVARIANTS.DEFAULT_CONCURRENCY_FALLBACK;
      const slotAcquired = await coordinator.acquireConcurrencySlot({
        tenantId: ctx.tenantId,
        runId: candidateRunId,
        limit: concLimit,
      });
      if (!slotAcquired) {
        await coordinator.finishOrDequeue({
          tenantId: ctx.tenantId,
          sessionId,
          currentRunId: candidateRunId,
          nextRunId: IdFactory.agentRun(),
          skipDequeue: true,
        });
        throw AppError.of({
          code: 'AGENT_CONCURRENCY_LIMITED',
          httpStatus: 429,
          message: `当前企业同时运行的 AI 对话已达套餐并发上限（${concLimit}），请稍候或升级套餐`,
          retryable: true,
          action: 'UPGRADE_PLAN',
        });
      }

      await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        agentRunRepository.create(tx, ctx.tenantId, {
          id: candidateRunId,
          sessionId,
          storeId: ctx.storeId ?? null,
          triggeredBy: ctx.userId,
          traceId: ctx.traceId,
          idempotencyKey: input.idempotencyKey,
          agentCode: session.agentCode,
          presetVersion: session.presetVersion,
          thinkingMode: policy.thinkingMode,
          outputComplianceMode: policy.outputComplianceMode,
          maxSteps: policy.maxSteps,
          maxRunCredits: policy.maxRunCredits,
        }),
      );

      try {
        await deps.workerClient.dispatchRun({
          runId: candidateRunId,
          sessionId,
          tenantId: ctx.tenantId,
          storeId: ctx.storeId,
          userId: ctx.userId,
          role: ctx.role,
          traceId: ctx.traceId,
          agentCode: session.agentCode,
          ...(session.presetVersion != null ? { presetVersion: session.presetVersion } : {}),
          userText: input.content,
          fileIds,
          ...(input.selectedConnectorIds !== undefined ? { selectedConnectorIds: input.selectedConnectorIds } : {}),
          ...(input.selectedSkillCodes?.length ? { selectedSkillCodes: input.selectedSkillCodes } : {}),
          ...(input.a2uiAction ? { a2uiAction: input.a2uiAction } : {}),
          ...(ctx.entitlements ? { entitlements: ctx.entitlements } : {}),
          policy: {
            maxSteps: policy.maxSteps,
            maxRunCredits: policy.maxRunCredits,
            maxRunDurationMs: policy.maxRunDurationMs,
            sessionQueuePolicy: policy.sessionQueuePolicy,
            outputComplianceMode: policy.outputComplianceMode,
            thinkingMode: policy.thinkingMode,
          },
        });
      } catch (err) {
        await coordinator.releaseConcurrencySlot(ctx.tenantId, candidateRunId).catch(() => {});
        await coordinator.releaseLockIfOwner(ctx.tenantId, sessionId, candidateRunId).catch(() => {});
        await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          agentRunRepository.completeRun(tx, ctx.tenantId, candidateRunId, {
            status: 'FAILED',
            turnEndReason: 'INTERNAL_ERROR',
            stepCount: 0,
            totalDurationMs: 0,
            toolCallCount: 0,
            toolSuccessCount: 0,
            toolErrorCount: 0,
            toolTotalMs: 0,
            inputTokens: 0,
            outputTokens: 0,
            cacheHitTokens: 0,
            cacheHitRateBps: 0,
            consumedCredits: 0,
            wastedCredits: 0,
            wastedCreditRatioBps: 0,
            errorCode: 'AGENT_WORKER_UNAVAILABLE',
          }),
        ).catch(() => {});
        throw err;
      }

      return { mode: 'DISPATCHED', runId: candidateRunId };
    },

    async getRunForStream(
      ctx: TenantContext,
      runId: AgentRunId,
    ): Promise<{ readonly run: AgentRunRow; readonly session: AgentSessionRow }> {
      const run = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        agentRunRepository.findById(tx, ctx.tenantId, runId),
      );
      if (!run) {
        throw AppError.of({ code: 'AGENT_RUN_NOT_FOUND', httpStatus: 404, message: '运行记录不存在' });
      }
      const session = await sessionOps.requireReadableSession(ctx, run.sessionId as SessionId);
      return { run, session };
    },

    async markClientDisconnected(ctx: TenantContext, runId: AgentRunId): Promise<void> {
      await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        agentRunRepository.markClientDisconnected(tx, ctx.tenantId, runId),
      );
    },

    async cancelRun(ctx: TenantContext, runId: AgentRunId): Promise<{ readonly runId: AgentRunId; readonly status: string }> {
      const run = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        agentRunRepository.findById(tx, ctx.tenantId, runId),
      );
      if (!run) {
        throw AppError.of({ code: 'AGENT_RUN_NOT_FOUND', httpStatus: 404, message: '运行记录不存在' });
      }
      await sessionOps.requireWritableSession(ctx, run.sessionId as SessionId);
      if (run.status !== 'RUNNING') {
        return { runId, status: run.status };
      }
      await coordinator.requestCancel({
        tenantId: ctx.tenantId,
        sessionId: run.sessionId as SessionId,
        runId,
      });
      return { runId, status: 'ABORTING' };
    },
  };
}

export type MerchantAgentService = ReturnType<typeof createMerchantAgentService>;
