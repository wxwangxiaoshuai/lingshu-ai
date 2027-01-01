import type { CreditQueryPort } from '@lingshu/core-domains/credit';
import {
  agentEventRepository,
  agentHandoffRepository,
  agentSessionRepository,
  agentThreadRepository,
  agentThreadStateRepository,
  agentTurnRepository,
  canReadAgentSession,
  hitlApprovalRepository,
  withTenantTransaction,
  type AgentHandoffRow,
  type LingShuDb,
  type TenantTx,
} from '@lingshu/db';
import type { ModelRuntimeClient } from '@lingshu/model-runtime';
import type { RedisHandle } from '@lingshu/redis';
import {
  AGENT_DELEGATION_INVARIANTS,
  AppError,
  HANDOFF_DEFAULT_TTL_MS,
  HANDOFF_MAX_HOPS,
  HANDOFF_STATUS_LABELS,
  HANDOFF_TYPE_LABELS,
  HITL_DEFAULT_TTL_MS,
  HandoffPacketSchema,
  IdFactory,
  OFFICIAL_AI_AGENT_CATALOG,
  PLATFORM_TENANT_ID,
  RedisKeys,
  SYSTEM_ROUTING_PROFILE_KEYS,
  WORKBENCH_DEFAULT_INTAKE_POLICY,
  hasPermission,
  resolveHitlActionOverride,
  validateHandoffGuard,
  type A2UIV1Message,
  type AgentThreadId,
  type AgentTurnId,
  type HandoffId,
  type HandoffPacket,
  type HandoffStatus,
  type HandoffType,
  type HandoffViewDto,
  type HitlApprovalId,
  type HitlLevel,
  type SessionId,
  type TenantContext,
} from '@lingshu/shared';
import { validateCollaborationTarget } from '../ports/delegation-handoff.port.js';
import type { PresetResolverPort } from '../ports/extension-ports.js';

export interface InitiateHandoffInput {
  readonly sourceSessionId: SessionId;
  readonly sourceThreadId: AgentThreadId;
  readonly sourceTurnId: AgentTurnId;
  readonly rootSessionId: SessionId;
  readonly parentHandoffId?: HandoffId | null;
  readonly fromAgentCode: string;
  readonly toAgentCode: string;
  readonly handoffType: HandoffType;
  readonly goal: string;
  readonly factsSummary: string;
  readonly constraints?: readonly string[];
  readonly expectedDeliverable: string;
  readonly refs?: Record<string, unknown>;
  readonly idempotencyKey: string;
  readonly isAutoRuleTriggered?: boolean;
  readonly handoffTargetCodes?: readonly string[] | null;
  readonly hitlActionOverrides?: Readonly<Record<string, HitlLevel>>;
}

function resolveAgentDisplayName(agentCode: string): string {
  const entry = OFFICIAL_AI_AGENT_CATALOG[agentCode as keyof typeof OFFICIAL_AI_AGENT_CATALOG];
  return entry?.name ?? agentCode;
}

function buildHandoffReceiptCard(input: {
  readonly handoffId: HandoffId;
  readonly fromAgentCode: string;
  readonly toAgentCode: string;
  readonly handoffType: HandoffType;
  readonly status: HandoffStatus;
  readonly hopCount: number;
  readonly goalSummary: string;
  readonly targetSessionId?: SessionId | null;
  readonly approvalId?: HitlApprovalId | null;
  readonly degradedToManual?: boolean;
  readonly failureReasonZh?: string | null;
}): A2UIV1Message {
  return {
    version: '1.0',
    updateComponents: {
      surfaceId: IdFactory.surface(),
      components: [
        {
          id: `handoff_${input.handoffId}`,
          component: 'handoff_receipt',
          props: {
            handoffId: input.handoffId,
            fromAgentCode: input.fromAgentCode,
            fromAgentName: resolveAgentDisplayName(input.fromAgentCode),
            toAgentCode: input.toAgentCode,
            toAgentName: resolveAgentDisplayName(input.toAgentCode),
            handoffType: input.handoffType,
            status: input.status,
            hopCount: input.hopCount,
            maxHops: HANDOFF_MAX_HOPS,
            goalSummary: input.goalSummary.slice(0, 400),
            targetSessionId: input.targetSessionId ?? null,
            canOpenTarget: false,
            approvalId: input.approvalId ?? null,
            degradedToManual: input.degradedToManual ?? false,
            failureReasonZh: input.failureReasonZh ?? null,
            createdAt: new Date().toISOString(),
          },
        },
      ],
    },
  };
}

async function runJevBoundaryGateWithFallback(
  modelRuntime: ModelRuntimeClient,
  ctx: TenantContext,
  goal: string,
  factsSummary: string,
): Promise<'TRANSFER' | 'STAY'> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 3_000);
  try {
    const res = await modelRuntime.jev.choice(ctx, {
      target: { mode: 'profile', profileKey: SYSTEM_ROUTING_PROFILE_KEYS.JEV_DEFAULT },
      idempotencyKey: `jev_hnd:${ctx.traceId}:${Date.now()}`,
      prompt: `判断以下业务线索是否达到跨数字员工移交条件。\n目标：${goal}\n事实摘要：${factsSummary}`,
      options: [
        { key: 'TRANSFER', label: '移交目标数字员工跟进' },
        { key: 'STAY', label: '留在当前会话继续培育' },
      ],
      signal: ctrl.signal,
    });
    return res.winnerKey === 'STAY' ? 'STAY' : 'TRANSFER';
  } catch {
    return 'TRANSFER';
  } finally {
    clearTimeout(timer);
  }
}

async function spawnTargetSessionForHandoffInTx(
  tx: TenantTx,
  ctx: TenantContext,
  handoff: {
    readonly id: HandoffId;
    readonly sourceSessionId: SessionId | null;
    readonly rootSessionId: SessionId | null;
    readonly leadId?: string | null;
    readonly fromAgentCode: string;
    readonly toAgentCode: string;
    readonly handoffType: HandoffType;
    readonly hopCount: number;
    readonly packet: HandoffPacket;
  },
  now: Date,
): Promise<{ readonly sessionId: SessionId; readonly threadId: AgentThreadId; readonly turnId: AgentTurnId }> {
  const targetSessionId = IdFactory.session();
  const fromName = resolveAgentDisplayName(handoff.fromAgentCode);
  const title = `交接 · ${handoff.packet.brief.goal.slice(0, 18)}`;

  await agentSessionRepository.create(tx, ctx.tenantId, {
    id: targetSessionId,
    storeId: ctx.storeId ?? null,
    createdBy: ctx.userId,
    agentCode: handoff.toAgentCode,
    title,
    titleSource: 'TRUNCATED',
    visibilityScope: ctx.storeId ? 'STORE_SHARED' : 'TENANT_SHARED',
    spawnSource: 'HANDOFF',
    parentSessionId: handoff.sourceSessionId,
    rootSessionId: handoff.rootSessionId ?? targetSessionId,
    rootTraceId: ctx.traceId,
    handoffId: handoff.id,
    leadId: handoff.leadId ?? null,
  });

  const targetThread = await agentThreadRepository.createPrimaryIfAbsent(tx, ctx.tenantId, {
    sessionId: targetSessionId,
    agentCode: handoff.toAgentCode,
    intakePolicy: WORKBENCH_DEFAULT_INTAKE_POLICY,
  });

  await agentThreadStateRepository.upsertCas(tx, ctx.tenantId, {
    threadId: targetThread.id as AgentThreadId,
    namespace: 'handoff_context',
    expectedRevision: 0,
    stateJson: {
      handoffId: handoff.id,
      fromAgentCode: handoff.fromAgentCode,
      fromAgentName: fromName,
      handoffType: handoff.handoffType,
      brief: handoff.packet.brief,
      refs: handoff.packet.refs,
      hopCount: handoff.hopCount,
      rootSessionId: handoff.rootSessionId,
    },
    now,
  });

  const receipt = await agentTurnRepository.intakeMessage(tx, ctx.tenantId, {
    sessionId: targetSessionId,
    thread: targetThread,
    triggeredBy: ctx.userId,
    actorRole: ctx.role,
    storeId: ctx.storeId ?? null,
    traceId: ctx.traceId,
    clientRequestId: `hnd_init:${handoff.id}`,
    content: `【来自 ${fromName} 的业务交接】\n目标：${handoff.packet.brief.goal}\n背景：${handoff.packet.brief.factsSummary}\n期望产出：${handoff.packet.brief.expectedDeliverable}`,
    fileIds: [],
    executionOptions: {
      handoffId: handoff.id,
      entitlements: ctx.entitlements,
      ...(ctx.traceparent ? { traceparent: ctx.traceparent } : {}),
    },
    now,
  });

  return {
    sessionId: targetSessionId,
    threadId: targetThread.id as AgentThreadId,
    turnId: receipt.turnId,
  };
}

/** 跨会话 9 态防环 Handoff 服务（D7：PENDING_GATE 统一复用 hitl_approvals） */
export function createAgentHandoffService(deps: {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly creditQueryPort?: CreditQueryPort;
  readonly modelRuntime?: ModelRuntimeClient;
  readonly presetResolver?: PresetResolverPort;
  readonly checkCommercialAccess?: (
    ctx: TenantContext,
    code: string,
  ) => Promise<{ readonly allowed: boolean; readonly reason?: string }>;
}) {
  return {
    async initiateHandoff(ctx: TenantContext, input: InitiateHandoffInput) {
      // 1. 4 步协同目标校验（防自调 -> 白名单 -> 目标启用且已发布 -> 商业套餐，平台试跑跳过商业套餐）
      const targetCheck = await validateCollaborationTarget({
        ctx,
        parentAgentCode: input.fromAgentCode,
        parentWhitelist: input.handoffTargetCodes,
        targetAgentCode: input.toAgentCode,
        presetResolver: deps.presetResolver,
        checkCommercialAccess: deps.checkCommercialAccess,
      });
      if (!targetCheck.allowed) {
        return {
          ok: false,
          status: 'AGENT_ACCESS_DENIED' as const,
          message: targetCheck.reason,
        };
      }

      // 2. 商业租户积分余额预检最前置（平台试跑 PLATFORM_TENANT_ID 跳过，BR-09）
      if (deps.creditQueryPort && ctx.tenantId !== PLATFORM_TENANT_ID) {
        const bal = await deps.creditQueryPort.getAccountSummary(ctx);
        if (bal.availablePoints < AGENT_DELEGATION_INVARIANTS.MIN_CHILD_ESTIMATE_CREDITS) {
          throw AppError.of({
            code: 'BILLING_INSUFFICIENT_CREDITS',
            httpStatus: 402,
            message: '企业可用积分不足，暂无法发起跨数字员工交接',
          });
        }
      }

      if (input.handoffType === 'LEAD_TRANSFER' && deps.modelRuntime) {
        const decision = await runJevBoundaryGateWithFallback(
          deps.modelRuntime,
          ctx,
          input.goal,
          input.factsSummary,
        );
        if (decision === 'STAY') {
          return {
            ok: false,
            status: 'SKIPPED_BY_JEV' as const,
            message: '线索意向尚未达到移交阈值，建议继续在当前会话跟进培育',
          };
        }
      }

      const now = new Date();
      const expiresAt = new Date(now.getTime() + HANDOFF_DEFAULT_TTL_MS);

      const txRes = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const existing = await agentHandoffRepository.findByIdempotencyKey(tx, ctx.tenantId, input.idempotencyKey);
        if (existing) {
          return {
            handoff: existing,
            wakeTurnId: undefined as AgentTurnId | undefined,
            lastSeq: undefined as number | undefined,
            degradedToManual: existing.status === 'REJECTED',
          };
        }

        const chain = await agentHandoffRepository.listByRootSession(tx, ctx.tenantId, input.rootSessionId);
        const hopCount = chain.length + 1;
        const visitedAgents = Array.from(
          new Set([input.fromAgentCode, ...chain.flatMap((c) => c.visitedAgentsJson)]),
        );
        const handoffId = IdFactory.handoff();

        const packet = HandoffPacketSchema.parse({
          handoffId,
          tenantId: ctx.tenantId,
          sessionId: input.sourceSessionId,
          type: input.handoffType,
          status: 'CREATED',
          rootTraceId: ctx.traceId,
          parentHandoffId: input.parentHandoffId ?? null,
          hopCount,
          visitedAgents,
          idempotencyKey: input.idempotencyKey,
          expiresAt: expiresAt.toISOString(),
          routing: {
            fromAgentCode: input.fromAgentCode,
            toAgentCode: input.toAgentCode,
            priority: 'NORMAL',
          },
          brief: {
            goal: input.goal,
            factsSummary: input.factsSummary,
            constraints: input.constraints ?? [],
            expectedDeliverable: input.expectedDeliverable,
          },
          refs: input.refs ? { extraRefIds: Object.fromEntries(Object.entries(input.refs).map(([k, v]) => [k, String(v)])) } : {},
          governance: {
            agentAccessDecision: 'ALLOWED',
            hitlLevel: 'L2_INLINE_CONFIRM',
            creditBudgetCap: 200,
          },
        });

        try {
          validateHandoffGuard(packet, now);
        } catch {
          const rejected = await agentHandoffRepository.create(tx, ctx.tenantId, {
            id: handoffId,
            storeId: ctx.storeId ?? null,
            sourceSessionId: input.sourceSessionId,
            sourceThreadId: input.sourceThreadId,
            sourceTurnId: input.sourceTurnId,
            rootSessionId: input.rootSessionId,
            parentHandoffId: input.parentHandoffId ?? null,
            rootTraceId: ctx.traceId,
            handoffType: input.handoffType,
            status: 'REJECTED',
            hopCount,
            visitedAgentsJson: visitedAgents,
            fromAgentCode: input.fromAgentCode,
            toAgentCode: input.toAgentCode,
            triggeredBy: ctx.userId,
            idempotencyKey: input.idempotencyKey,
            packetJson: packet as unknown as Record<string, unknown>,
            outcomeJson: { errorCode: 'HANDOFF_LOOP_DETECTED', summary: '检测到交接环路或超出最大 5 跳限制，已转为人工跟进' },
            expiresAt,
            now,
          });
          const card = buildHandoffReceiptCard({
            handoffId,
            fromAgentCode: input.fromAgentCode,
            toAgentCode: input.toAgentCode,
            handoffType: input.handoffType,
            status: 'REJECTED',
            hopCount,
            goalSummary: input.goal,
            degradedToManual: true,
            failureReasonZh: '检测到交接环路或超过 5 次流转上限，已自动拦截并转为人工跟进',
          });
          const seqs = await agentEventRepository.appendEventsAtomic(tx, ctx.tenantId, {
            sessionId: input.sourceSessionId,
            threadId: input.sourceThreadId,
            turnId: input.sourceTurnId,
            events: [{ eventType: 'a2ui/surface', payloadJson: { message: card, handoffId }, ignorable: false }],
            now,
          });
          return { handoff: rejected, wakeTurnId: undefined, lastSeq: seqs[seqs.length - 1], degradedToManual: true };
        }

        const defaultHandoffLevel: HitlLevel =
          input.isAutoRuleTriggered ||
          (ctx.tenantId !== PLATFORM_TENANT_ID && hasPermission(ctx.role, 'lead.handoff'))
            ? 'L1_AUTO'
            : 'L2_INLINE_CONFIRM';
        const resolvedHitl = resolveHitlActionOverride('agent.handoff', input.hitlActionOverrides, {
          defaultLevel: defaultHandoffLevel,
          isHardRedline: false,
        });
        if (resolvedHitl.level !== 'L1_AUTO') {
          const { created: approval } = await hitlApprovalRepository.replacePendingAndCreate(tx, ctx.tenantId, {
            id: IdFactory.hitlApproval(),
            storeId: ctx.storeId ?? null,
            sessionId: input.sourceSessionId,
            runId: IdFactory.agentRun(),
            turnId: input.sourceTurnId,
            agentCode: input.fromAgentCode,
            level: resolvedHitl.level,
            actionType: 'agent.handoff',
            toolName: 'handoff_to_agent',
            toolCallId: `hnd_gate:${handoffId}`,
            title: `确认将事项交接给「${resolveAgentDisplayName(input.toAgentCode)}」`,
            summary: input.goal.slice(0, 300),
            originalArgs: { handoffId, toAgentCode: input.toAgentCode, goal: input.goal },
            checkpointRef: {
              handoffId,
              toAgentCode: input.toAgentCode,
              handoffType: input.handoffType,
              hitlMatchSource: resolvedHitl.matchSource,
              hitlMatchedKey: resolvedHitl.matchedKey,
            },
            requiredPermission: 'lead.handoff',
            requestedBy: ctx.userId,
            expiresAt: new Date(now.getTime() + HITL_DEFAULT_TTL_MS),
          });
          const pending = await agentHandoffRepository.create(tx, ctx.tenantId, {
            id: handoffId,
            storeId: ctx.storeId ?? null,
            sourceSessionId: input.sourceSessionId,
            sourceThreadId: input.sourceThreadId,
            sourceTurnId: input.sourceTurnId,
            rootSessionId: input.rootSessionId,
            parentHandoffId: input.parentHandoffId ?? null,
            rootTraceId: ctx.traceId,
            handoffType: input.handoffType,
            status: 'PENDING_GATE',
            hopCount,
            visitedAgentsJson: visitedAgents,
            fromAgentCode: input.fromAgentCode,
            toAgentCode: input.toAgentCode,
            triggeredBy: ctx.userId,
            approvalId: approval.id as HitlApprovalId,
            idempotencyKey: input.idempotencyKey,
            packetJson: packet as unknown as Record<string, unknown>,
            expiresAt,
            now,
          });
          const card = buildHandoffReceiptCard({
            handoffId,
            fromAgentCode: input.fromAgentCode,
            toAgentCode: input.toAgentCode,
            handoffType: input.handoffType,
            status: 'PENDING_GATE',
            hopCount,
            goalSummary: input.goal,
            approvalId: approval.id as HitlApprovalId,
          });
          const seqs = await agentEventRepository.appendEventsAtomic(tx, ctx.tenantId, {
            sessionId: input.sourceSessionId,
            threadId: input.sourceThreadId,
            turnId: input.sourceTurnId,
            events: [{ eventType: 'a2ui/surface', payloadJson: { message: card, handoffId }, ignorable: false }],
            now,
          });
          return { handoff: pending, wakeTurnId: undefined, lastSeq: seqs[seqs.length - 1], degradedToManual: false };
        }

        const spawned = await spawnTargetSessionForHandoffInTx(
          tx,
          ctx,
          {
            id: handoffId,
            sourceSessionId: input.sourceSessionId,
            rootSessionId: input.rootSessionId,
            fromAgentCode: input.fromAgentCode,
            toAgentCode: input.toAgentCode,
            handoffType: input.handoffType,
            hopCount,
            packet,
          },
          now,
        );
        const dispatched = await agentHandoffRepository.create(tx, ctx.tenantId, {
          id: handoffId,
          storeId: ctx.storeId ?? null,
          sourceSessionId: input.sourceSessionId,
          sourceThreadId: input.sourceThreadId,
          sourceTurnId: input.sourceTurnId,
          targetSessionId: spawned.sessionId,
          targetThreadId: spawned.threadId,
          rootSessionId: input.rootSessionId,
          parentHandoffId: input.parentHandoffId ?? null,
          rootTraceId: ctx.traceId,
          handoffType: input.handoffType,
          status: 'DISPATCHED',
          hopCount,
          visitedAgentsJson: visitedAgents,
          fromAgentCode: input.fromAgentCode,
          toAgentCode: input.toAgentCode,
          triggeredBy: ctx.userId,
          idempotencyKey: input.idempotencyKey,
          packetJson: packet as unknown as Record<string, unknown>,
          expiresAt,
          now,
        });
        const card = buildHandoffReceiptCard({
          handoffId,
          fromAgentCode: input.fromAgentCode,
          toAgentCode: input.toAgentCode,
          handoffType: input.handoffType,
          status: 'DISPATCHED',
          hopCount,
          goalSummary: input.goal,
          targetSessionId: spawned.sessionId,
        });
        const seqs = await agentEventRepository.appendEventsAtomic(tx, ctx.tenantId, {
          sessionId: input.sourceSessionId,
          threadId: input.sourceThreadId,
          turnId: input.sourceTurnId,
          events: [{ eventType: 'a2ui/surface', payloadJson: { message: card, handoffId }, ignorable: false }],
          now,
        });
        return {
          handoff: dispatched,
          wakeTurnId: spawned.turnId,
          lastSeq: seqs[seqs.length - 1],
          degradedToManual: false,
        };
      });

      if (txRes.lastSeq !== undefined) {
        await deps.redis
          .publish(RedisKeys.agentSessionCommittedChannel(ctx.tenantId, input.sourceSessionId), String(txRes.lastSeq))
          .catch(() => {});
      }
      if (txRes.wakeTurnId) {
        await deps.redis.publish(RedisKeys.agentTurnWakeChannel(), txRes.wakeTurnId).catch(() => {});
      }

      return {
        ok: txRes.handoff.status !== 'REJECTED',
        handoffId: txRes.handoff.id as HandoffId,
        status: txRes.handoff.status,
        targetSessionId: (txRes.handoff.targetSessionId as SessionId | null) ?? undefined,
        approvalId: (txRes.handoff.approvalId as HitlApprovalId | null) ?? undefined,
        degradedToManual: txRes.degradedToManual,
        message: HANDOFF_STATUS_LABELS[txRes.handoff.status],
      };
    },

    /** 供 agent-hitl.service.ts 在审批通过时同事务推进 PENDING_GATE -> DISPATCHED */
    async dispatchApprovedHandoffInTx(
      tx: TenantTx,
      ctx: TenantContext,
      handoffId: HandoffId,
      now: Date = new Date(),
    ): Promise<{ readonly targetSessionId?: SessionId; readonly wakeTurnId?: AgentTurnId }> {
      const row = await agentHandoffRepository.findByIdForUpdate(tx, ctx.tenantId, handoffId);
      if (!row || row.status !== 'PENDING_GATE') return {};
      const packet = HandoffPacketSchema.parse(row.packetJson);
      const spawned = await spawnTargetSessionForHandoffInTx(
        tx,
        ctx,
        {
          id: handoffId,
          sourceSessionId: row.sourceSessionId as SessionId,
          rootSessionId: row.rootSessionId as SessionId,
          fromAgentCode: row.fromAgentCode,
          toAgentCode: row.toAgentCode,
          handoffType: row.handoffType,
          hopCount: row.hopCount,
          packet,
        },
        now,
      );
      await agentHandoffRepository.transitionStatus(tx, ctx.tenantId, {
        handoffId,
        status: 'DISPATCHED',
        targetSessionId: spawned.sessionId,
        targetThreadId: spawned.threadId,
        now,
      });
      await agentEventRepository.appendEventsAtomic(tx, ctx.tenantId, {
        sessionId: row.sourceSessionId as SessionId,
        threadId: row.sourceThreadId as AgentThreadId,
        turnId: row.sourceTurnId as AgentTurnId,
        events: [
          {
            eventType: 'card/state_updated',
            payloadJson: {
              cardKind: 'handoff_receipt',
              refId: handoffId,
              status: 'DISPATCHED',
              resolvedState: { targetSessionId: spawned.sessionId, canOpenTarget: false },
            },
            ignorable: true,
          },
        ],
        now,
      });
      return { targetSessionId: spawned.sessionId, wakeTurnId: spawned.turnId };
    },

    /** 供 agent-hitl.service.ts 在审批拒绝时同事务推进 PENDING_GATE -> REJECTED */
    async rejectPendingHandoffInTx(
      tx: TenantTx,
      ctx: TenantContext,
      handoffId: HandoffId,
      reason?: string,
      now: Date = new Date(),
    ): Promise<void> {
      const row = await agentHandoffRepository.findByIdForUpdate(tx, ctx.tenantId, handoffId);
      if (!row || row.status !== 'PENDING_GATE') return;
      await agentHandoffRepository.transitionStatus(tx, ctx.tenantId, {
        handoffId,
        status: 'REJECTED',
        outcomeJson: { summary: reason ?? '负责人已拒绝此次跨员工交接' },
        completedAt: now,
        now,
      });
      if (row.sourceSessionId && row.sourceThreadId) {
        await agentEventRepository.appendEventsAtomic(tx, ctx.tenantId, {
          sessionId: row.sourceSessionId as SessionId,
          threadId: row.sourceThreadId as AgentThreadId,
          turnId: (row.sourceTurnId as AgentTurnId | null) ?? null,
          events: [
            {
              eventType: 'card/state_updated',
              payloadJson: {
                cardKind: 'handoff_receipt',
                refId: handoffId,
                status: 'REJECTED',
                resolvedState: { reason: reason ?? '负责人已拒绝此次跨员工交接' },
              },
              ignorable: true,
            },
          ],
          now,
        });
      }
    },

    /**
     * 通用双触发源业务交接入口（Feature 944 / Wave 4 复用，实现 LeadAgentHandoffExecutorPort）：
     * - 支持 SESSION（对话流）与 BACKGROUND（无源会话后台入池/手动交接）；
     * - 按声明式 gatePolicy / sourceCardPolicy 跳过 JEV 门禁与双发 handoff_receipt 卡片；
     * - BACKGROUND 模式按 bizEntityType + bizEntityId 执行最大 5 跳与 visitedAgents 防环。
     */
    async initiateBackgroundOrSessionHandoff(
      ctx: TenantContext,
      input: {
        readonly origin:
          | {
              readonly kind: 'SESSION';
              readonly sourceSessionId: string;
              readonly sourceThreadId: string;
              readonly sourceTurnId: string | null;
              readonly rootSessionId: string;
            }
          | {
              readonly kind: 'BACKGROUND';
              readonly bizEntityType: string;
              readonly bizEntityId: string;
            };
        readonly bizEntityType: string;
        readonly bizEntityId: string;
        readonly fromAgentCode: string;
        readonly toAgentCode: string;
        readonly goal: string;
        readonly factsSummary: string;
        readonly expectedDeliverable: string;
        readonly constraints: readonly string[];
        readonly refs: Record<string, unknown>;
        readonly gatePolicy: { readonly runJevGate: boolean; readonly hitlMode: 'AUTO' | 'DEFAULT_POLICY' };
        readonly sourceCardPolicy: 'EMIT_RECEIPT' | 'NONE';
        readonly idempotencyKey: string;
      },
    ): Promise<{ readonly handoffId: HandoffId }> {
      const now = new Date();
      const expiresAt = new Date(now.getTime() + HANDOFF_DEFAULT_TTL_MS);
      const sourceSessionId = input.origin.kind === 'SESSION' ? (input.origin.sourceSessionId as SessionId) : null;
      const sourceThreadId = input.origin.kind === 'SESSION' ? (input.origin.sourceThreadId as AgentThreadId) : null;
      const sourceTurnId =
        input.origin.kind === 'SESSION' ? ((input.origin.sourceTurnId as AgentTurnId | null) ?? null) : null;
      const rootSessionId = input.origin.kind === 'SESSION' ? (input.origin.rootSessionId as SessionId) : null;

      const result = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const existing = await agentHandoffRepository.findByIdempotencyKey(tx, ctx.tenantId, input.idempotencyKey);
        if (existing) {
          return { handoffId: existing.id as HandoffId, wakeNeeded: false };
        }

        const lineage =
          input.origin.kind === 'SESSION' && rootSessionId
            ? await agentHandoffRepository.listByRootSession(tx, ctx.tenantId, rootSessionId)
            : await agentHandoffRepository.listByBizEntity(
                tx,
                ctx.tenantId,
                input.bizEntityType,
                input.bizEntityId,
              );

        const activeLineage = lineage.filter((h) => h.status === 'DISPATCHED' || h.status === 'ACCEPTED');
        const visitedSet = new Set<string>([input.fromAgentCode]);
        const rawHopCount = activeLineage.length + 1;
        for (const h of activeLineage) {
          visitedSet.add(h.fromAgentCode);
          visitedSet.add(h.toAgentCode);
        }
        // 在 Schema.parse 之前先按真实跳数与完整访问集执行防环/最大跳数硬门禁，严禁静默钳制绕过
        if (rawHopCount > HANDOFF_MAX_HOPS) {
          throw AppError.of({
            code: 'HANDOFF_LOOP_DETECTED',
            httpStatus: 400,
            message: `跨员工交接跳数已达上限（${HANDOFF_MAX_HOPS} 跳），已触发防环拦截`,
          });
        }
        if (visitedSet.has(input.toAgentCode)) {
          throw AppError.of({
            code: 'HANDOFF_LOOP_DETECTED',
            httpStatus: 400,
            message: `检测到跨员工循环交接（${input.toAgentCode} 已在当前交接链路中），已触发防环拦截`,
          });
        }
        const hopCount = rawHopCount;
        const visitedAgents = Array.from(visitedSet);

        const handoffId = IdFactory.handoff();
        const packet = HandoffPacketSchema.parse({
          handoffId,
          tenantId: ctx.tenantId,
          sessionId: sourceSessionId,
          type: input.bizEntityType === 'LEAD' ? 'LEAD_TRANSFER' : 'DELEGATION',
          status: 'DISPATCHED',
          rootTraceId: ctx.traceId,
          parentHandoffId: null,
          hopCount,
          visitedAgents,
          idempotencyKey: input.idempotencyKey,
          expiresAt: expiresAt.toISOString(),
          routing: {
            fromAgentCode: input.fromAgentCode,
            toAgentCode: input.toAgentCode,
            priority: 'HIGH',
          },
          brief: {
            goal: input.goal.slice(0, 400),
            factsSummary: input.factsSummary.slice(0, 1500),
            constraints: [...input.constraints].slice(0, 20),
            expectedDeliverable: input.expectedDeliverable.slice(0, 300),
          },
          refs: input.refs,
          governance: {
            agentAccessDecision: 'ALLOWED',
            hitlLevel: 'L1_AUTO',
            creditBudgetCap: AGENT_DELEGATION_INVARIANTS.MIN_CHILD_ESTIMATE_CREDITS * 10,
            approvalId: null,
          },
        });

        validateHandoffGuard(packet, now);

        const spawned = await spawnTargetSessionForHandoffInTx(
          tx,
          ctx,
          {
            id: handoffId,
            sourceSessionId,
            rootSessionId,
            leadId: input.bizEntityType === 'LEAD' ? input.bizEntityId : null,
            fromAgentCode: input.fromAgentCode,
            toAgentCode: input.toAgentCode,
            handoffType: packet.type,
            hopCount,
            packet,
          },
          now,
        );

        await agentHandoffRepository.create(tx, ctx.tenantId, {
          id: handoffId,
          storeId: ctx.storeId ?? null,
          bizEntityType: input.bizEntityType,
          bizEntityId: input.bizEntityId,
          sourceSessionId,
          sourceThreadId,
          sourceTurnId,
          targetSessionId: spawned.sessionId,
          targetThreadId: spawned.threadId,
          rootSessionId: rootSessionId ?? spawned.sessionId,
          parentHandoffId: null,
          rootTraceId: ctx.traceId,
          handoffType: packet.type,
          status: 'DISPATCHED',
          hopCount,
          visitedAgentsJson: visitedAgents,
          fromAgentCode: input.fromAgentCode,
          toAgentCode: input.toAgentCode,
          triggeredBy: ctx.userId,
          approvalId: null,
          idempotencyKey: input.idempotencyKey,
          packetJson: packet as unknown as Record<string, unknown>,
          expiresAt,
          now,
        });

        return { handoffId, wakeNeeded: true };
      });

      if (result.wakeNeeded) {
        await deps.redis.publish(RedisKeys.agentTurnWakeChannel(), 'wake').catch(() => 0);
      }

      return { handoffId: result.handoffId };
    },

    /** 商家端「查看交接单」居中 Modal 详情（校验源/目标会话可见性，兼容无源会话交接） */
    async getHandoffView(ctx: TenantContext, handoffId: HandoffId): Promise<HandoffViewDto> {
      const { row, canOpenTarget } = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const h = await agentHandoffRepository.findById(tx, ctx.tenantId, handoffId);
        if (!h) {
          throw AppError.of({ code: 'AGENT_HANDOFF_NOT_FOUND', httpStatus: 404, message: '交接单不存在' });
        }
        const sourceSession = h.sourceSessionId
          ? await agentSessionRepository.findById(tx, ctx.tenantId, h.sourceSessionId as SessionId)
          : null;
        const targetSession = h.targetSessionId
          ? await agentSessionRepository.findById(tx, ctx.tenantId, h.targetSessionId as SessionId)
          : null;
        const actor = { userId: ctx.userId, role: ctx.role, storeId: ctx.storeId };
        const canReadSource = sourceSession ? canReadAgentSession(sourceSession, actor) : false;
        const canReadTarget = targetSession ? canReadAgentSession(targetSession, actor) : false;
        const canReadLeadHandoff =
          h.bizEntityType === 'LEAD' &&
          hasPermission(ctx.role, 'lead.view') &&
          (ctx.role === 'tenant_owner' || !h.storeId || h.storeId === ctx.storeId);
        if (!canReadSource && !canReadTarget && !canReadLeadHandoff) {
          throw AppError.of({ code: 'AUTH_FORBIDDEN', httpStatus: 403, message: '无权查看该交接单' });
        }
        return { row: h, canOpenTarget: false };
      });

      return mapHandoffRowToViewDto(row, canOpenTarget);
    },
  };
}

function mapHandoffRowToViewDto(row: AgentHandoffRow, canOpenTarget: boolean): HandoffViewDto {
  const pkt = (row.packetJson ?? {}) as Record<string, unknown>;
  const brief = (pkt.brief ?? {}) as Record<string, unknown>;
  const refs = (pkt.refs ?? {}) as Record<string, unknown>;
  const outcome = (row.outcomeJson ?? null) as Record<string, unknown> | null;
  const timeline: Array<{ readonly label: string; readonly at: string }> = [
    { label: '发起交接', at: row.createdAt.toISOString() },
  ];
  if (row.acceptedAt) timeline.push({ label: '目标数字员工已受理', at: row.acceptedAt.toISOString() });
  if (row.completedAt) timeline.push({ label: HANDOFF_STATUS_LABELS[row.status], at: row.completedAt.toISOString() });

  return {
    handoffId: row.id,
    sourceSessionId: row.sourceSessionId,
    targetSessionId: row.targetSessionId,
    rootSessionId: row.rootSessionId,
    fromAgentCode: row.fromAgentCode,
    fromAgentName: resolveAgentDisplayName(row.fromAgentCode),
    toAgentCode: row.toAgentCode,
    toAgentName: resolveAgentDisplayName(row.toAgentCode),
    handoffType: row.handoffType,
    handoffTypeLabel: HANDOFF_TYPE_LABELS[row.handoffType],
    status: row.status,
    statusLabel: HANDOFF_STATUS_LABELS[row.status],
    hopCount: row.hopCount,
    maxHops: HANDOFF_MAX_HOPS,
    approvalId: row.approvalId,
    canOpenTarget,
    packet: {
      goal: String(brief.goal ?? ''),
      factsSummary: String(brief.factsSummary ?? ''),
      constraints: Array.isArray(brief.constraints) ? brief.constraints.map(String) : [],
      expectedDeliverable: String(brief.expectedDeliverable ?? ''),
      refs,
    },
    outcome: outcome
      ? {
          summary: typeof outcome.summary === 'string' ? outcome.summary : undefined,
          errorCode: typeof outcome.errorCode === 'string' ? outcome.errorCode : undefined,
          completedAt: typeof outcome.completedAt === 'string' ? outcome.completedAt : undefined,
        }
      : null,
    timeline,
    expiresAt: row.expiresAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export type AgentHandoffService = ReturnType<typeof createAgentHandoffService>;
