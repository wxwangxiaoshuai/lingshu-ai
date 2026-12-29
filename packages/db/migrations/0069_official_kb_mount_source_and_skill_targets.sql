-- 0069_official_kb_mount_source_and_skill_targets.sql
-- Feature 906：官方知识库挂载来源/卸载原因追溯与行业技能目标专项员工映射（零物理外键、全中文注释）

ALTER TABLE kb_tenant_mounts
  ADD COLUMN IF NOT EXISTS mount_source TEXT NOT NULL DEFAULT 'USER_MANUAL',
  ADD COLUMN IF NOT EXISTS unmount_reason TEXT;

CREATE INDEX IF NOT EXISTS idx_kb_tenant_mounts_tenant_kb_latest
  ON kb_tenant_mounts (tenant_id, kb_id, created_at DESC, id DESC);

COMMENT ON COLUMN kb_tenant_mounts.mount_source IS '挂载来源：SYSTEM_AUTO-系统注册或切行业自动挂载, USER_MANUAL-企业老板手动挂载';
COMMENT ON COLUMN kb_tenant_mounts.unmount_reason IS '卸载原因（仅 deleted_at 非空时有值）：USER_MANUAL-老板手动卸载（触发防回挂）, SYSTEM_INDUSTRY_SWITCH-切换企业主行业系统自动卸载（切回可恢复）, PLATFORM_DELETED-平台删除官方库联动清理';

ALTER TABLE agent_skills
  ADD COLUMN IF NOT EXISTS target_agent_codes JSONB NOT NULL DEFAULT '[]'::jsonb;

COMMENT ON COLUMN agent_skills.target_agent_codes IS '适用专项数字员工编码列表（仅 INDUSTRY 层技能生效；为空表示不额外并入专项员工、仅总管家可见）';
