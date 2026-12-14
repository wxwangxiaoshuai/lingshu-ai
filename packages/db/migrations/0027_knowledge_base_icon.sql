ALTER TABLE knowledge_bases ADD COLUMN IF NOT EXISTS icon TEXT;
COMMENT ON COLUMN knowledge_bases.icon IS '知识库图标：预置场景标识或重采样的 48×48 RGBA 像素，空值显示默认书本图标';
