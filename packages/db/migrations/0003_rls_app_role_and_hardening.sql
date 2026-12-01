-- 997: 强化 PostgreSQL 16 行级安全（FORCE RLS + 显式 WITH CHECK）并为非超级用户角色 lingshu_app 授权
-- 说明：若旧本地数据卷跳过了 docker/postgres/init-roles.sql，本脚本在存在时幂等授权，不重复建表

DO $$
DECLARE
  tbl TEXT;
BEGIN
  -- 1. tenants 主表补齐 FORCE RLS 与显式 WITH CHECK
  ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
  ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS tenant_isolation_policy ON tenants;
  CREATE POLICY tenant_isolation_policy ON tenants
    USING (
      current_setting('app.is_platform_admin', true) = 'true'
      OR id = current_setting('app.current_tenant_id', true)
    )
    WITH CHECK (
      current_setting('app.is_platform_admin', true) = 'true'
      OR id = current_setting('app.current_tenant_id', true)
    );

  -- 2. 所有带 tenant_id 的租户业务表补齐 FORCE RLS 与显式 WITH CHECK
  FOREACH tbl IN ARRAY ARRAY[
    'stores',
    'users',
    'kyb_verifications',
    'subscriptions',
    'subscription_addons',
    'credit_buckets',
    'credit_ledger',
    'telecom_ledger',
    'audit_logs'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_policy ON %I', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation_policy ON %I
       USING (
         current_setting(''app.is_platform_admin'', true) = ''true''
         OR tenant_id = current_setting(''app.current_tenant_id'', true)
       )
       WITH CHECK (
         current_setting(''app.is_platform_admin'', true) = ''true''
         OR tenant_id = current_setting(''app.current_tenant_id'', true)
       )',
      tbl
    );
  END LOOP;

  -- 3. 若 lingshu_app 角色已由运维或 docker/postgres/init-roles.sql 创建，幂等授予最小业务表 DML 权限（严禁在迁移中硬编码密码）
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lingshu_app') THEN
    GRANT USAGE ON SCHEMA public TO lingshu_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO lingshu_app;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO lingshu_app;
  END IF;
END $$;
