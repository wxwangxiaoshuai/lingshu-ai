-- 0017_agent_runtime_core.sql
-- Feature 972（W2-5a）：DSH 多租户 Agent Runtime 会话主表与单轮执行观测表
-- 严格遵守：零物理外键、逻辑外键全建复合索引、全表全列中文 COMMENT、FORCE RLS 强制隔离

-- 1. Agent 会话主表
CREATE TABLE IF NOT EXISTS agent_sessions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT,
  created_by TEXT NOT NULL,
  agent_code TEXT NOT NULL DEFAULT 'orchestrator',
  title TEXT NOT NULL,
  title_source TEXT NOT NULL DEFAULT 'TRUNCATED',
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  visibility_scope TEXT NOT NULL DEFAULT 'PRIVATE',
  spawn_source TEXT NOT NULL DEFAULT 'USER_CHAT',
  parent_session_id TEXT,
  root_session_id TEXT,
  root_trace_id TEXT,
  handoff_id TEXT,
  lead_id TEXT,
  inherited_event_count INTEGER NOT NULL DEFAULT 0,
  event_count INTEGER NOT NULL DEFAULT 0,
  archive_file_id TEXT,
  archive_version INTEGER NOT NULL DEFAULT 0,
  last_run_id TEXT,
  last_active_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  archived_at TIMESTAMPTZ,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE agent_sessions IS 'Agent 会话主表（多租户协同可见性、COS 归档指针与 W2-6 跨 Agent 谱系索引）';
COMMENT ON COLUMN agent_sessions.id IS '会话主键（ses_*）';
COMMENT ON COLUMN agent_sessions.tenant_id IS '所属租户 ID（FORCE RLS 强制隔离键）';
COMMENT ON COLUMN agent_sessions.store_id IS '归属门店 ID（STORE_SHARED 协同隔离键）';
COMMENT ON COLUMN agent_sessions.created_by IS '创建人用户 ID（PRIVATE 读写隔离键）';
COMMENT ON COLUMN agent_sessions.agent_code IS '当前绑定数字员工编码（W2-5a 默认 orchestrator）';
COMMENT ON COLUMN agent_sessions.title IS '会话标题（首条清洗截断 <=24 字，首轮后异步语义提炼 8~16 字）';
COMMENT ON COLUMN agent_sessions.title_source IS '标题来源：TRUNCATED / LLM_GENERATED / USER_RENAMED';
COMMENT ON COLUMN agent_sessions.status IS '生命周期状态：ACTIVE / ARCHIVED（归档后仅只读）';
COMMENT ON COLUMN agent_sessions.visibility_scope IS '可见范围：PRIVATE / STORE_SHARED / TENANT_SHARED';
COMMENT ON COLUMN agent_sessions.spawn_source IS '会话来源：USER_CHAT / HEADLESS_API / HANDOFF / SCHEDULED_JOB / SUBAGENT';
COMMENT ON COLUMN agent_sessions.parent_session_id IS '父会话 ID（W2-6 谱系预埋）';
COMMENT ON COLUMN agent_sessions.root_session_id IS '根会话 ID（W2-6 谱系预埋）';
COMMENT ON COLUMN agent_sessions.root_trace_id IS '根链路追踪 ID（W2-6 谱系预埋）';
COMMENT ON COLUMN agent_sessions.handoff_id IS '触发本会话的交接单 ID（W2-6 谱系预埋）';
COMMENT ON COLUMN agent_sessions.lead_id IS '关联线索 ID（W2-6 谱系预埋）';
COMMENT ON COLUMN agent_sessions.inherited_event_count IS '继承自父会话的事件前缀条数（DSH isSeeded 切分点）';
COMMENT ON COLUMN agent_sessions.event_count IS '当前已持久化 SessionEvent 总数';
COMMENT ON COLUMN agent_sessions.archive_file_id IS '993 COS 最新归档文件 ID（agent/session_archive）';
COMMENT ON COLUMN agent_sessions.archive_version IS '归档单调递增版本号（乐观锁防乱序覆盖）';
COMMENT ON COLUMN agent_sessions.last_run_id IS '最近一次执行的 Run ID（arun_*）';
COMMENT ON COLUMN agent_sessions.last_active_at IS '最近活跃时间（游标分页排序主列）';
COMMENT ON COLUMN agent_sessions.archived_at IS '手动归档时间';
COMMENT ON COLUMN agent_sessions.deleted_at IS '软删除时间（普通列表过滤，COS 归档留存备查）';
COMMENT ON COLUMN agent_sessions.created_at IS '创建时间';
COMMENT ON COLUMN agent_sessions.updated_at IS '更新时间';

CREATE INDEX IF NOT EXISTS idx_agent_sessions_tenant_active
  ON agent_sessions (tenant_id, last_active_at DESC, id DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_agent_sessions_tenant_store
  ON agent_sessions (tenant_id, store_id, visibility_scope)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_agent_sessions_tenant_lineage
  ON agent_sessions (tenant_id, root_session_id, parent_session_id);

CREATE INDEX IF NOT EXISTS idx_agent_sessions_tenant_handoff
  ON agent_sessions (tenant_id, handoff_id)
  WHERE handoff_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_agent_sessions_tenant_lead
  ON agent_sessions (tenant_id, lead_id)
  WHERE lead_id IS NOT NULL;

-- 2. Agent 单轮执行与 4 维观测主表
CREATE TABLE IF NOT EXISTS agent_runs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  store_id TEXT,
  triggered_by TEXT NOT NULL,
  trace_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  agent_code TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'RUNNING',
  turn_end_reason TEXT,
  abort_timing TEXT,
  client_disconnected BOOLEAN NOT NULL DEFAULT FALSE,
  thinking_mode TEXT NOT NULL DEFAULT 'AUTO',
  output_compliance_mode TEXT NOT NULL DEFAULT 'POST_AUDIT_ANNOTATE',
  coalesced_message_count INTEGER NOT NULL DEFAULT 1,
  step_count INTEGER NOT NULL DEFAULT 0,
  max_steps INTEGER NOT NULL,
  max_run_credits INTEGER NOT NULL,
  ttft_ms INTEGER,
  first_step_ms INTEGER,
  total_duration_ms INTEGER,
  tool_call_count INTEGER NOT NULL DEFAULT 0,
  tool_success_count INTEGER NOT NULL DEFAULT 0,
  tool_error_count INTEGER NOT NULL DEFAULT 0,
  tool_total_ms INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_hit_tokens INTEGER NOT NULL DEFAULT 0,
  cache_hit_rate_bps INTEGER NOT NULL DEFAULT 0,
  consumed_credits INTEGER NOT NULL DEFAULT 0,
  wasted_credits INTEGER NOT NULL DEFAULT 0,
  wasted_credit_ratio_bps INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE agent_runs IS 'Agent 单轮执行与 4 维运行观测主表（时延/工具/Token缓存/成本有效率及主动中断时机）';
COMMENT ON COLUMN agent_runs.id IS 'Run 主键（arun_*）';
COMMENT ON COLUMN agent_runs.tenant_id IS '所属租户 ID（FORCE RLS 强制隔离键）';
COMMENT ON COLUMN agent_runs.session_id IS '所属会话 ID（逻辑外键指向 agent_sessions.id）';
COMMENT ON COLUMN agent_runs.store_id IS '归属门店 ID';
COMMENT ON COLUMN agent_runs.triggered_by IS '触发用户或系统操作人 ID';
COMMENT ON COLUMN agent_runs.trace_id IS '全链路追踪 ID';
COMMENT ON COLUMN agent_runs.idempotency_key IS '请求幂等键（同租户唯一防重放双跑）';
COMMENT ON COLUMN agent_runs.agent_code IS '执行本次 Run 的数字员工编码';
COMMENT ON COLUMN agent_runs.status IS '运行状态：RUNNING / COMPLETED / ABORTED / FAILED';
COMMENT ON COLUMN agent_runs.turn_end_reason IS '终态结束原因（10 枚举，含 W2-5b 预留 HITL_SUSPENDED）';
COMMENT ON COLUMN agent_runs.abort_timing IS '用户主动中止时机（仅 USER_ABORTED 必填）：BEFORE_FIRST_TOKEN / DURING_STREAMING / DURING_TOOL';
COMMENT ON COLUMN agent_runs.client_disconnected IS '是否发生 SSE 客户端意外断连（与主动中止正交）';
COMMENT ON COLUMN agent_runs.thinking_mode IS '本轮推理档位偏好：AUTO / DEEP';
COMMENT ON COLUMN agent_runs.output_compliance_mode IS '本轮输出合规策略：POST_AUDIT_ANNOTATE / BUFFER_BEFORE_SEND';
COMMENT ON COLUMN agent_runs.coalesced_message_count IS '本轮合并处理的用户消息条数（排队合并观测）';
COMMENT ON COLUMN agent_runs.step_count IS '实际执行步数';
COMMENT ON COLUMN agent_runs.max_steps IS '本轮生效的 Harness 最大步数快照';
COMMENT ON COLUMN agent_runs.max_run_credits IS '本轮生效的 Harness 最大积分预算快照';
COMMENT ON COLUMN agent_runs.ttft_ms IS '时延维：首字延迟（毫秒）';
COMMENT ON COLUMN agent_runs.first_step_ms IS '时延维：首步反馈延迟（毫秒）';
COMMENT ON COLUMN agent_runs.total_duration_ms IS '时延维：本轮总耗时（毫秒）';
COMMENT ON COLUMN agent_runs.tool_call_count IS '工具维：工具调用总次数';
COMMENT ON COLUMN agent_runs.tool_success_count IS '工具维：工具成功次数';
COMMENT ON COLUMN agent_runs.tool_error_count IS '工具维：工具失败或超时次数';
COMMENT ON COLUMN agent_runs.tool_total_ms IS '工具维：工具累计耗时（毫秒）';
COMMENT ON COLUMN agent_runs.input_tokens IS 'Token与缓存维：输入 Token 总数';
COMMENT ON COLUMN agent_runs.output_tokens IS 'Token与缓存维：输出 Token 总数';
COMMENT ON COLUMN agent_runs.cache_hit_tokens IS 'Token与缓存维：Prompt Cache 命中 Token 数';
COMMENT ON COLUMN agent_runs.cache_hit_rate_bps IS 'Token与缓存维：缓存命中率万分比（0..10000 整数）';
COMMENT ON COLUMN agent_runs.consumed_credits IS '成本与有效率维：本轮实耗积分';
COMMENT ON COLUMN agent_runs.wasted_credits IS '成本与有效率维：中止/熔断/失败步骤产生的无效消耗积分';
COMMENT ON COLUMN agent_runs.wasted_credit_ratio_bps IS '成本与有效率维：无效消耗积分占比万分比（0..10000 整数）';
COMMENT ON COLUMN agent_runs.error_code IS '失败时脱敏标准错误码';
COMMENT ON COLUMN agent_runs.started_at IS '运行开始时间';
COMMENT ON COLUMN agent_runs.finished_at IS '运行结束时间';
COMMENT ON COLUMN agent_runs.created_at IS '创建时间';
COMMENT ON COLUMN agent_runs.updated_at IS '更新时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_runs_tenant_idem
  ON agent_runs (tenant_id, idempotency_key);

CREATE INDEX IF NOT EXISTS idx_agent_runs_tenant_session_created
  ON agent_runs (tenant_id, session_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_agent_runs_tenant_status_created
  ON agent_runs (tenant_id, status, created_at DESC);

-- 3. 统一启用 FORCE RLS 与 lingshu_app 授权
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['agent_sessions', 'agent_runs']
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
