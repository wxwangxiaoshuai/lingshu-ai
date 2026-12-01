-- 为商家租户主表补齐 PostgreSQL 行级安全（RLS）策略
-- 租户自身仅可读写 id = app.current_tenant_id 的记录，平台管理员通过 app.is_platform_admin 跨租户观测

ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_policy ON tenants;
CREATE POLICY tenant_isolation_policy ON tenants USING (
  current_setting('app.is_platform_admin', true) = 'true'
  OR id = current_setting('app.current_tenant_id', true)
);
