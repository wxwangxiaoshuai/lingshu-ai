-- 0043: AI 总管家主动托管与定时事件驱动例行任务（Feature 946）
-- 严格遵守零物理外键 DDL，全表全字段中文 COMMENT，支持多租户隔离与 RLS 纵深防线

-- 1. 主动托管任务配置表
CREATE TABLE IF NOT EXISTS proactive_routines (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  scope TEXT NOT NULL,
  store_id TEXT NULL,
  owner_user_id TEXT NOT NULL,
  recipient_policy TEXT NOT NULL DEFAULT 'CREATOR_ONLY',
  kind TEXT NOT NULL,
  routine_type TEXT NOT NULL,
  name TEXT NOT NULL,
  schedule_config_json JSONB NULL,
  threshold_config_json JSONB NULL,
  instruction_text TEXT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  status_reason TEXT NULL,
  consecutive_credit_skips INTEGER NOT NULL DEFAULT 0,
  consecutive_errors INTEGER NOT NULL DEFAULT 0,
  next_run_at TIMESTAMPTZ NULL,
  last_run_at TIMESTAMPTZ NULL,
  last_run_status TEXT NULL,
  last_triggered_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ NULL
);

COMMENT ON TABLE proactive_routines IS 'AI 总管家主动托管任务配置表（周期例行与 0 积分阈值巡检）';
COMMENT ON COLUMN proactive_routines.id IS '主动托管任务主键 ID（prtn_*）';
COMMENT ON COLUMN proactive_routines.tenant_id IS '所属租户 ID（逻辑外键）';
COMMENT ON COLUMN proactive_routines.scope IS '任务作用域：TENANT / STORE / USER';
COMMENT ON COLUMN proactive_routines.store_id IS '关联门店 ID（逻辑外键，scope=STORE 时必填）';
COMMENT ON COLUMN proactive_routines.owner_user_id IS '创建人或 USER 视角归属用户 ID（逻辑外键）';
COMMENT ON COLUMN proactive_routines.recipient_policy IS '接收人策略：CREATOR_ONLY / SCOPE_MANAGERS';
COMMENT ON COLUMN proactive_routines.kind IS '托管大类：SCHEDULED（周期例行）/ THRESHOLD（阈值巡检）';
COMMENT ON COLUMN proactive_routines.routine_type IS '场景类型：BUSINESS_BRIEF / CUSTOM_ROUTINE / CREDIT_LOW_ALERT / APPROVAL_EXPIRY_ALERT / DESKTOP_OFFLINE_ALERT';
COMMENT ON COLUMN proactive_routines.name IS '人类可读任务名称（≤ 80 字）';
COMMENT ON COLUMN proactive_routines.schedule_config_json IS '东八区周期调度配置 JSON（零 Cron）';
COMMENT ON COLUMN proactive_routines.threshold_config_json IS '阈值探针配置 JSON（阈值、单位与冷却期分钟数）';
COMMENT ON COLUMN proactive_routines.instruction_text IS '自定义周期指令正文（≤ 500 字，仅 CUSTOM_ROUTINE 使用）';
COMMENT ON COLUMN proactive_routines.status IS '运行状态：ACTIVE / PAUSED_MANUAL / PAUSED_INSUFFICIENT_CREDITS / PAUSED_ERROR / PAUSED_PERMISSION_REVOKED';
COMMENT ON COLUMN proactive_routines.status_reason IS '暂停或异常原因中文摘要';
COMMENT ON COLUMN proactive_routines.consecutive_credit_skips IS '连续余额不足跳过次数（达 3 自动暂停，成功执行归零）';
COMMENT ON COLUMN proactive_routines.consecutive_errors IS '连续系统异常失败次数（达 3 自动暂停，成功执行归零）';
COMMENT ON COLUMN proactive_routines.next_run_at IS '下次计划触发时间（UTC，仅 SCHEDULED 使用）';
COMMENT ON COLUMN proactive_routines.last_run_at IS '最近一次正式执行时间';
COMMENT ON COLUMN proactive_routines.last_run_status IS '最近一次正式执行状态';
COMMENT ON COLUMN proactive_routines.last_triggered_at IS '阈值探针最近一次正式告警时间（冷却期基准；试跑不更新）';
COMMENT ON COLUMN proactive_routines.created_at IS '创建时间';
COMMENT ON COLUMN proactive_routines.updated_at IS '更新时间';
COMMENT ON COLUMN proactive_routines.deleted_at IS '软删除时间';

CREATE INDEX IF NOT EXISTS idx_prtn_due_scan
  ON proactive_routines (status, kind, next_run_at)
  WHERE deleted_at IS NULL AND status = 'ACTIVE';

CREATE INDEX IF NOT EXISTS idx_prtn_tenant_scope
  ON proactive_routines (tenant_id, scope, store_id, owner_user_id)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_prtn_tenant_owner
  ON proactive_routines (tenant_id, owner_user_id)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_prtn_tenant_store
  ON proactive_routines (tenant_id, store_id)
  WHERE deleted_at IS NULL AND store_id IS NOT NULL;

-- 2. 托管任务执行历史与幂等窗口表
CREATE TABLE IF NOT EXISTS proactive_routine_runs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  routine_id TEXT NOT NULL,
  window_key TEXT NOT NULL,
  trigger_mode TEXT NOT NULL,
  status TEXT NOT NULL,
  consumed_points INTEGER NOT NULL DEFAULT 0,
  summary_text TEXT NULL,
  error_message TEXT NULL,
  agent_run_id TEXT NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE proactive_routine_runs IS '主动托管任务执行历史与数据库级幂等窗口表';
COMMENT ON COLUMN proactive_routine_runs.id IS '执行记录主键 ID（prun_*）';
COMMENT ON COLUMN proactive_routine_runs.tenant_id IS '所属租户 ID（逻辑外键）';
COMMENT ON COLUMN proactive_routine_runs.routine_id IS '所属托管任务 ID（逻辑外键）';
COMMENT ON COLUMN proactive_routine_runs.window_key IS '幂等窗口键（同租户同任务唯一）';
COMMENT ON COLUMN proactive_routine_runs.trigger_mode IS '触发方式：SCHEDULED / PROBE / MANUAL_TEST';
COMMENT ON COLUMN proactive_routine_runs.status IS '执行状态：RUNNING / SUCCEEDED / SKIPPED_CREDIT / SKIPPED_QUIET / SKIPPED_COOLDOWN / SKIPPED_NORMAL / FAILED';
COMMENT ON COLUMN proactive_routine_runs.consumed_points IS '本次消耗整数能量点（探针与跳过为 0）';
COMMENT ON COLUMN proactive_routine_runs.summary_text IS '执行结果中文摘要（供最近 5 次历史展示）';
COMMENT ON COLUMN proactive_routine_runs.error_message IS '脱敏后的中文失败原因';
COMMENT ON COLUMN proactive_routine_runs.agent_run_id IS '关联 agent_runs.id（仅 AI 代理执行时有值）';
COMMENT ON COLUMN proactive_routine_runs.started_at IS '执行开始时间';
COMMENT ON COLUMN proactive_routine_runs.finished_at IS '执行结束时间';
COMMENT ON COLUMN proactive_routine_runs.created_at IS '记录创建时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_prun_tenant_routine_window
  ON proactive_routine_runs (tenant_id, routine_id, window_key);

CREATE INDEX IF NOT EXISTS idx_prun_tenant_routine_recent
  ON proactive_routine_runs (tenant_id, routine_id, created_at DESC);

-- 3. 纯净「管家播报」收件箱表
CREATE TABLE IF NOT EXISTS proactive_broadcast_items (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  routine_id TEXT NULL,
  run_id TEXT NULL,
  broadcast_kind TEXT NOT NULL,
  title TEXT NOT NULL,
  card_payload_json JSONB NOT NULL,
  read_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE proactive_broadcast_items IS '商家端工作台纯净「管家播报」收件箱表（按租户与用户物理隔离）';
COMMENT ON COLUMN proactive_broadcast_items.id IS '播报条目主键 ID（pbc_*）';
COMMENT ON COLUMN proactive_broadcast_items.tenant_id IS '所属租户 ID（逻辑外键）';
COMMENT ON COLUMN proactive_broadcast_items.user_id IS '接收人用户 ID（逻辑外键，物理隔离）';
COMMENT ON COLUMN proactive_broadcast_items.routine_id IS '关联托管任务 ID（逻辑外键，晨间合并可为空）';
COMMENT ON COLUMN proactive_broadcast_items.run_id IS '关联执行记录 ID（逻辑外键）';
COMMENT ON COLUMN proactive_broadcast_items.broadcast_kind IS '播报类型：BRIEF / THRESHOLD_ALERT / MORNING_DIGEST / CREDIT_SKIP / AUTO_PAUSED / PERMISSION_PAUSED';
COMMENT ON COLUMN proactive_broadcast_items.title IS '播报中文标题';
COMMENT ON COLUMN proactive_broadcast_items.card_payload_json IS 'ProactiveBriefCard 标准载荷 JSON';
COMMENT ON COLUMN proactive_broadcast_items.read_at IS '已读时间（NULL 表示未读）';
COMMENT ON COLUMN proactive_broadcast_items.created_at IS '投递时间';

CREATE INDEX IF NOT EXISTS idx_pbc_tenant_user_feed
  ON proactive_broadcast_items (tenant_id, user_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_pbc_tenant_user_unread
  ON proactive_broadcast_items (tenant_id, user_id)
  WHERE read_at IS NULL;

-- 4. 夜间静默异常暂存表
CREATE TABLE IF NOT EXISTS proactive_quiet_alert_buffers (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  routine_id TEXT NOT NULL,
  routine_type TEXT NOT NULL,
  scope TEXT NOT NULL,
  store_id TEXT NULL,
  recipient_user_ids_json JSONB NOT NULL,
  first_triggered_at TIMESTAMPTZ NOT NULL,
  last_reading_json JSONB NOT NULL,
  flush_after_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE proactive_quiet_alert_buffers IS '夜间东八区静默期阈值异常暂存表（供次日触达窗口二次核验合并）';
COMMENT ON COLUMN proactive_quiet_alert_buffers.id IS '暂存记录主键 ID（pqbf_*）';
COMMENT ON COLUMN proactive_quiet_alert_buffers.tenant_id IS '所属租户 ID（逻辑外键）';
COMMENT ON COLUMN proactive_quiet_alert_buffers.routine_id IS '关联阈值托管任务 ID（逻辑外键）';
COMMENT ON COLUMN proactive_quiet_alert_buffers.routine_type IS '阈值场景类型';
COMMENT ON COLUMN proactive_quiet_alert_buffers.scope IS '任务作用域';
COMMENT ON COLUMN proactive_quiet_alert_buffers.store_id IS '关联门店 ID（逻辑外键）';
COMMENT ON COLUMN proactive_quiet_alert_buffers.recipient_user_ids_json IS '拟接收人用户 ID 列表快照';
COMMENT ON COLUMN proactive_quiet_alert_buffers.first_triggered_at IS '首次命中阈值时间';
COMMENT ON COLUMN proactive_quiet_alert_buffers.last_reading_json IS '最近一次探针读数快照';
COMMENT ON COLUMN proactive_quiet_alert_buffers.flush_after_at IS '次日东八区触达窗口开启 UTC 时间';
COMMENT ON COLUMN proactive_quiet_alert_buffers.status IS '处理状态：PENDING / FLUSHED / RESOLVED_SILENTLY';
COMMENT ON COLUMN proactive_quiet_alert_buffers.created_at IS '创建时间';
COMMENT ON COLUMN proactive_quiet_alert_buffers.updated_at IS '更新时间';

CREATE INDEX IF NOT EXISTS idx_pqbf_pending_flush
  ON proactive_quiet_alert_buffers (status, flush_after_at)
  WHERE status = 'PENDING';

CREATE UNIQUE INDEX IF NOT EXISTS uq_pqbf_tenant_routine_pending
  ON proactive_quiet_alert_buffers (tenant_id, routine_id)
  WHERE status = 'PENDING';

-- 5. 底层 RLS 纵深防线（与既有业务表保持一致）
ALTER TABLE proactive_routines ENABLE ROW LEVEL SECURITY;
ALTER TABLE proactive_routines FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS proactive_routines_tenant_isolation ON proactive_routines;
CREATE POLICY proactive_routines_tenant_isolation ON proactive_routines
  USING (
    current_setting('app.is_platform_admin', true) = 'true'
    OR tenant_id = current_setting('app.current_tenant_id', true)
  )
  WITH CHECK (
    current_setting('app.is_platform_admin', true) = 'true'
    OR tenant_id = current_setting('app.current_tenant_id', true)
  );

ALTER TABLE proactive_routine_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE proactive_routine_runs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS proactive_routine_runs_tenant_isolation ON proactive_routine_runs;
CREATE POLICY proactive_routine_runs_tenant_isolation ON proactive_routine_runs
  USING (
    current_setting('app.is_platform_admin', true) = 'true'
    OR tenant_id = current_setting('app.current_tenant_id', true)
  )
  WITH CHECK (
    current_setting('app.is_platform_admin', true) = 'true'
    OR tenant_id = current_setting('app.current_tenant_id', true)
  );

ALTER TABLE proactive_broadcast_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE proactive_broadcast_items FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS proactive_broadcast_items_tenant_isolation ON proactive_broadcast_items;
CREATE POLICY proactive_broadcast_items_tenant_isolation ON proactive_broadcast_items
  USING (
    current_setting('app.is_platform_admin', true) = 'true'
    OR tenant_id = current_setting('app.current_tenant_id', true)
  )
  WITH CHECK (
    current_setting('app.is_platform_admin', true) = 'true'
    OR tenant_id = current_setting('app.current_tenant_id', true)
  );

ALTER TABLE proactive_quiet_alert_buffers ENABLE ROW LEVEL SECURITY;
ALTER TABLE proactive_quiet_alert_buffers FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS proactive_quiet_alert_buffers_tenant_isolation ON proactive_quiet_alert_buffers;
CREATE POLICY proactive_quiet_alert_buffers_tenant_isolation ON proactive_quiet_alert_buffers
  USING (
    current_setting('app.is_platform_admin', true) = 'true'
    OR tenant_id = current_setting('app.current_tenant_id', true)
  )
  WITH CHECK (
    current_setting('app.is_platform_admin', true) = 'true'
    OR tenant_id = current_setting('app.current_tenant_id', true)
  );
