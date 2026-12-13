# Feature 963 供评审的代码设计（for review check）

> 所属方案：[TECH_DESIGN.md](./TECH_DESIGN.md) | 需求来源：[PRD.md](../spec/PRD.md) | 代码基线：`main@c24593e`
> **状态声明**：本文档中的所有代码与 SQL 片段均为**设计示意（未写入生产源码、未运行测试）**，用于评审核心数据结构、并发/防脑裂不变量、恢复状态机与边界分支，不包含外围样板代码。

[返回技术方案主文](./TECH_DESIGN.md) · [返回需求简报](../BRIEF.md)

---

## 1. 数据库迁移与 Drizzle Schema 核心骨架

**拟新增**：`packages/db/migrations/0022_durable_agent_runtime_core.sql`
**拟修改**：`packages/db/src/schema/agent.ts`、`packages/db/src/schema/model-runtime.ts`

### 1.1 `0022_durable_agent_runtime_core.sql` 核心 DDL（设计示意）

```sql
-- 0022_durable_agent_runtime_core.sql
-- Feature 963（L1+L2）：Durable Agent Runtime 五层执行身份模型与统一账本
-- 严格遵守：零物理外键、逻辑外键全建索引、全表全列中文 COMMENT、FORCE RLS 强制隔离

-- 0. 清理历史运行时数据（BR-09：严格保留 agent_presets / agent_preset_versions / agent_skills / tenant_agent_memories）
TRUNCATE TABLE hitl_approvals, agent_runs, agent_sessions;

-- 1. 升级 agent_sessions：废弃在线 COS 指针，切至 PG 单调游标 + 异步冷备份指针
ALTER TABLE agent_sessions
  DROP COLUMN IF EXISTS archive_file_id,
  DROP COLUMN IF EXISTS archive_version,
  ADD COLUMN IF NOT EXISTS last_event_seq INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cold_archive_file_id TEXT,
  ADD COLUMN IF NOT EXISTS cold_archived_seq INTEGER NOT NULL DEFAULT 0;

COMMENT ON COLUMN agent_sessions.last_event_seq IS '会话公共事件线严格单调递增游标（PG 热真源）';
COMMENT ON COLUMN agent_sessions.cold_archive_file_id IS '993 COS 异步冷归档最新文件 ID（仅冷备份，不参与在线读取）';
COMMENT ON COLUMN agent_sessions.cold_archived_seq IS '已完成 COS 异步冷归档的最大事件 seq';

CREATE INDEX IF NOT EXISTS idx_agent_sessions_cold_archive
  ON agent_sessions (last_active_at)
  WHERE deleted_at IS NULL AND last_event_seq > cold_archived_seq;

-- 2. 升级 agent_runs：挂入 thread_id 与 turn_id（非空，因历史表已清空）
ALTER TABLE agent_runs
  ADD COLUMN IF NOT EXISTS thread_id TEXT NOT NULL,
  ADD COLUMN IF NOT EXISTS turn_id TEXT NOT NULL;

COMMENT ON COLUMN agent_runs.thread_id IS '所属对话分支 Thread ID（athr_*，逻辑外键）';
COMMENT ON COLUMN agent_runs.turn_id IS '所属持久任务 Turn ID（atrn_*，逻辑外键）';

CREATE INDEX IF NOT EXISTS idx_agent_runs_tenant_turn
  ON agent_runs (tenant_id, turn_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_runs_tenant_thread
  ON agent_runs (tenant_id, thread_id, created_at DESC);

-- 2.1 升级 model_invocation_logs（D7 / P0-1：直存明文请求体与完整结构化结果，不脱敏，并建幂等键索引）
ALTER TABLE model_invocation_logs
  ADD COLUMN IF NOT EXISTS request_payload_json JSONB,
  ADD COLUMN IF NOT EXISTS response_payload_json JSONB;

COMMENT ON COLUMN model_invocation_logs.request_payload_json IS '完整明文模型请求体（含用户输入 messages 与 tools，不脱敏，30 天随正文定期清理）';
COMMENT ON COLUMN model_invocation_logs.response_payload_json IS '完整明文模型调用结果（含 text/reasoningText/toolCalls/object，不脱敏，供崩溃恢复零重复调模型）';

CREATE INDEX IF NOT EXISTS idx_minv_tenant_idem
  ON model_invocation_logs (tenant_id, idempotency_key);

-- 3. 新增 agent_threads（对话分支与排队边界）
CREATE TABLE IF NOT EXISTS agent_threads (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  parent_thread_id TEXT,
  delegation_id TEXT,
  depth INTEGER NOT NULL DEFAULT 0 CHECK (depth >= 0 AND depth <= 2),
  agent_code TEXT NOT NULL DEFAULT 'orchestrator',
  preset_version INTEGER,
  state_schema_version INTEGER NOT NULL DEFAULT 1,
  intake_policy_json JSONB NOT NULL DEFAULT '{"debounceWindowMs":0,"maxDebounceMs":0,"inFlightPolicy":"SEPARATE_QUEUE","maxCoalesceSegments":10,"maxCoalesceChars":8000}'::jsonb,
  active_turn_id TEXT,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- 唯一主 Thread 约束（每会话仅 1 个 parent_thread_id IS NULL 的主 Thread）
CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_threads_primary_per_session
  ON agent_threads (tenant_id, session_id)
  WHERE parent_thread_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_agent_threads_tenant_session
  ON agent_threads (tenant_id, session_id);
CREATE INDEX IF NOT EXISTS idx_agent_threads_tenant_parent
  ON agent_threads (tenant_id, parent_thread_id)
  WHERE parent_thread_id IS NOT NULL;

-- 4. 新增 agent_turns（持久受理任务 + 调度队列 + 租约锁 + 防脑裂 FencingToken）
CREATE TABLE IF NOT EXISTS agent_turns (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  triggered_by TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  store_id TEXT,
  trace_id TEXT NOT NULL,
  client_request_id TEXT NOT NULL,
  queue_order BIGINT NOT NULL,
  scheduled_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  input_segments_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  coalesce_sealed BOOLEAN NOT NULL DEFAULT FALSE,
  total_input_chars INTEGER NOT NULL DEFAULT 0,
  execution_options_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  resume_payload_json JSONB,
  status TEXT NOT NULL DEFAULT 'QUEUED',
  lease_owner TEXT,
  lease_expires_at TIMESTAMPTZ,
  lease_fencing_token BIGINT NOT NULL DEFAULT 0,
  retry_count INTEGER NOT NULL DEFAULT 0,
  max_retries INTEGER NOT NULL DEFAULT 3,
  error_code TEXT,
  pending_steers_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  paused_at TIMESTAMPTZ,
  cancel_requested_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_turns_tenant_thread_req
  ON agent_turns (tenant_id, thread_id, client_request_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_turns_tenant_thread_order
  ON agent_turns (tenant_id, thread_id, queue_order);
CREATE INDEX IF NOT EXISTS idx_agent_turns_sched_queued
  ON agent_turns (scheduled_at, queue_order)
  WHERE status = 'QUEUED';
CREATE INDEX IF NOT EXISTS idx_agent_turns_sched_expired
  ON agent_turns (lease_expires_at)
  WHERE status = 'RUNNING';
CREATE INDEX IF NOT EXISTS idx_agent_turns_tenant_thread_active
  ON agent_turns (tenant_id, thread_id, queue_order)
  WHERE status IN ('QUEUED', 'RUNNING', 'WAITING', 'PAUSED', 'CANCELLING');

-- 5. 新增 agent_events（PG 不可变事实流 WAL）
CREATE TABLE IF NOT EXISTS agent_events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  thread_id TEXT NOT NULL,
  turn_id TEXT,
  run_id TEXT,
  event_type TEXT NOT NULL,
  payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  ignorable BOOLEAN NOT NULL DEFAULT FALSE,
  surface_op_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_events_tenant_session_seq
  ON agent_events (tenant_id, session_id, seq);
CREATE INDEX IF NOT EXISTS idx_agent_events_tenant_turn
  ON agent_events (tenant_id, turn_id, seq)
  WHERE turn_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_agent_events_tenant_session_type
  ON agent_events (tenant_id, session_id, event_type, seq DESC);

-- 6. 新增 agent_ledger_entries（统一 Agent 执行账本，id 即对外 executionId）
CREATE TABLE IF NOT EXISTS agent_ledger_entries (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  origin_run_id TEXT NOT NULL,
  step_seq INTEGER NOT NULL,
  entry_kind TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PLANNED',
  recovery_policy TEXT,
  billing_hold_id TEXT,
  tool_call_id TEXT,
  tool_name TEXT,
  wait_kind TEXT,
  signal_key TEXT,
  deadline_at TIMESTAMPTZ,
  input_hash TEXT,
  input_json JSONB,
  result_json JSONB,
  evidence_refs_json JSONB,
  applied_at_event_seq INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_ledger_tenant_idem
  ON agent_ledger_entries (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS idx_agent_ledger_tenant_turn_step
  ON agent_ledger_entries (tenant_id, turn_id, step_seq, created_at);
CREATE INDEX IF NOT EXISTS idx_agent_ledger_tenant_signal
  ON agent_ledger_entries (tenant_id, signal_key)
  WHERE signal_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_agent_ledger_deadline
  ON agent_ledger_entries (deadline_at)
  WHERE status = 'WAITING' AND deadline_at IS NOT NULL;

-- 7. 新增 agent_thread_states（显式结构化进度白板 + CAS revision）
CREATE TABLE IF NOT EXISTS agent_thread_states (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  namespace TEXT NOT NULL,
  schema_version INTEGER NOT NULL DEFAULT 1,
  revision INTEGER NOT NULL DEFAULT 1,
  state_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_thread_states_tenant_thread_ns
  ON agent_thread_states (tenant_id, thread_id, namespace);
CREATE INDEX IF NOT EXISTS idx_agent_thread_states_tenant_thread
  ON agent_thread_states (tenant_id, thread_id);

-- 8. 省略外围全表/全列中文 COMMENT（实施时每张新表与每个业务列必须完整补齐 COMMENT ON TABLE / COMMENT ON COLUMN）
-- 9. 统一启用 FORCE RLS 与 lingshu_app 授权（与 0017_agent_runtime_core.sql 保持一致）
```

> **审查问题（§1）**：
> 1. `agent_turns` 中 `queue_order` 采用同 Thread 内递增 `BIGINT`（在 Thread `FOR UPDATE` 行锁内 `COALESCE(MAX(queue_order), 0) + 1` 生成），是否满足同 Thread 严格 FIFO？
> 2. `idx_agent_turns_sched_queued` 与 `idx_agent_turns_sched_expired` 为部分索引，覆盖 Worker 拉取热路径，避免扫描终态历史 Turn。

---

## 2. PG 租约抢占与防脑裂仓储

**拟新增**：`packages/db/src/repositories/agent-turn.repo.ts`

```ts
// 设计示意：仅展示核心抢占、续租与 Fencing 校验不变量（遵循 PlatformTx / TenantTx 隔离）
export interface WorkerCapabilitySpec {
  readonly agentCode: string;
  readonly minStateSchemaVersion: number;
  readonly maxStateSchemaVersion: number;
}

export type ClaimTurnOutcome =
  | { readonly outcome: 'NONE' }
  | { readonly outcome: 'POISON_FAILED'; readonly turn: AgentTurnRow }
  | { readonly outcome: 'CLAIMED'; readonly turn: AgentTurnRow; readonly isTakeover: boolean };

/**
 * 跨租户认领下一条可执行或租约过期的 Turn（强制 PlatformTx，符合门禁 T2）：
 * 1. 仅匹配 QUEUED 且 scheduled_at <= NOW()，或 RUNNING 且 lease_expires_at < NOW()；
 * 2. 排除同 Thread 存在更早 queue_order 的未终结 Turn（保证同 Thread 严格串行）；
 * 3. 过滤当前 Worker 兼容的 (agent_code, state_schema_version)；
 * 4. FOR UPDATE OF t SKIP LOCKED 保证高并发零重复认领；
 * 5. 过期接管且 retry_count >= max_retries 时直接置 FAILED(TURN_MAX_RETRIES_EXCEEDED)。
 */
export async function claimNextRunnableTurnPlatform(
  tx: PlatformTx,
  input: {
    readonly workerId: string;
    readonly leaseTtlMs: number;
    readonly capabilities: readonly WorkerCapabilitySpec[];
    readonly now?: Date;
  },
): Promise<ClaimTurnOutcome> {
  const now = input.now ?? new Date();
  const leaseUntil = new Date(now.getTime() + input.leaseTtlMs);

  // 使用 Drizzle sql 参数化模板（P1-2：严禁原生字符串插值），确保候选锁与状态跃迁在同一事务内完成
  const nowIso = now.toISOString();
  const capJson = JSON.stringify(input.capabilities);
  const candidate = await tx.execute(sql`
    SELECT t.*, th.agent_code AS thread_agent_code, th.state_schema_version AS thread_schema_ver
    FROM agent_turns t
    INNER JOIN agent_threads th
      ON th.tenant_id = t.tenant_id AND th.id = t.thread_id
    WHERE (
      (t.status = 'QUEUED' AND t.scheduled_at <= ${nowIso}::timestamptz)
      OR (t.status = 'RUNNING' AND t.lease_expires_at < ${nowIso}::timestamptz)
    )
      AND NOT EXISTS (
        SELECT 1 FROM agent_turns prev
        WHERE prev.tenant_id = t.tenant_id
          AND prev.thread_id = t.thread_id
          AND prev.queue_order < t.queue_order
          AND prev.status IN ('QUEUED', 'RUNNING', 'WAITING', 'PAUSED', 'CANCELLING')
      )
      AND EXISTS (
        SELECT 1 FROM jsonb_to_recordset(${capJson}::jsonb)
          AS cap("agentCode" TEXT, "minStateSchemaVersion" INT, "maxStateSchemaVersion" INT)
        WHERE (cap."agentCode" = '*' OR cap."agentCode" = th.agent_code)
          AND th.state_schema_version BETWEEN cap."minStateSchemaVersion" AND cap."maxStateSchemaVersion"
      )
    ORDER BY
      CASE WHEN t.status = 'RUNNING' THEN 0 ELSE 1 END ASC, -- 优先接管崩溃任务
      t.scheduled_at ASC,
      t.queue_order ASC
    LIMIT 1
    FOR UPDATE OF t SKIP LOCKED
  `);

  const row = candidate.rows[0];
  if (!row) return { outcome: 'NONE' };

  const isTakeover = row.status === 'RUNNING';
  if (isTakeover && row.retry_count >= row.max_retries) {
    // 毒丸保护（BR-05 / AC-07）：不再创建新 Run，直接落 FAILED
    const [failed] = await tx
      .update(agentTurns)
      .set({
        status: 'FAILED',
        errorCode: 'TURN_MAX_RETRIES_EXCEEDED',
        leaseOwner: null,
        leaseExpiresAt: null,
        finishedAt: now,
        updatedAt: now,
      })
      .where(and(eq(agentTurns.tenantId, row.tenant_id), eq(agentTurns.id, row.id)))
      .returning();
    return { outcome: 'POISON_FAILED', turn: failed! };
  }

  const [claimed] = await tx
    .update(agentTurns)
    .set({
      status: 'RUNNING',
      coalesceSealed: true, // 一旦被拉取执行，永久封口，不再吸收新防抖片段
      leaseOwner: input.workerId,
      leaseExpiresAt: leaseUntil,
      leaseFencingToken: sql`${agentTurns.leaseFencingToken} + 1`,
      retryCount: isTakeover ? sql`${agentTurns.retryCount} + 1` : agentTurns.retryCount,
      updatedAt: now,
    })
    .where(and(eq(agentTurns.tenantId, row.tenant_id), eq(agentTurns.id, row.id)))
    .returning();

  return { outcome: 'CLAIMED', turn: claimed!, isTakeover };
}

/** 10s 心跳续租（TenantTx，显式必填 tenantId + fencingToken 双重校验） */
export async function renewTurnLease(
  tx: TenantTx,
  tenantId: TenantId,
  input: {
    readonly turnId: AgentTurnId;
    readonly workerId: string;
    readonly fencingToken: number;
    readonly leaseTtlMs: number;
  },
): Promise<boolean> {
  const scope = createTenantScope(tx, tenantId);
  const nextExpiry = new Date(Date.now() + input.leaseTtlMs);
  const updated = await scope
    .update(agentTurns)
    .set({ leaseExpiresAt: nextExpiry, updatedAt: new Date() })
    .where(
      and(
        eq(agentTurns.id, input.turnId),
        eq(agentTurns.status, 'RUNNING'),
        eq(agentTurns.leaseOwner, input.workerId),
        eq(agentTurns.leaseFencingToken, input.fencingToken),
      ),
    )
    .returning({ id: agentTurns.id });
  return updated.length === 1;
}
```

> **审查问题（§2）**：
> 1. 当 Turn 被认领执行时同步设置 `coalesceSealed = true`，防止 Worker 正在执行该 Turn 时 `intakeMessage` 误合并进运行中的 Turn。
> 2. 过期租约接管排在普通 `QUEUED` 之前（`CASE WHEN status = 'RUNNING' THEN 0 ELSE 1 END`），优先恢复中断的用户任务。
> 3. 认领后新建 `agent_runs` 时，强制按 `buildAttemptRunIdempotencyKey(turn) => "${turn.id}:fencing:${turn.leaseFencingToken}"` 生成 `idempotency_key`（P1-2），确保同 Turn 多次接管天然唯一、绝不触发 `uq_agent_runs_tenant_idem` 冲突。

---

## 3. 三表原子提交与 64KB COS Spill

**拟新增**：`packages/agent-runtime/src/adapters/pg-durable-store.adapter.ts`（取代并删除 `session-pg-cos.adapter.ts`）

```ts
// 设计示意：事务外 Spill + 单事务 Fencing 校验 + Events + Ledger + ThreadState 原子提交
const SPILL_THRESHOLD_BYTES = AGENT_DURABLE_INVARIANTS.PAYLOAD_SPILL_THRESHOLD_BYTES; // 65_536

interface SpilledPayloadRef {
  readonly __spilled: true;
  readonly fileId: FileId;
  readonly byteLength: number;
  readonly preview: string;
}

/** 事务外检查并执行 COS Spill：失败显式抛错，严禁静默降级（BR-07） */
async function maybeSpillPayloadOutsideTx(
  deps: { readonly fileService: FileService },
  ctx: TenantContext,
  scopeTag: string,
  payload: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const serialized = JSON.stringify(payload);
  const byteLength = Buffer.byteLength(serialized, 'utf8');
  if (byteLength <= SPILL_THRESHOLD_BYTES) return payload;

  // 严格在 PG 事务外上传至 993 文件中心；任何网络/COS 错误直接向上抛出，中止当前步骤
  const ingested = await deps.fileService.ingestServerStream(ctx, {
    bizDomain: 'agent',
    bizScene: 'payload_spill',
    fileName: `${scopeTag}.json`,
    mimeType: 'application/json',
    contentLength: byteLength,
    idempotencyKey: `spill:${scopeTag}:${createHash('sha256').update(serialized).digest('hex').slice(0, 16)}`,
    stream: Readable.from([Buffer.from(serialized, 'utf8')]),
  });

  const ref: SpilledPayloadRef = {
    __spilled: true,
    fileId: ingested.fileId,
    byteLength,
    preview: serialized.slice(0, 512),
  };
  return ref as unknown as Record<string, unknown>;
}

/** 里程碑三表原子提交 */
export async function commitMilestone(
  deps: PgDurableStoreDeps,
  ctx: TenantContext,
  input: DurableMilestoneCommitInput,
): Promise<DurableMilestoneCommitResult> {
  // 1. 事务外完成所有超 64KB 载荷的 COS Spill（失败直接抛错，不碰 PG）
  const preparedEvents = await Promise.all(
    input.events.map(async (evt, idx) => ({
      ...evt,
      payload: await maybeSpillPayloadOutsideTx(deps, ctx, `${input.turnId}-evt-${idx}`, evt.payload),
    })),
  );
  const preparedLedgers = await Promise.all(
    input.ledgerMutations.map(async (m, idx) => ({
      ...m,
      resultJson: m.resultJson
        ? await maybeSpillPayloadOutsideTx(deps, ctx, `${m.entryId}-res-${idx}`, m.resultJson)
        : m.resultJson,
    })),
  );

  // 2. 单 PG 租户事务原子提交：Fencing 校验 -> Events -> Ledger -> ThreadState CAS
  return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
    // 2.1 防脑裂 Fencing 校验（FOR SHARE 锁住当前 Turn 行直至本事务提交）
    const fencedOk = await agentTurnRepository.assertFencingToken(tx, ctx.tenantId, {
      turnId: input.turnId,
      fencingToken: input.fencingToken,
    });
    if (!fencedOk) {
      throw AppError.of({
        code: 'AGENT_TURN_FENCING_LOST',
        httpStatus: 409,
        message: 'Turn 租约已被其他实例接管，当前写入已拒绝',
      });
    }

    // 2.2 原子递增 agent_sessions.last_event_seq 并批量插入 agent_events
    const assignedSeqs =
      preparedEvents.length > 0
        ? await agentEventRepository.appendEventsAtomic(tx, ctx.tenantId, {
            sessionId: input.sessionId,
            threadId: input.threadId,
            turnId: input.turnId,
            runId: input.runId,
            events: preparedEvents,
          })
        : [];
    const lastAssignedSeq = assignedSeqs[assignedSeqs.length - 1] ?? null;

    // 2.3 应用账本变更（可自动绑定本次生成的 applied_at_event_seq）
    for (const mut of preparedLedgers) {
      await agentLedgerRepository.applyMutation(tx, ctx.tenantId, {
        ...mut,
        ...(mut.bindAppliedToEventIndex !== undefined
          ? { appliedAtEventSeq: assignedSeqs[mut.bindAppliedToEventIndex] ?? lastAssignedSeq }
          : {}),
      });
    }

    // 2.4 若涉及结构化业务白板，执行 CAS 乐观锁更新（冲突抛 AGENT_THREAD_STATE_CONFLICT 触发全事务回滚）
    const updatedRevisions: Record<string, number> = {};
    for (const st of input.threadStateMutations ?? []) {
      const nextRev = await agentThreadStateRepository.upsertCas(tx, ctx.tenantId, {
        threadId: input.threadId,
        namespace: st.namespace,
        schemaVersion: st.schemaVersion,
        expectedRevision: st.expectedRevision,
        stateJson: st.stateJson,
      });
      updatedRevisions[st.namespace] = nextRev;
    }

    return { assignedSeqs, updatedRevisions };
  });
}
```

> **审查问题（§3）**：
> 1. `assertFencingToken` 使用 `SELECT 1 ... FOR SHARE`，这样在事务提交前若另一 Worker 并发抢占修改 `lease_fencing_token`，两者由 PG 行锁严格序列化，绝无 TOCTOU 竞态窗口。
> 2. 若 `agentThreadStateRepository.upsertCas` 抛 `AGENT_THREAD_STATE_CONFLICT`，整个 PG 事务回滚，保证 `agent_events`、`agent_ledger_entries` 与 `agent_thread_states` 零撕裂。

---

## 4. Thread 受理策略与私域防抖合并

**拟修改**：`apps/api/src/modules/agent/agent.service.ts`
**拟新增**：`agentTurnRepository.intakeMessage`（`packages/db/src/repositories/agent-turn.repo.ts`）

```ts
// 设计示意：展示 BR-01 最前置积分预检 + 幂等 + 工作台/私域防抖合并与上限封口
export async function sendMessage(ctx: TenantContext, sessionId: SessionId, input: SendMessageInput): Promise<SendMessageReceiptDto> {
  // 1. A2UI 护栏 + 会话写权限 + 归档状态 + 熔断校验（略，复用现有逻辑）
  const session = await sessionOps.requireWritableSession(ctx, sessionId);
  await circuitBreaker.assertNotCircuitOpen(ctx.tenantId, session.agentCode);
  if (session.status === 'ARCHIVED') throw AppError.of({ code: 'AGENT_SESSION_ARCHIVED', httpStatus: 409, message: '会话已归档' });

  // 2. 【BR-01 铁律】最前置 985 积分账户状态与余额只读预检（严禁在预检前写 agent_turns）
  const balance = await deps.creditQueryPort.getAccountSummary(ctx);
  if (balance.status === 'FROZEN') {
    throw AppError.of({ code: 'CREDIT_ACCOUNT_FROZEN', httpStatus: 403, message: '积分账户已冻结，暂无法发起对话' });
  }
  if (balance.signedNetAvailablePoints <= 0) {
    throw AppError.insufficientCredits('算力积分不足，请先充值后再发起对话');
  }

  // 3. 确认附件（事务外）
  const fileIds = input.fileIds ?? [];
  for (const fid of fileIds) await deps.fileQueryPort.getConfirmedFile(ctx.tenantId, fid);

  // 4. 单 PG 事务内：锁定 Thread -> 校验幂等 -> 按 intakePolicy 排队或防抖合并
  const receipt = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
    const thread = input.threadId
      ? await agentThreadRepository.lockByIdForUpdate(tx, ctx.tenantId, input.threadId, sessionId)
      : await agentThreadRepository.lockOrCreatePrimaryForUpdate(tx, ctx.tenantId, session);

    return agentTurnRepository.intakeMessage(tx, ctx.tenantId, {
      sessionId,
      thread,
      triggeredBy: ctx.userId,
      actorRole: ctx.role,
      storeId: ctx.storeId ?? null,
      traceId: ctx.traceId,
      clientRequestId: input.clientRequestId,
      content: input.content,
      fileIds,
      executionOptions: {
        thinkingMode: input.thinkingMode ?? 'AUTO',
        selectedConnectorIds: input.selectedConnectorIds,
        selectedSkillCodes: input.selectedSkillCodes,
        a2uiAction: input.a2uiAction,
        entitlements: ctx.entitlements,
      },
    });
  });

  // 5. 事务提交后发轻量 Redis Pub/Sub 唤醒信号（失败不影响 PG 2.5s 轮询兜底）
  await deps.redis.publish(RedisKeys.agentTurnWakeChannel(), receipt.turnId).catch(() => {});
  return receipt;
}
```

`agentTurnRepository.intakeMessage` 内部核心分支（设计示意）：

```ts
// 前置条件：调用方已在同一 TenantTx 内对 thread 行加 FOR UPDATE 锁
const now = new Date();
const policy = thread.intakePolicyJson; // 工作台: 0/0/SEPARATE_QUEUE; 私域: 2500/6000/COALESCE_NEXT

// A. 幂等校验：主 client_request_id 走唯一索引；COALESCE_NEXT 次级 JSONB 扫描限定同 Thread 最近 20 条 Turn 窗口（P2-2）
const existing = await findTurnByClientRequestId(tx, tenantId, thread.id, input.clientRequestId, {
  scanCoalescedSegmentsWindow: policy.inFlightPolicy === 'COALESCE_NEXT' ? 20 : 0,
});
if (existing) {
  return toReceipt(existing, existing.clientRequestId !== input.clientRequestId);
}

const newSegment: TurnInputSegment = {
  clientRequestId: input.clientRequestId,
  content: input.content,
  fileIds: input.fileIds,
  receivedAtIso: now.toISOString(),
  triggeredBy: input.triggeredBy,
};
const newChars = input.content.length;

// B. 私域防抖合并（COALESCE_NEXT）
if (policy.inFlightPolicy === 'COALESCE_NEXT') {
  // P0-4 防并发丢消息：先查候选 openTurn，随后 appendSegmentToTurn / sealTurn 均强制带
  // WHERE tenant_id = $1 AND id = $2 AND status = 'QUEUED' AND coalesce_sealed = false RETURNING *
  // 若返回 null（说明恰好被 Worker 抢占置 RUNNING），立即降级走分支 C 新建下一个 QUEUED Turn（单向锁序零死锁）
  const openTurn = await findLatestOpenQueuedTurn(tx, tenantId, thread.id);
  if (openTurn) {
    const firstReceivedAtMs = Date.parse(openTurn.inputSegmentsJson[0]!.receivedAtIso);
    const maxDeadlineMs = firstReceivedAtMs + policy.maxDebounceMs;
    const withinMaxWindow = now.getTime() < maxDeadlineMs;
    const nextSegCount = openTurn.inputSegmentsJson.length + 1;
    const nextChars = openTurn.totalInputChars + newChars;

    if (withinMaxWindow && nextSegCount <= policy.maxCoalesceSegments && nextChars <= policy.maxCoalesceChars) {
      const hitCap = nextSegCount === policy.maxCoalesceSegments || nextChars === policy.maxCoalesceChars;
      const nextScheduledAt = hitCap
        ? now // 触达上限立即封口并可立即调度
        : new Date(Math.min(now.getTime() + policy.debounceWindowMs, maxDeadlineMs));

      const updated = await appendSegmentToQueuedTurnConditional(tx, tenantId, openTurn.id, {
        segment: newSegment,
        totalInputChars: nextChars,
        coalesceSealed: hitCap,
        scheduledAt: nextScheduledAt,
      });
      if (updated) {
        return toReceipt(updated, true);
      }
      // updated === null：该 Turn 刚被 Worker 抢占进入 RUNNING，安全降级至分支 C 开新 Turn
    } else {
      // 超出时间窗或合并上限：条件封口旧 Turn（若已被抢占则返回 0 行无副作用），再为当前消息开启新 Turn
      await sealQueuedTurnConditional(tx, tenantId, openTurn.id, now);
    }
  }
}

// C. 新建独立 QUEUED Turn
const nextOrder = await getNextQueueOrder(tx, tenantId, thread.id);
const scheduledAt =
  policy.inFlightPolicy === 'COALESCE_NEXT' && policy.debounceWindowMs > 0
    ? new Date(now.getTime() + policy.debounceWindowMs)
    : now;
const hitCapImmediately = newChars >= policy.maxCoalesceChars;

const created = await insertTurn(tx, tenantId, {
  id: IdFactory.agentTurn(),
  sessionId: input.sessionId,
  threadId: thread.id,
  queueOrder: nextOrder,
  scheduledAt: hitCapImmediately ? now : scheduledAt,
  inputSegmentsJson: [newSegment],
  totalInputChars: newChars,
  coalesceSealed: policy.inFlightPolicy === 'SEPARATE_QUEUE' || hitCapImmediately,
  clientRequestId: input.clientRequestId,
  ...input,
});
return toReceipt(created, false);
```

> **审查问题（§4）**：
> 1. 当旧 Turn 已有 9 条片段且累计 7500 字，新消息 600 字导致 `nextChars = 8100 > 8000` 时，先封口旧 Turn（`coalesceSealed = true, scheduledAt = LEAST(scheduled_at, now)`）再新建下一个 Turn 承接新消息，严格满足 BR-04（单 Turn 绝不超过 10 条 / 8000 字）。
> 2. 即使命中幂等重发，也已在最前置完成 985 积分预检？注意：若租户在首次成功入队后余额扣完，重发同一 `clientRequestId` 是否应先返幂等回执还是先拦欠费？PRD BR-01 明确「任何消息在落库或合并前最前置执行 985 只读预检」，按最前置执行最安全；测试 AC-03 场景 2 为正常余额租户并发重发，与 BR-01 完全一致。

---

## 5. 5 步确定性崩溃恢复与 4 级副作用核实矩阵

**拟新增**：`packages/agent-runtime/src/core/turn-recovery.ts`、`packages/agent-runtime/src/adapters/model-recovery.adapter.ts`
**拟修改**：`packages/agent-runtime/src/core/tool-plane.ts`

```ts
// 设计示意：5 步确定性恢复算法（核心分支完整展开，含 P0-1 明文恢复与 P0-2 尾部 toolCalls 收敛）
export type RecoveryOutcome =
  | { readonly action: 'ALREADY_COMPLETED'; readonly finalPlainText: string }
  | {
      readonly action: 'RESUME_PENDING_TOOLS';
      readonly stepSeq: number;
      readonly pendingToolCalls: readonly CoreToolCall[];
      readonly loopMessages: CoreChatMessage[];
    }
  | { readonly action: 'RESUME_LOOP'; readonly resumeFromStepSeq: number; readonly loopMessages: CoreChatMessage[] }
  | { readonly action: 'SUSPEND_TURN'; readonly targetStatus: 'WAITING' | 'PAUSED' | 'CANCELLING'; readonly reason: string };

export async function runDeterministicTurnRecovery(deps: TurnRecoveryDeps): Promise<RecoveryOutcome> {
  const { ctx, turn, runId, fencingToken, durableStore, llmRecovery, toolPlane } = deps;

  // 步骤 1：从 PG agent_events 最近一次 compaction/summary.coveredUntilSeq 起重建上下文，加载本 Turn 全部账本
  const loaded = await durableStore.loadContextFromPg(ctx, { sessionId: turn.sessionId, threadId: turn.threadId });
  const loopMessages: CoreChatMessage[] = projectEventsToLoopMessages(loaded.events);
  const entries = await durableStore.listTurnLedgerEntries(ctx.tenantId, turn.id);

  // 步骤 2：收口已 COMPLETED 但未应用至 agent_events 的账本（applied_at_event_seq IS NULL）
  for (const entry of entries) {
    if (entry.status !== 'COMPLETED' || entry.appliedAtEventSeq !== null) continue;
    const restoredEvt = buildEventFromCompletedLedger(entry); // LLM_STEP -> assistant/message; TOOL_CALL -> tool/result(toolCallId)
    await durableStore.commitMilestone(ctx, {
      sessionId: turn.sessionId,
      threadId: turn.threadId,
      turnId: turn.id,
      runId,
      fencingToken,
      events: [restoredEvt],
      ledgerMutations: [{ entryId: entry.id, status: 'COMPLETED', bindAppliedToEventIndex: 0 }],
    });
    appendProjectedEventToLoopMessages(loopMessages, restoredEvt);
  }

  // 步骤 3：处置崩溃瞬间的在途 DISPATCHED 条目
  let hasBlockingWaitOrReconcile = false;
  for (const entry of entries) {
    if (entry.status !== 'DISPATCHED') continue;

    if (entry.entryKind === 'LLM_STEP') {
      // P0-1 / D7：命中 model_invocation_logs(idx_minv_tenant_idem)，直接读取明文 response_payload_json 精确还原
      const lookup = await llmRecovery.lookupByIdempotencyKey(ctx.tenantId, entry.idempotencyKey);
      if (lookup.state === 'SUCCEEDED' && lookup.responsePayload) {
        const evt = buildAssistantEventFromLlmPayload(lookup.responsePayload); // 完整还原 text / thinking / toolCalls
        await durableStore.commitMilestone(ctx, {
          sessionId: turn.sessionId, threadId: turn.threadId, turnId: turn.id, runId, fencingToken,
          events: [evt],
          ledgerMutations: [{ entryId: entry.id, status: 'COMPLETED', resultJson: lookup.responsePayload, bindAppliedToEventIndex: 0 }],
        });
        appendProjectedEventToLoopMessages(loopMessages, evt);
      } else {
        // 未完成：仅在存在未结算活跃 Hold 时显式释放，并将本条置 FAILED，由步骤 5 从该 stepSeq 安全重算
        const staleHoldId = entry.billingHoldId ?? lookup.unsettledHoldId;
        if (staleHoldId) await llmRecovery.releaseStaleHold(ctx, staleHoldId, 'LLM_STEP_CRASH_RECOVERY');
        await durableStore.commitMilestone(ctx, {
          sessionId: turn.sessionId, threadId: turn.threadId, turnId: turn.id, runId, fencingToken,
          events: [],
          ledgerMutations: [{ entryId: entry.id, status: 'FAILED', resultJson: { recoveredFromCrash: true } }],
        });
      }
      continue;
    }

    if (entry.entryKind === 'DELEGATION') {
      // 963 协议位预留：查子 Thread 是否已建；已建转 WAITING，未建置 FAILED 由步骤 5 重试
      const childExists = await durableStore.hasChildThreadForDelegation(ctx.tenantId, entry.id);
      await durableStore.commitMilestone(ctx, {
        sessionId: turn.sessionId, threadId: turn.threadId, turnId: turn.id, runId, fencingToken,
        events: [],
        ledgerMutations: [{ entryId: entry.id, status: childExists ? 'WAITING' : 'FAILED' }],
      });
      if (childExists) hasBlockingWaitOrReconcile = true;
      continue;
    }

    if (entry.entryKind === 'TOOL_CALL') {
      const policy = entry.recoveryPolicy ?? 'MANUAL_RECONCILE';
      const resolved = await recoverDispatchedToolCall(deps, entry, policy);
      if (resolved.kind === 'APPLIED') {
        appendProjectedEventToLoopMessages(loopMessages, resolved.toolResultEvent);
      } else {
        hasBlockingWaitOrReconcile = true; // WAITING 或 NEEDS_RECONCILE
      }
    }
  }

  // 步骤 4：检查是否存在 WAITING / NEEDS_RECONCILE / paused_at / cancel_requested_at
  const latestEntries = await durableStore.listTurnLedgerEntries(ctx.tenantId, turn.id);
  const stillWaiting = hasBlockingWaitOrReconcile ||
    latestEntries.some((e) => e.status === 'WAITING' || e.status === 'NEEDS_RECONCILE');
  if (stillWaiting) return { action: 'SUSPEND_TURN', targetStatus: 'WAITING', reason: 'LEDGER_WAITING_OR_RECONCILE' };
  if (turn.pausedAt) return { action: 'SUSPEND_TURN', targetStatus: 'PAUSED', reason: 'TURN_PAUSED' };
  if (turn.cancelRequestedAt) return { action: 'SUSPEND_TURN', targetStatus: 'CANCELLING', reason: 'TURN_CANCELLING' };

  // 步骤 4.5（P0-2 尾部协议收敛）：同一推理步的 LLM_STEP 与其派生的 TOOL_CALL 共享同一 step_seq
  const latestCompletedLlm = latestEntries
    .filter((e) => e.entryKind === 'LLM_STEP' && e.status === 'COMPLETED' && e.appliedAtEventSeq !== null)
    .sort((a, b) => b.stepSeq - a.stepSeq)[0];

  if (latestCompletedLlm) {
    const plannedToolCalls = extractToolCallsFromLlmLedger(latestCompletedLlm);
    if (plannedToolCalls.length === 0) {
      // 纯文本答复步已完整落盘应用，直接收敛 Turn 为 COMPLETED，零多余 LLM 调用
      return { action: 'ALREADY_COMPLETED', finalPlainText: extractPlainTextFromLlmLedger(latestCompletedLlm) };
    }
    const appliedToolCallIds = new Set(
      latestEntries
        .filter((e) => e.entryKind === 'TOOL_CALL' && e.stepSeq === latestCompletedLlm.stepSeq && e.appliedAtEventSeq !== null && e.toolCallId)
        .map((e) => e.toolCallId!),
    );
    const pendingToolCalls = plannedToolCalls.filter((tc) => !appliedToolCallIds.has(tc.toolCallId));
    if (pendingToolCalls.length > 0) {
      // 先补齐本步尚未执行/未落结果的剩余工具，再推进到 stepSeq + 1，杜绝 400 tool_call_id mismatch
      return {
        action: 'RESUME_PENDING_TOOLS',
        stepSeq: latestCompletedLlm.stepSeq,
        pendingToolCalls,
        loopMessages,
      };
    }
  }

  // 步骤 5：所有已规划工具均已收敛，从 lastStepSeq + 1 无缝续跑
  const maxCompletedStep = latestEntries
    .filter((e) => e.status === 'COMPLETED' && e.appliedAtEventSeq !== null)
    .reduce((max, e) => Math.max(max, e.stepSeq), 0);

  return { action: 'RESUME_LOOP', resumeFromStepSeq: maxCompletedStep + 1, loopMessages };
}
```

4 级 `TOOL_CALL` 恢复子函数（设计示意）：

```ts
async function recoverDispatchedToolCall(
  deps: TurnRecoveryDeps,
  entry: AgentLedgerEntryRow,
  policy: ToolRecoveryPolicy,
): Promise<{ readonly kind: 'APPLIED'; readonly toolResultEvent: NewDurableEvent } | { readonly kind: 'SUSPENDED' }> {
  const { ctx, turn, runId, fencingToken, durableStore, toolPlane } = deps;

  const markNeedsReconcile = async (reason: string) => {
    // L4 铁律（BR-06）：严禁重发、严禁二次预冻结、保留原 billing_hold_id
    const evt: NewDurableEvent = {
      type: 'plugin:lingshu/reconcile-required',
      payload: {
        executionId: entry.id,
        toolCallId: entry.toolCallId,
        toolName: entry.toolName,
        billingHoldId: entry.billingHoldId,
        reason,
      },
      ignorable: true,
    };
    await durableStore.commitMilestone(ctx, {
      sessionId: turn.sessionId, threadId: turn.threadId, turnId: turn.id, runId, fencingToken,
      events: [evt],
      ledgerMutations: [{ entryId: entry.id, status: 'NEEDS_RECONCILE', resultJson: { reason } }],
    });
    return { kind: 'SUSPENDED' as const };
  };

  if (policy === 'MANUAL_RECONCILE') {
    return markNeedsReconcile('TOOL_DECLARED_MANUAL_RECONCILE');
  }

  if (policy === 'VERIFY_BEFORE_RETRY') {
    const verifyRes = await toolPlane.verifyExecution(ctx, {
      toolName: entry.toolName!,
      executionId: entry.id as AgentLedgerEntryId,
      toolCallId: entry.toolCallId!,
      rawArgs: entry.inputJson ?? {},
      signal: deps.signal,
    });
    if (verifyRes.status === 'COMPLETED') {
      if (entry.billingHoldId) {
        await toolPlane.commitExistingHold(ctx, {
          holdId: entry.billingHoldId,
          idempotencyKey: `tool_commit:${entry.id}`,
          actualPoints: verifyRes.actualPoints,
        });
      }
      const evt = buildToolResultEvent(entry, true, verifyRes.output);
      await durableStore.commitMilestone(ctx, {
        sessionId: turn.sessionId, threadId: turn.threadId, turnId: turn.id, runId, fencingToken,
        events: [evt],
        ledgerMutations: [{ entryId: entry.id, status: 'COMPLETED', resultJson: { output: verifyRes.output }, bindAppliedToEventIndex: 0 }],
      });
      return { kind: 'APPLIED', toolResultEvent: evt };
    }
    if (verifyRes.status === 'RUNNING') {
      await durableStore.commitMilestone(ctx, {
        sessionId: turn.sessionId, threadId: turn.threadId, turnId: turn.id, runId, fencingToken,
        events: [],
        ledgerMutations: [{ entryId: entry.id, status: 'WAITING' }],
      });
      return { kind: 'SUSPENDED' };
    }
    if (verifyRes.status === 'UNREACHABLE') {
      return markNeedsReconcile(verifyRes.reason ?? 'VERIFY_TARGET_UNREACHABLE');
    }
    // verifyRes.status === 'NOT_FOUND' -> 落入下方安全重放（沿用原 executionId 与原 billingHoldId）
  }

  // L1 SAFE_RETRY / L2 IDEMPOTENT_REPLAY / L3 VERIFY=NOT_FOUND：
  // 透传 executionId 与 existingBillingHoldId，ToolPlane 跳过新建 Hold（零二次预冻结）
  const outcome = await toolPlane.executeTool({
    ...deps.baseToolExecInput,
    toolCallId: entry.toolCallId!,
    toolName: entry.toolName!,
    rawArgs: entry.inputJson ?? {},
    executionId: entry.id as AgentLedgerEntryId,
    existingBillingHoldId: (entry.billingHoldId as HoldId | null) ?? undefined,
  });
  const evt = buildToolResultEvent(entry, outcome.ok, outcome.output, outcome.spillFileId);
  await durableStore.commitMilestone(ctx, {
    sessionId: turn.sessionId, threadId: turn.threadId, turnId: turn.id, runId, fencingToken,
    events: [evt],
    ledgerMutations: [{
      entryId: entry.id,
      status: outcome.ok ? 'COMPLETED' : 'FAILED',
      resultJson: { ok: outcome.ok, output: outcome.output, errorCode: outcome.errorCode },
      bindAppliedToEventIndex: 0,
    }],
  });
  return { kind: 'APPLIED', toolResultEvent: evt };
}
```

`ToolPlane` 步骤 ⑧ → `onBeforeExecute` → 步骤 ⑨ 织入骨架（P0-3）：

```ts
// packages/agent-runtime/src/core/tool-plane.ts（设计示意：步骤 ①~⑦ 保持不变）
const holdIdemKey = `tool_hold:${params.executionId}`;
const commitIdemKey = `tool_commit:${params.executionId}`;
const releaseIdemKey = `tool_release:${params.executionId}`;

let activeHoldId: string | null = params.existingBillingHoldId ?? null;
let createdFreshHold = false;

// ⑧ 仅在未传入 existingBillingHoldId 时新建 Hold（恢复期跳过，零二次预冻结）
if (!activeHoldId && spec.meterKey && !params.dryRun && ctx.tenantId !== PLATFORM_TENANT_ID && deps.toolBillingGate) {
  const hold = await deps.toolBillingGate.holdCredits({
    ctx, meterKey: spec.meterKey, idempotencyKey: holdIdemKey,
    connectorId: spec.connectorId ?? spec.name, rawToolName: spec.rawToolName ?? spec.name, toolName: spec.name,
  });
  if (!hold.ok) return buildQuotaBlockedOutcome(startedAt, hold);
  activeHoldId = hold.holdId || null;
  createdFreshHold = Boolean(activeHoldId);
}

// ⑧.5 在调用 spec.execute() 前同步落盘 TOOL_CALL(DISPATCHED, billingHoldId)
if (params.onBeforeExecute) {
  try {
    await params.onBeforeExecute({
      executionId: params.executionId,
      billingHoldId: activeHoldId,
      recoveryPolicy: resolveEffectiveRecoveryPolicy(spec),
    });
  } catch (err) {
    // 若 Fencing 失配或 PG 提交失败，立即释放刚建 Hold 并中止，严禁执行外部工具
    if (createdFreshHold && activeHoldId && deps.toolBillingGate) {
      await deps.toolBillingGate.releaseHold(ctx, {
        holdId: activeHoldId, idempotencyKey: releaseIdemKey, reason: 'LEDGER_DISPATCH_ABORTED', forceCancel: true,
      }).catch(() => {});
    }
    throw err;
  }
}
// ⑨ 执行工具 -> ⑩ 结算 commitHold(..., idempotencyKey: commitIdemKey)
```

> **审查问题（§5）**：
> 1. `ToolPlane` 注册不变量：`if (spec.isWriteExternal && (!spec.recoveryPolicy || spec.recoveryPolicy === 'SAFE_RETRY')) throw new Error(...)`，从启动期彻底杜绝写工具被误配为可安全重试。
> 2. 步骤 3 中 `LLM_STEP` 重算时，若同一 `stepSeq` 旧条目已标 `FAILED`，重新执行时 `idempotencyKey` 带尝试后缀 `turn:${turnId}:llm:step:${stepSeq}:r${turn.retryCount}`，避免撞上 PG `uq_agent_ledger_tenant_idem` 唯一约束。
> 3. `onBeforeExecute` 严格卡在步骤 ⑧ `holdCredits` 之后、步骤 ⑨ `spec.execute()` 之前，既保证 Auth/HITL 拦截前不误冻结积分，又保证外部写工具发出前 `billing_hold_id` 已持久化至 PG 账本。

---

## 6. COS 异步冷归档与孤立 Run 收口

**拟新增**：`apps/job-worker/src/handlers/agent-cold-archive.handler.ts`
**拟修改**：`apps/job-worker/src/handlers/agent-zombie-sweep.ts`

```ts
// 设计示意：COS 纯异步冷归档（失败仅告警、零在线影响）
export function createAgentColdArchiveJob(deps: AgentColdArchiveDeps) {
  return {
    async runOnce(opts?: { readonly batchSize?: number; readonly idleThresholdMs?: number }) {
      const batchSize = opts?.batchSize ?? 50;
      const idleBefore = new Date(Date.now() - (opts?.idleThresholdMs ?? AGENT_DURABLE_INVARIANTS.COLD_ARCHIVE_IDLE_MS));

      const candidates = await withPlatformAdminTransaction(deps.db, (tx) =>
        agentSessionRepository.findColdArchiveCandidatesPlatform(tx, idleBefore, batchSize),
      );

      let archived = 0;
      let failed = 0;

      for (const session of candidates) {
        try {
          const tenantId = session.tenantId as TenantId;
          const sessionId = session.id as SessionId;
          const eventRows = await withTenantTransaction(deps.db, tenantId, (tx) =>
            agentEventRepository.listBySessionAfterSeq(tx, tenantId, sessionId, 0),
          );
          // P1-3：统一经 toLingshuSessionEvent 映射；>64KB Spill 指针原样保留，993 payload_spill 随会话生命周期保留
          const events = eventRows.map(toLingshuSessionEvent);
          const maxSeq = eventRows[eventRows.length - 1]?.seq ?? session.lastEventSeq;
          const compressed = await encodeSessionArchiveZstd(buildSessionHeader(session), session.inheritedEventCount, events);

          const ingested = await deps.fileService.ingestServerStream(buildSystemTenantContext(tenantId), {
            bizDomain: 'agent',
            bizScene: 'session_archive',
            fileName: `${sessionId}-seq${maxSeq}.jsonl.zst`,
            mimeType: 'application/zstd',
            contentLength: compressed.byteLength,
            idempotencyKey: `cold_archive:${sessionId}:seq:${maxSeq}`,
            stream: Readable.from([compressed]),
          });

          const advanced = await withPlatformAdminTransaction(deps.db, (tx) =>
            agentSessionRepository.advanceColdArchivePointerPlatform(tx, {
              tenantId,
              sessionId,
              expectedArchivedSeq: session.coldArchivedSeq,
              nextArchivedSeq: maxSeq,
              coldArchiveFileId: ingested.fileId,
            }),
          );
          if (advanced) {
            archived += 1;
            if (session.coldArchiveFileId && session.coldArchiveFileId !== ingested.fileId) {
              void deps.fileQueryPort.markFileDeleted(tenantId, session.coldArchiveFileId as FileId).catch(() => {});
            }
          }
        } catch (err) {
          failed += 1;
          // BR-07 / AC-09：COS 故障仅告警并跳过当前会话，绝不修改在线热状态或抛未捕获异常
          deps.logger.warn(
            { err, tenantId: session.tenantId, sessionId: session.id, lastEventSeq: session.lastEventSeq },
            '会话 COS 异步冷归档失败，将在下个周期自动重试',
          );
        }
      }
      return { scanned: candidates.length, archived, failed };
    },
  };
}
```

> **审查问题（§6）**：
> 1. `findColdArchiveCandidatesPlatform` 的 SQL 条件显式排除存在未终结 Turn（`status IN ('QUEUED','RUNNING','WAITING','PAUSED','CANCELLING')`）的活跃会话，避免对仍在执行的会话做无意义冷备。
> 2. `agent-zombie-sweep.ts` 改造后仅扫「`agent_runs.status = 'RUNNING'` 且对应 `agent_turns.status <> 'RUNNING'` 或存在更新的 `agent_runs.created_at > r.created_at`」的孤立观测 Run，彻底不再干扰可由 Worker 接管的过期 Turn。
