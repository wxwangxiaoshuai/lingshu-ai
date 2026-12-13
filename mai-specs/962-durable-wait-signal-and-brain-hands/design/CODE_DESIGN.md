# 962 供评审的代码设计附录（CODE_DESIGN）

> 关联主文档：[TECH_DESIGN.md](./TECH_DESIGN.md) | 需求来源：[PRD.md](../spec/PRD.md) | 代码基线：`main@264bcdd`
>
> **状态声明**：本文档所有代码片段均为**设计示意（Design Sketch）**，尚未写入生产源码、未运行编译或测试；仅用于架构与正确性评审（for review check）。外围路由样板、导入列表与日志字段已精简，核心不变量、锁序、幂等与异常处理均完整展开。

---

## 1. 迁移 DDL 与 `packages/shared` 契约

### 1.1 迁移 DDL（拟新增：`packages/db/migrations/0023_durable_wait_signal_and_control.sql`）

```sql
-- 0023: 统一 Wait/Signal 幂等键、NEEDS_RECONCILE 超时索引与业务单据 turn_id 联动
-- 严禁物理外键 DDL；所有逻辑外键必建复合索引；全列带中文 COMMENT

-- 1) agent_ledger_entries：新增信号幂等键数组 + wait_kind 枚举校验 + 扩展 deadline 部分索引
ALTER TABLE agent_ledger_entries
  ADD COLUMN IF NOT EXISTS signal_idem_keys_json JSONB NOT NULL DEFAULT '[]'::jsonb;

COMMENT ON COLUMN agent_ledger_entries.signal_idem_keys_json IS
  '已消费的外部信号幂等键列表（JSON 字符串数组），按 (tenant_id, ledger_entry_id, idempotency_key) 校验幂等，支持 RETRY 复用原 executionId 后再次合法接收新信号';

ALTER TABLE agent_ledger_entries
  DROP CONSTRAINT IF EXISTS chk_agent_ledger_wait_kind;
ALTER TABLE agent_ledger_entries
  ADD CONSTRAINT chk_agent_ledger_wait_kind CHECK (
    wait_kind IS NULL OR wait_kind IN (
      'HITL_APPROVAL',
      'OAUTH_AUTH',
      'ASYNC_TOOL_HANDS',
      'SUBAGENT',
      'MANUAL_RECONCILE',
      'TIMER'
    )
  );

DROP INDEX IF EXISTS idx_agent_ledger_deadline;
CREATE INDEX idx_agent_ledger_deadline
  ON agent_ledger_entries (deadline_at)
  WHERE status IN ('WAITING', 'NEEDS_RECONCILE') AND deadline_at IS NOT NULL;

-- 2) agent_turns：移除 963 过渡列 resume_payload_json（退出条件达成）
ALTER TABLE agent_turns
  DROP COLUMN IF EXISTS resume_payload_json;

-- 3) hitl_approvals：新增 turn_id 逻辑外键并移除旧 resume_run_id
ALTER TABLE hitl_approvals
  ADD COLUMN IF NOT EXISTS turn_id TEXT;
COMMENT ON COLUMN hitl_approvals.turn_id IS
  '关联 Durable Turn ID（逻辑外键，用于取消 Turn 时单事务精确收敛挂起审批单）';
ALTER TABLE hitl_approvals
  DROP COLUMN IF EXISTS resume_run_id;
CREATE INDEX IF NOT EXISTS idx_hitl_approvals_tenant_turn
  ON hitl_approvals (tenant_id, turn_id)
  WHERE turn_id IS NOT NULL;

-- 4) connector_auth_requests（真实表名，对应 PRD capability_auth_requests）
ALTER TABLE connector_auth_requests
  ADD COLUMN IF NOT EXISTS turn_id TEXT;
COMMENT ON COLUMN connector_auth_requests.turn_id IS
  '关联 Durable Turn ID（逻辑外键，用于取消 Turn 时单事务精确过期挂起授权单）';
ALTER TABLE connector_auth_requests
  DROP COLUMN IF EXISTS resume_run_id;
CREATE INDEX IF NOT EXISTS idx_conn_auth_req_tenant_turn
  ON connector_auth_requests (tenant_id, turn_id)
  WHERE turn_id IS NOT NULL;
```

### 1.2 Shared 契约扩展（拟修改：`packages/shared/src/agent-durable.ts`、`a2ui-actions.ts`、`a2ui-catalog.ts`）

```ts
// packages/shared/src/agent-durable.ts（设计示意）
export const AGENT_WAIT_KINDS = [
  'HITL_APPROVAL',
  'OAUTH_AUTH',
  'ASYNC_TOOL_HANDS',
  'SUBAGENT',
  'MANUAL_RECONCILE',
  'TIMER',
] as const;
export type WaitKind = (typeof AGENT_WAIT_KINDS)[number];
export const WaitKindSchema = z.enum(AGENT_WAIT_KINDS);

export const WAIT_DEFAULT_DEADLINE_MS = {
  HITL_APPROVAL: 24 * 60 * 60 * 1000,       // 24h
  OAUTH_AUTH: 24 * 60 * 60 * 1000,          // 24h
  MANUAL_RECONCILE: 72 * 60 * 60 * 1000,    // 72h
  ASYNC_TOOL_HANDS: 15 * 60 * 1000,         // 15m（工具可覆写）
  SUBAGENT: 15 * 60 * 1000,                 // 15m
  CANCEL_VERIFY_TIMEOUT_MS: 30 * 1000,      // 30s 无状态取消核实上限
} as const;

export const SignalKeys = {
  hitl: (approvalId: string) => `hitl:${approvalId}` as const,
  auth: (authRequestId: string) => `auth:${authRequestId}` as const,
  exec: (executionId: AgentLedgerEntryId) => `exec:${executionId}` as const,
  subagent: (delegationId: string) => `subagent:${delegationId}` as const,
  reconcile: (entryId: AgentLedgerEntryId) => `reconcile:${entryId}` as const,
  timer: (entryId: AgentLedgerEntryId) => `timer:${entryId}` as const,
} as const;

export const RECONCILE_DECISIONS = ['CONFIRMED_DONE', 'RETRY', 'ABORT'] as const;
export type ReconcileDecision = (typeof RECONCILE_DECISIONS)[number];
export const ReconcileDecisionSchema = z.enum(RECONCILE_DECISIONS);

export const PendingSteerItemSchema = z.object({
  steerId: z.string().min(1).max(64),
  text: z.string().min(1).max(4000),
  actorUserId: UserIdSchema,
  createdAt: z.string().datetime(),
});
export type PendingSteerItem = z.infer<typeof PendingSteerItemSchema>;

export const HANDS_EXECUTION_STATUSES = [
  'ACCEPTED',
  'RUNNING',
  'COMPLETED',
  'FAILED',
  'CANCELLED',
  'NOT_FOUND',
] as const;
export type HandsExecutionStatus = (typeof HANDS_EXECUTION_STATUSES)[number];

// packages/shared/src/agent.ts（962 扩展终态原因，与 turn-poller.ts#mapRunEndToTurnStatus 对齐）
export const AGENT_TURN_END_REASONS = [
  'COMPLETED',
  'USER_ABORTED',
  'ADMIN_KILLED',
  'BUDGET_EXCEEDED',
  'MAX_STEPS_EXCEEDED',
  'LOOP_DETECTED',
  'TOOL_FAILURE_CIRCUIT_OPEN',
  'MODEL_ERROR',
  'TIMEOUT',
  'INTERNAL_ERROR',
  'HITL_SUSPENDED',
  'AUTH_SUSPENDED',
  'TURN_PAUSED',      // 962 新增 -> 映射 TurnStatus 'PAUSED'
  'ASYNC_DISPATCHED', // 962 新增 -> 映射 TurnStatus 'WAITING'
  'TIMER_SCHEDULED',  // 962 新增 -> 映射 TurnStatus 'WAITING'
] as const;
```

```ts
// packages/shared/src/a2ui-actions.ts & a2ui-catalog.ts（设计示意）
export const A2UI_DIRECT_API_KEYS = [
  'compliance.rewrite',
  'compliance.check',
  'connector.oauth_start',
  'connector.complete_key',
  'connector.auth_cancel',
  'turn.reconcile_decide', // 962 新增：L4 异常核实三态裁决（严禁扩入 HITL_DECISION）
] as const;

export const ManualReconcileCardPropsSchema = z.object({
  entryId: AgentLedgerEntryIdSchema,
  turnId: AgentTurnIdSchema,
  toolDisplayName: z.string().min(1).max(80), // 中文可读名称，禁裸露英文 toolName
  summary: z.string().min(1).max(500),
  heldCreditPoints: z.number().int().nonnegative().optional(),
  deadlineAt: z.string().datetime(),
  personalOnly: z.boolean(),
  resolvedState: z.object({
    decision: z.enum(['CONFIRMED_DONE', 'RETRY', 'ABORT', 'EXPIRED']),
    decidedByName: z.string().max(64).optional(),
    decidedAt: z.string().datetime(),
    note: z.string().max(500).optional(),
  }).optional(),
});
```

- **审查关注点**：
  1. `idx_agent_ledger_deadline` 重建后是否同时满足 `WAITING` 与 `NEEDS_RECONCILE` 的到期扫描？
  2. `manual_reconcile` 卡片 Props 是否严格遵守无英文 `toolName`、无特权计费覆写字段、支持刷新回放 `resolvedState` 原地收敛？

---

## 2. 统一 `signalTurn()` 单事务防死锁唤醒引擎

> 拟新增：`packages/db/src/repositories/agent-signal.repo.ts`

```ts
export interface SignalTurnInput {
  readonly signalKey: string;
  readonly idempotencyKey: string;
  /** 目标账本态：正常完成 COMPLETED / 失败或超时 FAILED / 取消 CANCELLED / 重放 DISPATCHED(仅 RETRY) */
  readonly targetStatus: 'COMPLETED' | 'FAILED' | 'CANCELLED' | 'DISPATCHED';
  readonly resultJson?: Record<string, unknown> | null;
  readonly evidenceRefsJson?: Record<string, unknown> | null;
  /** RETRY 重放时清空等待元信息，避免重复被 Deadline 扫到 */
  readonly clearWaitMeta?: boolean;
  readonly now?: Date;
}

export interface SignalTurnResult {
  readonly applied: boolean;
  readonly idempotentReplay: boolean;
  readonly reason?: 'NOT_FOUND' | 'ALREADY_RESOLVED';
  readonly turnId?: AgentTurnId;
  readonly entryId?: AgentLedgerEntryId;
  readonly turnStatus?: AgentTurnStatus;
  /** 仅当事务内成功将 Turn 置 QUEUED 时为 true；调用方必须在事务提交后发布 Redis turn_wake */
  readonly shouldPublishWake: boolean;
}

export const agentSignalRepository = {
  /**
   * 统一信号唤醒原语（TenantTx，显式必填 tenantId）：
   * 固定锁序：先 FOR UPDATE agent_turns(turnId)，再 FOR UPDATE agent_ledger_entries(entryId)
   * 与控制面（Cancel/Pause/Resume）保持完全一致的锁序，彻底消除并发死锁（D2）。
   */
  async signalTurn(
    tx: TenantTx,
    tenantId: TenantId,
    input: SignalTurnInput,
  ): Promise<SignalTurnResult> {
    const scope = createTenantScope(tx, tenantId);
    const now = input.now ?? new Date();

    // Step 1: 轻查定位 entryId 与 turnId（命中 idx_agent_ledger_tenant_signal）
    const located = await scope
      .selectFrom(agentLedgerEntries, eq(agentLedgerEntries.signalKey, input.signalKey))
      .orderBy(desc(agentLedgerEntries.createdAt))
      .limit(1);
    const hint = located[0];
    if (!hint) {
      return { applied: false, idempotentReplay: false, reason: 'NOT_FOUND', shouldPublishWake: false };
    }

    // Step 2: 固定锁序 1 —— 先锁 Turn 行
    const lockedTurns = await scope
      .selectFrom(agentTurns, eq(agentTurns.id, hint.turnId))
      .for('update')
      .limit(1);
    const turn = lockedTurns[0];
    if (!turn) {
      return { applied: false, idempotentReplay: false, reason: 'NOT_FOUND', shouldPublishWake: false };
    }

    // Step 3: 固定锁序 2 —— 再锁 Ledger 行
    const lockedEntries = await scope
      .selectFrom(agentLedgerEntries, eq(agentLedgerEntries.id, hint.id))
      .for('update')
      .limit(1);
    const entry = lockedEntries[0];
    if (!entry) {
      return { applied: false, idempotentReplay: false, reason: 'NOT_FOUND', shouldPublishWake: false };
    }

    // Step 4: 按 (tenantId, ledgerEntryId, idempotencyKey) 校验幂等（支持 RETRY 后再收新信号）
    const consumedKeys = Array.isArray(entry.signalIdemKeysJson)
      ? (entry.signalIdemKeysJson as string[])
      : [];
    if (consumedKeys.includes(input.idempotencyKey)) {
      return {
        applied: false,
        idempotentReplay: true,
        turnId: turn.id as AgentTurnId,
        entryId: entry.id as AgentLedgerEntryId,
        turnStatus: turn.status,
        shouldPublishWake: false,
      };
    }

    if (entry.status !== 'WAITING' && entry.status !== 'NEEDS_RECONCILE') {
      return {
        applied: false,
        idempotentReplay: false,
        reason: 'ALREADY_RESOLVED',
        turnId: turn.id as AgentTurnId,
        entryId: entry.id as AgentLedgerEntryId,
        turnStatus: turn.status,
        shouldPublishWake: false,
      };
    }

    // Step 5: 推进账本状态并记录已消费幂等键
    const nextIdemKeys = [...consumedKeys, input.idempotencyKey];
    await scope.update(
      agentLedgerEntries,
      {
        status: input.targetStatus,
        signalIdemKeysJson: nextIdemKeys,
        ...(input.resultJson !== undefined ? { resultJson: input.resultJson } : {}),
        ...(input.evidenceRefsJson !== undefined ? { evidenceRefsJson: input.evidenceRefsJson } : {}),
        ...(input.clearWaitMeta ? { waitKind: null, signalKey: null, deadlineAt: null } : {}),
        updatedAt: now,
      },
      eq(agentLedgerEntries.id, entry.id),
    );

    // Step 6: 判定同 Turn 同 stepSeq 是否仍有未决等待项
    const pendingInStep = await scope.selectFrom(
      agentLedgerEntries,
      eq(agentLedgerEntries.turnId, turn.id),
      eq(agentLedgerEntries.stepSeq, entry.stepSeq),
      inArray(agentLedgerEntries.status, ['WAITING', 'NEEDS_RECONCILE']),
    );

    // 分支 A: Turn 处于 CANCELLING，检查全 Turn 是否已无任何在途 Hands/核实项 -> 自动收敛 CANCELLED
    if (turn.status === 'CANCELLING') {
      const remainingInTurn = await scope.selectFrom(
        agentLedgerEntries,
        eq(agentLedgerEntries.turnId, turn.id),
        inArray(agentLedgerEntries.status, ['DISPATCHED', 'WAITING', 'NEEDS_RECONCILE']),
      );
      if (remainingInTurn.length === 0) {
        await scope.update(
          agentTurns,
          { status: 'CANCELLED', leaseOwner: null, leaseExpiresAt: null, finishedAt: now, updatedAt: now },
          eq(agentTurns.id, turn.id),
        );
        return {
          applied: true,
          idempotentReplay: false,
          turnId: turn.id as AgentTurnId,
          entryId: entry.id as AgentLedgerEntryId,
          turnStatus: 'CANCELLED',
          shouldPublishWake: false,
        };
      }
      return {
        applied: true,
        idempotentReplay: false,
        turnId: turn.id as AgentTurnId,
        entryId: entry.id as AgentLedgerEntryId,
        turnStatus: 'CANCELLING',
        shouldPublishWake: false,
      };
    }

    // 分支 B: Turn 处于 PAUSED（BR-06）或仍有同批等待项 -> 仅入账，不唤醒
    if (turn.status !== 'WAITING' || turn.pausedAt !== null || turn.cancelRequestedAt !== null || pendingInStep.length > 0) {
      return {
        applied: true,
        idempotentReplay: false,
        turnId: turn.id as AgentTurnId,
        entryId: entry.id as AgentLedgerEntryId,
        turnStatus: turn.status,
        shouldPublishWake: false,
      };
    }

    // 分支 C: 同批所有必等项齐备且未暂停/取消 -> 原子置 QUEUED，返回唤醒标志
    await scope.update(
      agentTurns,
      {
        status: 'QUEUED',
        scheduledAt: now,
        leaseOwner: null,
        leaseExpiresAt: null,
        updatedAt: now,
      },
      eq(agentTurns.id, turn.id),
    );
    return {
      applied: true,
      idempotentReplay: false,
      turnId: turn.id as AgentTurnId,
      entryId: entry.id as AgentLedgerEntryId,
      turnStatus: 'QUEUED',
      shouldPublishWake: true,
    };
  },
};
```

- **审查关注点**：
  1. 若 10 个并发请求同时携带相同或不同 `idempotencyKey` 回调同一 `signalKey`，固定锁序是否保证严格串行、仅 1 次 `applied: true`、零死锁？
  2. `shouldPublishWake` 是否确保在 `withTenantTransaction` 提交成功后才发 Redis Pub/Sub（避免 Worker 抢先拉取尚未提交的事务）？

---

## 3. 原位 `toolCallId` 恢复与剩余工具闭合

> 拟修改：`packages/agent-runtime/src/core/step-loop-tools.ts`、`turn-recovery.ts`；拟删除：`resume-handler.ts`

### 3.1 挂起阶段（`step-loop-tools.ts` 核心改造）

```ts
// 遇到 HITL / OAuth / ASYNC_HANDS 挂起时的统一落账辅助（不再写假 tool/result，不再调用 closeDeferredCalls）
async function suspendToolWaitAndCommit(
  durableCtx: DurableStepContext,
  input: {
    readonly sessionId: SessionId;
    readonly runId: AgentRunId;
    readonly stepSeq: number;
    readonly tc: CoreToolCall;
    readonly entryId: AgentLedgerEntryId;
    readonly waitKind: WaitKind;
    readonly signalKey: string;
    readonly deadlineAt: Date;
    readonly billingHoldId?: string | null;
    readonly recoveryPolicy?: ToolRecoveryPolicy;
    /** 动态连接器工具持久化 { connectorId, rawToolName } 供跨 Worker 恢复期预加载；异步模型作业记录 modelAsyncJobId */
    readonly evidenceRefsJson?: Record<string, unknown> | null;
    readonly alreadyDispatched: boolean;
    readonly extraEvents: readonly NewDurableEvent[]; // 仅包含 A2UI 卡片与状态事件，绝不包含 tool/result
  },
): Promise<void> {
  const idemKey = `turn:${durableCtx.turnId}:tool:step:${input.stepSeq}:${input.tc.toolCallId}`;
  await durableCtx.durableStore.commitMilestone(durableCtx.ctx, {
    sessionId: input.sessionId,
    threadId: durableCtx.threadId,
    turnId: durableCtx.turnId,
    runId: input.runId,
    fencingToken: durableCtx.fencingToken,
    events: input.extraEvents,
    ledgerMutations: [
      input.alreadyDispatched
        ? {
            entryId: input.entryId,
            status: 'WAITING',
            waitKind: input.waitKind,
            signalKey: input.signalKey,
            deadlineAt: input.deadlineAt,
            ...(input.billingHoldId !== undefined ? { billingHoldId: input.billingHoldId } : {}),
            ...(input.evidenceRefsJson !== undefined ? { evidenceRefsJson: input.evidenceRefsJson } : {}),
          }
        : {
            entryId: input.entryId,
            create: {
              stepSeq: input.stepSeq,
              entryKind: 'TOOL_CALL',
              idempotencyKey: idemKey,
              status: 'WAITING',
              recoveryPolicy: input.recoveryPolicy ?? null,
              billingHoldId: input.billingHoldId ?? null,
              toolCallId: input.tc.toolCallId,
              toolName: input.tc.toolName,
              waitKind: input.waitKind,
              signalKey: input.signalKey,
              deadlineAt: input.deadlineAt,
              inputJson: normalizeToolArgs(input.tc.args),
              evidenceRefsJson: input.evidenceRefsJson ?? null,
            },
          },
    ],
  });
}
```

### 3.2 恢复阶段（`turn-recovery.ts` 信号应用 + 剩余工具闭合）

```ts
// 跨 Worker 恢复动态连接器工具预加载辅助（解决 P0-2：避免新 Worker runToolSession 为空触发 TOOL_NOT_FOUND）
async function ensureDynamicToolLoaded(
  deps: TurnRecoveryDeps,
  toolName: string,
  evidenceRefsJson: Record<string, unknown> | null,
  recoveredDynamicTools: Map<string, ToolSpec>,
): Promise<void> {
  if (deps.toolPlane.hasStaticTool(toolName) || recoveredDynamicTools.has(toolName)) return;
  const connectorId = typeof evidenceRefsJson?.connectorId === 'string' ? evidenceRefsJson.connectorId : null;
  const rawToolName = typeof evidenceRefsJson?.rawToolName === 'string' ? evidenceRefsJson.rawToolName : null;
  if (!connectorId || !rawToolName || !deps.capabilityProvider) return;

  const spec = await deps.capabilityProvider.resolveSingleTool(deps.ctx, connectorId, rawToolName);
  if (spec) {
    recoveredDynamicTools.set(spec.name, spec);
  }
}

// 在 runDeterministicTurnRecovery 步骤 2 中处理已收到信号但 appliedAtEventSeq IS NULL 的账本条目
async function applySignaledLedgerEntry(
  deps: TurnRecoveryDeps,
  entry: AgentLedgerEntryRow,
  lastEventSeq: number,
  recoveredDynamicTools: Map<string, ToolSpec>,
): Promise<
  | { readonly kind: 'APPLIED'; readonly events: readonly NewDurableEvent[] }
  | { readonly kind: 'SUSPEND'; readonly targetStatus: 'WAITING' }
  | { readonly kind: 'TERMINATE'; readonly targetStatus: 'COMPLETED' | 'CANCELLED'; readonly events: readonly NewDurableEvent[] }
> {
  const res = (entry.resultJson ?? {}) as Record<string, unknown>;
  const turnId = deps.turn.id as AgentTurnId;

  // 1) 会话准入级 HITL（agent.temp_hire，stepSeq === 0 且无 toolCallId）
  if (entry.stepSeq === 0 && entry.waitKind === 'HITL_APPROVAL' && !entry.toolCallId) {
    if (res.decision === 'REJECTED') {
      const evt: NewDurableEvent = {
        type: 'assistant/message',
        payload: { text: '已取消本次临时雇佣，本次任务已结束。' },
      };
      await commitApplied(deps, entry.id, [evt], 0);
      return { kind: 'TERMINATE', targetStatus: 'COMPLETED', events: [evt] };
    }
    // APPROVED：仅标记 appliedAtEventSeq，绝不写孤立 tool/result，随后正常进入 Step 1 推理
    await commitAppliedWithoutEvent(deps, entry.id, Math.max(1, lastEventSeq));
    return { kind: 'APPLIED', events: [] };
  }

  // 2) 工具级 HITL 审批回执
  if (entry.waitKind === 'HITL_APPROVAL' && entry.toolCallId) {
    if (res.decision === 'REJECTED') {
      const reason = typeof res.decisionReason === 'string' ? res.decisionReason.trim() : '';
      if (!reason) {
        // 971 静默收口策略：无原因拒绝直接收敛 Turn
        const evt: NewDurableEvent = {
          type: 'assistant/message',
          payload: { text: '已按你的决定取消该操作，本次任务已结束。' },
        };
        await commitApplied(deps, entry.id, [evt], 0);
        return { kind: 'TERMINATE', targetStatus: 'COMPLETED', events: [evt] };
      }
      const evt = buildToolResultEvent(
        entry,
        false,
        JSON.stringify({ ok: false, code: 'HITL_REJECTED', reason }),
      );
      await commitApplied(deps, entry.id, [evt], 0);
      return { kind: 'APPLIED', events: [evt] };
    }

    // APPROVED / APPROVED_WITH_EDITS：先预加载动态连接器工具，再以裁决人签注上下文与 effectiveArgs 执行工具
    await ensureDynamicToolLoaded(deps, entry.toolName ?? '', entry.evidenceRefsJson, recoveredDynamicTools);
    const outcome = await deps.toolPlane.executeTool({
      ctx: deps.ctx,
      sessionId: deps.turn.sessionId as SessionId,
      turnId, // P1-4：透传 turnId，确保二次挂起可关联落库 hitl_approvals.turn_id / connector_auth_requests.turn_id
      runId: deps.runId,
      agentCode: deps.agentCode,
      toolCallId: entry.toolCallId,
      toolName: entry.toolName ?? '',
      rawArgs: (res.effectiveArgs as Record<string, unknown>) ?? entry.inputJson ?? {},
      runSignal: deps.signal,
      dynamicTools: recoveredDynamicTools,
      executionId: entry.id as AgentLedgerEntryId,
      existingBillingHoldId: entry.billingHoldId ?? undefined,
      approvedHitlContext: {
        approvalId: String(res.approvalId ?? ''),
        decidedBy: String(res.decidedBy ?? ''),
        decidedByRole: String(res.decidedByRole ?? ''),
      },
    });
    // 若执行期间触发二次挂起（OAuth / 异步 Hands / 二次 HITL），落新 WAITING 账本并早退
    if (outcome.suspendedWait) {
      await commitSecondarySuspend(deps, entry, outcome.suspendedWait);
      return { kind: 'SUSPEND', targetStatus: 'WAITING' };
    }
    const evt = buildToolResultEvent(entry, outcome.ok, outcome.output, outcome.spillFileId);
    await commitApplied(deps, entry.id, [evt], 0);
    return { kind: 'APPLIED', events: [evt] };
  }

  // 3) OAuth 授权回执
  if (entry.waitKind === 'OAUTH_AUTH' && entry.toolCallId) {
    if (res.status === 'DENIED') {
      const evt = buildToolResultEvent(entry, false, JSON.stringify({ ok: false, code: 'AUTH_DENIED' }));
      await commitApplied(deps, entry.id, [evt], 0);
      return { kind: 'APPLIED', events: [evt] };
    }
    // AUTHORIZED：先预加载动态连接器工具，再完整重走 executeTool（含 turnId / HITL 评估 / 计费 / 执行）
    await ensureDynamicToolLoaded(deps, entry.toolName ?? '', entry.evidenceRefsJson, recoveredDynamicTools);
    const outcome = await deps.toolPlane.executeTool({
      ctx: deps.ctx,
      sessionId: deps.turn.sessionId as SessionId,
      turnId,
      runId: deps.runId,
      agentCode: deps.agentCode,
      toolCallId: entry.toolCallId,
      toolName: entry.toolName ?? '',
      rawArgs: entry.inputJson ?? {},
      runSignal: deps.signal,
      dynamicTools: recoveredDynamicTools,
      executionId: entry.id as AgentLedgerEntryId,
      existingBillingHoldId: entry.billingHoldId ?? undefined,
    });
    if (outcome.suspendedWait) {
      await commitSecondarySuspend(deps, entry, outcome.suspendedWait);
      return { kind: 'SUSPEND', targetStatus: 'WAITING' };
    }
    const evt = buildToolResultEvent(entry, outcome.ok, outcome.output, outcome.spillFileId);
    await commitApplied(deps, entry.id, [evt], 0);
    return { kind: 'APPLIED', events: [evt] };
  }

  // 4) ASYNC_TOOL_HANDS / SUBAGENT / MANUAL_RECONCILE(CONFIRMED_DONE|ABORT) / TIMER
  const evt = entry.toolCallId
    ? buildToolResultEvent(
        entry,
        res.ok !== false,
        typeof res.output === 'string' ? res.output : JSON.stringify(res),
      )
    : { type: 'system/timer_fired' as const, payload: { entryId: entry.id, ...res } };
  await commitApplied(deps, entry.id, [evt], 0);
  return { kind: 'APPLIED', events: [evt] };
}

// 步骤 3：recoverDispatchedToolCall 处理 RETRY 单次放行标记（解决 P0-1 死循环）
async function recoverDispatchedToolCall(
  deps: TurnRecoveryDeps,
  entry: AgentLedgerEntryRow,
  policy: ToolRecoveryPolicy,
  recoveredDynamicTools: Map<string, ToolSpec>,
): Promise<
  | { readonly kind: 'APPLIED'; readonly toolResultEvent: NewDurableEvent }
  | { readonly kind: 'SUSPENDED' }
> {
  const resultObj = (entry.resultJson ?? {}) as Record<string, unknown>;
  const isManualRetryApproved = resultObj.reconcileRetryApproved === true;

  if (isManualRetryApproved) {
    // 单次消费：在真正执行工具前清除放行标记，防止重放中途再次崩溃引发无限制自动重放
    await deps.durableStore.commitMilestone(deps.ctx, {
      sessionId: deps.turn.sessionId as SessionId,
      threadId: deps.turn.threadId as AgentThreadId,
      turnId: deps.turn.id as AgentTurnId,
      runId: deps.runId,
      fencingToken: deps.fencingToken,
      events: [],
      ledgerMutations: [
        {
          entryId: entry.id as AgentLedgerEntryId,
          status: 'DISPATCHED',
          resultJson: { ...resultObj, reconcileRetryApproved: false, retryConsumedAt: new Date().toISOString() },
        },
      ],
    });
  } else {
    // 未经人工 RETRY 授权时，按工具原分级策略执行 L4/L3 拦截与查证
    if (policy === 'MANUAL_RECONCILE') {
      return markNeedsReconcileWithCard(deps, entry, 'TOOL_DECLARED_MANUAL_RECONCILE');
    }
    if (policy === 'VERIFY_BEFORE_RETRY') {
      // 保留既有 verifyExecution 查证分支（COMPLETED -> commitHold / RUNNING -> WAITING / UNREACHABLE -> markNeedsReconcileWithCard）
    }
  }

  // 预加载动态连接器工具，复用原 executionId 与原 billingHoldId 重新执行（绝不二次预冻结）
  await ensureDynamicToolLoaded(deps, entry.toolName ?? '', entry.evidenceRefsJson, recoveredDynamicTools);
  const outcome = await deps.toolPlane.executeTool({
    ctx: deps.ctx,
    sessionId: deps.turn.sessionId as SessionId,
    turnId: deps.turn.id as AgentTurnId,
    runId: deps.runId,
    agentCode: deps.agentCode,
    toolCallId: entry.toolCallId ?? entry.id,
    toolName: entry.toolName ?? '',
    rawArgs: entry.inputJson ?? {},
    runSignal: deps.signal,
    dynamicTools: recoveredDynamicTools,
    executionId: entry.id as AgentLedgerEntryId,
    existingBillingHoldId: entry.billingHoldId ?? undefined,
  });
  // ... 提交 tool/result 与 bindAppliedToEventIndex（若再次挂起则落 WAITING）
}
```

- **同一步剩余未执行工具闭合（步骤 4.5）**：
  - 取当前最大 `stepSeq` 的 `LLM_STEP` 账本，读取 `toolCalls = extractToolCallsFromLlmResult(llmEntry.resultJson)`；
  - 过滤掉在本 `stepSeq` 中已存在 `appliedAtEventSeq !== null` 的 `toolCallId`（包括挂起前已完成的只读工具 `call_ro_1` 与刚恢复完成的 `call_wr_2`）；
  - 若 `remainingToolCalls.length > 0`（如 `call_3` 尚未执行），对不在静态 `toolPlane` 中的动态连接器工具按同 Turn 历史 `connector_load` 结果补齐装载进 `recoveredDynamicTools`，返回 `{ action: 'RESUME_PENDING_TOOLS', stepSeq, pendingToolCalls: remainingToolCalls, loopMessages, recoveredDynamicTools }`，由 `engine.ts` 合入 `pluginCtx.runToolSession` 并交 `step-loop.ts` 补齐 `call_3` 后再进入 `stepSeq + 1` 的 LLM 推理。

- **审查关注点**：
  1. `approvedHitlContext` 触发二次挂起（如审批通过后目标连接器 OAuth 过期）时，是否在原 `entry` 上直接复用或新挂起且不丢 `toolCallId`？
  2. `turn-poller.ts` 认领 `QUEUED` Turn 时，是否通过检查 `hasLedgerEntries || isTakeover || pausedAt || cancelRequestedAt` 统一进入 `runDeterministicTurnRecovery`？

---

## 4. 统一 Wait Deadline 守护任务

> 拟新增：`apps/job-worker/src/handlers/agent-wait-deadline-sweep.handler.ts`（取代并删除旧 `hitl-approval-expiry.handler.ts` 与 `capability-auth-expire.handler.ts`）

```ts
export function createAgentWaitDeadlineSweepJob(deps: {
  readonly db: LingShuDb;
  readonly redisLock: DistributedLockPort;
  readonly creditService: CreditHoldOpsPort;
  readonly coordinator: AgentWakePublisherPort;
  readonly logger: Logger;
}) {
  return async function runSweep(): Promise<{ processed: number; failed: number }> {
    const acquired = await deps.redisLock.tryAcquire('ls:sys:lock:agent_wait_deadline_sweep', 55_000);
    if (!acquired) return { processed: 0, failed: 0 };

    try {
      const now = new Date();
      // 1. 跨租户扫描到期账本（PlatformTx，命中 idx_agent_ledger_deadline，单批上限 200）
      const overdue = await withPlatformAdminTransaction(deps.db, (tx) =>
        agentLedgerRepository.listOverdueWaitEntriesPlatform(tx, now, 200),
      );

      let processed = 0;
      let failed = 0;
      for (const entry of overdue) {
        try {
          await handleSingleOverdueEntry(deps, entry, now);
          processed += 1;
        } catch (err) {
          failed += 1;
          deps.logger.error({ err, tenantId: entry.tenantId, entryId: entry.id, waitKind: entry.waitKind }, '到期等待项收口失败');
        }
      }
      return { processed, failed };
    } finally {
      await acquired.release().catch(() => {});
    }
  };
}

async function handleSingleOverdueEntry(deps, entry: AgentLedgerEntryRow, now: Date): Promise<void> {
  const tenantId = entry.tenantId as TenantId;
  const turnId = entry.turnId as AgentTurnId;

  // 预读 Turn 状态，判断是否为 CANCELLING 30s 核实超时
  const turnSnapshot = await withTenantTransaction(deps.db, tenantId, (tx) =>
    agentTurnRepository.findById(tx, tenantId, turnId),
  );
  if (!turnSnapshot) return;

  // 分支 1：CANCELLING 在途 Hands 30s 取消核实超时
  if (turnSnapshot.status === 'CANCELLING' && entry.waitKind === 'ASYNC_TOOL_HANDS') {
    const isHighRisk = entry.recoveryPolicy === 'VERIFY_BEFORE_RETRY' || entry.recoveryPolicy === 'MANUAL_RECONCILE';
    if (isHighRisk) {
      // 降级 NEEDS_RECONCILE（刷新 72h 核实期、保留 Hold、推 manual_reconcile A2UI 卡片）
      await withTenantTransaction(deps.db, tenantId, async (tx) => {
        await downgradeHandsEntryToReconcileInTx(tx, tenantId, turnId, entry, now);
      });
      return;
    }
    // L1/L2 可安全取消：先短事务原子抢占 CANCELLED（消除 TOCTOU 误释），提交成功后再事务外幂等释放 Hold
    const cancelRes = await withTenantTransaction(deps.db, tenantId, (tx) =>
      agentSignalRepository.signalTurn(tx, tenantId, {
        signalKey: entry.signalKey!,
        idempotencyKey: `cancel_timeout:${entry.id}`,
        targetStatus: 'CANCELLED',
        resultJson: { ok: false, errorCode: 'CANCEL_TIMEOUT_RELEASED' },
        now,
      }),
    );
    if (cancelRes.applied && entry.billingHoldId) {
      await releaseHoldWithFallbackLog(deps, tenantId, entry.billingHoldId, `cancel_timeout_release:${entry.id}`);
    }
    return;
  }

  // 分支 2：等人工类（HITL_APPROVAL / OAUTH_AUTH / MANUAL_RECONCILE）-> 先短事务抢占终态，再事务外释放 Hold（P1-1 / D6）
  if (
    entry.waitKind === 'HITL_APPROVAL' ||
    entry.waitKind === 'OAUTH_AUTH' ||
    entry.waitKind === 'MANUAL_RECONCILE'
  ) {
    // 事务内按 D2 锁序校验仍为 WAITING/NEEDS_RECONCILE 且 deadlineAt <= now；
    // 同步单据 EXPIRED 按幂等处理（容忍查询路径已顺手置 EXPIRED，P1-4）
    const expiredRes = await withTenantTransaction(deps.db, tenantId, (tx) =>
      expireHumanWaitDeterministicallyInTx(tx, tenantId, turnId, entry, now),
    );
    if (expiredRes.expired && expiredRes.billingHoldId) {
      await releaseHoldWithFallbackLog(deps, tenantId, expiredRes.billingHoldId, `wait_timeout_release:${entry.id}`);
    }
    return;
  }

  // 分支 3：等系统/异步类（ASYNC_TOOL_HANDS / SUBAGENT）-> 先短事务 signalTurn(TIMEOUT)，再事务外释放非自托管 Hold 并唤醒 LLM
  if (entry.waitKind === 'ASYNC_TOOL_HANDS' || entry.waitKind === 'SUBAGENT') {
    const res = await withTenantTransaction(deps.db, tenantId, (tx) =>
      agentSignalRepository.signalTurn(tx, tenantId, {
        signalKey: entry.signalKey!,
        idempotencyKey: `deadline_timeout:${entry.id}`,
        targetStatus: 'FAILED',
        resultJson: { ok: false, errorCode: 'WAIT_TIMEOUT', message: '异步任务等待超时' },
        now,
      }),
    );
    // model_async_jobs 自托管计费工具的 entry.billingHoldId 恒为 null，绝不会与 model-runtime 交叉释放（P1-2）
    if (res.applied && entry.billingHoldId) {
      await releaseHoldWithFallbackLog(deps, tenantId, entry.billingHoldId, `async_timeout_release:${entry.id}`);
    }
    if (res.shouldPublishWake) {
      await deps.coordinator.publishTurnWake(tenantId, turnId);
    }
    return;
  }

  // 分支 4：TIMER -> signalTurn(TIMER_FIRED) 唤醒 LLM
  if (entry.waitKind === 'TIMER') {
    const res = await withTenantTransaction(deps.db, tenantId, (tx) =>
      agentSignalRepository.signalTurn(tx, tenantId, {
        signalKey: entry.signalKey!,
        idempotencyKey: `timer_fired:${entry.id}`,
        targetStatus: 'COMPLETED',
        resultJson: { firedAt: now.toISOString() },
        now,
      }),
    );
    if (res.shouldPublishWake) {
      await deps.coordinator.publishTurnWake(tenantId, turnId);
    }
  }
}
```

- **审查关注点**：
  1. 「先短事务抢占终态 → 事务提交成功后再事务外释放 Hold」已全部分支对齐，彻底消除并发批准误释 Hold 的 TOCTOU 竞态；`releaseHoldWithFallbackLog` 捕获事务外释放偶发失败并记结构化错误日志，由 985 既有的 `CREDIT_HOLD_EXPIRY` 周期任务兜底回收。
  2. `expireHumanWaitDeterministicallyInTx` 更新 `hitl_approvals` / `connector_auth_requests` 为 `EXPIRED` 时按幂等处理，单据已为 `EXPIRED`（如被旧查询路径顺手置过期）时照常推进账本与 Turn 收口。

---

## 5. Brain–Hands 协议与 `model_async_jobs` 回调闭环

> 拟新增：`packages/agent-runtime/src/ports/hands-dispatch.port.ts`、`apps/agent-worker/src/adapters/model-async-hands.adapter.ts`；拟修改：`apps/job-worker/src/worker-app.ts`

```ts
// packages/agent-runtime/src/ports/hands-dispatch.port.ts（设计示意）
export interface HandsDispatchPort {
  readonly channel: 'MODEL_ASYNC' | 'DESKTOP_WSS' | 'EXTERNAL_WEBHOOK';
  dispatchExecution(ctx: TenantContext, req: {
    readonly executionId: AgentLedgerEntryId;
    readonly toolName: string;
    readonly args: Record<string, unknown>;
    readonly timeoutMs: number;
  }): Promise<{ readonly status: 'ACCEPTED'; readonly externalJobId?: string; readonly billingHoldId?: string | null }>;

  queryExecution(ctx: TenantContext, executionId: AgentLedgerEntryId): Promise<{
    readonly status: HandsExecutionStatus;
    readonly output?: string;
    readonly errorCode?: string;
    readonly evidenceRefs?: Record<string, unknown>;
  }>;

  cancelExecution(ctx: TenantContext, executionId: AgentLedgerEntryId, reason?: string): Promise<{
    readonly status: 'CANCELLED' | 'ALREADY_COMPLETED' | 'CANCELLING' | 'UNREACHABLE';
    readonly output?: string;
  }>;
}
```

```ts
// apps/job-worker/src/worker-app.ts：向 modelRuntime.client.asyncOps.completionRegistry 桥接 signalTurn（设计示意）
modelRuntime.client.asyncOps.completionRegistry.register('AGENT_HANDS_EXECUTION', async (doneEvent: ModelAsyncJobDoneEvent) => {
  const executionId = doneEvent.bizRefId as AgentLedgerEntryId;
  const tenantId = doneEvent.tenantId as TenantId;
  const signalKey = SignalKeys.exec(executionId);
  const idemKey = `model_job:${doneEvent.jobId}:${doneEvent.status}`;

  const isSuccess = doneEvent.status === 'SUCCEEDED';
  const targetStatus =
    doneEvent.status === 'CANCELLED' ? 'CANCELLED' : isSuccess ? 'COMPLETED' : 'FAILED';

  const result = await withTenantTransaction(db, tenantId, (tx) =>
    agentSignalRepository.signalTurn(tx, tenantId, {
      signalKey,
      idempotencyKey: idemKey,
      targetStatus,
      resultJson: isSuccess
        ? {
            ok: true,
            jobId: doneEvent.jobId,
            outputFiles: doneEvent.outputFiles,
            result: doneEvent.resultJson,
          }
        : {
            ok: false,
            jobId: doneEvent.jobId,
            errorCode: doneEvent.errorCode ?? `MODEL_JOB_${doneEvent.status}`,
            message: doneEvent.errorMessage ?? '异步生成任务未成功完成',
          },
      evidenceRefsJson: { modelAsyncJobId: doneEvent.jobId, outputFiles: doneEvent.outputFiles },
    }),
  );

  if (result.shouldPublishWake && result.turnId) {
    await coordinator.publishTurnWake(tenantId, result.turnId);
  }
});
```

- **审查关注点**：
  1. `model_async_jobs` 自身已托管 `hold_id` 的 Commit/Release，工具派发返回 `{ kind: 'ASYNC_DISPATCHED', jobId, billingHoldId: null }`，账本仅在 `evidenceRefsJson` 记录 `modelAsyncJobId`，`agent_ledger_entries.billingHoldId` 显式置 `null`，杜绝 `AGENT_WAIT_DEADLINE_SWEEP` 与 `model-runtime` 交叉释放同一 `holdId`。

---

## 6. 运行中控制面与 L4 异常核实闭环

> 拟新增：`apps/api/src/modules/agent/agent-turn-control.service.ts`、`agent-reconcile.service.ts`

### 6.1 权限校验公共守卫（BR-08）

```ts
import type { AgentSessionVisibility, TenantContext, UserRole } from '@lingshu/shared';

export function assertTurnOperatorPermission(input: {
  readonly ctx: TenantContext;
  readonly turnTriggeredBy: string;
  readonly sessionVisibilityScope: AgentSessionVisibility; // 'PRIVATE' | 'STORE_SHARED' | 'TENANT_SHARED'
  readonly sessionStoreId: string | null;
  readonly personalOnly?: boolean;
}): void {
  const { ctx, turnTriggeredBy, sessionVisibilityScope, sessionStoreId, personalOnly } = input;
  const isOwnerOfTurn = ctx.userId === turnTriggeredBy;
  const role: UserRole = ctx.role;

  // 私密会话或 USER_PERSONAL 凭证异常核实：仅发起人本人可操作
  if (sessionVisibilityScope === 'PRIVATE' || personalOnly === true) {
    if (!isOwnerOfTurn) {
      throw new AppError('FORBIDDEN', 403, '仅任务发起人本人可执行该操作');
    }
    return;
  }

  if (isOwnerOfTurn) return;
  if (role === 'tenant_owner') return;
  if (role === 'store_manager' && sessionStoreId && ctx.storeId === sessionStoreId) return;

  throw new AppError('FORBIDDEN', 403, '无权操作该任务，仅发起人或同门店店长/老板可操作');
}
```

### 6.2 `cancelTurn` 核心状态跃迁与无状态 30s 核实

```ts
// apps/api/src/modules/agent/agent-turn-control.service.ts（核心片段示意）
async function cancelTurn(ctx: TenantContext, turnId: AgentTurnId, reason?: string) {
  const now = new Date();
  const txRes = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
    const turn = await agentTurnRepository.findByIdForUpdate(tx, ctx.tenantId, turnId);
    if (!turn) throw new AppError('NOT_FOUND', 404, '任务不存在');
    const session = await agentSessionRepository.findById(tx, ctx.tenantId, turn.sessionId);
    assertTurnOperatorPermission({
      ctx,
      turnTriggeredBy: turn.triggeredBy,
      sessionVisibilityScope: session.visibilityScope,
      sessionStoreId: session.storeId,
    });

    if (turn.status === 'COMPLETED' || turn.status === 'FAILED') {
      throw new AppError('CONFLICT', 409, '任务已结束，无法取消');
    }
    if (turn.status === 'CANCELLED' || turn.status === 'CANCELLING') {
      return { turnStatus: turn.status, cancelledApprovals: 0, expiredAuthRequests: 0, handsToCancel: [], holdsToRelease: [] };
    }

    // 检查是否存在已派发未终结的 Hands 写工具
    const activeHands = await agentLedgerRepository.listActiveHandsByTurn(tx, ctx.tenantId, turnId);
    if (activeHands.length > 0) {
      const verifyDeadline = new Date(now.getTime() + WAIT_DEFAULT_DEADLINE_MS.CANCEL_VERIFY_TIMEOUT_MS);
      await agentTurnRepository.markCancelling(tx, ctx.tenantId, turnId, now);
      await agentLedgerRepository.tightenHandsDeadlinesForCancel(tx, ctx.tenantId, turnId, verifyDeadline);
      return { turnStatus: 'CANCELLING' as const, cancelledApprovals: 0, expiredAuthRequests: 0, handsToCancel: activeHands, holdsToRelease: [] };
    }

    // 无在途 Hands：同事务联动收敛关联审批/授权单并置 Turn CANCELLED（不清除同 Thread 后续队列）
    const cancelledApprovals = await hitlApprovalRepository.cancelPendingByTurnId(tx, ctx.tenantId, turnId, now);
    const expiredAuthRequests = await capabilityAuthRequestRepository.expirePendingByTurnId(tx, ctx.tenantId, turnId, now);
    const holdsToRelease = await agentLedgerRepository.cancelWaitingByTurnId(tx, ctx.tenantId, turnId, now);
    await agentTurnRepository.markCancelled(tx, ctx.tenantId, turnId, now);
    return { turnStatus: 'CANCELLED' as const, cancelledApprovals, expiredAuthRequests, handsToCancel: [], holdsToRelease };
  });

  // 事务外：通知正在流式运行的 Worker 立即中止 + 幂等释放 Hold 或异步下发 cancelExecution
  await deps.coordinator.publishTurnControl(ctx.tenantId, turnId, { action: 'CANCEL', reason });
  for (const hold of txRes.holdsToRelease) {
    await deps.creditService.releaseHold(ctx.tenantId, { holdId: hold.holdId, idempotencyKey: `turn_cancel:${hold.entryId}` });
  }
  for (const entry of txRes.handsToCancel) {
    // 异步下发取消，严禁进程内 setTimeout；若同步返回 CANCELLED/ALREADY_COMPLETED 则就地调用 signalTurn 立即收敛（P2-2）
    void deps.handsDispatcher
      .cancelExecution(ctx, entry.id as AgentLedgerEntryId, reason)
      .then(async (cancelResult) => {
        if (cancelResult.status === 'CANCELLED' || cancelResult.status === 'ALREADY_COMPLETED') {
          const isDone = cancelResult.status === 'ALREADY_COMPLETED';
          if (entry.billingHoldId) {
            if (isDone) {
              await deps.creditService.commitHold(ctx.tenantId, { holdId: entry.billingHoldId, idempotencyKey: `cancel_commit:${entry.id}` });
            } else {
              await deps.creditService.releaseHold(ctx.tenantId, { holdId: entry.billingHoldId, idempotencyKey: `cancel_release:${entry.id}` });
            }
          }
          await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            agentSignalRepository.signalTurn(tx, ctx.tenantId, {
              signalKey: entry.signalKey!,
              idempotencyKey: `cancel_sync:${entry.id}:${cancelResult.status}`,
              targetStatus: isDone ? 'COMPLETED' : 'CANCELLED',
              resultJson: isDone ? { ok: true, output: cancelResult.output ?? '' } : { ok: false, errorCode: 'USER_CANCELLED' },
            }),
          );
        }
      })
      .catch((err) => {
        deps.logger.warn({ err, tenantId: ctx.tenantId, turnId, executionId: entry.id }, '异步下发 Hands cancelExecution 失败，交由 30s Deadline 守护降级核实');
      });
  }
  return { turnId, turnStatus: txRes.turnStatus, cancelledApprovals: txRes.cancelledApprovals, expiredAuthRequests: txRes.expiredAuthRequests };
}
```

### 6.2.1 防并发覆写与终态映射（解决 P0-3：`agent-turn.repo.ts` & `turn-poller.ts`）

```ts
// packages/db/src/repositories/agent-turn.repo.ts（核心修订示意）
// 1) transitionStatusFenced 强制校验当前 status === 'RUNNING'，防止旧 Worker 覆写 CANCELLING / CANCELLED / PAUSED
const rows = await scope
  .update(
    agentTurns,
    {
      status: input.targetStatus,
      leaseOwner: null,
      leaseExpiresAt: null,
      ...(input.errorCode !== undefined ? { errorCode: input.errorCode } : {}),
      ...(isTerminal ? { finishedAt: now } : {}),
      updatedAt: now,
    },
    eq(agentTurns.id, input.turnId),
    eq(agentTurns.leaseFencingToken, input.fencingToken),
    eq(agentTurns.status, 'RUNNING'), // P0-3 强制门禁
  )
  .returning({ id: agentTurns.id });

// 2) markCancelling / markCancelled 同步递增 leaseFencingToken 并清空租约，从源头剥夺在途 Worker 写权限
await scope.update(
  agentTurns,
  {
    status: 'CANCELLING', // 或 'CANCELLED'
    cancelRequestedAt: now,
    leaseOwner: null,
    leaseExpiresAt: null,
    leaseFencingToken: sql`${agentTurns.leaseFencingToken} + 1`,
    updatedAt: now,
  },
  eq(agentTurns.id, turnId),
);

// apps/agent-worker/src/turn-poller.ts：完整终态映射（与 packages/agent-runtime/src/core/engine.ts 对齐）
function mapRunEndToTurnStatus(
  status: 'COMPLETED' | 'ABORTED' | 'FAILED',
  turnEndReason: AgentTurnEndReason,
): Exclude<AgentTurnStatus, 'QUEUED' | 'RUNNING'> {
  if (turnEndReason === 'TURN_PAUSED') return 'PAUSED';
  if (
    turnEndReason === 'HITL_SUSPENDED' ||
    turnEndReason === 'AUTH_SUSPENDED' ||
    turnEndReason === 'ASYNC_DISPATCHED' ||
    turnEndReason === 'TIMER_SCHEDULED'
  ) {
    return 'WAITING';
  }
  if (status === 'COMPLETED') return 'COMPLETED';
  if (status === 'ABORTED') return 'CANCELLED';
  return 'FAILED';
}
```

### 6.3 `step-loop.ts` 边界消费 `pending_steers_json` / `paused_at` / `cancel_requested_at`

```ts
// 每个 Step 前与工具批结束后调用（DurableCommitPort.checkTurnControlAndConsumeSteers）
const ctrl = await durableCtx.durableStore.checkTurnControlAndConsumeSteers(
  scope.tenantContext,
  { turnId: durableCtx.turnId, fencingToken: durableCtx.fencingToken },
);
if (ctrl.cancelRequested) {
  return { turnEndReason: 'USER_ABORTED', abortTiming: 'BETWEEN_STEPS' };
}
if (ctrl.paused) {
  return { turnEndReason: 'TURN_PAUSED', abortTiming: 'BETWEEN_STEPS' };
}
if (ctrl.consumedSteers.length > 0) {
  const steerText = ctrl.consumedSteers.map((s) => s.text).join('\n');
  deps.pushEvent('user/steer', { steers: ctrl.consumedSteers });
  pluginCtx.loopMessages.push({
    role: 'user',
    content: `[运行中纠偏指令]\n${steerText}`,
  });
}
```

- **审查关注点**：
  1. `Steer` 注入 `loopMessages` 采用 `user/steer` 事件与明确纠偏指令前缀，仅允许内部操作员通过 `/turns/:turnId/steer` 写入（外部私域客户消息只走 `intakeMessage` `COALESCE_NEXT`，路径物理隔离，满足 BR-05）。
  2. `cancelTurn` 已同时实现 `leaseFencingToken + 1` 剥夺旧 Worker 写权限（P0-3）与同步取消终态就地 `signalTurn()` 收敛（P2-2），确保 `CANCELLING` 30s 核实闭环绝不被在途 Worker 覆写。
