-- 0006: 独立支付与订单中心三表模型（orders / payment_transactions / refund_orders，无物理外键 + 全中文注释 + FORCE RLS）

-- 1. 业务订单主表（orders）
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  biz_domain TEXT NOT NULL,
  biz_type TEXT NOT NULL,
  biz_ref_id TEXT,
  exclusive_group TEXT,
  subject TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'CNY',
  original_amount_micros BIGINT NOT NULL,
  discount_amount_micros BIGINT NOT NULL DEFAULT 0,
  payable_amount_micros BIGINT NOT NULL,
  refunded_amount_micros BIGINT NOT NULL DEFAULT 0,
  payment_status TEXT NOT NULL DEFAULT 'UNPAID',
  fulfillment_status TEXT NOT NULL DEFAULT 'PENDING',
  paid_tx_id TEXT,
  items_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb,
  biz_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  biz_snapshot JSONB,
  fulfillment_error TEXT,
  resolution_note TEXT,
  resolved_by TEXT,
  resolved_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  paid_at TIMESTAMPTZ,
  closed_at TIMESTAMPTZ,
  close_reason TEXT,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_orders_tenant_idem
  ON orders (tenant_id, idempotency_key);
CREATE UNIQUE INDEX IF NOT EXISTS uq_orders_tenant_exclusive_unpaid
  ON orders (tenant_id, exclusive_group)
  WHERE payment_status = 'UNPAID' AND exclusive_group IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_orders_tenant_created
  ON orders (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_tenant_biz
  ON orders (tenant_id, biz_domain, biz_type, biz_ref_id);
CREATE INDEX IF NOT EXISTS idx_orders_unpaid_expires
  ON orders (expires_at)
  WHERE payment_status = 'UNPAID';
CREATE INDEX IF NOT EXISTS idx_orders_admin_status
  ON orders (payment_status, fulfillment_status, created_at DESC);

COMMENT ON TABLE orders IS '业务无关商业化订单主表（支撑正交双状态机、价格三元组与互斥分组）';
COMMENT ON COLUMN orders.id IS '订单主键 Branded ID（ord_前缀）';
COMMENT ON COLUMN orders.tenant_id IS '所属租户 ID（逻辑外键，RLS 隔离键）';
COMMENT ON COLUMN orders.idempotency_key IS '建单全局幂等键（同租户唯一）';
COMMENT ON COLUMN orders.biz_domain IS '所属业务域标识（如 subscription/credit/telecom，订单中心不硬编码枚举）';
COMMENT ON COLUMN orders.biz_type IS '业务子类型标识（与 biz_domain 共同作为 OrderFulfillmentRegistry 注册键）';
COMMENT ON COLUMN orders.biz_ref_id IS '上层业务关联单号或实体 ID（供 OrderQueryPort 只读检索）';
COMMENT ON COLUMN orders.exclusive_group IS '互斥分组键（同租户同分组同一时刻至多存在 1 笔 UNPAID 订单）';
COMMENT ON COLUMN orders.subject IS '订单标题/商品摘要（用于收银台展示与外部渠道下单描述）';
COMMENT ON COLUMN orders.currency IS '币种代码（ISO 4217，默认 CNY）';
COMMENT ON COLUMN orders.original_amount_micros IS '订单原价（微元 BIGINT，1 元 = 1,000,000 微元，>= 0）';
COMMENT ON COLUMN orders.discount_amount_micros IS '优惠抵扣金额（微元 BIGINT，>= 0）';
COMMENT ON COLUMN orders.payable_amount_micros IS '应付实付金额（微元 BIGINT，强制等于 original - discount >= 0）';
COMMENT ON COLUMN orders.refunded_amount_micros IS '常规已成功退款累计金额（微元 BIGINT，不含 DUPLICATE_PAID 独立双付交易退款）';
COMMENT ON COLUMN orders.payment_status IS '支付状态：UNPAID-待支付, PAID-已支付, CLOSED-已关闭, PARTIAL_REFUNDED-部分退款, REFUNDED-全额退款';
COMMENT ON COLUMN orders.fulfillment_status IS '履约状态：PENDING-待履约, SUCCEEDED-履约成功, FAILED-履约失败可重试, CONFLICT-履约冲突, MANUAL_RESOLVED-已人工处置';
COMMENT ON COLUMN orders.paid_tx_id IS '确认主收款的 payment_transactions.id（逻辑外键）';
COMMENT ON COLUMN orders.items_snapshot IS '订单明细行快照数组（JSONB，含 SKU、名称、数量、单价微元与小计微元）';
COMMENT ON COLUMN orders.biz_payload IS '上层业务透传履约载荷（JSONB）';
COMMENT ON COLUMN orders.biz_snapshot IS '下单时业务版本或防篡改快照（JSONB，供履约处理器核验冲突）';
COMMENT ON COLUMN orders.fulfillment_error IS '最近一次履约失败或冲突原因摘要';
COMMENT ON COLUMN orders.resolution_note IS '管理端人工处置冲突或全额退款自动收敛说明';
COMMENT ON COLUMN orders.resolved_by IS '人工处置或自动收敛操作人用户 ID';
COMMENT ON COLUMN orders.resolved_at IS '人工处置或自动收敛时间（UTC）';
COMMENT ON COLUMN orders.expires_at IS '支付超时截止时间（UTC，默认建单加 30 分钟）';
COMMENT ON COLUMN orders.paid_at IS '支付成功时间（UTC）';
COMMENT ON COLUMN orders.closed_at IS '订单关闭时间（UTC）';
COMMENT ON COLUMN orders.close_reason IS '关单原因：MERCHANT_CANCEL-商家主动取消, TIMEOUT_SWEEP-超时自动关单, EXCLUSIVE_SUPERSEDED-互斥分组替代';
COMMENT ON COLUMN orders.created_by IS '建单发起人用户 ID';
COMMENT ON COLUMN orders.created_at IS '创建时间（UTC）';
COMMENT ON COLUMN orders.updated_at IS '更新时间（UTC）';

-- 2. 1:N 支付尝试与交易流水表（payment_transactions）
CREATE TABLE IF NOT EXISTS payment_transactions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  channel_code TEXT NOT NULL,
  out_trade_no TEXT NOT NULL,
  provider_transaction_id TEXT,
  amount_micros BIGINT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING',
  pay_params_snapshot JSONB,
  channel_meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  fail_reason TEXT,
  paid_at TIMESTAMPTZ,
  closed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_pay_tx_tenant_idem
  ON payment_transactions (tenant_id, idempotency_key);
CREATE UNIQUE INDEX IF NOT EXISTS uq_pay_tx_order_pending
  ON payment_transactions (order_id)
  WHERE status = 'PENDING';
CREATE UNIQUE INDEX IF NOT EXISTS uq_pay_tx_out_trade_no
  ON payment_transactions (out_trade_no);
CREATE UNIQUE INDEX IF NOT EXISTS uq_pay_tx_provider_tx_id
  ON payment_transactions (provider_transaction_id)
  WHERE provider_transaction_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pay_tx_tenant_order
  ON payment_transactions (tenant_id, order_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pay_tx_status_duplicate
  ON payment_transactions (status, created_at DESC)
  WHERE status = 'DUPLICATE_PAID';

COMMENT ON TABLE payment_transactions IS '订单 1:N 支付尝试与渠道交易流水表（支持换渠道重付、凭证快照重放与极端双付隔离）';
COMMENT ON COLUMN payment_transactions.id IS '交易主键 Branded ID（pay_前缀，严格 <= 32 字符）';
COMMENT ON COLUMN payment_transactions.tenant_id IS '所属租户 ID（逻辑外键，RLS 隔离键）';
COMMENT ON COLUMN payment_transactions.order_id IS '所属订单 ID（逻辑外键）';
COMMENT ON COLUMN payment_transactions.idempotency_key IS '发起支付尝试幂等键（同租户唯一）';
COMMENT ON COLUMN payment_transactions.channel_code IS '支付渠道编码：WECHAT_NATIVE / WECHAT_JSAPI / ZERO_AMOUNT';
COMMENT ON COLUMN payment_transactions.out_trade_no IS '发往外部网关的商户交易单号（pay_前缀且严格 <= 32 字符，全局唯一）';
COMMENT ON COLUMN payment_transactions.provider_transaction_id IS '外部渠道返回的交易流水号（全局唯一，非空部分索引）';
COMMENT ON COLUMN payment_transactions.amount_micros IS '本次支付尝试金额（微元 BIGINT，等于订单实付金额）';
COMMENT ON COLUMN payment_transactions.status IS '交易状态：PENDING-待支付, SUCCEEDED-支付成功, CLOSED-已关闭, FAILED-失败, DUPLICATE_PAID-重复支付待退款';
COMMENT ON COLUMN payment_transactions.pay_params_snapshot IS '渠道预下单返回的持久化支付凭证快照（JSONB，支撑幂等重放）';
COMMENT ON COLUMN payment_transactions.channel_meta IS '渠道附加元数据（JSONB，如 openid 与脱敏回调摘要）';
COMMENT ON COLUMN payment_transactions.fail_reason IS '预下单失败或关闭原因说明';
COMMENT ON COLUMN payment_transactions.paid_at IS '渠道确认支付成功时间（UTC）';
COMMENT ON COLUMN payment_transactions.closed_at IS '交易关闭时间（UTC）';
COMMENT ON COLUMN payment_transactions.created_at IS '创建时间（UTC）';
COMMENT ON COLUMN payment_transactions.updated_at IS '更新时间（UTC）';

-- 3. 1:N 逆向退款单表（refund_orders）
CREATE TABLE IF NOT EXISTS refund_orders (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  payment_transaction_id TEXT NOT NULL,
  is_duplicate_payment_refund BOOLEAN NOT NULL DEFAULT FALSE,
  idempotency_key TEXT NOT NULL,
  channel_code TEXT NOT NULL,
  out_refund_no TEXT NOT NULL,
  provider_refund_id TEXT,
  amount_micros BIGINT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING',
  reason TEXT NOT NULL,
  fail_reason TEXT,
  operator_user_id TEXT NOT NULL,
  refunded_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_refund_orders_tenant_idem
  ON refund_orders (tenant_id, idempotency_key);
CREATE UNIQUE INDEX IF NOT EXISTS uq_refund_orders_out_refund_no
  ON refund_orders (out_refund_no);
CREATE UNIQUE INDEX IF NOT EXISTS uq_refund_orders_provider_refund_id
  ON refund_orders (provider_refund_id)
  WHERE provider_refund_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_refund_orders_tenant_order
  ON refund_orders (tenant_id, order_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_refund_orders_tx_id
  ON refund_orders (payment_transaction_id, status);

COMMENT ON TABLE refund_orders IS '订单 1:N 逆向原路退款单表（支持常规部分/全额退款与 DUPLICATE_PAID 独立退款）';
COMMENT ON COLUMN refund_orders.id IS '退款单主键 Branded ID（rfd_前缀，严格 <= 32 字符）';
COMMENT ON COLUMN refund_orders.tenant_id IS '所属租户 ID（逻辑外键，RLS 隔离键）';
COMMENT ON COLUMN refund_orders.order_id IS '所属订单 ID（逻辑外键）';
COMMENT ON COLUMN refund_orders.payment_transaction_id IS '目标原路退回的 payment_transactions.id（逻辑外键）';
COMMENT ON COLUMN refund_orders.is_duplicate_payment_refund IS '是否为针对 DUPLICATE_PAID 重复支付交易的独立退款（为 true 时不影响原正常订单 PAID 状态）';
COMMENT ON COLUMN refund_orders.idempotency_key IS '发起退款幂等键（同租户唯一）';
COMMENT ON COLUMN refund_orders.channel_code IS '原支付渠道编码（用于路由退款网关）';
COMMENT ON COLUMN refund_orders.out_refund_no IS '发往外部网关的商户退款单号（rfd_前缀且严格 <= 32 字符，全局唯一）';
COMMENT ON COLUMN refund_orders.provider_refund_id IS '外部渠道返回的退款流水号（全局唯一，非空部分索引）';
COMMENT ON COLUMN refund_orders.amount_micros IS '本次退款金额（微元 BIGINT，> 0）';
COMMENT ON COLUMN refund_orders.status IS '退款状态：PENDING-处理中, SUCCEEDED-退款成功, FAILED-退款失败, CLOSED-已关闭';
COMMENT ON COLUMN refund_orders.reason IS '退款原因说明';
COMMENT ON COLUMN refund_orders.fail_reason IS '渠道拒绝或退款失败原因说明';
COMMENT ON COLUMN refund_orders.operator_user_id IS '发起退款的平台管理员用户 ID';
COMMENT ON COLUMN refund_orders.refunded_at IS '渠道确认退款成功时间（UTC）';
COMMENT ON COLUMN refund_orders.created_at IS '创建时间（UTC）';
COMMENT ON COLUMN refund_orders.updated_at IS '更新时间（UTC）';

-- 4. 三表统一开启 ENABLE + FORCE ROW LEVEL SECURITY 并授权非超管应用角色 lingshu_app
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['orders', 'payment_transactions', 'refund_orders']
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

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lingshu_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE orders, payment_transactions, refund_orders TO lingshu_app;
  END IF;
END $$;
