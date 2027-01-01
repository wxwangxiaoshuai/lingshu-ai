-- 0076_hot_path_logical_fk_indexes.sql
-- Feature 896（D-11 / 历史 D26 剩余项）：补齐审计日志、知识库、团队加入申请与 KYB 热路径逻辑外键索引
-- 严禁物理外键 DDL（FOREIGN KEY / REFERENCES），全部采用幂等 CREATE INDEX IF NOT EXISTS

CREATE INDEX IF NOT EXISTS idx_audit_logs_tenant_target_created
  ON audit_logs (tenant_id, target_type, target_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_actor_created
  ON audit_logs (actor_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_kb_documents_tenant_active_hold
  ON kb_documents (tenant_id, active_hold_id)
  WHERE active_hold_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_kb_chunk_assets_tenant_kb
  ON kb_chunk_assets (tenant_id, kb_id);

CREATE INDEX IF NOT EXISTS idx_kb_search_logs_tenant_store_created
  ON kb_search_logs (tenant_id, store_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_team_join_requests_tenant_store
  ON team_join_requests (tenant_id, store_id);

CREATE INDEX IF NOT EXISTS idx_kyb_verifications_tenant_license_file
  ON kyb_verifications (tenant_id, license_file_id);

CREATE INDEX IF NOT EXISTS idx_kyb_attempts_tenant_actor
  ON kyb_verification_attempts (tenant_id, actor_user_id, created_at DESC);

COMMENT ON INDEX idx_audit_logs_tenant_target_created IS '审计日志按租户、目标对象与时间倒序查询逻辑外键索引';
COMMENT ON INDEX idx_audit_logs_actor_created IS '审计日志按操作人查询逻辑外键索引';
COMMENT ON INDEX idx_kb_documents_tenant_active_hold IS '知识库文档未结算积分冻结指针部分索引（加速对账与补结）';
COMMENT ON INDEX idx_kb_chunk_assets_tenant_kb IS '知识库切片图片资产按知识库维度的逻辑外键索引';
COMMENT ON INDEX idx_kb_search_logs_tenant_store_created IS '知识库检索日志按租户、门店与时间倒序查询索引';
COMMENT ON INDEX idx_team_join_requests_tenant_store IS '团队加入申请按租户与门店查询逻辑外键索引';
COMMENT ON INDEX idx_kyb_verifications_tenant_license_file IS '企业实名认证营业执照文件逻辑外键索引';
COMMENT ON INDEX idx_kyb_attempts_tenant_actor IS '企业实名认证尝试记录按租户与操作人查询索引';
