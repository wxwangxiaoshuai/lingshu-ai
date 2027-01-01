import type { ComplianceGuardService } from '@lingshu/compliance';
import type { BillingQuoteService, PricingService } from '@lingshu/core-domains/catalog-pricing';
import type { CreditQueryPort, CreditService } from '@lingshu/core-domains/credit';
import {
  agentEventRepository,
  agentSessionRepository,
  agentSignalRepository,
  agentThreadRepository,
  agentTurnRepository,
  appendAuditFromContext,
  hitlApprovalRepository,
  wecomGroupRepository,
  wecomNurtureRepository,
  withTenantTransaction,
  type HitlApprovalRow,
  type LingShuDb,
} from '@lingshu/db';
import {
  createAgentCircuitBreaker,
  createRedisAgentCoordinator,
  type AgentToolGovernanceRegistry,
} from '@lingshu/agent-runtime';
import { createRedisLock, type DistributedLockPort, type RedisHandle } from '@lingshu/redis';
import {
  AppError,
  assertPermission,
  hasPermission,
  PLATFORM_TENANT_ID,
  SignalKeys,
  type AgentThreadId,
  type AgentTurnId,
  type BillingQuoteSnapshot,
  type HandoffId,
  type HitlApprovalId,
  type HitlApprovalStatus,
  type HitlApprovalViewDto,
  type HitlEditDiff,
  type Logger,
  type SessionId,
  type StoreId,
  type TenantAgentMemoryId,
  type TenantAgentMemoryScope,
  type TenantContext,
  type ViralApprovalId,
} from '@lingshu/shared';
import { updateProgressiveTrustInTx, writeHitlPreferenceMemoryInTx } from './agent-hitl.helpers.js';
import {
  applyAutoApproveConnectorOverrideInTx,
  buildApprovalConvergedEvents,
} from './agent-hitl-card-events.helpers.js';
import { validateAndCheckEditedArgs } from './agent-hitl-edit-validator.helpers.js';
import {
  getHitlApprovalDetail,
  getHitlPendingCount,
  listHitlApprovals,
} from './agent-hitl-query.helpers.js';
import {
  consumeCommercialTempHireCredits,
  prepareCommercialTempHireApproval,
  refundCancelledTempHireOrThrow,
} from './agent-hitl-temp-hire.helpers.js';
import { resolveAgentDisplayNames } from './agent-projection.helpers.js';
import type { AgentHandoffService } from './agent-handoff.service.js';
import type { AgentWorkerClient } from './agent-worker.client.js';

export interface DecideHitlInput {
  readonly decision: 'APPROVED' | 'APPROVED_WITH_EDITS' | 'REJECTED';
  readonly editedArgs?: Record<string, unknown>;
  readonly reason?: string;
  readonly rememberPreference?: boolean;
  readonly autoApproveFuture?: boolean;
  readonly preferenceSummary?: string;
  readonly preferenceScope?: TenantAgentMemoryScope;
  readonly idempotencyKey: string;
}

export interface AgentHitlServiceDeps {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly lock?: DistributedLockPort;
  readonly complianceGuard: ComplianceGuardService;
  readonly toolGovernanceRegistry: AgentToolGovernanceRegistry;
  readonly workerClient: AgentWorkerClient;
  readonly pricingService?: PricingService;
  readonly billingQuoteService?: Pick<BillingQuoteService, 'verifyLockedQuoteForSettlement'>;
  readonly creditQueryPort?: Pick<CreditQueryPort, 'findLedgerByIdempotencyKey' | 'getSpendableSummary'>;
  readonly creditService?: CreditService;
  readonly handoffService?: AgentHandoffService;
  /** Feature 931：工作台/审批中心统一按 vapp_ 前缀路由至追爆独立审批（R2-P1-1） */
  readonly decideViralApproval?: (
    ctx: TenantContext,
    input: { readonly approvalId: ViralApprovalId; readonly decision: 'APPROVED' | 'REJECTED'; readonly note?: string },
  ) => Promise<{ readonly status: 'APPROVED' | 'REJECTED'; readonly publishItemId?: string }>;
  readonly logger: Logger;
}

/** 分级 HITL 审批查询、分布式锁串行裁决、行内改稿复检与跨实例 Resume 派发服务 */
export function createAgentHitlService(deps: AgentHitlServiceDeps) {
  const coordinator = createRedisAgentCoordinator(deps.redis);
  const circuitBreaker = createAgentCircuitBreaker(deps.redis);
  const lock = deps.lock ?? createRedisLock(deps.redis, deps.logger);

  async function loadAndAuthorizeApproval(
    ctx: TenantContext,
    approvalId: HitlApprovalId,
    opts?: { readonly platformTestMode?: boolean },
  ): Promise<HitlApprovalRow> {
    const approval = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      hitlApprovalRepository.findById(tx, ctx.tenantId, approvalId),
    );
    if (!approval) {
      throw AppError.of({ code: 'HITL_APPROVAL_NOT_FOUND', httpStatus: 404, message: '审批单不存在' });
    }
    if (opts?.platformTestMode) {
      if (ctx.tenantId !== PLATFORM_TENANT_ID || !hasPermission(ctx.role, 'admin.agent.manage')) {
        throw AppError.forbidden('非法调用平台试跑审批模式');
      }
      if (approval.requestedBy !== ctx.userId) {
        throw AppError.forbidden('仅试跑会话创建者可审批该请求');
      }
      return approval;
    }
    if (ctx.role !== 'tenant_owner' && approval.storeId && approval.storeId !== ctx.storeId) {
      throw AppError.forbidden('您无权审批其他门店的操作请求');
    }
    const cpRef = (approval.checkpointRef ?? null) as Record<string, unknown> | null;
    if (cpRef?.authScope === 'USER_PERSONAL' && approval.requestedBy !== ctx.userId) {
      throw AppError.forbidden('个人授权工具仅限发起人本人确认，不支持他人代批');
    }
    const memoryScope =
      cpRef?.memoryScope === 'TENANT' || cpRef?.memoryScope === 'STORE' ? cpRef.memoryScope : null;
    const targetStoreId = typeof cpRef?.targetStoreId === 'string' ? cpRef.targetStoreId : null;
    if (memoryScope === 'TENANT' && ctx.role !== 'tenant_owner') {
      throw AppError.forbidden('品牌级经营画像/规范仅限企业老板审批');
    }
    if (
      memoryScope === 'STORE' &&
      ctx.role !== 'tenant_owner' &&
      (!targetStoreId || ctx.storeId !== targetStoreId)
    ) {
      throw AppError.forbidden('门店级经营画像/规范仅限企业老板或本店店长审批');
    }
    assertPermission(ctx, approval.requiredPermission, '当前账号角色无权审批该高风险操作');
    return approval;
  }

  return {
    listApprovals(
      ctx: TenantContext,
      filter: {
        readonly status?: HitlApprovalStatus;
        readonly sessionId?: SessionId;
        readonly storeId?: StoreId;
        readonly keyword?: string;
        readonly sort?: 'created_desc' | 'expires_asc';
        readonly page?: number;
        readonly pageSize?: number;
        readonly limit?: number;
      },
    ) {
      return listHitlApprovals(deps.db, ctx, filter);
    },

    getPendingCount(ctx: TenantContext) {
      return getHitlPendingCount(deps.db, ctx);
    },

    getApproval(ctx: TenantContext, approvalId: HitlApprovalId | ViralApprovalId): Promise<HitlApprovalViewDto> {
      return getHitlApprovalDetail(deps.db, ctx, approvalId);
    },

    /** Feature 931（R2-P1-1）：vapp_ 追爆审批单独立路由，显式拒绝 APPROVED_WITH_EDITS 原位直通 */
    async decideViralApproval(ctx: TenantContext, approvalId: ViralApprovalId, input: DecideHitlInput) {
      if (input.decision === 'APPROVED_WITH_EDITS') {
        throw AppError.conflict('追爆发布审批不支持原位修改直通，请在编辑器保存新版本后重新确认');
      }
      if (!deps.decideViralApproval) {
        throw AppError.notFound('追爆审批处理器未就绪');
      }
      const viralRes = await deps.decideViralApproval(ctx, {
        approvalId,
        decision: input.decision,
        note: input.reason,
      });
      return {
        approvalId,
        status: viralRes.status,
        turnId: null as AgentTurnId | null,
        signalApplied: false,
        publishItemId: viralRes.publishItemId,
        idempotentHit: false,
      };
    },

    async decideApproval(
      ctx: TenantContext,
      approvalId: HitlApprovalId,
      input: DecideHitlInput,
      opts?: { readonly platformTestMode?: boolean },
    ) {
      const isPlatformTest = opts?.platformTestMode === true;
      return lock.withLock(
        {
          autoRenew: true,
          target: { scope: 'tenant', tenantId: ctx.tenantId, resource: `hitl:decide:${approvalId}` },
          ttlMs: 15_000,
          waitTimeoutMs: 3_000,
        },
        async (lease) => {
          await lease.checkpoint('remote');
          const approval = await loadAndAuthorizeApproval(ctx, approvalId, opts);
          if (approval.decisionIdempotencyKey === input.idempotencyKey) {
            const turn = approval.turnId
              ? await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
                  agentTurnRepository.findById(tx, ctx.tenantId, approval.turnId as AgentTurnId),
                )
              : null;
            return {
              approvalId: approval.id,
              status: approval.status,
              turnId: (approval.turnId as AgentTurnId | null) ?? null,
              turnStatus: turn?.status ?? null,
              signalApplied: false,
              approval,
              idempotentHit: true,
            };
          }
          await lease.checkpoint('remote');
          const existingByKey = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            hitlApprovalRepository.findByDecisionIdempotencyKey(tx, ctx.tenantId, input.idempotencyKey),
          );
          if (existingByKey && existingByKey.id !== approvalId) {
            throw AppError.of({
              code: 'RESOURCE_CONFLICT',
              httpStatus: 409,
              message: '该幂等键已被其他审批单使用',
            });
          }

          await lease.checkpoint('remote');
          await circuitBreaker.assertNotCircuitOpen(ctx.tenantId, approval.agentCode);

          const isCommercialTempHireApprove =
            !isPlatformTest && approval.actionType === 'agent.temp_hire' && input.decision === 'APPROVED';
          let lockedTempHireQuote: BillingQuoteSnapshot | null = null;
          let isTempHireRecovery = false;

          if (isCommercialTempHireApprove) {
            const prepared = await prepareCommercialTempHireApproval(deps, ctx, approval, lease);
            lockedTempHireQuote = prepared.lockedTempHireQuote;
            isTempHireRecovery = prepared.isTempHireRecovery;
          } else {
            if (approval.status !== 'PENDING') {
              throw AppError.of({ code: 'HITL_APPROVAL_ALREADY_DECIDED', httpStatus: 409, message: '该审批单已处理完成' });
            }
            if (approval.expiresAt.getTime() <= Date.now()) {
              await lease.checkpoint('remote');
              await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
                await hitlApprovalRepository.markExpired(tx, ctx.tenantId, approvalId);
                await wecomNurtureRepository.cancelPendingDraftsByApprovalIdsInTx(tx, ctx.tenantId, [approvalId], new Date());
                await wecomGroupRepository.cancelPendingBroadcastsByApprovalIdsInTx(tx, ctx.tenantId, [approvalId], new Date());
              });
              throw AppError.of({ code: 'HITL_APPROVAL_EXPIRED', httpStatus: 409, message: '审批单已超过 24 小时有效期' });
            }
          }

          if (
            (approval.actionType === 'agent.temp_hire' || approval.actionType === 'agent.handoff') &&
            input.decision === 'APPROVED_WITH_EDITS'
          ) {
            throw AppError.of({
              code: 'HITL_EDIT_NOT_SUPPORTED',
              httpStatus: 422,
              message:
                approval.actionType === 'agent.handoff'
                  ? '跨数字员工交接确认单不支持行内改稿，请直接批准或拒绝'
                  : '临时雇佣确认单不支持行内改稿，请直接批准或拒绝',
            });
          }
          if (approval.actionType === 'agent.handoff' && !isPlatformTest) {
            assertPermission(ctx, 'lead.handoff');
          }

          let editDiff: HitlEditDiff | null = null;
          let editDistanceBps: number | null = null;
          let normalizedEditedArgs: Record<string, unknown> | null = null;
          const cpRef = (approval.checkpointRef ?? null) as Record<string, unknown> | null;
          if (input.decision === 'APPROVED_WITH_EDITS') {
            const editRes = await validateAndCheckEditedArgs(deps, ctx, approval, cpRef, input.editedArgs, lease);
            normalizedEditedArgs = editRes.normalizedEditedArgs;
            editDiff = editRes.editDiff;
            editDistanceBps = editRes.editDistanceBps;
          }

          let consumeResult: Awaited<ReturnType<CreditService['consumeDirect']>> | null = null;
          if (isCommercialTempHireApprove && lockedTempHireQuote) {
            await lease.checkpoint('remote');
            consumeResult = await consumeCommercialTempHireCredits(deps.creditService!, ctx, approval, lockedTempHireQuote);
          }

          await lease.checkpoint('remote');
          let cancelledDuringConsume = false;
          const txResult = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
            // 事务内仅做同步本地租约资格检查，禁止在持有 PG 行锁期间做远程 Redis 网络往返
            await lease.checkpoint('local');
            const transitionInput = {
              status: input.decision,
              decidedBy: ctx.userId,
              decidedByRole: ctx.role,
              decisionReason: input.reason ?? null,
              decisionIdempotencyKey: input.idempotencyKey,
              editedArgs: input.decision === 'APPROVED_WITH_EDITS' ? (normalizedEditedArgs ?? input.editedArgs ?? {}) : null,
              editDiff,
              editDistanceBps,
            } as const;
            const updated = isTempHireRecovery
              ? await hitlApprovalRepository.transitionPendingOrExpiredForTempHireRecovery(
                  tx,
                  ctx.tenantId,
                  approvalId,
                  transitionInput,
                )
              : await hitlApprovalRepository.transitionFromPending(tx, ctx.tenantId, approvalId, transitionInput);
            if (!updated) {
              if (isCommercialTempHireApprove) {
                const latest = await hitlApprovalRepository.findById(tx, ctx.tenantId, approvalId);
                if (latest?.status === 'CANCELLED') {
                  cancelledDuringConsume = true;
                  return null;
                }
              }
              throw AppError.of({ code: 'HITL_APPROVAL_ALREADY_DECIDED', httpStatus: 409, message: '审批状态并发变更，请刷新' });
            }
            await appendAuditFromContext(tx, ctx, {
              tenantId: ctx.tenantId,
              action: 'hitl.approval.decided',
              targetType: 'hitl_approval',
              targetId: approvalId,
              afterSnapshot: { decision: input.decision, actionType: approval.actionType, reason: input.reason ?? null },
            });
            await lease.checkpoint('local');
            if (input.decision === 'REJECTED') {
              await wecomNurtureRepository.cancelPendingDraftsByApprovalIdsInTx(tx, ctx.tenantId, [approval.id as HitlApprovalId], new Date());
              await wecomGroupRepository.cancelPendingBroadcastsByApprovalIdsInTx(tx, ctx.tenantId, [approval.id as HitlApprovalId], new Date());
            }
            const toolSpecForTrust = deps.toolGovernanceRegistry.getSpec(approval.toolName);
            const progressiveTrust =
              isPlatformTest || toolSpecForTrust?.isHardRedline === true
                ? null
                : await updateProgressiveTrustInTx(tx, ctx, approval, input.decision);
            let preferenceCreatedId: TenantAgentMemoryId | null = null;
            if (!isPlatformTest && input.decision === 'APPROVED_WITH_EDITS' && input.rememberPreference) {
              await lease.checkpoint('local');
              preferenceCreatedId = await writeHitlPreferenceMemoryInTx(tx, ctx, approval, input, editDiff);
            }
            if (!isPlatformTest && approval.actionType === 'agent.temp_hire' && input.decision === 'APPROVED') {
              const orig = (approval.originalArgs ?? {}) as Record<string, unknown>;
              await lease.checkpoint('local');
              await agentSessionRepository.appendTempHiredAgent(tx, ctx.tenantId, approval.sessionId as SessionId, {
                agentCode: String(orig.agentCode ?? approval.agentCode),
                approvalId: approval.id,
                grantedAt: new Date().toISOString(),
              });
            }
            await applyAutoApproveConnectorOverrideInTx(
              tx,
              ctx,
              approval,
              cpRef,
              input.decision,
              input.autoApproveFuture,
              isPlatformTest,
              lease,
            );
            const effectiveArgs =
              input.decision === 'APPROVED_WITH_EDITS'
                ? (normalizedEditedArgs ?? input.editedArgs ?? {})
                : ((approval.originalArgs ?? {}) as Record<string, unknown>);

            let handoffWakeTurnId: AgentTurnId | undefined;
            if (approval.actionType === 'agent.handoff' && deps.handoffService && typeof cpRef?.handoffId === 'string') {
              const hndId = cpRef.handoffId as HandoffId;
              await lease.checkpoint('local');
              if (input.decision === 'APPROVED') {
                handoffWakeTurnId = (await deps.handoffService.dispatchApprovedHandoffInTx(tx, ctx, hndId)).wakeTurnId;
              } else {
                await deps.handoffService.rejectPendingHandoffInTx(tx, ctx, hndId, input.reason);
              }
            }

            await lease.checkpoint('local');
            const signalRes = await agentSignalRepository.signalTurn(tx, ctx.tenantId, {
              signalKey: SignalKeys.hitl(approvalId),
              idempotencyKey: input.idempotencyKey,
              targetStatus: 'COMPLETED',
              resultJson: {
                approvalId,
                decision: input.decision,
                decidedBy: ctx.userId,
                decidedByRole: ctx.role,
                effectiveArgs,
                decisionReason: input.reason?.trim() || null,
              },
            });

            const sessionId = approval.sessionId as SessionId;
            await lease.checkpoint('local');
            const threadId =
              signalRes.threadId ??
              ((await agentThreadRepository.findPrimaryBySession(tx, ctx.tenantId, sessionId))?.id as
                | AgentThreadId
                | undefined);
            let committedSeq: number | null = null;
            if (threadId) {
              await lease.checkpoint('local');
              const actorLookup = await resolveAgentDisplayNames(deps.db, tx, ctx.tenantId, { userIds: [ctx.userId] });
              const eventsToAppend = buildApprovalConvergedEvents({
                approvalId,
                approval,
                updated,
                cpRef,
                actorDisplayName: actorLookup.users.get(ctx.userId) ?? '企业成员',
                threadId,
                signalRes,
              });
              await lease.checkpoint('local');
              const seqs = await agentEventRepository.appendEventsAtomic(tx, ctx.tenantId, {
                sessionId,
                threadId,
                turnId: signalRes.turnId ?? ((approval.turnId as AgentTurnId | null) ?? null),
                runId: null,
                events: eventsToAppend,
              });
              committedSeq = seqs[seqs.length - 1] ?? null;
            }
            return { updated, progressiveTrust, preferenceCreatedId, signalRes, sessionId, committedSeq, handoffWakeTurnId };
          });

          if (!txResult) {
            if (cancelledDuringConsume && consumeResult) {
              await refundCancelledTempHireOrThrow(
                deps,
                ctx,
                approval.id,
                consumeResult.ledgerId,
                '审批单在扣费期间被同会话新请求替代，自动退回已扣临时雇佣积分',
                '临时雇佣并发作废自动回冲失败，需人工或对账任务介入补偿',
                '临时雇佣扣费后发现审批单并发作废，已完成确定性幂等回冲',
              );
            }
            throw AppError.of({ code: 'HITL_APPROVAL_ALREADY_DECIDED', httpStatus: 409, message: '审批状态并发变更，请刷新' });
          }

          if (txResult.committedSeq !== null) {
            await lease.checkpoint('remote');
            await coordinator.publishSessionCommitted(ctx.tenantId, txResult.sessionId, txResult.committedSeq).catch(() => {});
          }
          if (txResult.signalRes.shouldPublishWake && txResult.signalRes.turnId) {
            await lease.checkpoint('remote');
            await coordinator.publishTurnWake(txResult.signalRes.turnId).catch(() => {});
          }
          if (txResult.handoffWakeTurnId) {
            await lease.checkpoint('remote');
            await coordinator.publishTurnWake(txResult.handoffWakeTurnId).catch(() => {});
          }

          return {
            approvalId: txResult.updated.id,
            status: txResult.updated.status,
            turnId: txResult.signalRes.turnId ?? ((txResult.updated.turnId as AgentTurnId | null) ?? null),
            turnStatus: txResult.signalRes.turnStatus,
            signalApplied: txResult.signalRes.applied,
            approval: txResult.updated,
            progressiveTrust: txResult.progressiveTrust,
            preferenceCreatedId: txResult.preferenceCreatedId,
          };
        },
      );
    },
  };
}

export type AgentHitlService = ReturnType<typeof createAgentHitlService>;
