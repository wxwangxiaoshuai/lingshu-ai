ALTER TABLE agent_skills ADD COLUMN IF NOT EXISTS preparation JSONB;
COMMENT ON COLUMN agent_skills.preparation IS '技能准备信息、资料来源、岗位补充说明与样例格式。空值继承岗位说明并保留旧纯文本';
