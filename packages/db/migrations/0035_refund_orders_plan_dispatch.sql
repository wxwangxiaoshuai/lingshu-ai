-- 952 P1-4：为 refund_orders 增加联合退款计划关联与顺序派发状态（逻辑外键，无物理外键）

ALTER TABLE refund_orders
  ADD COLUMN IF NOT EXISTS refund_plan_id TEXT,
  ADD COLUMN IF NOT EXISTS dispatch_state TEXT NOT NULL DEFAULT 'SENT';

COMMENT ON COLUMN refund_orders.refund_plan_id IS '关联的退款计划 ID（逻辑外键指向 refund_plans.id，直退为空）';
COMMENT ON COLUMN refund_orders.dispatch_state IS '联合退款顺序派发状态（READY 待派发 / SENT 已派发 / VOID 已作废）';

CREATE INDEX IF NOT EXISTS idx_refund_orders_tenant_plan
  ON refund_orders (tenant_id, refund_plan_id)
  WHERE refund_plan_id IS NOT NULL;
