import {
  allocateChildBudgets,
  deliverChildOutcomeInTx,
  intersectTools,
  validateCollaborationTarget,
  type DelegationDispatchPort,
  type PresetResolverPort,
  type SpawnedDelegationRef,
} from '@lingshu/agent-runtime';
import type { CreditQueryPort } from '@lingshu/core-domains/credit';
import {
  agentEventRepository,
  agentLedgerRepository,
  agentThreadRepository,
  agentTurnRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  AGENT_DELEGATION_INVARIANTS,
  IdFactory,
  OFFICIAL_AI_AGENT_CATALOG,
  PLATFORM_TENANT_ID,
  RedisKeys,
  SignalKeys,
  WAIT_DEFAULT_DEADLINE_MS,
  WORKBENCH_DEFAULT_INTAKE_POLICY,
  type A2UIV1Message,
  type AgentThreadId,
  type AgentTurnId,
  type SessionId,
  type TenantContext,
} from '@lingshu/shared';

export interface PgDelegationAdapterDeps {
  readonly db: LingShuDb;
  readonly redis: { publish(channel: string, message: string): Promise<number> };
  readonly creditQueryPort?: CreditQueryPort;
  readonly presetResolver?: PresetResolverPort;
  readonly checkAgentAccess?: (ctx: TenantContext, agentCode: string) => Promise<{ readonly allowed: boolean; readonly reason?: string }>;
}

function resolveAgentDisplayName(agentCode: string): string {
  const official = OFFICIAL_AI_AGENT_CATALOG[agentCode as keyof typeof OFFICIAL_AI_AGENT_CATALOG];
  return official?.name ?? agentCode;
}

function buildCreditInsufficientCard(requiredPoints: number, availablePoints: number): A2UIV1Message {
  const surfaceId = IdFactory.surface();
  return {
    version: '1.0',
    updateComponents: {
      surfaceId,
      components: [
        {
          id: 'credit_guard',
          component: 'credit_insufficient',
          props: {
            requiredPoints,
            availablePoints,
          },
        },
      ],
    },
  };
}

function buildDelegationCardMessage(
  turnId: AgentTurnId,
  mode: 'SYNC_WAIT' | 'ASYNC_DELEGATE',
  spawned: readonly SpawnedDelegationRef[],
): A2UIV1Message {
  const surfaceId = IdFactory.surface();
  return {
    version: '1.0',
    updateComponents: {
      surfaceId,
      components: [
        {
          id: 'delegation_graph',
          component: 'delegation_task_graph',
          props: {
            turnId,
            mode,
            totalCount: spawned.length,
            completedCount: 0,
            steps: spawned.map((s) => ({
              delegationId: s.delegationId,
              agentCode: s.toAgentCode,
              agentName: s.toAgentName,
              goal: s.goal,
              mode,
              status: 'QUEUED',
              canRetry: false,
              canCancel: true,
            })),
            updatedAt: new Date().toISOString(),
          },
        },
      ],
    },
  };
}

/**
 * PG + Redis 生产级主/子 Thread 委派适配器（T4）：
 * - 积分余额 & 目标员工套餐权益只读预检最前置（BR-01 / DR-05）
 * - 确定性坐标幂等键防崩溃重复派生（DR-04）
 * - 权限严格交集收窄（BR-03）& 并行预算切分防穿仓
 */
export function createPgDelegationDispatchAdapter(deps: PgDelegationAdapterDeps): DelegationDispatchPort {
  return {
    async dispatchBatch(ctx, input) {
      // 1. 聚合积分只读预检最前置（平台试跑 PLATFORM_TENANT_ID 跳过商业余额预检，BR-09）
      const minRequired = input.tasks.length * AGENT_DELEGATION_INVARIANTS.MIN_CHILD_ESTIMATE_CREDITS;
      if (input.remainingParentCredits < minRequired) {
        return { ok: false, reason: 'INSUFFICIENT_CREDITS', message: '当前轮次剩余预算不足以派发协同任务' };
      }
      if (deps.creditQueryPort && ctx.tenantId !== PLATFORM_TENANT_ID) {
        const balance = await deps.creditQueryPort.getAccountSummary(ctx);
        if (balance.availablePoints < minRequired) {
          return {
            ok: false,
            reason: 'INSUFFICIENT_CREDITS',
            message: `当前可用积分（${balance.availablePoints}）不足以并行启动 ${input.tasks.length} 项子任务（至少需要 ${minRequired} 点）`,
            quotaCard: buildCreditInsufficientCard(minRequired, balance.availablePoints),
          };
        }
      }

      // 2. 4 步协同目标统一校验（防自调 -> 白名单 -> 目标启用且已发布 -> 商业套餐权益）
      for (const task of input.tasks) {
        const targetCheck = await validateCollaborationTarget({
          ctx,
          parentAgentCode: input.parentAgentCode ?? '',
          parentWhitelist: input.delegateTargetCodes,
          targetAgentCode: task.toAgentCode,
          presetResolver: deps.presetResolver,
          checkCommercialAccess: deps.checkAgentAccess,
        });
        if (!targetCheck.allowed) {
          return {
            ok: false,
            reason: 'AGENT_ACCESS_DENIED',
            message: targetCheck.reason,
          };
        }
      }

      // 3. 深度硬上限（<= 2）
      if (input.parentDepth + 1 > AGENT_DELEGATION_INVARIANTS.MAX_DEPTH) {
        return {
          ok: false,
          reason: 'DEPTH_EXCEEDED',
          message: '已达到最大协同深度（2 层），请直接完成或由总管家统筹',
        };
      }

      const budgets = allocateChildBudgets(input.remainingParentCredits, input.tasks);
      const isSync = input.mode === 'SYNC_WAIT';
      const now = new Date();

      // 4. 单事务强一致派生
      const txResult = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const parent = await agentTurnRepository.findByIdForUpdate(tx, ctx.tenantId, input.parentTurnId);
        if (parent?.status !== 'RUNNING' || parent.threadId !== input.parentThreadId ||
            parent.sessionId !== input.sessionId || Number(parent.leaseFencingToken) !== input.parentFencingToken) {
          throw new Error('父任务已结束或执行租约已经失效');
        }
        const activeCount = await agentLedgerRepository.countActiveDelegationsInTurn(
          tx,
          ctx.tenantId,
          input.parentTurnId,
        );
        const existingTurnEntries = await agentLedgerRepository.findByTurnId(tx, ctx.tenantId, input.parentTurnId);
        const existingIdemKeys = new Set(existingTurnEntries.map((e) => e.idempotencyKey));
        const pendingNewCount = input.tasks.filter(
          (_task, i) => !existingIdemKeys.has(`delegation:${input.parentTurnId}:${input.parentStepSeq}:${input.toolCallId}:${i}`),
        ).length;
        if (activeCount + pendingNewCount > AGENT_DELEGATION_INVARIANTS.MAX_CONCURRENT_CHILDREN) {
          return {
            ok: false as const,
            reason: 'CONCURRENCY_EXCEEDED' as const,
            message: `单轮并行子员工数不能超过 ${AGENT_DELEGATION_INVARIANTS.MAX_CONCURRENT_CHILDREN} 位`,
          };
        }

        const spawned: SpawnedDelegationRef[] = [];
        let createdNewCount = 0;
        for (let i = 0; i < input.tasks.length; i += 1) {
          const task = input.tasks[i]!;
          const resolvedPreset = deps.presetResolver
            ? await deps.presetResolver.resolve(ctx, task.toAgentCode).catch(() => null)
            : null;
          const childAllowed = resolvedPreset?.allowedTools ?? [];
          const narrowedTools = intersectTools(childAllowed, [], input.parentAllowedTools);

          const deterministicIdemKey = `delegation:${input.parentTurnId}:${input.parentStepSeq}:${input.toolCallId}:${i}`;
          const newDelegationId = IdFactory.agentDelegation();
          const newChildThreadId = IdFactory.agentThread();
          const newChildTurnId = IdFactory.agentTurn();
          const childBudget = budgets[i] ?? 0;

          const entry = await agentLedgerRepository.createPlannedOrDispatched(tx, ctx.tenantId, {
            id: IdFactory.agentLedgerEntry(),
            sessionId: input.sessionId,
            threadId: input.parentThreadId,
            turnId: input.parentTurnId,
            originRunId: input.parentRunId,
            stepSeq: input.parentStepSeq,
            entryKind: 'DELEGATION',
            idempotencyKey: deterministicIdemKey,
            status: isSync ? 'WAITING' : 'DISPATCHED',
            toolCallId: input.toolCallId,
            toolName: 'delegate_to_agent',
            waitKind: isSync ? 'SUBAGENT' : null,
            signalKey: isSync ? SignalKeys.subagent(newDelegationId) : null,
            deadlineAt: isSync ? new Date(now.getTime() + WAIT_DEFAULT_DEADLINE_MS.SUBAGENT) : null,
            inputJson: {
              delegationId: newDelegationId,
              mode: input.mode,
              toAgentCode: task.toAgentCode,
              goal: task.goal,
              contextSummary: task.contextSummary,
              childThreadId: newChildThreadId,
              childTurnId: newChildTurnId,
              maxRunCredits: childBudget,
            },
            now,
          });

          const persisted = (entry.inputJson ?? {}) as {
            delegationId?: string;
            childThreadId?: AgentThreadId;
            childTurnId?: AgentTurnId;
            maxRunCredits?: number;
          };
          const toAgentName = resolveAgentDisplayName(task.toAgentCode);

          if (persisted.delegationId && persisted.delegationId !== newDelegationId) {
            spawned.push({
              delegationId: persisted.delegationId,
              childThreadId: persisted.childThreadId ?? newChildThreadId,
              childTurnId: persisted.childTurnId ?? newChildTurnId,
              toAgentCode: task.toAgentCode,
              toAgentName,
              goal: task.goal,
              maxRunCredits: persisted.maxRunCredits ?? childBudget,
            });
            continue;
          }

          createdNewCount += 1;
          const childThread = await agentThreadRepository.createChild(tx, ctx.tenantId, {
            id: newChildThreadId,
            sessionId: input.sessionId,
            parentThreadId: input.parentThreadId,
            delegationId: newDelegationId,
            depth: input.parentDepth + 1,
            agentCode: task.toAgentCode,
            presetVersion: resolvedPreset?.presetVersion ?? null,
            intakePolicy: WORKBENCH_DEFAULT_INTAKE_POLICY,
          });

          const receipt = await agentTurnRepository.intakeMessage(tx, ctx.tenantId, {
            sessionId: input.sessionId,
            allocatedTurnId: newChildTurnId,
            thread: childThread,
            triggeredBy: ctx.userId,
            actorRole: ctx.role,
            storeId: ctx.storeId ?? null,
            traceId: ctx.traceId,
            clientRequestId: `dlg:${newDelegationId}`,
            content: `【协同任务目标】${task.goal}\n【上下文摘要】${task.contextSummary}`,
            fileIds: [],
            executionOptions: {
              entitlements: ctx.entitlements,
              narrowedAllowedTools: narrowedTools,
              maxRunCredits: childBudget,
              delegationId: newDelegationId,
              delegationMode: input.mode,
              ...(ctx.traceparent ? { traceparent: ctx.traceparent } : {}),
            },
            now,
          });

          if (receipt.turnId !== newChildTurnId) throw new Error('协同子任务入队标识不一致');

          spawned.push({
            delegationId: newDelegationId,
            childThreadId: childThread.id as AgentThreadId,
            childTurnId: receipt.turnId,
            toAgentCode: task.toAgentCode,
            toAgentName,
            goal: task.goal,
            maxRunCredits: childBudget,
          });
        }

        // 幂等重放整批命中时跳过重复推卡与重复唤醒
        let lastSeq: number | undefined;
        if (createdNewCount > 0) {
          const card = buildDelegationCardMessage(input.parentTurnId, input.mode, spawned);
          const seqs = await agentEventRepository.appendEventsAtomic(tx, ctx.tenantId, {
            sessionId: input.sessionId,
            threadId: input.parentThreadId,
            turnId: input.parentTurnId,
            runId: input.parentRunId,
            events: [
              {
                eventType: 'a2ui/surface',
                payloadJson: { message: card, turnId: input.parentTurnId },
                ignorable: false,
              },
            ],
            now,
          });
          lastSeq = seqs[seqs.length - 1];
        }
        return {
          ok: true as const,
          mode: input.mode,
          spawned,
          lastSeq,
          createdNewCount,
        };
      });

      if (txResult.ok) {
        if (txResult.lastSeq !== undefined) {
          await deps.redis
            .publish(RedisKeys.agentSessionCommittedChannel(ctx.tenantId, input.sessionId), String(txResult.lastSeq))
            .catch(() => {});
        }
        if (txResult.createdNewCount > 0) {
          for (const s of txResult.spawned) {
            await deps.redis.publish(RedisKeys.agentTurnWakeChannel(), s.childTurnId).catch(() => {});
          }
        }
        return { ok: true, mode: txResult.mode, spawned: txResult.spawned };
      }
      return txResult;
    },

    async extendParentDelegationDeadline(ctx, input) {
      await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const child = await agentThreadRepository.findById(tx, ctx.tenantId, input.childThreadId);
        if (!child?.delegationId) return;
        await agentLedgerRepository.extendParentDelegationDeadline(
          tx,
          ctx.tenantId,
          child.delegationId,
          input.newDeadlineAt,
        );
      });
    },

    async deliverChildOutcome(ctx, input) {
      const outcome = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        deliverChildOutcomeInTx(tx, ctx, input),
      );
      if (outcome.wakeTurnId) {
        await deps.redis.publish(RedisKeys.agentTurnWakeChannel(), outcome.wakeTurnId).catch(() => {});
      }
      return outcome;
    },
  };
}
