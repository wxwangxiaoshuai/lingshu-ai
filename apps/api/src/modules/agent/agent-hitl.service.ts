import { validateArgsAgainstJsonSchema } from '@lingshu/capability-hub';
import type { ComplianceGuardService } from '@lingshu/compliance';
import {
  createBillingQuoteService,
  type BillingQuoteService,
  type PricingService,
} from '@lingshu/core-domains/catalog-pricing';
import type { CreditQueryPort, CreditService } from '@lingshu/core-domains/credit';
import {
  agentEventRepository,
  agentSessionRepository,
  agentSignalRepository,
  agentThreadRepository,
  agentTurnRepository,
  capabilityConnectorRepository,
  hitlApprovalRepository,
  viralRepository,
  wecomGroupRepository,
  wecomNurtureRepository,
  appendAuditFromContext,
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
  BillingQuoteSnapshotSchema,
  hasPermission,
  IdFactory,
  PLATFORM_TENANT_ID,
  SignalKeys,
  TEMP_HIRE_METER_KEY,
  type AgentThreadId,
  type AgentTurnId,
  type BillingQuoteSnapshot,
  type ComplianceChannel,
  type ConnectorId,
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
import {
  computeArgsDiff,
  updateProgressiveTrustInTx,
  writeHitlPreferenceMemoryInTx,
} from './agent-hitl.helpers.js';
import {
  evaluateCanDecideApproval,
  resolveAgentDisplayNames,
  resolveApprovalWorkbenchSessionIds,
  toHitlApprovalViewDto,
} from './agent-projection.helpers.js';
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
    input: { readonly approvalId: import('@lingshu/shared').ViralApprovalId; readonly decision: 'APPROVED' | 'REJECTED'; readonly note?: string },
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
    // P1-3 / BR-03：USER_PERSONAL 个人授权工具严禁他人代批（防止错取审批人个人 Token 越权执行）
    const cpRef = (approval.checkpointRef ?? null) as Record<string, unknown> | null;
    if (cpRef?.authScope === 'USER_PERSONAL' && approval.requestedBy !== ctx.userId) {
      throw AppError.forbidden('个人授权工具仅限发起人本人确认，不支持他人代批');
    }
    // F-02：记忆作用域裁决人强鉴权（防店长/专员越权审批老板 TENANT 级或他店 STORE 级审批单）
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
    async listApprovals(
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
    ): Promise<{
      readonly items: HitlApprovalViewDto[];
      readonly total: number;
      readonly page: number;
      readonly pageSize: number;
    }> {
      const pageSize = Math.max(1, Math.min(100, filter.pageSize ?? filter.limit ?? 20));
      const page = Math.max(1, filter.page ?? 1);
      const offset = (page - 1) * pageSize;
      const effectiveStoreId = ctx.role === 'tenant_owner' ? filter.storeId : ctx.storeId;
      const requestedBy = ctx.role === 'store_operator' ? ctx.userId : undefined;
      const now = new Date();
      const nowMs = now.getTime();

      const viralStatusFilter =
        filter.status === 'PENDING' || filter.status === 'APPROVED' || filter.status === 'REJECTED'
          ? filter.status
          : filter.status === undefined
            ? undefined
            : null;

      const { rows, total, viralRows, lookup, workbenchSessionMap } = await withTenantTransaction(
        deps.db,
        ctx.tenantId,
        async (tx) => {
          const baseFilter = {
            status: filter.status,
            sessionId: filter.sessionId,
            storeId: effectiveStoreId,
            requestedBy,
            keyword: filter.keyword,
            now,
          };
          const fetchWindow = offset + pageSize;
          const viralFilter =
            !filter.sessionId && viralStatusFilter !== null
              ? {
                  storeId: effectiveStoreId,
                  status: viralStatusFilter,
                  requesterUserId: requestedBy,
                  keyword: filter.keyword,
                  oldestFirst: filter.sort === 'expires_asc',
                }
              : null;
          // 两路各取前 offset+pageSize 条后在内存合并排序；total 使用 SQL 精确计数，不受 limit 影响
          const [listRows, totalCount, scopedViralRows, viralTotal] = await Promise.all([
            hitlApprovalRepository.list(tx, ctx.tenantId, {
              ...baseFilter,
              sort: filter.sort ?? 'created_desc',
              offset: 0,
              limit: fetchWindow,
            }),
            hitlApprovalRepository.count(tx, ctx.tenantId, baseFilter),
            viralFilter
              ? viralRepository.listApprovals(tx, ctx.tenantId, { ...viralFilter, limit: fetchWindow })
              : Promise.resolve([]),
            viralFilter ? viralRepository.countApprovals(tx, ctx.tenantId, viralFilter) : Promise.resolve(0),
          ]);
          const overdueIds = listRows
            .filter((r) => r.status === 'PENDING' && r.expiresAt.getTime() <= nowMs)
            .map((r) => r.id as HitlApprovalId);
          if (overdueIds.length > 0) {
            await hitlApprovalRepository.markExpiredBatch(tx, ctx.tenantId, overdueIds, now);
            await wecomNurtureRepository.cancelPendingDraftsByApprovalIdsInTx(tx, ctx.tenantId, overdueIds, now);
            await wecomGroupRepository.cancelPendingBroadcastsByApprovalIdsInTx(tx, ctx.tenantId, overdueIds, now);
          }
          const [displayLookup, wbSessionMap] = await Promise.all([
            resolveAgentDisplayNames(deps.db, tx, ctx.tenantId, {
              userIds: [
                ...listRows.flatMap((r) => [r.requestedBy, r.decidedBy]),
                ...scopedViralRows.flatMap((r) => [r.requesterUserId, r.decidedBy]),
              ],
              storeIds: [...listRows.map((r) => r.storeId), ...scopedViralRows.map((r) => r.storeId)],
              agentCodes: listRows.map((r) => r.agentCode),
            }),
            resolveApprovalWorkbenchSessionIds(
              tx,
              ctx,
              listRows.map((r) => r.sessionId),
            ),
          ]);
          return {
            rows: listRows,
            total: totalCount + viralTotal,
            viralRows: scopedViralRows,
            lookup: displayLookup,
            workbenchSessionMap: wbSessionMap,
          };
        },
      );

      const normalizedHitl = rows.map((r) => {
        const effectiveRow =
          r.status === 'PENDING' && r.expiresAt.getTime() <= nowMs
            ? { ...r, status: 'EXPIRED' as const }
            : r;
        return toHitlApprovalViewDto(
          ctx,
          effectiveRow,
          lookup,
          nowMs,
          workbenchSessionMap.get(r.sessionId) ?? null,
        );
      });
      const normalizedViral: HitlApprovalViewDto[] = viralRows.map((v) => {
        const mappedStatus: HitlApprovalStatus =
          v.status === 'PENDING' || v.status === 'APPROVED' || v.status === 'REJECTED'
            ? v.status
            : 'EXPIRED';
        const canDecide =
          v.status === 'PENDING' &&
          hasPermission(ctx.role, 'content.publish') &&
          hasPermission(ctx.role, 'desktop.operate') &&
          (ctx.role === 'tenant_owner' || v.storeId === ctx.storeId);
        return {
          id: v.id,
          tenantId: v.tenantId,
          storeId: v.storeId,
          sessionId: v.taskId,
          workbenchSessionId: null,
          runId: v.draftId,
          agentCode: 'orchestrator',
          traceId: v.idempotencyKey,
          level: 'L2_INLINE_CONFIRM',
          actionType: 'viral.publish',
          title: `追爆内容发布审批（${v.platform}）`,
          summary: `草稿版本 v${v.draftVersion} 待确认发布`,
          payloadJson: {
            taskId: v.taskId,
            draftId: v.draftId,
            draftVersion: v.draftVersion,
            platform: v.platform,
            accountSlotId: v.accountSlotId,
            scheduledAt: v.scheduledAt ? v.scheduledAt.toISOString() : null,
          },
          requiredPermission: 'content.publish',
          status: mappedStatus,
          requestedBy: v.requesterUserId,
          decidedBy: v.decidedBy,
          decisionReason: v.decisionNote,
          editedPayloadJson: null,
          editDiff: null,
          expiresAt: new Date(v.createdAt.getTime() + 72 * 3600 * 1000).toISOString(),
          decidedAt: v.decidedAt ? v.decidedAt.toISOString() : null,
          createdAt: v.createdAt.toISOString(),
          updatedAt: v.decidedAt ? v.decidedAt.toISOString() : v.createdAt.toISOString(),
          requestedByName: lookup.users.get(v.requesterUserId) ?? '企业成员',
          decidedByName: v.decidedBy ? (lookup.users.get(v.decidedBy) ?? '企业成员') : null,
          storeName: v.storeId ? (lookup.stores.get(v.storeId) ?? null) : null,
          agentName: '追爆内容工厂',
          actionLabel: '追爆内容发布',
          authScope: 'TENANT',
          estimatedCreditPoints: null,
          editableFields: [],
          canDecide,
          ...(canDecide ? {} : { cannotDecideReason: v.status === 'PENDING' ? '当前角色无权审批追爆发布' : '审批单已终结' }),
        };
      });
      const sortMode = filter.sort ?? 'created_desc';
      const merged = [...normalizedHitl, ...normalizedViral]
        .sort((a, b) =>
          sortMode === 'expires_asc'
            ? new Date(a.expiresAt).getTime() - new Date(b.expiresAt).getTime()
            : new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
        )
        .slice(offset, offset + pageSize);
      return { items: merged, total, page, pageSize };
    },

    async getPendingCount(ctx: TenantContext): Promise<{ readonly pendingCount: number }> {
      if (!hasPermission(ctx.role, 'content.publish') && !hasPermission(ctx.role, 'lead.handoff')) {
        return { pendingCount: 0 };
      }
      const now = new Date();
      const nowMs = now.getTime();
      const { rows, viralPendingCount } = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const storeFilter = ctx.role === 'tenant_owner' ? undefined : ctx.storeId;
        const [hitlRows, viralPending] = await Promise.all([
          hitlApprovalRepository.listActivePendingForCount(tx, ctx.tenantId, {
            storeId: storeFilter,
            now,
          }),
          hasPermission(ctx.role, 'content.publish') && hasPermission(ctx.role, 'desktop.operate')
            ? viralRepository.countApprovals(tx, ctx.tenantId, { storeId: storeFilter, status: 'PENDING' })
            : Promise.resolve(0),
        ]);
        return { rows: hitlRows, viralPendingCount: viralPending };
      });
      let pendingCount = viralPendingCount;
      for (const row of rows) {
        if (evaluateCanDecideApproval(ctx, row, nowMs).canDecide) {
          pendingCount += 1;
        }
      }
      return { pendingCount };
    },

    async getApproval(
      ctx: TenantContext,
      approvalId: HitlApprovalId | ViralApprovalId,
    ): Promise<HitlApprovalViewDto> {
      if (String(approvalId).startsWith('vapp_')) {
        const { row, lookup } = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          const found = await viralRepository.findApprovalById(tx, ctx.tenantId, approvalId as ViralApprovalId);
          if (!found) {
            throw AppError.of({ code: 'HITL_APPROVAL_NOT_FOUND', httpStatus: 404, message: '追爆审批单不存在' });
          }
          if (ctx.role !== 'tenant_owner' && found.storeId !== ctx.storeId) {
            throw AppError.forbidden('您无权查看该门店的审批单');
          }
          if (ctx.role === 'store_operator' && found.requesterUserId !== ctx.userId) {
            throw AppError.forbidden('您无权查看他人发起的审批单');
          }
          const displayLookup = await resolveAgentDisplayNames(deps.db, tx, ctx.tenantId, {
            userIds: [found.requesterUserId, found.decidedBy],
            storeIds: [found.storeId],
            agentCodes: [],
          });
          return { row: found, lookup: displayLookup };
        });
        const mappedStatus: HitlApprovalStatus =
          row.status === 'PENDING' || row.status === 'APPROVED' || row.status === 'REJECTED'
            ? row.status
            : 'EXPIRED';
        const canDecide =
          row.status === 'PENDING' &&
          hasPermission(ctx.role, 'content.publish') &&
          (ctx.role === 'tenant_owner' || row.storeId === ctx.storeId);
        return {
          id: row.id,
          tenantId: row.tenantId,
          storeId: row.storeId,
          sessionId: row.taskId,
          workbenchSessionId: null,
          runId: row.draftId,
          agentCode: 'orchestrator',
          traceId: row.idempotencyKey,
          level: 'L2_INLINE_CONFIRM',
          actionType: 'viral.publish',
          title: `追爆内容发布审批（${row.platform}）`,
          summary: `草稿版本 v${row.draftVersion} 待确认发布`,
          payloadJson: {
            taskId: row.taskId,
            draftId: row.draftId,
            draftVersion: row.draftVersion,
            platform: row.platform,
            accountSlotId: row.accountSlotId,
            scheduledAt: row.scheduledAt ? row.scheduledAt.toISOString() : null,
          },
          requiredPermission: 'content.publish',
          status: mappedStatus,
          requestedBy: row.requesterUserId,
          decidedBy: row.decidedBy,
          decisionReason: row.decisionNote,
          editedPayloadJson: null,
          editDiff: null,
          expiresAt: new Date(row.createdAt.getTime() + 72 * 3600 * 1000).toISOString(),
          decidedAt: row.decidedAt ? row.decidedAt.toISOString() : null,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.decidedAt ? row.decidedAt.toISOString() : row.createdAt.toISOString(),
          requestedByName: lookup.users.get(row.requesterUserId) ?? '企业成员',
          decidedByName: row.decidedBy ? (lookup.users.get(row.decidedBy) ?? '企业成员') : null,
          storeName: row.storeId ? (lookup.stores.get(row.storeId) ?? null) : null,
          agentName: '追爆内容工厂',
          actionLabel: '追爆内容发布',
          authScope: 'TENANT',
          estimatedCreditPoints: null,
          editableFields: [],
          canDecide,
          ...(canDecide ? {} : { cannotDecideReason: row.status === 'PENDING' ? '当前角色无权审批追爆发布' : '审批单已终结' }),
        };
      }
      const { row, lookup, workbenchSessionId } = await withTenantTransaction(
        deps.db,
        ctx.tenantId,
        async (tx) => {
          const found = await hitlApprovalRepository.findById(tx, ctx.tenantId, approvalId as HitlApprovalId);
          if (!found) {
            throw AppError.of({ code: 'HITL_APPROVAL_NOT_FOUND', httpStatus: 404, message: '审批单不存在' });
          }
          if (ctx.role !== 'tenant_owner' && found.storeId && found.storeId !== ctx.storeId) {
            throw AppError.forbidden('您无权查看该门店的审批单');
          }
          if (ctx.role === 'store_operator' && found.requestedBy !== ctx.userId) {
            throw AppError.forbidden('您无权查看他人发起的审批单');
          }
          const [displayLookup, wbSessionMap] = await Promise.all([
            resolveAgentDisplayNames(deps.db, tx, ctx.tenantId, {
              userIds: [found.requestedBy, found.decidedBy],
              storeIds: [found.storeId],
              agentCodes: [found.agentCode],
            }),
            resolveApprovalWorkbenchSessionIds(tx, ctx, [found.sessionId]),
          ]);
          return {
            row: found,
            lookup: displayLookup,
            workbenchSessionId: wbSessionMap.get(found.sessionId) ?? null,
          };
        },
      );
      const nowMs = Date.now();
      const effectiveRow =
        row.status === 'PENDING' && row.expiresAt.getTime() <= nowMs
          ? { ...row, status: 'EXPIRED' as const }
          : row;
      return toHitlApprovalViewDto(ctx, effectiveRow, lookup, nowMs, workbenchSessionId);
    },

    /** Feature 931（R2-P1-1）：vapp_ 追爆审批单独立路由，显式拒绝 APPROVED_WITH_EDITS 原位直通 */
    async decideViralApproval(
      ctx: TenantContext,
      approvalId: ViralApprovalId,
      input: DecideHitlInput,
    ) {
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
          // 幂等重放须在鉴权与分布式锁内执行：同单同键直接返回原结果及当前 turnStatus，异单同键报 409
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

          // 938：商业临时雇佣确认的 D-04 账本补偿重入与报价过期 422 分流前置到通用状态/过期 409 拦截之前
          if (isCommercialTempHireApprove) {
            const effectiveQuoteService =
              deps.billingQuoteService ??
              (deps.pricingService && deps.creditQueryPort
                ? createBillingQuoteService({
                    pricingService: deps.pricingService,
                    creditQueryPort: deps.creditQueryPort,
                    logger: deps.logger,
                  })
                : null);
            if (!deps.creditService || !effectiveQuoteService || !deps.creditQueryPort) {
              throw AppError.of({
                code: 'BILLING_QUOTE_UNAVAILABLE',
                httpStatus: 503,
                message: '计费或报价核验服务不可用，请稍后重试',
              });
            }
            const parsedQuote = BillingQuoteSnapshotSchema.safeParse(
              (approval.originalArgs as Record<string, unknown> | null)?.billingQuote,
            );
            if (
              !parsedQuote.success ||
              parsedQuote.data.pricingMode !== 'FIXED_PRICE' ||
              parsedQuote.data.quotedPoints === null ||
              parsedQuote.data.costCnyMicros === null
            ) {
              deps.logger.warn(
                {
                  traceId: ctx.traceId,
                  tenantId: ctx.tenantId,
                  approvalId: approval.id,
                  approvalStatus: approval.status,
                  meterKey: TEMP_HIRE_METER_KEY,
                  reason: !parsedQuote.success ? 'SCHEMA_INVALID' : 'MISSING_FIXED_QUOTE_FIELDS',
                },
                '临时雇佣确认缺少有效锁定报价快照，拒绝结算',
              );
              throw AppError.of({
                code: 'BILLING_QUOTE_MISSING',
                httpStatus: 422,
                message: '审批单已过期或缺少报价依据，请重新发起',
              });
            }
            lockedTempHireQuote = parsedQuote.data;
            const consumeIdempotencyKey = `hitl_temp_hire:${approval.id}`;

            await lease.checkpoint('remote');
            const existingLedger = await deps.creditQueryPort.findLedgerByIdempotencyKey(
              ctx,
              consumeIdempotencyKey,
            );
            if (existingLedger) {
              const ledgerMatches =
                existingLedger.entryType === 'CONSUME' &&
                existingLedger.meterKey === lockedTempHireQuote.meterKey &&
                Math.abs(existingLedger.deltaPoints) === lockedTempHireQuote.quotedPoints &&
                existingLedger.costCnyMicros === lockedTempHireQuote.costCnyMicros;
              if (!ledgerMatches) {
                throw AppError.conflict(
                  '临时雇佣账本幂等记录与锁定报价不一致',
                  'BILLING_IDEMPOTENCY_CONFLICT',
                );
              }
              if (approval.status === 'PENDING' || approval.status === 'EXPIRED') {
                isTempHireRecovery = true;
                deps.logger.info(
                  {
                    traceId: ctx.traceId,
                    tenantId: ctx.tenantId,
                    approvalId: approval.id,
                    approvalStatus: approval.status,
                    rateCardVersion: lockedTempHireQuote.rateCardVersion,
                  },
                  '命中临时雇佣已落账补偿重入路径，跳过过期校验直接恢复状态与放行',
                );
              } else if (approval.status === 'CANCELLED') {
                // refundConsumption 由确定性幂等键与账户行锁保护并发安全，此处跳过租约 checkpoint 避免失权中断导致孤儿扣费
                try {
                  await deps.creditService.refundConsumption(ctx, {
                    originalLedgerId: existingLedger.id,
                    idempotencyKey: `hitl_temp_hire_cancel_refund:${approval.id}`,
                    reason: '审批单已被同会话新请求替代，自动退回已扣临时雇佣积分',
                  });
                } catch (refundErr) {
                  deps.logger.error(
                    {
                      traceId: ctx.traceId,
                      tenantId: ctx.tenantId,
                      approvalId: approval.id,
                      ledgerId: existingLedger.id,
                      alert: 'TEMP_HIRE_CANCEL_REFUND_FAILED',
                      err: refundErr instanceof Error ? refundErr.message : String(refundErr),
                    },
                    '临时雇佣已落账作废单自动回冲失败，需人工或对账任务介入补偿',
                  );
                  throw refundErr;
                }
                deps.logger.warn(
                  {
                    traceId: ctx.traceId,
                    tenantId: ctx.tenantId,
                    approvalId: approval.id,
                    ledgerId: existingLedger.id,
                  },
                  '临时雇佣已落账但审批单已作废，已完成确定性幂等回冲',
                );
                throw AppError.of({
                  code: 'HITL_APPROVAL_ALREADY_DECIDED',
                  httpStatus: 409,
                  message: '审批单已被新请求替代，已自动退回扣费',
                });
              } else {
                throw AppError.of({
                  code: 'HITL_APPROVAL_ALREADY_DECIDED',
                  httpStatus: 409,
                  message: `该审批单已处理完成（${approval.status}）`,
                });
              }
            } else {
              if (approval.status !== 'PENDING') {
                throw AppError.of({
                  code: 'HITL_APPROVAL_ALREADY_DECIDED',
                  httpStatus: 409,
                  message: '该审批单已处理完成',
                });
              }
              await lease.checkpoint('remote');
              await effectiveQuoteService.verifyLockedQuoteForSettlement({
                quote: lockedTempHireQuote,
                expectedMeterKey: TEMP_HIRE_METER_KEY,
                now: new Date(),
                approvalExpiresAt: approval.expiresAt,
                logContext: { traceId: ctx.traceId, tenantId: ctx.tenantId },
              });
            }
          }

          if (!isCommercialTempHireApprove) {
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
            if (
              approval.toolName === 'sys_wecom_prepare_wakeup' ||
              approval.toolName === 'sys_wecom_prepare_moments' ||
              approval.toolName === 'sys_wecom_create_group_join_way'
            ) {
              throw AppError.of({
                code: 'HITL_EDIT_NOT_SUPPORTED',
                httpStatus: 422,
                message:
                  approval.toolName === 'sys_wecom_create_group_join_way'
                    ? '企微客户群活码确认单不支持行内改参，请直接批准或拒绝。'
                    : '企微群发与朋友圈草稿不支持在审批流直接改参，请点击「查看详情」在弹窗内微调后再批准。',
              });
            }
            let validatedEditedArgs: Record<string, unknown>;
            let textToCheck: string;
            let channel: ComplianceChannel = 'GENERAL';
            let rawArgsForValidation: Record<string, unknown> = (input.editedArgs ?? {}) as Record<string, unknown>;
            // R3-P1-6：客户群群发确认单仅允许改 contentText，按 originalArgs 补齐其余结构参数防破坏范围/素材契约
            if (approval.toolName === 'sys_wecom_draft_group_broadcast') {
              const orig = (approval.originalArgs ?? {}) as Record<string, unknown>;
              const nextContent =
                typeof rawArgsForValidation.contentText === 'string'
                  ? rawArgsForValidation.contentText.trim()
                  : '';
              if (!nextContent) {
                throw AppError.validation({ contentText: ['群发正文不能为空'] }, '改稿参数不符合工具契约');
              }
              rawArgsForValidation = { ...orig, contentText: nextContent };
            }
            if (typeof cpRef?.connectorId === 'string') {
              // P0-1：动态连接器工具使用 checkpointRef.rawJsonSchema 校验，免查静态 toolGovernanceRegistry
              const rawSchema = (cpRef.rawJsonSchema as Record<string, unknown> | undefined) ?? {
                type: 'object',
                properties: {},
              };
              const res = validateArgsAgainstJsonSchema(rawSchema, rawArgsForValidation);
              if (!res.ok) {
                throw AppError.validation({ editedArgs: res.issues }, '改稿参数不符合连接器工具契约');
              }
              validatedEditedArgs = res.data;
              textToCheck = JSON.stringify(res.data);
            } else {
              const toolSpec = deps.toolGovernanceRegistry.requireSpec(approval.toolName);
              const parsed = toolSpec.parameters.safeParse(rawArgsForValidation);
              if (!parsed.success) {
                const fieldErrors: Record<string, string[]> = {};
                for (const issue of parsed.error.issues) {
                  const k = issue.path.join('.') || 'editedArgs';
                  fieldErrors[k] = [...(fieldErrors[k] ?? []), issue.message];
                }
                throw AppError.validation(fieldErrors, '改稿参数不符合工具契约');
              }
              validatedEditedArgs = parsed.data as Record<string, unknown>;
              // F-02：当 APPROVED_WITH_EDITS 涉及记忆作用域时，按裁决人 ctx 强校验 editedArgs.scope / storeId 防提权篡改
              if (cpRef?.memoryScope === 'TENANT' || cpRef?.memoryScope === 'STORE') {
                const editedScope = validatedEditedArgs.scope;
                const editedStoreId =
                  typeof validatedEditedArgs.storeId === 'string' ? validatedEditedArgs.storeId : null;
                if (editedScope === 'TENANT' && ctx.role !== 'tenant_owner') {
                  throw AppError.forbidden('仅企业老板可将经营画像/规范写入品牌通用作用域');
                }
                if (
                  editedScope === 'STORE' &&
                  ctx.role !== 'tenant_owner' &&
                  (!editedStoreId || editedStoreId !== ctx.storeId)
                ) {
                  throw AppError.forbidden('店长仅可将经营画像/规范写入所属门店作用域');
                }
              }
              textToCheck = toolSpec.extractComplianceText
                ? toolSpec.extractComplianceText(parsed.data)
                : JSON.stringify(parsed.data);
              const cpChannel = cpRef?.complianceChannel as ComplianceChannel | undefined;
              channel = cpChannel ?? toolSpec.complianceChannel ?? 'GENERAL';
            }
            normalizedEditedArgs = validatedEditedArgs;
            await lease.checkpoint('remote');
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
            editDiff = { changes: [...diff.changes] };
            editDistanceBps = diff.editDistanceBps;
          }

          // 938：按锁定报价快照与真实成本幂等直扣（零 50 分兜底；余额不足 402 保持 PENDING；平台试跑跳过）
          let consumeResult: Awaited<ReturnType<CreditService['consumeDirect']>> | null = null;
          if (isCommercialTempHireApprove && lockedTempHireQuote) {
            await lease.checkpoint('remote');
            consumeResult = await deps.creditService!.consumeDirect(ctx, {
              points: lockedTempHireQuote.quotedPoints!,
              costCnyMicros: lockedTempHireQuote.costCnyMicros!,
              meterKey: lockedTempHireQuote.meterKey,
              idempotencyKey: `hitl_temp_hire:${approval.id}`,
              bizRefId: approval.id,
              storeId: (approval.storeId ?? ctx.storeId ?? null) as StoreId | null,
              actorId: ctx.userId,
              allowOverdraft: false,
              meta: {
                quoteId: lockedTempHireQuote.quoteId,
                quoteVersion: lockedTempHireQuote.quoteVersion,
                rateCardVersion: lockedTempHireQuote.rateCardVersion,
                pricingMode: lockedTempHireQuote.pricingMode,
                quotedAt: lockedTempHireQuote.quotedAt,
                expiresAt: lockedTempHireQuote.expiresAt,
                approvalId: approval.id,
              },
            });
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
              : await hitlApprovalRepository.transitionFromPending(
                  tx,
                  ctx.tenantId,
                  approvalId,
                  transitionInput,
                );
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
              afterSnapshot: {
                decision: input.decision,
                actionType: approval.actionType,
                reason: input.reason ?? null,
              },
            });
            await lease.checkpoint('local');
            // P0-5A：工作台驳回时同事务将关联 928 草稿置 CANCELLED
            if (input.decision === 'REJECTED') {
              await wecomNurtureRepository.cancelPendingDraftsByApprovalIdsInTx(
                tx,
                ctx.tenantId,
                [approval.id as HitlApprovalId],
                new Date(),
              );
              await wecomGroupRepository.cancelPendingBroadcastsByApprovalIdsInTx(
                tx,
                ctx.tenantId,
                [approval.id as HitlApprovalId],
                new Date(),
              );
            }
            // P1-6A：isHardRedline === true 的高危外发工具严禁写入 L2 渐进授权计数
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
            // BR-06 / P0-1：对话流 L2 确认卡一键“以后自动执行”覆写（L3 恒拒绝；平台试跑禁止写回）
            if (
              !isPlatformTest &&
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
                await lease.checkpoint('local');
                const existingInst = await capabilityConnectorRepository.findInstallation(
                  tx,
                  ctx.tenantId,
                  cpRef.connectorId as ConnectorId,
                  scopeType,
                  scopeType === 'USER' ? ctx.userId : null,
                );
                await lease.checkpoint('local');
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
            const effectiveArgs =
              input.decision === 'APPROVED_WITH_EDITS'
                ? (normalizedEditedArgs ?? input.editedArgs ?? {})
                : ((approval.originalArgs ?? {}) as Record<string, unknown>);

            // D7 / DR-05：跨会话 Handoff PENDING_GATE 复用 hitl_approvals 同事务推进
            let handoffWakeTurnId: AgentTurnId | undefined;
            if (approval.actionType === 'agent.handoff' && deps.handoffService && typeof cpRef?.handoffId === 'string') {
              const hndId = cpRef.handoffId as HandoffId;
              if (input.decision === 'APPROVED') {
                await lease.checkpoint('local');
                const dispatched = await deps.handoffService.dispatchApprovedHandoffInTx(tx, ctx, hndId);
                handoffWakeTurnId = dispatched.wakeTurnId;
              } else {
                await lease.checkpoint('local');
                await deps.handoffService.rejectPendingHandoffInTx(tx, ctx, hndId, input.reason);
              }
            }

            // CHG-01：与审批裁决同一租户事务内调用统一 signalTurn()（移除无原因拒绝早退分支，交恢复期静默收口）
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

            // 961：同事务写入 card/state_updated（与必要 turn/state_changed）保证多端卡片终态实时同步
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
              const actorLookup = await resolveAgentDisplayNames(deps.db, tx, ctx.tenantId, {
                userIds: [ctx.userId],
              });
              const resolvedCardKind =
                typeof cpRef?.cardKind === 'string' && cpRef.cardKind.length > 0
                  ? cpRef.cardKind
                  : approval.actionType === 'agent.temp_hire'
                    ? 'temp_hire_confirm'
                    : approval.actionType === 'sys_kb.update_chunk'
                      ? 'kb_chunk_edit_confirm'
                      : approval.actionType === 'media.generate_video'
                        ? 'media_generation'
                        : approval.actionType === 'desktop.zhihu_article'
                          ? 'desktop_execution'
                          : 'hitl_approval';
              const decidedAtIso = updated.decidedAt ? updated.decidedAt.toISOString() : new Date().toISOString();
              // 945：L2 视频确认卡审批通过/拒绝后同步下发 mediaPatch，保证前端 SSE 原地收敛不卡死
              const mediaPatch =
                resolvedCardKind === 'media_generation'
                  ? updated.status === 'REJECTED'
                    ? { status: 'CANCELLED', chargedPoints: 0, resolvedAt: decidedAtIso }
                    : updated.status === 'APPROVED' || updated.status === 'APPROVED_WITH_EDITS'
                      ? { status: 'GENERATING' }
                      : undefined
                  : undefined;
              // 935：L2 知乎发布确认卡审批通过/拒绝后同步下发 desktopPatch
              const desktopPatch =
                resolvedCardKind === 'desktop_execution'
                  ? updated.status === 'REJECTED'
                    ? { lifecycle: 'CANCELLED' as const, errorMessage: '已拒绝执行' }
                    : updated.status === 'APPROVED' || updated.status === 'APPROVED_WITH_EDITS'
                      ? { lifecycle: 'RUNNING' as const, stepLabel: '审批已通过，正在派发本地桌面端' }
                      : undefined
                  : undefined;
              const eventsToAppend: Array<{
                readonly eventType: string;
                readonly payloadJson: Record<string, unknown>;
                readonly ignorable: boolean;
              }> = [
                {
                  eventType: 'card/state_updated',
                  payloadJson: {
                    cardKind: resolvedCardKind,
                    refId: approvalId,
                    status: updated.status,
                    resolvedState: {
                      status: updated.status,
                      decidedByName: actorLookup.users.get(ctx.userId) ?? '企业成员',
                      decidedAt: decidedAtIso,
                      decisionReason: updated.decisionReason ?? null,
                      editDiff: (updated.editDiff as HitlEditDiff | null) ?? null,
                    },
                    ...(mediaPatch ? { mediaPatch } : {}),
                    ...(desktopPatch ? { desktopPatch } : {}),
                  },
                  ignorable: true,
                },
              ];
              if (signalRes.applied && signalRes.turnId && signalRes.turnStatus) {
                eventsToAppend.push({
                  eventType: 'turn/state_changed',
                  payloadJson: {
                    turnId: signalRes.turnId,
                    threadId,
                    status: signalRes.turnStatus,
                  },
                  ignorable: true,
                });
              }
              await lease.checkpoint('remote');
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
              // refundConsumption 由确定性幂等键与账户行锁保护并发安全，此处跳过租约 checkpoint 避免失权中断导致孤儿扣费
              try {
                await deps.creditService!.refundConsumption(ctx, {
                  originalLedgerId: consumeResult.ledgerId,
                  idempotencyKey: `hitl_temp_hire_cancel_refund:${approval.id}`,
                  reason: '审批单在扣费期间被同会话新请求替代，自动退回已扣临时雇佣积分',
                });
              } catch (refundErr) {
                deps.logger.error(
                  {
                    traceId: ctx.traceId,
                    tenantId: ctx.tenantId,
                    approvalId: approval.id,
                    ledgerId: consumeResult.ledgerId,
                    alert: 'TEMP_HIRE_CANCEL_REFUND_FAILED',
                    err: refundErr instanceof Error ? refundErr.message : String(refundErr),
                  },
                  '临时雇佣并发作废自动回冲失败，需人工或对账任务介入补偿',
                );
                throw refundErr;
              }
              deps.logger.warn(
                {
                  traceId: ctx.traceId,
                  tenantId: ctx.tenantId,
                  approvalId: approval.id,
                  ledgerId: consumeResult.ledgerId,
                },
                '临时雇佣扣费后发现审批单并发作废，已完成确定性幂等回冲',
              );
              throw AppError.of({
                code: 'HITL_APPROVAL_ALREADY_DECIDED',
                httpStatus: 409,
                message: '审批单已被新请求替代，已自动退回扣费',
              });
            }
            throw AppError.of({ code: 'HITL_APPROVAL_ALREADY_DECIDED', httpStatus: 409, message: '审批状态并发变更，请刷新' });
          }

          if (txResult.committedSeq !== null) {
            await lease.checkpoint('remote');
            await coordinator
              .publishSessionCommitted(ctx.tenantId, txResult.sessionId, txResult.committedSeq)
              .catch(() => {});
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
