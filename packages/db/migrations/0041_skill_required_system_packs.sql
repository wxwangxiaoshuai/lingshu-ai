-- 948: agent_skills 新增系统能力包联动依赖列（仅总管家 system_ops 技能生效，零物理外键）
ALTER TABLE agent_skills
  ADD COLUMN IF NOT EXISTS required_system_packs jsonb NOT NULL DEFAULT '[]'::jsonb;

COMMENT ON COLUMN agent_skills.required_system_packs IS '技能执行依赖的系统能力包代码列表（仅总管家 system_ops 技能生效，加载技能时自动联动解锁）';
