CREATE TABLE subscription_refund_quotes (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  order_id text NOT NULL,
  operator_id text NOT NULL,
  idempotency_key text NOT NULL,
  evidence jsonb NOT NULL,
  accepted_key text,
  UNIQUE (tenant_id,idempotency_key),
  UNIQUE (tenant_id,accepted_key)
);
COMMENT ON TABLE subscription_refund_quotes IS '订阅退款报价证据及受理绑定';
COMMENT ON COLUMN subscription_refund_quotes.id IS '报价编号';
COMMENT ON COLUMN subscription_refund_quotes.tenant_id IS '所属企业';
COMMENT ON COLUMN subscription_refund_quotes.order_id IS '主订单编号';
COMMENT ON COLUMN subscription_refund_quotes.operator_id IS '报价操作人';
COMMENT ON COLUMN subscription_refund_quotes.idempotency_key IS '试算请求键';
COMMENT ON COLUMN subscription_refund_quotes.evidence IS '请求范围、计算上限、截止、有效期和资金权益版本';
COMMENT ON COLUMN subscription_refund_quotes.accepted_key IS '已受理退款请求键，未受理为空';
CREATE INDEX idx_refund_quote_order ON subscription_refund_quotes(tenant_id, order_id);
CREATE INDEX idx_refund_quote_actor ON subscription_refund_quotes(tenant_id, operator_id);
ALTER TABLE subscription_refund_quotes ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscription_refund_quotes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_policy ON subscription_refund_quotes USING (
  tenant_id = current_setting('app.current_tenant_id',true)
  OR current_setting('app.is_platform_admin',true) = 'true'
);
GRANT SELECT, INSERT, UPDATE (accepted_key) ON subscription_refund_quotes TO lingshu_app;
