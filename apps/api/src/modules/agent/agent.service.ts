import type { PlanAgentAccessPolicy } from '@lingshu/billing';
import type { CreditQueryPort } from '@lingshu/core-domains/credit';
import type { FileQueryPort } from '@lingshu/core-domains/file';
import {
  agentEventRepository,
  agentSessionRepository,
  agentThreadRepository,
  agentTurnRepository,
  withTenantTransaction,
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
  type A2UIUserAction,
  type AgentSessionDetailDto,
  type AgentSessionDto,
  type AgentThinkingMode,
  type AgentThreadId,
  type FileId,
  type Logger,
  type PlanCode,
  type SendMessageReceiptDto,
  type SessionId,
  type TenantContext,
} from '@lingshu/shared';
import { toQueuedTurnViewDto } from './agent-session-snapshot.service.js';
import { createMerchantAgentSessionOperations } from './agent-session.service.js';
import type { AgentWorkerClient } from './agent-worker.client.js';

export type { AgentSessionDetailDto, AgentSessionDto, SendMessageReceiptDto };

export interface MerchantAgentServiceDeps {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly fileQueryPort: FileQueryPort;
  readonly creditQueryPort: CreditQueryPort;
  readonly workerClient?: AgentWorkerClient;
  readonly presetResolver?: PresetResolverPort;
  readonly resolvePresetVersion?: (tenantId: TenantContext['tenantId'], agentCode: string) => Promise<number>;
  readonly getPlanAgentPolicy?: (planCode: PlanCode) => Promise<PlanAgentAccessPolicy>;
  readonly logger: Logger;
}

/** 商家端 Agent 会话控制面、最前置积分预检与 PG Turn 受理服务（FR-03 / CHG-02 / BR-01） */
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
    listSessionMessages: sessionOps.listSessionMessages,
    getSessionLastEventSeq: sessionOps.getSessionLastEventSeq,
    getSessionSnapshot: sessionOps.getSessionSnapshot,
    loadCommittedFramesAfterSeq: sessionOps.loadCommittedFramesAfterSeq,
    requireReadableSession: sessionOps.requireReadableSession,
    updateSession: sessionOps.updateSession,
    archiveSession: sessionOps.archiveSession,
    unarchiveSession: sessionOps.unarchiveSession,
    deleteSession: sessionOps.deleteSession,

    async sendMessage(
      ctx: TenantContext,
      sessionId: SessionId,
      input: {
        readonly content: string;
        readonly threadId?: AgentThreadId;
        readonly fileIds?: readonly FileId[];
        readonly selectedConnectorIds?: readonly string[];
        readonly selectedSkillCodes?: readonly string[];
        readonly a2uiAction?: A2UIUserAction;
        readonly thinkingMode?: AgentThinkingMode;
        readonly clientRequestId?: string;
        readonly idempotencyKey?: string;
      },
    ): Promise<SendMessageReceiptDto> {
      const clientRequestId = (input.clientRequestId ?? input.idempotencyKey ?? '').trim();
      if (!clientRequestId) {
        throw AppError.validation({ clientRequestId: ['clientRequestId 不能为空'] });
      }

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

      // 【BR-01 铁律】最前置 985 积分账户状态与余额只读预检（严禁在预检前写/合并 agent_turns）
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

      // 确认附件（事务外）
      const fileIds = input.fileIds ?? [];
      for (const fid of fileIds) {
        await deps.fileQueryPort.getConfirmedFile(ctx.tenantId, fid);
      }

      const immediateTitle =
        session.title === '新对话' && session.titleSource === 'TRUNCATED'
          ? buildImmediateSessionTitle(input.content)
          : null;

      // 单 PG 租户事务内：锁定 Thread -> 校验幂等 -> 按 intakePolicy 排队或防抖合并 -> 追加 turn/state_changed
      const { receipt, committedSeq } = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        if (immediateTitle) {
          await agentSessionRepository.updateImmediateTitleIfDefault(tx, ctx.tenantId, sessionId, immediateTitle);
        }

        const thread = input.threadId
          ? await agentThreadRepository.lockByIdForUpdate(tx, ctx.tenantId, input.threadId, sessionId)
          : await agentThreadRepository.lockOrCreatePrimaryForUpdate(tx, ctx.tenantId, {
              sessionId,
              agentCode: session.agentCode,
              presetVersion: session.presetVersion,
            });
        if (!thread) {
          throw AppError.of({
            code: 'AGENT_THREAD_NOT_FOUND',
            httpStatus: 404,
            message: '目标对话分支不存在',
          });
        }

        // P0-3：套餐并发上限预校验（允许同会话排队，但跨会话并发线程数达到 cloudConcurrencyLimit 立即返回 429）
        const concLimit =
          ctx.entitlements?.cloudConcurrencyLimit ?? AGENT_KERNEL_INVARIANTS.DEFAULT_CONCURRENCY_FALLBACK;
        const activeOtherThreads = await agentTurnRepository.countActiveThreadsByTenant(
          tx,
          ctx.tenantId,
          thread.id as AgentThreadId,
        );
        if (activeOtherThreads >= concLimit) {
          throw AppError.of({
            code: 'AGENT_CONCURRENCY_LIMITED',
            httpStatus: 429,
            message: `当前企业同时运行的 AI 对话已达套餐并发上限（${concLimit}），请稍候或升级套餐`,
            retryable: true,
            action: 'UPGRADE_PLAN',
          });
        }

        const intakeReceipt = await agentTurnRepository.intakeMessage(tx, ctx.tenantId, {
          sessionId,
          thread,
          triggeredBy: ctx.userId,
          actorRole: ctx.role,
          storeId: ctx.storeId ?? null,
          traceId: ctx.traceId,
          clientRequestId,
          content: input.content,
          fileIds,
          executionOptions: {
            thinkingMode: input.thinkingMode ?? 'AUTO',
            ...(input.selectedConnectorIds !== undefined ? { selectedConnectorIds: input.selectedConnectorIds } : {}),
            ...(input.selectedSkillCodes?.length ? { selectedSkillCodes: input.selectedSkillCodes } : {}),
            ...(input.a2uiAction ? { a2uiAction: input.a2uiAction } : {}),
            ...(ctx.entitlements ? { entitlements: ctx.entitlements } : {}),
            ...(ctx.traceparent ? { traceparent: ctx.traceparent } : {}),
          },
        });

        let lastSeq: number | null = null;
        if (intakeReceipt.status === 'QUEUED') {
          const turnRow = await agentTurnRepository.findById(tx, ctx.tenantId, intakeReceipt.turnId);
          const editable = thread.intakePolicyJson?.inFlightPolicy === 'SEPARATE_QUEUE';
          const seqs = await agentEventRepository.appendEventsAtomic(tx, ctx.tenantId, {
            sessionId,
            threadId: intakeReceipt.threadId,
            turnId: intakeReceipt.turnId,
            runId: null,
            events: [
              {
                eventType: 'turn/state_changed',
                payloadJson: {
                  turnId: intakeReceipt.turnId,
                  threadId: intakeReceipt.threadId,
                  status: 'QUEUED',
                  ...(turnRow ? { queuedItem: toQueuedTurnViewDto(turnRow, editable) } : {}),
                },
                ignorable: true,
              },
            ],
          });
          lastSeq = seqs[seqs.length - 1] ?? null;
        }
        return { receipt: intakeReceipt, committedSeq: lastSeq };
      });

      // 事务提交后发轻量 Redis Pub/Sub 唤醒提示与 Session :committed 广播
      if (committedSeq !== null) {
        await coordinator.publishSessionCommitted(ctx.tenantId, sessionId, committedSeq).catch(() => {});
      }
      await coordinator.publishTurnWake(receipt.turnId).catch(() => {});
      return receipt;
    },
  };
}

export type MerchantAgentService = ReturnType<typeof createMerchantAgentService>;
