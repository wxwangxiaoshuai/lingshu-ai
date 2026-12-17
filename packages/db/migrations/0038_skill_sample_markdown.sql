-- 正文统一按 Markdown 渲染，保留原文和所有准备项，仅清除已废弃的格式标志。
UPDATE agent_skills SET preparation = preparation - 'format'
WHERE jsonb_typeof(preparation) = 'object' AND preparation ? 'format';
COMMENT ON COLUMN agent_skills.preparation IS '技能准备信息、资料来源与岗位补充说明。空值继承岗位说明';
