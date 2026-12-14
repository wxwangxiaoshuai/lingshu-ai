# 960 代码设计附录（for review check）

> 关联主方案：[TECH_DESIGN.md](./TECH_DESIGN.md) | 需求真源：[PRD.md](../spec/PRD.md) | 代码基线：`main@2fdef7b`
> 说明：本文所有片段均为**设计示意（未写入生产源码、未运行测试）**，用于评审模块职责边界、类型契约、事务与并发不变量、权限与零副作用拦截逻辑；外围样板代码已省略。

---

## 1. SSOT 契约与五类动作白名单

**涉及文件**：
- 修改：`packages/shared/src/ids.ts`、`packages/shared/src/agent-durable.ts`、`packages/shared/src/a2ui-actions.ts`、`packages/shared/src/a2ui-catalog.ts`
- **Review 重点**：确认动作与弹窗全部收口在五类动作契约内，无第 6 类私自扩展；`EvidenceRefItem` 字段满足不可变复现要求。

```ts
// [设计示意] packages/shared/src/a2ui-actions.ts（增量）
export const A2UI_DIRECT_API_KEYS = [
  'compliance.rewrite',
  'compliance.check',
  'connector.oauth_start',
  'connector.complete_key',
  'connector.auth_cancel',
  'turn.reconcile_decide',
  // 960 新增：协同任务单点重试与取消
  'delegation.retry',
  'delegation.cancel',
] as const;

export const LIQUID_INSPECT_MODAL_KINDS = [
  'approval_diff',
  'preference_highlight',
  'image',
  // 960 新增：工作台居中 Modal（严禁 Drawer）
  'subagent_result',
  'handoff_detail',
  'async_inbox_preview',
] as const;
```

```ts
// [设计示意] packages/shared/src/agent-durable.ts（增量）
export const DELEGATION_MODES = ['SYNC_WAIT', 'ASYNC_DELEGATE'] as const;
export type DelegationMode = (typeof DELEGATION_MODES)[number];

export const FORK_EVIDENCE_MODES = ['PINNED_EVIDENCE', 'LIVE_REQUERY'] as const;
export type ForkEvidenceMode = (typeof FORK_EVIDENCE_MODES)[number];

export const AGENT_DELEGATION_INVARIANTS = {
  MAX_DEPTH: 2,
  MAX_CONCURRENT_CHILDREN: 5,
  MIN_CHILD_ESTIMATE_CREDITS: 10,
  ASYNC_INBOX_MAX_ITEMS: 20,
  FORK_MAX_STEPS: 6,
  FORK_TIMEOUT_MS: 60_000,
} as const;

/** 不可变证据固定条目（落库于 agent_ledger_entries.evidence_refs_json.pinnedEvidences） */
export const EvidenceRefItemSchema = z.object({
  sourceType: z.enum(['KB_DOCUMENT', 'TENANT_RECORD', 'EXTERNAL_CONNECTOR', 'ATTACHMENT']),
  sourceId: z.string().min(1).max(128),
  sourceTitle: z.string().min(1).max(200),
  versionOrHash: z.string().min(1).max(64),
  snippetDigest: z.string().max(300),
  capturedAt: z.string().datetime(),
  spillFileId: z.string().optional(),
});
export type EvidenceRefItem = z.infer<typeof EvidenceRefItemSchema>;

/** 异步委派待汇总收件箱项（持久化于父 Thread agent_thread_states[namespace='async_inbox']） */
export const AsyncInboxItemSchema = z.object({
  delegationId: z.string().min(1),
  childThreadId: z.string().min(1),
  childTurnId: z.string().min(1),
  agentCode: z.string().min(1),
  agentName: z.string().min(1),
  status: z.enum(['COMPLETED', 'FAILED', 'CANCELLED']),
  summary: z.string().max(2000),
  outputRefs: z.record(z.string(), z.string()).optional(),
  evidenceCount: z.number().int().min(0),
  completedAt: z.string().datetime(),
});
export type AsyncInboxItem = z.infer<typeof AsyncInboxItemSchema>;
```

---

## 2. 主/子 Thread 委派与异步收件箱

**涉及文件**：
- 新增：`packages/agent-runtime/src/ports/delegation-handoff.port.ts`、`packages/agent-runtime/src/adapters/delegation-outcome.ts`、`apps/agent-worker/src/adapters/pg-delegation-handoff.adapter.ts`
- 修改：`packages/agent-runtime/src/core/step-loop-tools.ts`、`packages/agent-runtime/src/core/engine-prepare.ts`、`apps/agent-worker/src/worker-app.ts`、`apps/job-worker/src/handlers/agent-wait-deadline-sweep.handler.ts`
- **Review 重点**：
  1. 积分与目标员工套餐权益预检最前置（BR-01 / DR-05），预算切分之和 `<= remainingParentCredits`；
  2. 批次顶层统一 `mode` + 确定性坐标幂等键防崩溃重复派生（DR-04）；
  3. 权限严格交集收窄（BR-03），绝不提权；
  4. 固定锁序（先锁父 `agent_threads` → 再锁 `agent_turns` → 读写账本/`async_inbox`），父 Turn 终态同事务消费 `async_inbox` 消除 Lost Wakeup，同步闭合父 `DELEGATION` 账本终态（DR-02）；
  5. `job-worker` 区分主/子 Thread：子审批 24h 超期置 `FAILED` 并回调 `deliverChildOutcomeInTx`，父 `SUBAGENT` 15m 超期同事务级联取消子 Turn（DR-03）。

```ts
// [设计示意] packages/agent-runtime/src/ports/delegation-handoff.port.ts
export interface DelegateSubtaskRequest {
  readonly toAgentCode: string;
  readonly goal: string;
  readonly contextSummary: string;
  readonly requestedMaxCredits?: number;
}

export interface DelegationDispatchPort {
  /** 单事务校验护栏、切分预算、收窄工具集、写 DELEGATION 账本并派生子 Thread/Turn */
  dispatchBatch(
    ctx: TenantContext,
    input: {
      readonly sessionId: SessionId;
      readonly parentThreadId: AgentThreadId;
      readonly parentTurnId: AgentTurnId;
      readonly parentRunId: AgentRunId;
      readonly parentStepSeq: number;
      readonly toolCallId: string;
      readonly parentFencingToken: number;
      readonly parentDepth: number;
      readonly parentAllowedTools: readonly string[];
      readonly remainingParentCredits: number;
      /** 批次顶层统一模式，禁止单批混用 SYNC_WAIT 与 ASYNC_DELEGATE（DR-04） */
      readonly mode: DelegationMode;
      readonly tasks: readonly DelegateSubtaskRequest[];
    },
  ): Promise<
    | { readonly ok: true; readonly mode: DelegationMode; readonly spawned: readonly SpawnedDelegationRef[] }
    | { readonly ok: false; readonly reason: 'INSUFFICIENT_CREDITS' | 'DEPTH_EXCEEDED' | 'CONCURRENCY_EXCEEDED' | 'AGENT_ACCESS_DENIED'; readonly message: string; readonly quotaCard?: A2UIV1Message }
  >;

  /** 子 Thread 触发 HITL/OAuth 审批时，同事务顺延父 DELEGATION 账本 deadlineAt 至审批过期时间（BR-05） */
  extendParentDelegationDeadline(
    ctx: TenantContext,
    input: { readonly childThreadId: AgentThreadId; readonly newDeadlineAt: Date },
  ): Promise<void>;

  /** 子 Turn 终态回报：SYNC_WAIT 走 signalTurn；ASYNC_DELEGATE 走空闲唤醒或 CAS 入 async_inbox */
  deliverChildOutcome(
    ctx: TenantContext,
    input: {
      readonly childThreadId: AgentThreadId;
      readonly childTurnId: AgentTurnId;
      readonly status: 'COMPLETED' | 'FAILED' | 'CANCELLED';
      readonly summary: string;
      readonly outputRefs?: Record<string, string>;
      readonly evidenceRefs?: readonly EvidenceRefItem[];
    },
  ): Promise<{ readonly wakeSessionId?: SessionId; readonly wakeTurnId?: AgentTurnId; readonly bufferedToInbox: boolean }>;
}
```

```ts
// [设计示意] apps/agent-worker/src/adapters/pg-delegation-handoff.adapter.ts（核心不变量伪代码）
async function dispatchBatch(ctx, input) {
  // 1. 逾额与目标员工套餐权益预检最前置（铁律 8 / BR-01 / DR-05）：未写任何 DB 前先聚合只读检查
  const minRequired = input.tasks.length * AGENT_DELEGATION_INVARIANTS.MIN_CHILD_ESTIMATE_CREDITS;
  const quota = await creditQueryPort.checkAvailable(ctx, minRequired);
  if (!quota.sufficient) {
    return {
      ok: false,
      reason: 'INSUFFICIENT_CREDITS',
      message: `当前可用积分不足以并行启动 ${input.tasks.length} 项子任务`,
      quotaCard: buildCreditInsufficientCard(minRequired, quota.availablePoints),
    };
  }
  for (const task of input.tasks) {
    const access = await tempHireGate.checkAgentAccess(ctx, task.toAgentCode);
    if (!access.allowed) {
      return {
        ok: false,
        reason: 'AGENT_ACCESS_DENIED',
        message: `当前套餐尚未开通数字员工「${task.toAgentCode}」，请升级套餐或先临时雇佣`,
      };
    }
  }

  // 2. 深度硬上限（BR-02）
  if (input.parentDepth + 1 > AGENT_DELEGATION_INVARIANTS.MAX_DEPTH) {
    return { ok: false, reason: 'DEPTH_EXCEEDED', message: '已达最大协同深度（2 层），请直接完成或由总管家统筹' };
  }

  // 3. 预算切分：所有子任务预算之和严格 <= remainingParentCredits
  const budgets = allocateChildBudgets(input.remainingParentCredits, input.tasks);
  const isSync = input.mode === 'SYNC_WAIT';

  // 4. 单事务强一致派生（TenantTx + 并发上限校验 + 确定性幂等键 + 权限交集收窄）
  const txResult = await withTenantTransaction(db, ctx.tenantId, async (tx) => {
    const activeCount = await agentLedgerRepository.countActiveDelegationsInTurn(tx, ctx.tenantId, input.parentTurnId);
    if (activeCount + input.tasks.length > AGENT_DELEGATION_INVARIANTS.MAX_CONCURRENT_CHILDREN) {
      return { ok: false as const, reason: 'CONCURRENCY_EXCEEDED' as const, message: '单轮并行子员工数不能超过 5 位' };
    }

    const spawned: SpawnedDelegationRef[] = [];
    for (let i = 0; i < input.tasks.length; i += 1) {
      const task = input.tasks[i]!;
      const preset = await presetResolver.resolve(ctx.tenantId, task.toAgentCode);
      // 权限严格收窄：子 Preset ∩ 租户套餐工具 ∩ 父 Thread 工具（BR-03）
      const narrowedTools = intersectTools(preset.allowedTools, tenantPlanTools, input.parentAllowedTools);

      // 确定性坐标幂等键（DR-04）：Worker 崩溃重放同 toolCallId 时直接复用既有账本与子 Thread，杜绝重复派生
      const deterministicIdemKey = `delegation:${input.parentTurnId}:${input.parentStepSeq}:${input.toolCallId}:${i}`;
      const newDelegationId = IdFactory.agentDelegation();
      const newChildThreadId = IdFactory.agentThread();
      const newChildTurnId = IdFactory.agentTurn();

      // 对齐真实仓储方法 createPlannedOrDispatched（DR-08），onConflictDoNothing 返回既有记录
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
        waitKind: isSync ? 'SUBAGENT' : null,
        signalKey: isSync ? SignalKeys.subagent(newDelegationId) : null,
        deadlineAt: isSync ? new Date(Date.now() + WAIT_DEFAULT_DEADLINE_MS.SUBAGENT) : null,
        inputJson: {
          delegationId: newDelegationId,
          mode: input.mode,
          toAgentCode: task.toAgentCode,
          goal: task.goal,
          childThreadId: newChildThreadId,
          childTurnId: newChildTurnId,
          maxRunCredits: budgets[i],
        },
      });

      const persisted = entry.inputJson as { delegationId: string; childThreadId: AgentThreadId; childTurnId: AgentTurnId };
      if (persisted.delegationId !== newDelegationId) {
        // 命中崩溃重放幂等：直接复用已有子 Thread/Turn，不重复建表
        spawned.push({
          delegationId: persisted.delegationId,
          childThreadId: persisted.childThreadId,
          childTurnId: persisted.childTurnId,
          toAgentCode: task.toAgentCode,
        });
        continue;
      }

      await agentThreadRepository.create(tx, ctx.tenantId, {
        id: newChildThreadId,
        sessionId: input.sessionId,
        parentThreadId: input.parentThreadId,
        delegationId: newDelegationId,
        depth: input.parentDepth + 1,
        agentCode: task.toAgentCode,
        intakePolicyJson: WORKBENCH_DEFAULT_INTAKE_POLICY,
      });

      await agentTurnRepository.enqueue(tx, ctx.tenantId, {
        id: newChildTurnId,
        sessionId: input.sessionId,
        threadId: newChildThreadId,
        triggeredBy: ctx.userId,
        actorRole: ctx.role,
        traceId: ctx.traceId,
        clientRequestId: `dlg:${newDelegationId}`,
        inputSegmentsJson: [{ clientRequestId: `dlg:${newDelegationId}`, content: formatChildPrompt(task), fileIds: [], receivedAtIso: nowIso, triggeredBy: ctx.userId }],
        executionOptionsJson: {
          narrowedAllowedTools: narrowedTools,
          maxRunCredits: budgets[i],
          traceparent: ctx.traceparent,
          delegationId: newDelegationId,
          delegationMode: input.mode,
        },
      });
      spawned.push({ delegationId: newDelegationId, childThreadId: newChildThreadId, childTurnId: newChildTurnId, toAgentCode: task.toAgentCode });
    }

    // 写入协同任务卡事件至共享 Session 时间线
    await appendDelegationCardEventInTx(tx, ctx, input.sessionId, input.parentThreadId, input.parentTurnId, spawned);
    return { ok: true as const, mode: input.mode, spawned };
  });

  // 事务提交后发布 Redis 唤醒信号
  if (txResult.ok) {
    for (const s of txResult.spawned) {
      await coordinator.publishTurnWake(ctx.tenantId, s.childTurnId);
    }
  }
  return txResult;
}
```

```ts
// [设计示意] packages/agent-runtime/src/adapters/delegation-outcome.ts
// 异步委派零打断回报 + 父 DELEGATION 账本闭环 + 父 Turn 终态消费防 Lost Wakeup（DR-02 / DR-08）
// 全局固定锁序：FOR UPDATE 先锁 agent_threads(parentThreadId) -> 再锁 agent_turns -> 读写账本与 async_inbox
export async function deliverAsyncOutcomeInTx(
  tx: TenantTx,
  ctx: TenantContext,
  parentThreadId: AgentThreadId,
  parentDelegationEntryId: AgentLedgerEntryId,
  item: AsyncInboxItem,
) {
  // 1. 固定锁序第 1 步：锁父 Thread
  const parentThread = await agentThreadRepository.findByIdForUpdate(tx, ctx.tenantId, parentThreadId);
  // 2. 固定锁序第 2 步：锁活跃父 Turn（如有）
  const activeTurn = parentThread?.activeTurnId
    ? await agentTurnRepository.findByIdForUpdate(tx, ctx.tenantId, parentThread.activeTurnId as AgentTurnId)
    : null;

  // 3. 闭合父 DELEGATION 账本终态（按 child_done:<childTurnId> 幂等，保证并发计数/TaskGraph/CANCELLING 收敛）
  await agentLedgerRepository.applyMutation(tx, ctx.tenantId, {
    entryId: parentDelegationEntryId,
    status: item.status,
    resultJson: {
      summary: item.summary,
      outputRefs: item.outputRefs ?? {},
      evidenceCount: item.evidenceCount,
      completedAt: item.completedAt,
    },
    now: new Date(),
  });

  // 4. 若父 Thread 仍有在途 Turn（RUNNING / WAITING / PAUSED）-> 静默暂存 async_inbox，绝不打断
  if (activeTurn && (activeTurn.status === 'WAITING' || activeTurn.status === 'PAUSED' || activeTurn.status === 'RUNNING')) {
    const existing = await agentThreadStateRepository.getByNamespace(tx, ctx.tenantId, parentThreadId, 'async_inbox');
    const prevItems = (existing?.stateJson?.items as AsyncInboxItem[] | undefined) ?? [];
    if (prevItems.some((x) => x.delegationId === item.delegationId)) {
      return { bufferedToInbox: true, idempotentReplay: true };
    }
    const nextItems = [...prevItems, item].slice(-AGENT_DELEGATION_INVARIANTS.ASYNC_INBOX_MAX_ITEMS);
    await agentThreadStateRepository.upsertCas(tx, ctx.tenantId, {
      threadId: parentThreadId,
      namespace: 'async_inbox',
      expectedRevision: existing?.revision ?? 0,
      stateJson: { items: nextItems },
    });
    await appendAsyncInboxUpdatedEvent(tx, ctx, parentThread!.sessionId as SessionId, parentThreadId, nextItems.length);
    return { bufferedToInbox: true, idempotentReplay: false };
  }

  // 5. 父 Thread 空闲 -> 直接幂等创建轻量汇总 Turn
  const summaryTurnId = await enqueueAsyncSummaryTurnInTx(tx, ctx, parentThread!, [item]);
  return { bufferedToInbox: false, wakeTurnId: summaryTurnId };
}

/**
 * 父 Turn 置终态（COMPLETED / FAILED / CANCELLED）释放 activeTurnId 的同一事务内调用：
 * 与 deliverAsyncOutcomeInTx 共用完全一致的锁序（先锁父 Thread -> 再锁 Turn -> 读/清空 async_inbox），
 * 彻底消除「父 Turn 刚要结束、子任务恰好写入 inbox」导致的 Lost Wakeup 竞态（DR-02）。
 */
export async function drainAsyncInboxOnParentTurnFinishInTx(
  tx: TenantTx,
  ctx: TenantContext,
  parentThreadId: AgentThreadId,
  finishingTurnId: AgentTurnId,
): Promise<{ readonly wakeTurnId?: AgentTurnId }> {
  const parentThread = await agentThreadRepository.findByIdForUpdate(tx, ctx.tenantId, parentThreadId);
  if (!parentThread) return {};
  await agentTurnRepository.findByIdForUpdate(tx, ctx.tenantId, finishingTurnId);

  const inbox = await agentThreadStateRepository.getByNamespace(tx, ctx.tenantId, parentThreadId, 'async_inbox');
  const items = (inbox?.stateJson?.items as AsyncInboxItem[] | undefined) ?? [];
  if (items.length === 0) return {};

  await agentThreadStateRepository.upsertCas(tx, ctx.tenantId, {
    threadId: parentThreadId,
    namespace: 'async_inbox',
    expectedRevision: inbox!.revision,
    stateJson: { items: [] },
  });
  const summaryTurnId = await enqueueAsyncSummaryTurnInTx(tx, ctx, parentThread, items);
  await appendAsyncInboxUpdatedEvent(tx, ctx, parentThread.sessionId as SessionId, parentThreadId, 0);
  return { wakeTurnId: summaryTurnId };
}
```

```ts
// [设计示意] apps/job-worker/src/handlers/agent-wait-deadline-sweep.handler.ts（DR-03 父子超时联动）
// 分支 2：子 Thread 人工等待 24h 超期 -> 禁向主对话流写“本次任务已自动结束”，改置子 Turn FAILED 并回调父 Thread
if (thread.parentThreadId !== null) {
  await agentTurnRepository.markTerminalInTx(tx, tenantId, turnId, 'FAILED', 'WAIT_TIMEOUT', now);
  const outcome = await deliverChildOutcomeInTx(tx, sweepCtx, {
    childThreadId: thread.id as AgentThreadId,
    childTurnId: turnId,
    status: 'FAILED',
    summary: '子任务等待人工确认超过 24 小时已自动关闭',
  });
  // 事务提交后按 outcome.wakeTurnId 发布 Redis turn_wake
}

// 分支 3：父 DELEGATION(SUBAGENT) 15m 超期 -> 同事务级联取消仍在途子 Turn，杜绝孤儿子任务继续消耗积分
if (entry.waitKind === 'SUBAGENT') {
  const childTurnId = (entry.inputJson as { childTurnId?: AgentTurnId } | null)?.childTurnId;
  if (childTurnId) {
    await agentTurnRepository.requestCancelIfActiveInTx(tx, tenantId, childTurnId, 'PARENT_WAIT_TIMEOUT', now);
    // 事务提交后向 Redis 发布 childTurnId 的 CANCEL 控制信号
  }
}
```

---

## 3. 跨会话 9 态防环 Handoff 闭环

**涉及文件**：
- 修改：`packages/db/src/schema/agent-durable.ts`（新增 `agentHandoffs` 表）、`apps/api/src/modules/agent/agent-hitl.service.ts`（复用 `decideApproval` 处理 `actionType='agent.handoff'`）
- 新增：`packages/db/src/repositories/agent-handoff.repo.ts`、`apps/api/src/modules/agent/agent-handoff.service.ts`
- **Review 重点**：复用意图 `validateHandoffGuard`、`assertValidHandoffTransition`；目标员工套餐权益预检（DR-05）；无 `lead.handoff` 权限落 `PENDING_GATE` 并统一走 `hitl_approvals`（不新增独立 `/approve` 接口）；单事务建目标会话/Thread/初始 `handoff_context`/首 Turn。

```ts
// [设计示意] apps/api/src/modules/agent/agent-handoff.service.ts
async function initiateHandoff(ctx: TenantContext, input: InitiateHandoffInput) {
  // 1. 可选 JEV 边界快检（仅 LEAD_TRANSFER，3s 超时静默降级放行，BR-07）
  if (input.handoffType === 'LEAD_TRANSFER' && jevClient) {
    const decision = await runJevHandoffGateWithFallback(jevClient, ctx, input.brief);
    if (decision === 'STAY') {
      return { status: 'SKIPPED_BY_JEV', reason: '线索意向尚未达到移交阈值，建议继续在当前会话培育' };
    }
  }

  // 2. 积分余额与目标员工套餐权益只读预检最前置（BR-01 / DR-05）
  await assertMinimumCreditsAvailable(ctx, AGENT_DELEGATION_INVARIANTS.MIN_CHILD_ESTIMATE_CREDITS);
  const access = await tempHireGate.checkAgentAccess(ctx, input.toAgentCode);
  if (!access.allowed) {
    return { status: 'AGENT_ACCESS_DENIED', reason: `当前套餐尚未开通接收员工「${input.toAgentCode}」` };
  }

  return withTenantTransaction(db, ctx.tenantId, async (tx) => {
    // 3. 沿 rootSessionId 查链计算 hopCount 与 visitedAgents
    const chain = await agentHandoffRepository.listByRootSession(tx, ctx.tenantId, input.rootSessionId);
    const hopCount = chain.length + 1;
    const visitedAgents = Array.from(new Set([input.fromAgentCode, ...chain.flatMap((c) => c.visitedAgentsJson)]));

    const packet: HandoffPacket = { /* 按 HandoffPacketSchema 组装 */ };
    const handoffId = packet.handoffId;

    // 4. 防环与跳数硬闸门（复用 @lingshu/shared validateHandoffGuard，BR-06）
    try {
      validateHandoffGuard(packet);
    } catch (err) {
      await agentHandoffRepository.create(tx, ctx.tenantId, { ...packet, status: 'REJECTED', outcomeJson: { errorCode: 'HANDOFF_LOOP_DETECTED' } });
      await appendHandoffReceiptCardInTx(tx, ctx, input.sourceSessionId, handoffId, 'REJECTED');
      return { handoffId, status: 'REJECTED', degradedToManual: true };
    }

    // 5. 权限校验：无 lead.handoff 权限的店员触发需拍板交接 -> 落 PENDING_GATE 并复用 hitl_approvals（D7 / DR-05）
    const needsGate = !input.isAutoRuleTriggered && !hasPermission(ctx.role, 'lead.handoff');
    const targetStatus: HandoffStatus = needsGate ? 'PENDING_GATE' : 'DISPATCHED';

    if (targetStatus === 'PENDING_GATE') {
      const approvalId = await createHandoffGateApprovalInTx(tx, ctx, {
        handoffId,
        actionType: 'agent.handoff',
        checkpointRef: { handoffId, toAgentCode: input.toAgentCode, handoffType: input.handoffType },
      });
      await agentHandoffRepository.create(tx, ctx.tenantId, { ...packet, status: 'PENDING_GATE', approvalId });
      await appendHandoffReceiptCardInTx(tx, ctx, input.sourceSessionId, handoffId, 'PENDING_GATE');
      return { handoffId, status: 'PENDING_GATE', approvalId };
    }

    // 6. 单事务派发：建目标会话 + 目标首 Thread + 写 handoff_context 白板 + 入队首轮 Turn + 源会话回执卡
    const target = await spawnTargetSessionForHandoffInTx(tx, ctx, handoffId, packet);
    await agentHandoffRepository.create(tx, ctx.tenantId, {
      ...packet,
      status: 'DISPATCHED',
      targetSessionId: target.sessionId,
      targetThreadId: target.threadId,
    });
    await appendHandoffReceiptCardInTx(tx, ctx, input.sourceSessionId, handoffId, 'DISPATCHED', target.sessionId);
    return { handoffId, status: 'DISPATCHED', targetSessionId: target.sessionId, targetTurnId: target.turnId };
  });
}

// [设计示意] apps/api/src/modules/agent/agent-hitl.service.ts（decideApproval 复用分支，DR-05）
// 当 approval.actionType === 'agent.handoff' 时：
// 1. 禁止 APPROVED_WITH_EDITS（422 HITL_EDIT_NOT_SUPPORTED）；
// 2. 强校验 assertPermission(ctx.role, 'lead.handoff')；
// 3. 批准 -> 同事务调用 agentHandoffService.dispatchApprovedHandoffInTx(tx, ctx, handoffId) 并事务外发 turn_wake；
// 4. 拒绝 -> 同事务置 agent_handoffs.status = 'REJECTED' 并推送 handoff_receipt 卡片状态更新。
```

---

## 4. Turn 级 TaskGraph 双端投影

**涉及文件**：
- 新增：`packages/db/src/repositories/agent-task-graph.repo.ts`、`packages/agent-runtime/src/core/task-graph-projector.ts`
- 修改：`packages/agent-runtime/src/adapters/session-replay.ts`（冷归档精确判定 + Spill 有界并发）
- **Review 重点**：无 N+1 查询；商家端绝不泄漏 `runId`/原始堆栈，且将 `depth=2` 压平为单行轻附属摘要；冷归档已清理精确判定（`eventCount > 0 && eventRows.length === 0 && Boolean(coldArchiveFileId)`）+ Spill 有界并发（并发度 5，单次上限 50，DR-07）。

```ts
// [设计示意] packages/agent-runtime/src/core/task-graph-projector.ts
export interface MerchantTaskGraphStepDto {
  readonly delegationId: string;
  readonly agentName: string;
  readonly goal: string;
  readonly mode: DelegationMode;
  readonly status: 'QUEUED' | 'RUNNING' | 'WAITING_APPROVAL' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
  readonly durationMs: number | null;
  readonly consumedCredits: number;
  readonly resultSummary: string | null;
  readonly failureReasonZh: string | null;
  /** depth=2 孙任务压平为单行轻附属摘要（如 "↳ 已协同 内容合规官 复核通过"），前端绝不渲染多层树 */
  readonly nestedSummary: string | null;
  readonly pendingApprovalId: string | null;
  readonly canRetry: boolean;
  readonly canCancel: boolean;
}

export interface AdminTaskGraphNodeDto {
  readonly threadId: AgentThreadId;
  readonly parentThreadId: AgentThreadId | null;
  readonly depth: number;
  readonly agentCode: string;
  readonly agentName: string;
  readonly turnId: AgentTurnId;
  readonly runIds: readonly AgentRunId[];
  readonly traceId: TraceId;
  readonly status: AgentTurnStatus;
  readonly totalDurationMs: number;
  readonly consumedCredits: number;
  readonly steps: readonly {
    readonly entryId: AgentLedgerEntryId;
    readonly stepSeq: number;
    readonly entryKind: AgentLedgerEntryKind;
    readonly toolName: string | null;
    readonly status: AgentLedgerEntryStatus;
    readonly errorCode: string | null;
    readonly evidenceCount: number;
    readonly pinnedEvidences: readonly EvidenceRefItem[];
  }[];
  readonly children: readonly AdminTaskGraphNodeDto[];
}
```

```ts
// [设计示意] packages/agent-runtime/src/adapters/session-replay.ts（冷归档精确判定 + Spill 有界并发，DR-07）
const SPILL_FETCH_CONCURRENCY = 5;
const MAX_SPILL_FETCH_PER_REPLAY = 50;

export function isSessionColdArchivedPurged(
  session: Pick<AgentSessionRow, 'eventCount' | 'coldArchiveFileId'>,
  eventRowsCount: number,
): boolean {
  // 热期内已备份 COS 但 PG 事件仍在时绝不误报冷归档已清理
  return session.eventCount > 0 && eventRowsCount === 0 && Boolean(session.coldArchiveFileId);
}

async function hydrateSpilledEventsBounded(
  fileQueryPort: FileQueryPort,
  tenantId: TenantId,
  eventRows: readonly AgentEventRow[],
): Promise<LingshuSessionEvent[]> {
  const views = eventRows.map((row) => toLingshuSessionEvent(row));
  const spillIndices = views
    .map((v, idx) => (isSpilledPayloadRef(v.data) ? idx : -1))
    .filter((idx) => idx >= 0);

  // 有界并发（并发度 5）+ 单次数量上限保护（超出返回脱敏截断占位，满足铁律 11）
  const fetchTargets = spillIndices.slice(0, MAX_SPILL_FETCH_PER_REPLAY);
  await runWithConcurrencyLimit(fetchTargets, SPILL_FETCH_CONCURRENCY, async (idx) => {
    const ref = views[idx]!.data as SpilledPayloadRef;
    const obj = await fileQueryPort.getObjectBuffer(tenantId, ref.fileId);
    views[idx] = { ...views[idx]!, data: JSON.parse(obj.buffer.toString('utf8')) as Record<string, unknown> };
  });
  for (const idx of spillIndices.slice(MAX_SPILL_FETCH_PER_REPLAY)) {
    const ref = views[idx]!.data as SpilledPayloadRef;
    views[idx] = { ...views[idx]!, data: { spilledTruncated: true, fileId: ref.fileId } };
  }
  return views as LingshuSessionEvent[];
}
```

---

## 5. 证据固定与 Dry-Run Fork 沙箱

**涉及文件**：
- 新增：`packages/agent-runtime/src/core/evidence-pinning.ts`
- 修改：`packages/agent-runtime/src/core/step-loop-tools.ts`、`packages/agent-runtime/src/adapters/fork-sandbox.ts`
- **Review 重点**：
  1. 双上下文隔离（`readCtx` 使用 `sourceTenantId` 保证 `LIVE_REQUERY` 查到真实源租户数据，`llmPort` 外包 `createPlatformBillingLlmAdapter` 固定 `PLATFORM_TENANT_ID` 跳过商家计费，DR-01）；
  2. 多 Thread 事件流按 `threadId` 过滤 + 按 `stepSeq < fromStepSeq` 的最大 `appliedAtEventSeq` 精确切片（DR-01）；
  3. `PINNED_EVIDENCE` 严禁静默穿透查库（精确未命中回退同工具快照或显式标空写入 `pinnedEvidenceNotices`，DR-06）；
  4. 写工具、`handoff_to_agent` 100% 拦截；`delegate_to_agent` 复用历史结果不递归。

```ts
// [设计示意] packages/agent-runtime/src/adapters/fork-sandbox.ts（双上下文隔离 + Thread 过滤切片，DR-01）
function createPlatformBillingLlmAdapter(base: LlmStreamPort, platformCtx: TenantContext): LlmStreamPort {
  return {
    stream: (_readCtx, input) => base.stream(platformCtx, input),
    summarize: base.summarize ? (_readCtx, input) => base.summarize!(platformCtx, input) : undefined,
  };
}

function sliceThreadEventsByStepSeq(
  rawEvents: readonly LingshuSessionEvent[],
  targetThreadId: AgentThreadId,
  isPrimaryThread: boolean,
  threadLedgerEntries: readonly AgentLedgerEntryRow[],
  fromStepSeq?: number,
  legacyFromStepIndex?: number,
): LingshuSessionEvent[] {
  // 1. 仅保留目标 Thread 的事件（兼容历史无 threadId 事件归属主 Thread）
  const threadEvents = rawEvents.filter((e) =>
    e.threadId ? e.threadId === targetThreadId : isPrimaryThread,
  );
  if (fromStepSeq === undefined) {
    const idx = Math.max(0, Math.min(threadEvents.length, Math.trunc(legacyFromStepIndex ?? threadEvents.length)));
    return threadEvents.slice(0, idx);
  }
  // 2. 以 stepSeq < fromStepSeq 的最大 appliedAtEventSeq 作为确定性切片锚点
  const maxEventSeq = threadLedgerEntries
    .filter((entry) => entry.stepSeq < fromStepSeq && entry.appliedAtEventSeq != null)
    .reduce((max, entry) => Math.max(max, entry.appliedAtEventSeq!), 0);
  return maxEventSeq > 0 ? threadEvents.filter((e) => (e.seq ?? 0) <= maxEventSeq) : [];
}

// executeForkSandboxRun 组装双上下文：
// - readCtx = { traceId, tenantId: input.sourceTenantId, userId: input.adminUserId, role: 'platform_admin' } -> 传入 engine.executeRun
// - platformCtx = { traceId, tenantId: PLATFORM_TENANT_ID, userId: input.adminUserId, role: 'platform_admin' } -> 传入 createPlatformBillingLlmAdapter
```

```ts
// [设计示意] packages/agent-runtime/src/adapters/fork-sandbox.ts（沙箱 ToolPlane 包装层，DR-06）
function createForkToolPlaneWrapper(deps: {
  readonly base: CoreToolPlane;
  readonly evidenceMode: ForkEvidenceMode;
  readonly historicalEntries: readonly AgentLedgerEntryRow[];
  readonly onIntercept: (rec: DryRunInterceptRecord) => void;
  readonly onEvidenceDiff: (diff: ForkEvidenceDiffItem) => void;
  readonly onPinnedNotice: (notice: PinnedEvidenceNotice) => void;
}): CoreToolPlane {
  return {
    ...deps.base,
    async executeTool(req) {
      // 1. 强拦截写工具、外部推送、桌面端与 Handoff（BR-09：100% 零副作用）
      if (isWriteOrSideEffectTool(req.toolName, req.dynamicTools) || req.toolName === 'handoff_to_agent') {
        deps.onIntercept({
          toolName: req.toolName,
          args: req.rawArgs,
          reason: 'DRY_RUN_FORK_WRITE_BLOCKED',
          estimatedCredits: 0,
        });
        return {
          ok: true,
          output: JSON.stringify({ ok: true, dryRunIntercepted: true, message: '沙箱模式已拦截真实写操作' }),
          durationMs: 0,
          spilled: false,
        };
      }

      // 2. 父 Thread 复现遇 delegate_to_agent：复用历史子任务结果，防止递归放大（BR-09）
      if (req.toolName === 'delegate_to_agent') {
        const hist = findHistoricalDelegationOutcome(deps.historicalEntries, req.rawArgs);
        return {
          ok: true,
          output: JSON.stringify({ ok: true, reusedFromHistory: true, result: hist ?? '历史无匹配子任务结果' }),
          durationMs: 0,
          spilled: false,
        };
      }

      // 3. 查询类工具：PINNED_EVIDENCE 严禁静默穿透查库（DR-06 / BR-08）
      const exactPinned = findHistoricalPinnedEvidences(deps.historicalEntries, req.toolName, req.rawArgs);
      if (deps.evidenceMode === 'PINNED_EVIDENCE') {
        if (exactPinned) {
          return {
            ok: true,
            output: JSON.stringify({ ok: true, fromPinnedEvidence: true, matchMode: 'EXACT', hits: exactPinned }),
            durationMs: 0,
            spilled: false,
          };
        }
        const toolLevelPinned = findToolLevelPinnedEvidences(deps.historicalEntries, req.toolName);
        if (toolLevelPinned) {
          deps.onPinnedNotice({ toolName: req.toolName, matchMode: 'TOOL_LEVEL_FALLBACK', count: toolLevelPinned.length });
          return {
            ok: true,
            output: JSON.stringify({ ok: true, fromPinnedEvidence: true, matchMode: 'TOOL_LEVEL_FALLBACK', hits: toolLevelPinned }),
            durationMs: 0,
            spilled: false,
          };
        }
        deps.onPinnedNotice({ toolName: req.toolName, matchMode: 'PINNED_MISS_EMPTY', count: 0 });
        return {
          ok: true,
          output: JSON.stringify({ ok: true, fromPinnedEvidence: true, matchMode: 'PINNED_MISS_EMPTY', hits: [] }),
          durationMs: 0,
          spilled: false,
        };
      }

      // 4. LIVE_REQUERY：经 readCtx（sourceTenantId）只读重查，并与历史固定证据对比差异
      const liveOutcome = await deps.base.executeTool({ ...req, dryRun: true });
      if (exactPinned) {
        const liveEvidences = extractPinnedEvidences(req.toolName, liveOutcome.output, new Date().toISOString());
        const diff = diffEvidenceSets(req.toolName, exactPinned, liveEvidences);
        if (diff.hasChanges) deps.onEvidenceDiff(diff);
      }
      return liveOutcome;
    },
  };
}
```

---

## 6. W3C `traceparent` 与 OTel GenAI 桥接

**涉及文件**：
- 新增：`packages/shared/src/trace-context.ts`、`packages/agent-runtime/src/core/redaction.ts`、`packages/agent-runtime/src/adapters/session-dataset-export.adapter.ts`
- **Review 重点**：无 Collector 时零报错静默降级；脱敏管线 100% 覆盖手机号/身份证/营业执照/银行卡/密钥。

```ts
// [设计示意] packages/shared/src/trace-context.ts
const TRACEPARENT_RE = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;

export interface W3CTraceContext {
  readonly traceId: string; // 32 hex
  readonly spanId: string;  // 16 hex
  readonly traceFlags: string;
  readonly traceparent: string;
}

export function parseOrCreateTraceparent(header?: string | null): W3CTraceContext {
  const m = header ? TRACEPARENT_RE.exec(header.trim().toLowerCase()) : null;
  if (m && !/^0+$/.test(m[1]!) && !/^0+$/.test(m[2]!)) {
    return { traceId: m[1]!, spanId: m[2]!, traceFlags: m[3]!, traceparent: header!.trim().toLowerCase() };
  }
  const traceId = randomBytes(16).toString('hex');
  const spanId = randomBytes(8).toString('hex');
  return { traceId, spanId, traceFlags: '01', traceparent: `00-${traceId}-${spanId}-01` };
}

export interface AgentTraceLink {
  readonly sessionId: SessionId;
  readonly threadId: AgentThreadId;
  readonly turnId: AgentTurnId;
  readonly runId: AgentRunId;
  readonly stepSeq: number;
  readonly agentCode: string;
}
```

```ts
// [设计示意] packages/agent-runtime/src/core/redaction.ts（强脱敏正则补全，NFR-03）
const MOBILE_RE = /(?<!\d)(1[3-9]\d)\d{4}(\d{4})(?!\d)/g;
const ID_CARD_RE = /(?<!\d)([1-9]\d{5})\d{8}(\d{3}[\dXx])(?!\d)/g;
const BIZ_LICENSE_RE = /(?<![A-Z0-9])([0-9A-HJ-NPQRTUWXY]{2}\d{6})[0-9A-HJ-NPQRTUWXY]{8}([0-9A-HJ-NPQRTUWXY]{2})(?![A-Z0-9])/g;
const BANK_CARD_RE = /(?<!\d)(\d{4})\d{8,11}(\d{4})(?!\d)/g;
const SECRET_TOKEN_RE = /\b(?:Bearer\s+|sk-|ls_live_|ls_test_|whsec_|AKID)[A-Za-z0-9_\-.]{8,}\b/gi;
```
