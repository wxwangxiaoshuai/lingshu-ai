-- 941: 知识库文档版本可重放输入。失败重跑、漏投补扫和消费端缺原文时按版本读取。
-- 严格遵守：零物理外键、全表与字段中文 COMMENT、逻辑外键建索引、FORCE RLS、lingshu_app 授权

CREATE TABLE IF NOT EXISTS kb_document_replay_inputs (
  id                TEXT PRIMARY KEY,
  tenant_id         TEXT NOT NULL,
  document_id       TEXT NOT NULL,
  target_version    INTEGER NOT NULL,
  source_type       TEXT NOT NULL,
  plain_text        TEXT,
  qa_items_json     JSONB,
  force_ocr         BOOLEAN,
  image_parse_mode  TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE kb_document_replay_inputs IS '知识库文档版本可重放输入（按租户+文档+目标版本唯一，启用 FORCE RLS）';
COMMENT ON COLUMN kb_document_replay_inputs.id IS '重放输入行主键';
COMMENT ON COLUMN kb_document_replay_inputs.tenant_id IS '归属租户 ID（逻辑外键）';
COMMENT ON COLUMN kb_document_replay_inputs.document_id IS '知识文档 ID（逻辑外键）';
COMMENT ON COLUMN kb_document_replay_inputs.target_version IS '该输入对应的目标版本号';
COMMENT ON COLUMN kb_document_replay_inputs.source_type IS '来源类型：PLAIN_TEXT / QA_SET / FILE / IMAGE';
COMMENT ON COLUMN kb_document_replay_inputs.plain_text IS '纯文本原文；文件类可空，正文从已确认文件读取';
COMMENT ON COLUMN kb_document_replay_inputs.qa_items_json IS '问答条目 JSON；非问答可空';
COMMENT ON COLUMN kb_document_replay_inputs.force_ocr IS '是否强制 OCR；文件/图片解析选项';
COMMENT ON COLUMN kb_document_replay_inputs.image_parse_mode IS '图片解析模式；文件/图片解析选项';
COMMENT ON COLUMN kb_document_replay_inputs.created_at IS '写入时间（UTC）';

CREATE UNIQUE INDEX IF NOT EXISTS uq_kb_document_replay_inputs_tenant_doc_ver
  ON kb_document_replay_inputs (tenant_id, document_id, target_version);
CREATE INDEX IF NOT EXISTS idx_kb_document_replay_inputs_tenant_doc
  ON kb_document_replay_inputs (tenant_id, document_id);

ALTER TABLE kb_document_replay_inputs ENABLE ROW LEVEL SECURITY;
ALTER TABLE kb_document_replay_inputs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_policy ON kb_document_replay_inputs;
CREATE POLICY tenant_isolation_policy ON kb_document_replay_inputs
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
    GRANT SELECT, INSERT, UPDATE, DELETE ON kb_document_replay_inputs TO lingshu_app;
  END IF;
END $$;
