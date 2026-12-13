-- 0022_durable_agent_runtime_core.sql
-- Feature 963（L1+L2）：Durable Agent Runtime 五层执行身份模型、统一执行账本与模型明文存证
-- 严格遵守：零物理外键、逻辑外键全建复合索引、全表全列中文 COMMENT、FORCE RLS 强制隔离

-- 0. 清理历史运行时数据（CHG-04 / BR-09：严格保留 agent_presets / agent_preset_versions / agent_skills / tenant_agent_memories）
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

-- 2. 升级 agent_runs：挂入 thread_id 与 turn_id（非空，历史表已清空）
ALTER TABLE agent_runs
  ADD COLUMN IF NOT EXISTS thread_id TEXT NOT NULL,
  ADD COLUMN IF NOT EXISTS turn_id TEXT NOT NULL;

COMMENT ON COLUMN agent_runs.thread_id IS '所属对话分支 Thread ID（athr_*，逻辑外键）';
COMMENT ON COLUMN agent_runs.turn_id IS '所属持久任务 Turn ID（atrn_*，逻辑外键）';

CREATE INDEX IF NOT EXISTS idx_agent_runs_tenant_turn
  ON agent_runs (tenant_id, turn_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_agent_runs_tenant_thread
  ON agent_runs (tenant_id, thread_id, created_at DESC);

-- 3. 升级 model_invocation_logs（D7 / P0-1：直存明文请求体与完整结构化结果，不脱敏，并建幂等键索引）
ALTER TABLE model_invocation_logs
  ADD COLUMN IF NOT EXISTS request_payload_json JSONB,
  ADD COLUMN IF NOT EXISTS response_payload_json JSONB;

COMMENT ON COLUMN model_invocation_logs.request_payload_json IS '完整明文模型请求体（含用户输入 messages 与 tools，不脱敏，30 天随正文定期清理）';
COMMENT ON COLUMN model_invocation_logs.response_payload_json IS '完整明文模型调用结果（含 text/reasoningText/toolCalls/object，不脱敏，供崩溃恢复零重复调模型）';

CREATE INDEX IF NOT EXISTS idx_minv_tenant_idem
  ON model_invocation_logs (tenant_id, idempotency_key);

-- 4. 新增 agent_threads（对话分支与排队边界）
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

COMMENT ON TABLE agent_threads IS 'Agent 对话分支主表（排队边界、防抖策略配置与多 Agent 委派树预留，零物理外键）';
COMMENT ON COLUMN agent_threads.id IS 'Thread 主键（athr_*）';
COMMENT ON COLUMN agent_threads.tenant_id IS '所属租户 ID（FORCE RLS 强制隔离键）';
COMMENT ON COLUMN agent_threads.session_id IS '所属会话 ID（ses_*，逻辑外键）';
COMMENT ON COLUMN agent_threads.parent_thread_id IS '父 Thread ID（NULL 表示会话主 Thread）';
COMMENT ON COLUMN agent_threads.delegation_id IS '触发创建本子 Thread 的委派账本 ID（aldg_*，960 启用）';
COMMENT ON COLUMN agent_threads.depth IS '委派嵌套深度（0 为主 Thread，硬上限 2）';
COMMENT ON COLUMN agent_threads.agent_code IS '当前 Thread 绑定数字员工编码';
COMMENT ON COLUMN agent_threads.preset_version IS '锁定的数字员工模板版本号';
COMMENT ON COLUMN agent_threads.state_schema_version IS 'Thread 业务白板结构版本号（Worker 兼容性过滤依据）';
COMMENT ON COLUMN agent_threads.intake_policy_json IS '消息受理与防抖合并策略 JSONB（工作台 SEPARATE_QUEUE / 私域 COALESCE_NEXT）';
COMMENT ON COLUMN agent_threads.active_turn_id IS '当前活跃 Turn ID（观测辅助字段）';
COMMENT ON COLUMN agent_threads.status IS 'Thread 状态：ACTIVE / COMPLETED / ARCHIVED';
COMMENT ON COLUMN agent_threads.created_at IS '创建时间';
COMMENT ON COLUMN agent_threads.updated_at IS '更新时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_threads_primary_per_session
  ON agent_threads (tenant_id, session_id)
  WHERE parent_thread_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_agent_threads_tenant_session
  ON agent_threads (tenant_id, session_id);

CREATE INDEX IF NOT EXISTS idx_agent_threads_tenant_parent
  ON agent_threads (tenant_id, parent_thread_id)
  WHERE parent_thread_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_agent_threads_tenant_delegation
  ON agent_threads (tenant_id, delegation_id)
  WHERE delegation_id IS NOT NULL;

-- 5. 新增 agent_turns（持久受理任务 + 调度队列 + 租约锁 + 防脑裂 FencingToken）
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

COMMENT ON TABLE agent_turns IS 'Agent 持久任务 Turn 表（PG 持久化队列、30s 租约锁与 FencingToken 防脑裂真源，零物理外键）';
COMMENT ON COLUMN agent_turns.id IS 'Turn 主键（atrn_*）';
COMMENT ON COLUMN agent_turns.tenant_id IS '所属租户 ID（FORCE RLS 强制隔离键）';
COMMENT ON COLUMN agent_turns.session_id IS '所属会话 ID（ses_*，逻辑外键）';
COMMENT ON COLUMN agent_turns.thread_id IS '所属 Thread ID（athr_*，逻辑外键）';
COMMENT ON COLUMN agent_turns.triggered_by IS '发起人用户 ID 或系统操作人 ID';
COMMENT ON COLUMN agent_turns.actor_role IS '发起人角色（RBAC 权限校验上下文）';
COMMENT ON COLUMN agent_turns.store_id IS '归属门店 ID';
COMMENT ON COLUMN agent_turns.trace_id IS '全链路追踪 ID';
COMMENT ON COLUMN agent_turns.client_request_id IS '首条消息幂等请求键（同 Thread 唯一）';
COMMENT ON COLUMN agent_turns.queue_order IS '同 Thread 严格递增排队序号（保证 FIFO 串行执行）';
COMMENT ON COLUMN agent_turns.scheduled_at IS '最早允许被 Worker 拉取执行的时间（防抖窗口截止点）';
COMMENT ON COLUMN agent_turns.input_segments_json IS '合并后的用户输入片段数组 JSONB（含各片段 clientRequestId/content/fileIds）';
COMMENT ON COLUMN agent_turns.coalesce_sealed IS '防抖合并封口标记（触达上限或被认领后永久置 true）';
COMMENT ON COLUMN agent_turns.total_input_chars IS '当前已合并输入片段累计字符数';
COMMENT ON COLUMN agent_turns.execution_options_json IS '执行选项快照 JSONB（thinkingMode/connectors/skills/a2uiAction/entitlements/policy）';
COMMENT ON COLUMN agent_turns.resume_payload_json IS 'HITL/OAuth 恢复载荷 JSONB（963 过渡承载，962 signalTurn 上线后移除）';
COMMENT ON COLUMN agent_turns.status IS 'Turn 状态：QUEUED / RUNNING / WAITING / PAUSED / CANCELLING / COMPLETED / CANCELLED / FAILED';
COMMENT ON COLUMN agent_turns.lease_owner IS '当前持有租约的 Worker 实例 ID';
COMMENT ON COLUMN agent_turns.lease_expires_at IS '当前租约到期时间（30s TTL，每 10s 心跳续租）';
COMMENT ON COLUMN agent_turns.lease_fencing_token IS '单调递增防脑裂令牌（每次认领/接管 +1，所有持久化写入必校验）';
COMMENT ON COLUMN agent_turns.retry_count IS '崩溃接管已重试次数';
COMMENT ON COLUMN agent_turns.max_retries IS '崩溃接管最大允许重试次数（默认 3，耗尽落 FAILED）';
COMMENT ON COLUMN agent_turns.error_code IS '失败时脱敏标准错误码（如 TURN_MAX_RETRIES_EXCEEDED）';
COMMENT ON COLUMN agent_turns.pending_steers_json IS 'L3 预留：运行中 Steering 指令队列 JSONB';
COMMENT ON COLUMN agent_turns.paused_at IS 'L3 预留：暂停时间戳';
COMMENT ON COLUMN agent_turns.cancel_requested_at IS 'L3 预留：取消请求时间戳';
COMMENT ON COLUMN agent_turns.finished_at IS 'Turn 终态完成时间';
COMMENT ON COLUMN agent_turns.created_at IS '创建时间';
COMMENT ON COLUMN agent_turns.updated_at IS '更新时间';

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

CREATE INDEX IF NOT EXISTS idx_agent_turns_tenant_session
  ON agent_turns (tenant_id, session_id, created_at DESC);

-- 6. 新增 agent_events（PG 不可变事实流 WAL）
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

COMMENT ON TABLE agent_events IS 'Agent 不可变事实事件流 WAL（会话唯一热真源，seq 严格单调连续，零物理外键）';
COMMENT ON COLUMN agent_events.id IS '事件主键（aevt_*）';
COMMENT ON COLUMN agent_events.tenant_id IS '所属租户 ID（FORCE RLS 强制隔离键）';
COMMENT ON COLUMN agent_events.session_id IS '所属会话 ID（ses_*，逻辑外键）';
COMMENT ON COLUMN agent_events.seq IS '会话公共时间线严格单调序号（从 1 起步）';
COMMENT ON COLUMN agent_events.thread_id IS '所属 Thread ID（athr_*，逻辑外键）';
COMMENT ON COLUMN agent_events.turn_id IS '所属 Turn ID（atrn_*，逻辑外键）';
COMMENT ON COLUMN agent_events.run_id IS '产生本事件的 Run ID（arun_*，逻辑外键）';
COMMENT ON COLUMN agent_events.event_type IS '事件类型（如 user/message, assistant/message, tool/result, compaction/summary 等）';
COMMENT ON COLUMN agent_events.payload_json IS '事件载荷 JSONB（超 64KB 自动转为 COS Spill 指针 {__spilled, fileId, byteLength, preview}）';
COMMENT ON COLUMN agent_events.ignorable IS '是否为可忽略的辅助/状态观测事件（不直接参与核心消息投影）';
COMMENT ON COLUMN agent_events.surface_op_json IS '可选 A2UI 画布增量操作 JSONB';
COMMENT ON COLUMN agent_events.created_at IS '事件写入时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_events_tenant_session_seq
  ON agent_events (tenant_id, session_id, seq);

CREATE INDEX IF NOT EXISTS idx_agent_events_tenant_turn
  ON agent_events (tenant_id, turn_id, seq)
  WHERE turn_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_agent_events_tenant_session_type
  ON agent_events (tenant_id, session_id, event_type, seq DESC);

-- 7. 新增 agent_ledger_entries（统一 Agent 执行账本，id 即对外 executionId）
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

COMMENT ON TABLE agent_ledger_entries IS 'Agent 统一执行账本（模型/工具/等待/委派/压缩全追踪，id 即对外 executionId，零物理外键）';
COMMENT ON COLUMN agent_ledger_entries.id IS '账本主键，对外即 executionId（aldg_*）';
COMMENT ON COLUMN agent_ledger_entries.tenant_id IS '所属租户 ID（FORCE RLS 强制隔离键）';
COMMENT ON COLUMN agent_ledger_entries.session_id IS '所属会话 ID（ses_*，逻辑外键）';
COMMENT ON COLUMN agent_ledger_entries.thread_id IS '所属 Thread ID（athr_*，逻辑外键）';
COMMENT ON COLUMN agent_ledger_entries.turn_id IS '所属 Turn ID（atrn_*，逻辑外键）';
COMMENT ON COLUMN agent_ledger_entries.origin_run_id IS '首次创建本账本条目的 Run ID（arun_*）';
COMMENT ON COLUMN agent_ledger_entries.step_seq IS '推理步序号（同一步 LLM_STEP 与其派生 TOOL_CALL 共享相同 step_seq）';
COMMENT ON COLUMN agent_ledger_entries.entry_kind IS '账本类型：LLM_STEP / TOOL_CALL / WAIT_SIGNAL / DELEGATION / COMPACTION';
COMMENT ON COLUMN agent_ledger_entries.idempotency_key IS '租户级唯一幂等键（如 turn:{turnId}:llm:step:{stepSeq}）';
COMMENT ON COLUMN agent_ledger_entries.status IS '账本状态：PLANNED / DISPATCHED / WAITING / COMPLETED / FAILED / CANCELLED / NEEDS_RECONCILE';
COMMENT ON COLUMN agent_ledger_entries.recovery_policy IS '工具 4 级副作用核实策略：SAFE_RETRY / IDEMPOTENT_REPLAY / VERIFY_BEFORE_RETRY / MANUAL_RECONCILE';
COMMENT ON COLUMN agent_ledger_entries.billing_hold_id IS '关联的 985 积分预冻结 Hold ID（恢复期严格复用，严禁二次预冻结）';
COMMENT ON COLUMN agent_ledger_entries.tool_call_id IS 'LLM 规划的 tool_call_id（用于精确匹配与防 400 mismatch）';
COMMENT ON COLUMN agent_ledger_entries.tool_name IS '被调用的工具名称';
COMMENT ON COLUMN agent_ledger_entries.wait_kind IS 'L3 预留：等待类型（HITL / OAUTH / ASYNC_TOOL 等）';
COMMENT ON COLUMN agent_ledger_entries.signal_key IS 'L3 预留：外部恢复信号路由键';
COMMENT ON COLUMN agent_ledger_entries.deadline_at IS 'L3 预留：等待超时截止时间';
COMMENT ON COLUMN agent_ledger_entries.input_hash IS '入参摘要哈希（防篡改核验）';
COMMENT ON COLUMN agent_ledger_entries.input_json IS '入参快照 JSONB（供安全重放与核实查单使用）';
COMMENT ON COLUMN agent_ledger_entries.result_json IS '执行结果 JSONB（超 64KB 自动转 COS Spill 指针）';
COMMENT ON COLUMN agent_ledger_entries.evidence_refs_json IS '外部证据引用 JSONB（如外部任务号、回执编号等）';
COMMENT ON COLUMN agent_ledger_entries.applied_at_event_seq IS '结果已应用写入 agent_events 的对应 seq（NULL 表示尚未落事件）';
COMMENT ON COLUMN agent_ledger_entries.created_at IS '创建时间';
COMMENT ON COLUMN agent_ledger_entries.updated_at IS '更新时间';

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

-- 8. 新增 agent_thread_states（显式结构化进度白板 + CAS revision）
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

COMMENT ON TABLE agent_thread_states IS 'Agent 显式结构化业务进度白板（带 CAS revision 乐观锁，抗上下文 Compaction 丢失，零物理外键）';
COMMENT ON COLUMN agent_thread_states.id IS '白板记录主键（atst_*）';
COMMENT ON COLUMN agent_thread_states.tenant_id IS '所属租户 ID（FORCE RLS 强制隔离键）';
COMMENT ON COLUMN agent_thread_states.thread_id IS '所属 Thread ID（athr_*，逻辑外键）';
COMMENT ON COLUMN agent_thread_states.namespace IS '业务命名空间（如 workflow_progress / approval_context）';
COMMENT ON COLUMN agent_thread_states.schema_version IS '白板数据结构版本号';
COMMENT ON COLUMN agent_thread_states.revision IS 'CAS 乐观锁单调递增版本号（从 1 起步）';
COMMENT ON COLUMN agent_thread_states.state_json IS '结构化白板状态正文 JSONB';
COMMENT ON COLUMN agent_thread_states.created_at IS '创建时间';
COMMENT ON COLUMN agent_thread_states.updated_at IS '更新时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_thread_states_tenant_thread_ns
  ON agent_thread_states (tenant_id, thread_id, namespace);

CREATE INDEX IF NOT EXISTS idx_agent_thread_states_tenant_thread
  ON agent_thread_states (tenant_id, thread_id);

-- 9. 为全部 5 张新表统一启用 FORCE RLS 与 lingshu_app 授权
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'agent_threads',
    'agent_turns',
    'agent_events',
    'agent_ledger_entries',
    'agent_thread_states'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_policy ON %I', tbl);
    EXECUTE format($p$
      CREATE POLICY tenant_isolation_policy ON %I
        USING (
          current_setting('app.is_platform_admin', true) = 'true'
          OR tenant_id = current_setting('app.current_tenant_id', true)
        )
        WITH CHECK (
          current_setting('app.is_platform_admin', true) = 'true'
          OR tenant_id = current_setting('app.current_tenant_id', true)
        )
    $p$, tbl);

    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lingshu_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO lingshu_app', tbl);
    END IF;
  END LOOP;
END $$;
