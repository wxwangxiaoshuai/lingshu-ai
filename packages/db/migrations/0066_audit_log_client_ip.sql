-- Feature 918：审计日志补客户端 IP，并为管理端近 7 天全平台检索补时间索引
-- 历史记录不回填 IP；不加物理外键

ALTER TABLE audit_logs
  ADD COLUMN IF NOT EXISTS client_ip text;

COMMENT ON COLUMN audit_logs.client_ip IS '客户端 IP；无请求上下文或历史记录为空，详情展示为未记录';

CREATE INDEX IF NOT EXISTS idx_audit_created_id
  ON audit_logs (created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_audit_action_created
  ON audit_logs (action, created_at DESC);
