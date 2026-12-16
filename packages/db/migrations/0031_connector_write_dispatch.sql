CREATE TABLE connector_write_dispatches (
  tenant_id TEXT NOT NULL,
  action_id TEXT NOT NULL,
  hold_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, action_id)
);
COMMENT ON TABLE connector_write_dispatches IS '连接器写操作一次性派发凭据';
COMMENT ON COLUMN connector_write_dispatches.tenant_id IS '所属租户';
COMMENT ON COLUMN connector_write_dispatches.action_id IS '原写操作标识';
COMMENT ON COLUMN connector_write_dispatches.hold_id IS '关联积分冻结单，免费操作为空';
COMMENT ON COLUMN connector_write_dispatches.created_at IS '领取派发的数据库时间';
CREATE INDEX idx_connector_write_dispatch_hold ON connector_write_dispatches (tenant_id, hold_id);
ALTER TABLE connector_write_dispatches ENABLE ROW LEVEL SECURITY;
ALTER TABLE connector_write_dispatches FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_policy ON connector_write_dispatches USING (
  current_setting('app.is_platform_admin', true) = 'true'
  OR tenant_id = current_setting('app.current_tenant_id', true)
);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lingshu_app') THEN
    GRANT SELECT, INSERT ON connector_write_dispatches TO lingshu_app;
  END IF;
END $$;
