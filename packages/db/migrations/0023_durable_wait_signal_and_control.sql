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
