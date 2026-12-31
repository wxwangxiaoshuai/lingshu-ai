-- Feature 899 (T4): 补齐积分分摊与管理端订单关联查询核心索引（严格遵循逻辑外键索引规范，零物理外键）

-- 1. 支撑 creditRepository.hasBucketMovementAfter 按 (tenant_id, bucket_id) 快速定位桶流水，消除全租户流水扫描
CREATE INDEX IF NOT EXISTS idx_credit_alloc_tenant_bucket
  ON credit_ledger_allocations (tenant_id, bucket_id, ledger_id);

-- 2. 支撑管理端 listTransactionsByOrderIdPlatform 按 order_id 快速定位交易流水
CREATE INDEX IF NOT EXISTS idx_pay_tx_order_created
  ON payment_transactions (order_id, created_at DESC);

-- 3. 支撑管理端 listRefundsByOrderIdPlatform 按 order_id 快速定位退款单
CREATE INDEX IF NOT EXISTS idx_refund_orders_order_created
  ON refund_orders (order_id, created_at DESC);
