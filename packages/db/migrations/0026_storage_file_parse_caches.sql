-- 0026_storage_file_parse_caches.sql
-- Feature 956：文件多模态解析持久化缓存表（storage_file_parse_caches）
-- 严格遵守：零物理外键、逻辑外键全建复合索引、全表全列中文 COMMENT、FORCE RLS 强制隔离

CREATE TABLE IF NOT EXISTS storage_file_parse_caches (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  file_id TEXT NOT NULL,
  modality TEXT NOT NULL CHECK (modality IN ('image', 'audio', 'document')),
  bridge_strategy_version TEXT NOT NULL,
  parse_source TEXT NOT NULL CHECK (parse_source IN ('local_extract', 'bridge_asr', 'bridge_ocr', 'bridge_vision')),
  parsed_text TEXT NOT NULL,
  char_count INTEGER NOT NULL CHECK (char_count >= 0),
  duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0),
  page_count INTEGER CHECK (page_count IS NULL OR page_count >= 0),
  summary_preview TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE storage_file_parse_caches IS '文件多模态解析结果持久化缓存表（防重试与跨会话重复扣费，零物理外键，FORCE RLS 多租户隔离）';
COMMENT ON COLUMN storage_file_parse_caches.id IS '解析缓存主键（fpc_*）';
COMMENT ON COLUMN storage_file_parse_caches.tenant_id IS '所属租户 ID（逻辑外键，FORCE RLS 强制隔离键）';
COMMENT ON COLUMN storage_file_parse_caches.file_id IS '关联文件 ID（storage_files.id，逻辑外键）';
COMMENT ON COLUMN storage_file_parse_caches.modality IS '解析模态：image | audio | document';
COMMENT ON COLUMN storage_file_parse_caches.bridge_strategy_version IS '桥接策略版本指纹（本地提取固定为 local_v1，策略变更自动失效）';
COMMENT ON COLUMN storage_file_parse_caches.parse_source IS '解析来源：local_extract | bridge_asr | bridge_ocr | bridge_vision';
COMMENT ON COLUMN storage_file_parse_caches.parsed_text IS '解析正文（直存 PG TOAST 压缩，安全截断上限 2MB）';
COMMENT ON COLUMN storage_file_parse_caches.char_count IS '解析正文原文总字符数（超 2MB 截断时保留原值）';
COMMENT ON COLUMN storage_file_parse_caches.duration_ms IS '音频实际时长（毫秒，可空）';
COMMENT ON COLUMN storage_file_parse_caches.page_count IS '文档总页数（可空）';
COMMENT ON COLUMN storage_file_parse_caches.summary_preview IS '前段摘要（<=600 字，供超长文档 read_attachment 指针注入）';
COMMENT ON COLUMN storage_file_parse_caches.created_at IS '创建时间（UTC）';
COMMENT ON COLUMN storage_file_parse_caches.updated_at IS '更新时间（UTC）';

CREATE UNIQUE INDEX IF NOT EXISTS uq_file_parse_cache_tenant_file_ver
  ON storage_file_parse_caches (tenant_id, file_id, bridge_strategy_version);

CREATE INDEX IF NOT EXISTS idx_file_parse_cache_tenant_file
  ON storage_file_parse_caches (tenant_id, file_id);

-- 启用 FORCE RLS 与 lingshu_app 授权
ALTER TABLE storage_file_parse_caches ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage_file_parse_caches FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_policy ON storage_file_parse_caches;
CREATE POLICY tenant_isolation_policy ON storage_file_parse_caches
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
    GRANT SELECT, INSERT, UPDATE, DELETE ON storage_file_parse_caches TO lingshu_app;
  END IF;
END $$;
