-- 全量对账按开户时间与租户主键稳定翻页，避免只按 created_at 截取首批。
CREATE INDEX IF NOT EXISTS idx_credit_accounts_created_tenant
  ON credit_accounts (created_at, tenant_id);
COMMENT ON INDEX idx_credit_accounts_created_tenant IS '全量对账按开户时间与租户主键稳定翻页';
