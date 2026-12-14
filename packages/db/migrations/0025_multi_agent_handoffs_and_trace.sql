-- 0025_multi_agent_handoffs_and_trace.sql
-- Feature 960（L5）：跨会话 9 态防环 Handoff 表（agent_handoffs）与模型调用 Agent 链路对账列
-- 严格遵守：零物理外键、逻辑外键全建复合索引、全表全列中文 COMMENT、FORCE RLS 强制隔离

-- 1. 新增跨会话 9 态防环业务事件交接表（agent_handoffs）
CREATE TABLE IF NOT EXISTS agent_handoffs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT,
  source_session_id TEXT NOT NULL,
  source_thread_id TEXT NOT NULL,
  source_turn_id TEXT NOT NULL,
  target_session_id TEXT,
  target_thread_id TEXT,
  root_session_id TEXT NOT NULL,
  parent_handoff_id TEXT,
  root_trace_id TEXT NOT NULL,
  handoff_type TEXT NOT NULL CHECK (handoff_type IN ('DELEGATION', 'LEAD_TRANSFER', 'ESCALATION', 'RESULT_RETURN')),
  status TEXT NOT NULL DEFAULT 'CREATED' CHECK (
    status IN ('CREATED', 'PENDING_GATE', 'DISPATCHED', 'ACCEPTED', 'COMPLETED', 'REJECTED', 'FAILED', 'EXPIRED', 'CANCELLED')
  ),
  hop_count INTEGER NOT NULL DEFAULT 1 CHECK (hop_count >= 1 AND hop_count <= 10),
  visited_agents_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  from_agent_code TEXT NOT NULL,
  to_agent_code TEXT NOT NULL,
  triggered_by TEXT NOT NULL,
  approval_id TEXT,
  idempotency_key TEXT NOT NULL,
  packet_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  outcome_json JSONB,
  expires_at TIMESTAMPTZ NOT NULL,
  accepted_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE agent_handoffs IS '跨会话 9 态防环业务事件交接主表（零物理外键，FORCE RLS 多租户隔离）';
COMMENT ON COLUMN agent_handoffs.id IS '交接单主键（hnd_*）';
COMMENT ON COLUMN agent_handoffs.tenant_id IS '所属租户 ID（FORCE RLS 强制隔离键）';
COMMENT ON COLUMN agent_handoffs.store_id IS '所属门店 ID（可空，逻辑外键）';
COMMENT ON COLUMN agent_handoffs.source_session_id IS '发起交接的源会话 ID（ses_*，逻辑外键）';
COMMENT ON COLUMN agent_handoffs.source_thread_id IS '发起交接的源 Thread ID（athr_*，逻辑外键）';
COMMENT ON COLUMN agent_handoffs.source_turn_id IS '发起交接的源 Turn ID（atrn_*，逻辑外键）';
COMMENT ON COLUMN agent_handoffs.target_session_id IS '派发生成的目标新会话 ID（ses_*，逻辑外键）';
COMMENT ON COLUMN agent_handoffs.target_thread_id IS '派发生成的目标首 Thread ID（athr_*，逻辑外键）';
COMMENT ON COLUMN agent_handoffs.root_session_id IS '交接血缘链根会话 ID（防环与跳数累计依据）';
COMMENT ON COLUMN agent_handoffs.parent_handoff_id IS '上游父交接单 ID（hnd_*，逻辑外键）';
COMMENT ON COLUMN agent_handoffs.root_trace_id IS '根链路追踪 TraceId';
COMMENT ON COLUMN agent_handoffs.handoff_type IS '交接类型：DELEGATION/LEAD_TRANSFER/ESCALATION/RESULT_RETURN';
COMMENT ON COLUMN agent_handoffs.status IS '9 态交接状态机：CREATED/PENDING_GATE/DISPATCHED/ACCEPTED/COMPLETED/REJECTED/FAILED/EXPIRED/CANCELLED';
COMMENT ON COLUMN agent_handoffs.hop_count IS '当前交接跳数（1..5 放行，超过 5 阻断防环）';
COMMENT ON COLUMN agent_handoffs.visited_agents_json IS '已访问数字员工编码数组（JSON 字符串数组，防环依据）';
COMMENT ON COLUMN agent_handoffs.from_agent_code IS '发起数字员工编码';
COMMENT ON COLUMN agent_handoffs.to_agent_code IS '目标接收数字员工编码';
COMMENT ON COLUMN agent_handoffs.triggered_by IS '触发交接的操作用户 ID（逻辑外键）';
COMMENT ON COLUMN agent_handoffs.approval_id IS 'PENDING_GATE 态关联的 hitl_approvals 审批单 ID（hitl_*，逻辑外键）';
COMMENT ON COLUMN agent_handoffs.idempotency_key IS '租户内交接幂等键';
COMMENT ON COLUMN agent_handoffs.packet_json IS '4 段式脱敏交接包 JSONB（routing/brief/refs/governance）';
COMMENT ON COLUMN agent_handoffs.outcome_json IS '终态回执摘要与错误码 JSONB';
COMMENT ON COLUMN agent_handoffs.expires_at IS '交接单 TTL 过期时间（默认 24 小时）';
COMMENT ON COLUMN agent_handoffs.accepted_at IS '目标数字员工受理时间';
COMMENT ON COLUMN agent_handoffs.completed_at IS '交接单到达终态时间';
COMMENT ON COLUMN agent_handoffs.created_at IS '创建时间';
COMMENT ON COLUMN agent_handoffs.updated_at IS '更新时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_handoffs_tenant_idem
  ON agent_handoffs (tenant_id, idempotency_key);

CREATE INDEX IF NOT EXISTS idx_agent_handoffs_tenant_root
  ON agent_handoffs (tenant_id, root_session_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_agent_handoffs_tenant_source
  ON agent_handoffs (tenant_id, source_session_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_agent_handoffs_tenant_target
  ON agent_handoffs (tenant_id, target_session_id)
  WHERE target_session_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_agent_handoffs_status_expires
  ON agent_handoffs (status, expires_at)
  WHERE status IN ('CREATED', 'PENDING_GATE', 'DISPATCHED', 'ACCEPTED');

-- 启用 FORCE RLS 与 lingshu_app 授权
ALTER TABLE agent_handoffs ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_handoffs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_policy ON agent_handoffs;
CREATE POLICY tenant_isolation_policy ON agent_handoffs
  USING (
    current_setting('app.is_platform_admin', true) = 'true'
    OR tenant_id = current_setting('app.current_tenant_id', true)
  )
  WITH CHECK (
    current_setting('app.is_platform_admin', true) = 'true'
    OR tenant_id = current_setting('app.current_tenant_id', true)
  );

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lingshu_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON agent_handoffs TO lingshu_app;
  END IF;
END $$;

-- 2. 既有表 model_invocation_logs 新增 Agent 链路对账 JSONB 列与部分索引
ALTER TABLE model_invocation_logs
  ADD COLUMN IF NOT EXISTS agent_trace_json JSONB;

COMMENT ON COLUMN model_invocation_logs.agent_trace_json IS
  'Agent 链路对账标识（sessionId/threadId/turnId/runId/stepSeq/agentCode）';

CREATE INDEX IF NOT EXISTS idx_minv_agent_turn
  ON model_invocation_logs ((agent_trace_json->>'turnId'))
  WHERE agent_trace_json IS NOT NULL;
