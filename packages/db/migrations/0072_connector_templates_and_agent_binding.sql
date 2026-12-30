-- 0072_connector_templates_and_agent_binding.sql
-- Feature 904：官方连接器模板溯源列与数字员工外部工具三态绑定列（零物理外键，遵循 02-database-rls）

ALTER TABLE connectors
  ADD COLUMN IF NOT EXISTS template_code TEXT;

COMMENT ON COLUMN connectors.template_code IS
  '官方轻量连接器模板编码（基于官方模板实例化创建时非空，自定义与平台内置连接器为 NULL）';

CREATE INDEX IF NOT EXISTS idx_connectors_tenant_template
  ON connectors (tenant_id, template_code)
  WHERE deleted_at IS NULL AND template_code IS NOT NULL;

ALTER TABLE tenant_agent_bindings
  ADD COLUMN IF NOT EXISTS bound_connector_ids JSONB DEFAULT NULL;

COMMENT ON COLUMN tenant_agent_bindings.bound_connector_ids IS
  '商家为该专项数字员工装备的团队共享连接器 ID 三态数组：NULL=跟随岗位默认推荐，[]=明确禁止调用任何团队共享外部工具，非空数组=仅允许所选 TENANT 连接器（严禁写入 USER 私有连接器 ID）';

CREATE INDEX IF NOT EXISTS idx_tenant_agent_bindings_bound_connectors_gin
  ON tenant_agent_bindings USING GIN (bound_connector_ids jsonb_path_ops)
  WHERE bound_connector_ids IS NOT NULL;
