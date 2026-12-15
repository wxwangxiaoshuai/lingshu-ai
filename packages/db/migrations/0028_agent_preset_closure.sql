-- 0028_agent_preset_closure.sql
-- Feature 953：数字员工 Preset 单草稿原子约束、版本号单调递增、协同白名单与平台试跑快照（零物理外键）

ALTER TABLE agent_presets
  ADD COLUMN IF NOT EXISTS max_allocated_version INTEGER NOT NULL DEFAULT 0;

COMMENT ON COLUMN agent_presets.max_allocated_version IS '已分配的最大版本号，新建版本在行锁下原子递增，删除草稿后不回退复用';

UPDATE agent_presets p
SET max_allocated_version = COALESCE(
  (SELECT MAX(v.version) FROM agent_preset_versions v WHERE v.agent_code = p.agent_code),
  0
);

ALTER TABLE agent_preset_versions
  ADD COLUMN IF NOT EXISTS delegate_target_codes JSONB DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS handoff_target_codes JSONB DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS last_tested_at TIMESTAMPTZ DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS config_revision INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS create_idempotency_key TEXT DEFAULT NULL;

COMMENT ON COLUMN agent_preset_versions.delegate_target_codes IS '协同委派目标数字员工编码白名单（NULL 表示不限，非空数组表示严格白名单）';
COMMENT ON COLUMN agent_preset_versions.handoff_target_codes IS '跨会话移交目标数字员工编码白名单（NULL 表示不限，非空数组表示严格白名单）';
COMMENT ON COLUMN agent_preset_versions.last_tested_at IS '平台试跑最近一次成功发起轮次时间，写回时不改变 updated_at';
COMMENT ON COLUMN agent_preset_versions.config_revision IS '配置内容乐观锁修订号，仅配置实质变更时递增 1';
COMMENT ON COLUMN agent_preset_versions.create_idempotency_key IS '创建草稿幂等键，防止网络重试重复派生草稿';

-- 数据库级兜底：每位数字员工全平台最多存在 1 份 DRAFT 草稿
CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_preset_versions_single_draft
  ON agent_preset_versions (agent_code)
  WHERE status = 'DRAFT';

-- 幂等键唯一索引：防止弱网重试或自动派生重复建版
CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_preset_versions_create_idem
  ON agent_preset_versions (agent_code, create_idempotency_key)
  WHERE create_idempotency_key IS NOT NULL;

ALTER TABLE agent_sessions
  ADD COLUMN IF NOT EXISTS preset_config_revision INTEGER DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS preset_snapshot_json JSONB DEFAULT NULL;

COMMENT ON COLUMN agent_sessions.preset_config_revision IS '平台试跑会话创建时绑定的版本配置修订号，用于配置变更后判定旧会话只读';
COMMENT ON COLUMN agent_sessions.preset_snapshot_json IS '平台试跑会话创建时固化的轻量配置快照，商业租户会话为 NULL';
