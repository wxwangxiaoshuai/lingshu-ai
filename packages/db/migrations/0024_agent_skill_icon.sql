ALTER TABLE agent_skills ADD COLUMN IF NOT EXISTS icon TEXT;
COMMENT ON COLUMN agent_skills.icon IS '技能图标，内置场景标识或固定 48 像素 RGBA 数据，空值使用默认图标';
