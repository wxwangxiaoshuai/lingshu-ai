import { validateArgsAgainstJsonSchema } from '@lingshu/capability-hub';
import type { ComplianceGuardService } from '@lingshu/compliance';
import type { PricingService } from '@lingshu/core-domains/catalog-pricing';
import type { CreditService } from '@lingshu/core-domains/credit';
import {
  agentRunRepository,
  agentSessionRepository,
  capabilityConnectorRepository,
  hitlApprovalRepository,
  withTenantTransaction,
  type HitlApprovalRow,
  type LingShuDb,
} from '@lingshu/db';
import {
  createAgentCircuitBreaker,
  createRedisAgentCoordinator,
  type AgentToolGovernanceRegistry,
  type HitlResumeContext,
} from '@lingshu/agent-runtime';
import { createRedisLock, type DistributedLockPort, type RedisHandle } from '@lingshu/redis';
import {
  AGENT_KERNEL_INVARIANTS,
  AppError,
  assertPermission,
  hasPermission,
  IdFactory,
  resolveHarnessRunPolicy,
  type AgentRunId,
  type ComplianceChannel,
  type ConnectorId,
  type FileId,
  type HitlApprovalId,
  type HitlApprovalStatus,
  type Logger,
  type SessionId,
  type StoreId,
  type TenantAgentMemoryScope,
  type TenantContext,
  type UserRole,
} from '@lingshu/shared';
import {
  computeArgsDiff,
  updateProgressiveTrustInTx,
  writeHitlPreferenceMemoryInTx,
} from './agent-hitl.helpers.js';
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
  readonly creditService?: CreditService;
  readonly logger: Logger;
}

/** 分级 HITL 审批查询、分布式锁串行裁决、行内改稿复检与跨实例 Resume 派发服务 */
export function createAgentHitlService(deps: AgentHitlServiceDeps) {
  const coordinator = createRedisAgentCoordinator(deps.redis);
  const circuitBreaker = createAgentCircuitBreaker(deps.redis);
  const lock = deps.lock ?? createRedisLock(deps.redis, deps.logger);

  async function loadAndAuthorizeApproval(ctx: TenantContext, approvalId: HitlApprovalId): Promise<HitlApprovalRow> {
    const approval = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      hitlApprovalRepository.findById(tx, ctx.tenantId, approvalId),
    );
    if (!approval) {
      throw AppError.of({ code: 'HITL_APPROVAL_NOT_FOUND', httpStatus: 404, message: '审批单不存在' });
    }
    if (ctx.role !== 'tenant_owner' && approval.storeId && approval.storeId !== ctx.storeId) {
      throw AppError.forbidden('您无权审批其他门店的操作请求');
    }
    // P1-3 / BR-03：USER_PERSONAL 个人授权工具严禁他人代批（防止错取审批人个人 Token 越权执行）
    const cpRef = (approval.checkpointRef ?? null) as Record<string, unknown> | null;
    if (cpRef?.authScope === 'USER_PERSONAL' && approval.requestedBy !== ctx.userId) {
      throw AppError.forbidden('个人授权工具仅限发起人本人确认，不支持他人代批');
    }
    assertPermission(ctx, approval.requiredPermission, '当前账号角色无权审批该高风险操作');
    return approval;
  }

  async function dispatchOrEnqueueResumeRun(
    ctx: TenantContext,
    approval: HitlApprovalRow,
    input: DecideHitlInput,
  ): Promise<
    | { readonly mode: 'DISPATCHED'; readonly runId: AgentRunId }
    | { readonly mode: 'QUEUED'; readonly activeRunId: AgentRunId }
  > {
    const session = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      agentSessionRepository.findById(tx, ctx.tenantId, approval.sessionId as SessionId),
    );
    const originalArgs = (approval.originalArgs ?? {}) as Record<string, unknown>;
    const cpRef = (approval.checkpointRef ?? null) as Record<string, unknown> | null;
    const resumeContext: HitlResumeContext = {
      approvalId: approval.id as HitlApprovalId,
      actionType: approval.actionType,
      decision: input.decision,
      toolName: approval.toolName,
      toolCallId: approval.toolCallId,
      ...(typeof cpRef?.connectorId === 'string' ? { connectorId: cpRef.connectorId } : {}),
      ...(typeof cpRef?.rawToolName === 'string' ? { rawToolName: cpRef.rawToolName } : {}),
      effectiveArgs:
        input.decision === 'APPROVED_WITH_EDITS' ? (input.editedArgs ?? {}) : originalArgs,
      rejectionReason: input.reason?.trim() || undefined,
      requestedBy: approval.requestedBy,
      decidedBy: ctx.userId,
      decidedByRole: ctx.role as Exclude<UserRole, 'platform_admin'>,
      ...(approval.actionType === 'agent.temp_hire'
        ? {
            originalUserText: typeof originalArgs.userText === 'string' ? originalArgs.userText : '',
            originalFileIds: Array.isArray(originalArgs.fileIds) ? (originalArgs.fileIds as FileId[]) : [],
          }
        : {}),
    };

    const candidateRunId = IdFactory.agentRun();
    const resumeIdempKey = `hitl_resume:${approval.id}`;
    const acquireRes = await coordinator.acquireOrEnqueue({
      tenantId: ctx.tenantId,
      sessionId: approval.sessionId as SessionId,
      candidateRunId,
      policy: 'QUEUE_COALESCE',
      payload: {
        kind: 'HITL_RESUME',
        idempotencyKey: resumeIdempKey,
        triggeredBy: ctx.userId,
        role: ctx.role,
        traceId: ctx.traceId,
        content: '',
        fileIds: [],
        thinkingMode: 'AUTO',
        enqueuedAtIso: new Date().toISOString(),
        ...(session?.presetVersion != null ? { presetVersion: session.presetVersion } : {}),
        resumeContext,
      },
    });

    if (acquireRes.outcome === 'QUEUED' || acquireRes.outcome === 'QUEUED_DUPLICATE') {
      return { mode: 'QUEUED', activeRunId: acquireRes.activeRunId };
    }
    if (acquireRes.outcome !== 'DISPATCH') {
      throw AppError.of({ code: 'AGENT_SESSION_BUSY', httpStatus: 409, message: '会话写锁忙，请稍后重试' });
    }

    const concLimit = ctx.entitlements?.cloudConcurrencyLimit ?? AGENT_KERNEL_INVARIANTS.DEFAULT_CONCURRENCY_FALLBACK;
    const slotOk = await coordinator.acquireConcurrencySlot({
      tenantId: ctx.tenantId,
      runId: candidateRunId,
      limit: concLimit,
    });
    if (!slotOk) {
      await coordinator.releaseLockIfOwner(ctx.tenantId, approval.sessionId as SessionId, candidateRunId);
      throw AppError.of({ code: 'AGENT_CONCURRENCY_LIMITED', httpStatus: 429, message: '并发槽已满，请稍后重试', retryable: true });
    }

    const policy = resolveHarnessRunPolicy({ thinkingMode: 'AUTO', outputComplianceMode: 'POST_AUDIT_ANNOTATE' });
    await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      await agentRunRepository.create(tx, ctx.tenantId, {
        id: candidateRunId,
        sessionId: approval.sessionId as SessionId,
        storeId: (approval.storeId ?? ctx.storeId ?? null) as StoreId | null,
        triggeredBy: ctx.userId,
        traceId: ctx.traceId,
        idempotencyKey: resumeIdempKey,
        agentCode: approval.agentCode,
        presetVersion: session?.presetVersion ?? null,
        resumedFromApprovalId: approval.id as HitlApprovalId,
        thinkingMode: policy.thinkingMode,
        outputComplianceMode: policy.outputComplianceMode,
        maxSteps: policy.maxSteps,
        maxRunCredits: policy.maxRunCredits,
      });
      await hitlApprovalRepository.attachResumeRunId(tx, ctx.tenantId, approval.id as HitlApprovalId, candidateRunId);
    });

    await deps.workerClient.dispatchRun({
      runId: candidateRunId,
      sessionId: approval.sessionId as SessionId,
      tenantId: ctx.tenantId,
      storeId: (approval.storeId ?? ctx.storeId ?? undefined) as StoreId | undefined,
      userId: ctx.userId,
      role: ctx.role,
      traceId: ctx.traceId,
      agentCode: approval.agentCode,
      ...(session?.presetVersion != null ? { presetVersion: session.presetVersion } : {}),
      userText: '',
      fileIds: [],
      resumeContext,
      ...(ctx.entitlements ? { entitlements: ctx.entitlements } : {}),
      policy,
    });
    return { mode: 'DISPATCHED', runId: candidateRunId };
  }

  return {
    async listApprovals(
      ctx: TenantContext,
      filter: { readonly status?: HitlApprovalStatus; readonly sessionId?: SessionId; readonly limit?: number },
    ): Promise<{ readonly items: HitlApprovalRow[] }> {
      const rows = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        hitlApprovalRepository.list(tx, ctx.tenantId, {
          status: filter.status,
          sessionId: filter.sessionId,
          storeId: ctx.role === 'tenant_owner' ? undefined : ctx.storeId,
          requestedBy: ctx.role === 'store_operator' ? ctx.userId : undefined,
          limit: filter.limit ?? 30,
        }),
      );
      const now = new Date();
      const nowMs = now.getTime();
      const overdueIds: HitlApprovalId[] = [];
      for (const r of rows) {
        if (r.status === 'PENDING' && r.expiresAt.getTime() <= nowMs) {
          overdueIds.push(r.id as HitlApprovalId);
        }
      }
      if (overdueIds.length > 0) {
        await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          hitlApprovalRepository.markExpiredBatch(tx, ctx.tenantId, overdueIds, now),
        );
      }
      const overdueSet = new Set<string>(overdueIds);
      const normalized: HitlApprovalRow[] = [];
      for (const r of rows) {
        if (overdueSet.has(r.id)) {
          if (filter.status === 'PENDING') continue;
          normalized.push({ ...r, status: 'EXPIRED' });
        } else {
          normalized.push(r);
        }
      }
      return { items: normalized };
    },

    async getApproval(ctx: TenantContext, approvalId: HitlApprovalId): Promise<HitlApprovalRow> {
      const row = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        hitlApprovalRepository.findById(tx, ctx.tenantId, approvalId),
      );
      if (!row) {
        throw AppError.of({ code: 'HITL_APPROVAL_NOT_FOUND', httpStatus: 404, message: '审批单不存在' });
      }
      if (ctx.role !== 'tenant_owner' && row.storeId && row.storeId !== ctx.storeId) {
        throw AppError.forbidden('您无权查看该门店的审批单');
      }
      if (ctx.role === 'store_operator' && row.requestedBy !== ctx.userId) {
        throw AppError.forbidden('您无权查看他人发起的审批单');
      }
      return row;
    },

    async decideApproval(ctx: TenantContext, approvalId: HitlApprovalId, input: DecideHitlInput) {
      return lock.withLock(
        {
          target: { scope: 'tenant', tenantId: ctx.tenantId, resource: `hitl:decide:${approvalId}` },
          ttlMs: 15_000,
          waitTimeoutMs: 3_000,
        },
        async () => {
          const approval = await loadAndAuthorizeApproval(ctx, approvalId);
          // 幂等重放须在鉴权与分布式锁内执行：同单同键直接返回原结果，异单同键报 409
          if (approval.decisionIdempotencyKey === input.idempotencyKey) {
            return { approval, idempotentHit: true, resume: { mode: 'NONE' as const } };
          }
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

          await circuitBreaker.assertNotCircuitOpen(ctx.tenantId, approval.agentCode);

          if (approval.status !== 'PENDING') {
            throw AppError.of({ code: 'HITL_APPROVAL_ALREADY_DECIDED', httpStatus: 409, message: '该审批单已处理完成' });
          }
          if (approval.expiresAt.getTime() <= Date.now()) {
            await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
              hitlApprovalRepository.markExpired(tx, ctx.tenantId, approvalId),
            );
            throw AppError.of({ code: 'HITL_APPROVAL_EXPIRED', httpStatus: 409, message: '审批单已超过 24 小时有效期' });
          }

          if (approval.actionType === 'agent.temp_hire' && input.decision === 'APPROVED_WITH_EDITS') {
            throw AppError.of({
              code: 'HITL_EDIT_NOT_SUPPORTED',
              httpStatus: 422,
              message: '临时雇佣确认单不支持行内改稿，请直接批准或拒绝',
            });
          }

          let editDiff: Record<string, unknown> | null = null;
          let editDistanceBps: number | null = null;
          const cpRef = (approval.checkpointRef ?? null) as Record<string, unknown> | null;
          if (input.decision === 'APPROVED_WITH_EDITS') {
            let validatedEditedArgs: Record<string, unknown>;
            let textToCheck: string;
            let channel: ComplianceChannel = 'GENERAL';
            if (typeof cpRef?.connectorId === 'string') {
              // P0-1：动态连接器工具使用 checkpointRef.rawJsonSchema 校验，免查静态 toolGovernanceRegistry
              const rawSchema = (cpRef.rawJsonSchema as Record<string, unknown> | undefined) ?? {
                type: 'object',
                properties: {},
              };
              const res = validateArgsAgainstJsonSchema(rawSchema, input.editedArgs);
              if (!res.ok) {
                throw AppError.validation({ editedArgs: res.issues }, '改稿参数不符合连接器工具契约');
              }
              validatedEditedArgs = res.data;
              textToCheck = JSON.stringify(res.data);
            } else {
              const toolSpec = deps.toolGovernanceRegistry.requireSpec(approval.toolName);
              const parsed = toolSpec.parameters.safeParse(input.editedArgs);
              if (!parsed.success) {
                const fieldErrors: Record<string, string[]> = {};
                for (const issue of parsed.error.issues) {
                  const k = issue.path.join('.') || 'editedArgs';
                  fieldErrors[k] = [...(fieldErrors[k] ?? []), issue.message];
                }
                throw AppError.validation(fieldErrors, '改稿参数不符合工具契约');
              }
              validatedEditedArgs = parsed.data as Record<string, unknown>;
              textToCheck = toolSpec.extractComplianceText
                ? toolSpec.extractComplianceText(parsed.data)
                : JSON.stringify(parsed.data);
              const cpChannel = cpRef?.complianceChannel as ComplianceChannel | undefined;
              channel = cpChannel ?? toolSpec.complianceChannel ?? 'GENERAL';
            }
            const check = await deps.complianceGuard.checkFields(ctx, { channel, text: textToCheck });
            if (check.decision === 'BLOCK') {
              throw AppError.of({
                code: 'COMPLIANCE_BLOCKED',
                httpStatus: 422,
                message: '改稿内容命中合规红线，请修改后重新提交',
                meta: { hits: check.fields.flatMap((f) => f.hits) },
              });
            }
            const diff = computeArgsDiff(
              (approval.originalArgs ?? {}) as Record<string, unknown>,
              validatedEditedArgs,
            );
            editDiff = { changes: diff.changes };
            editDistanceBps = diff.editDistanceBps;
          }

          // LITE 临时雇佣在分布式锁保护下查 985 pricing_meters('agent.temp_hire') 并扣费（余额不足 402 保持 PENDING）
          if (approval.actionType === 'agent.temp_hire' && input.decision === 'APPROVED' && deps.creditService) {
            let unitPoints = 50;
            let costCnyMicros = 0;
            if (deps.pricingService) {
              const meter = await deps.pricingService.getActiveMeterByKey('agent.temp_hire').catch(() => null);
              if (meter?.chargeConfig.strategy === 'FIXED_POINTS' && meter.chargeConfig.pointsPerUnit !== undefined) {
                unitPoints = meter.chargeConfig.pointsPerUnit;
              }
              if (meter?.costConfig.mode === 'FLAT_UNIT') {
                costCnyMicros = meter.costConfig.unitCostMicros;
              }
            }
            await deps.creditService.consumeDirect(ctx, {
              points: unitPoints,
              costCnyMicros,
              meterKey: 'agent.temp_hire',
              idempotencyKey: `hitl_temp_hire:${approval.id}`,
              bizRefId: approval.id,
              storeId: (approval.storeId ?? ctx.storeId ?? null) as StoreId | null,
              actorId: ctx.userId,
              allowOverdraft: false,
            });
          }

          const txResult = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
            const updated = await hitlApprovalRepository.transitionFromPending(tx, ctx.tenantId, approvalId, {
              status: input.decision,
              decidedBy: ctx.userId,
              decidedByRole: ctx.role,
              decisionReason: input.reason ?? null,
              decisionIdempotencyKey: input.idempotencyKey,
              editedArgs: input.decision === 'APPROVED_WITH_EDITS' ? (input.editedArgs ?? {}) : null,
              editDiff,
              editDistanceBps,
            });
            if (!updated) {
              throw AppError.of({ code: 'HITL_APPROVAL_ALREADY_DECIDED', httpStatus: 409, message: '审批状态并发变更，请刷新' });
            }
            const progressiveTrust = await updateProgressiveTrustInTx(tx, ctx, approval, input.decision);
            if (input.decision === 'APPROVED_WITH_EDITS' && input.rememberPreference) {
              await writeHitlPreferenceMemoryInTx(tx, ctx, approval, input);
            }
            if (approval.actionType === 'agent.temp_hire' && input.decision === 'APPROVED') {
              const orig = (approval.originalArgs ?? {}) as Record<string, unknown>;
              await agentSessionRepository.appendTempHiredAgent(tx, ctx.tenantId, approval.sessionId as SessionId, {
                agentCode: String(orig.agentCode ?? approval.agentCode),
                approvalId: approval.id,
                grantedAt: new Date().toISOString(),
              });
            }
            // BR-06 / P0-1：对话流 L2 确认卡一键“以后自动执行”覆写（L3 恒拒绝）
            if (
              input.autoApproveFuture &&
              (input.decision === 'APPROVED' || input.decision === 'APPROVED_WITH_EDITS') &&
              approval.level === 'L2_INLINE_CONFIRM' &&
              typeof cpRef?.connectorId === 'string' &&
              typeof cpRef?.rawToolName === 'string'
            ) {
              const ownerScope = cpRef.ownerScope as string | undefined;
              const scopeType = ownerScope === 'USER' ? 'USER' : 'TENANT';
              const canWriteOverride =
                scopeType === 'USER' ? approval.requestedBy === ctx.userId : hasPermission(ctx.role, 'connector.manage');
              if (canWriteOverride) {
                const existingInst = await capabilityConnectorRepository.findInstallation(
                  tx,
                  ctx.tenantId,
                  cpRef.connectorId as ConnectorId,
                  scopeType,
                  scopeType === 'USER' ? ctx.userId : null,
                );
                await capabilityConnectorRepository.upsertInstallation(tx, ctx.tenantId, {
                  id: IdFactory.connectorInstall(),
                  connectorId: cpRef.connectorId as ConnectorId,
                  scopeType,
                  userId: scopeType === 'USER' ? ctx.userId : null,
                  enabled: existingInst?.enabled ?? true,
                  toolOverrides: {
                    ...(existingInst?.toolOverrides ?? {}),
                    [cpRef.rawToolName]: {
                      hitlLevel: 'L1_AUTO',
                      enabled: true,
                      updatedBy: ctx.userId,
                      updatedAt: new Date().toISOString(),
                    },
                  },
                  actorUserId: ctx.userId,
                });
              }
            }
            return { updated, progressiveTrust };
          });

          if (input.decision === 'REJECTED' && !input.reason?.trim()) {
            return {
              approval: txResult.updated,
              progressiveTrust: txResult.progressiveTrust,
              resume: { mode: 'NONE' as const },
            };
          }
          const resume = await dispatchOrEnqueueResumeRun(ctx, txResult.updated, input);
          return { approval: txResult.updated, progressiveTrust: txResult.progressiveTrust, resume };
        },
      );
    },
  };
}

export type AgentHitlService = ReturnType<typeof createAgentHitlService>;
