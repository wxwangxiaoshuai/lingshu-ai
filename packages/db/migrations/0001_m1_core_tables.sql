-- 灵枢 AI Phase 1 M1 初始化建表与多租户 RLS 迁移脚本
-- 硬约束：严禁物理外键约束，所有逻辑外键列均建索引；所有表与字段均附中文注释

CREATE EXTENSION IF NOT EXISTS vector;

-- 1. 商家租户主表
CREATE TABLE IF NOT EXISTS tenants (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  industry TEXT NOT NULL DEFAULT 'general',
  status TEXT NOT NULL DEFAULT 'UNVERIFIED',
  entitlements_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_tenants_status ON tenants (status);
COMMENT ON TABLE tenants IS '商家租户主表（两级租户顶层实体）';
COMMENT ON COLUMN tenants.id IS '租户主键 Branded ID（tn_前缀）';
COMMENT ON COLUMN tenants.name IS '商家企业或品牌名称';
COMMENT ON COLUMN tenants.industry IS '所属行业标签';
COMMENT ON COLUMN tenants.status IS '生命周期状态：UNVERIFIED/KYB_TRIAL/ACTIVE/GRACE_PERIOD/FROZEN_READONLY/ARCHIVED';
COMMENT ON COLUMN tenants.entitlements_snapshot IS '当前生效的租户能力权益声明快照（下发至 DSH）';

-- 2. 商家多门店表
CREATE TABLE IF NOT EXISTS stores (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  name TEXT NOT NULL,
  city TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_stores_tenant_id ON stores (tenant_id);
COMMENT ON TABLE stores IS '商家多门店表（逻辑关联 tenants.id）';
COMMENT ON COLUMN stores.tenant_id IS '所属租户 ID（逻辑外键）';
COMMENT ON COLUMN stores.name IS '门店名称';
COMMENT ON COLUMN stores.status IS '门店状态：ACTIVE-启用, FROZEN-降级冻结';

-- 3. 用户与子账号表
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT,
  mobile TEXT NOT NULL,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'tenant_owner',
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_mobile ON users (mobile);
CREATE INDEX IF NOT EXISTS idx_users_tenant_id ON users (tenant_id);
CREATE INDEX IF NOT EXISTS idx_users_tenant_store ON users (tenant_id, store_id);
COMMENT ON TABLE users IS '平台管理员与商家子账号表';
COMMENT ON COLUMN users.tenant_id IS '所属租户 ID（平台管理员为 tn_platform）';
COMMENT ON COLUMN users.store_id IS '所属门店 ID（逻辑外键，可选）';
COMMENT ON COLUMN users.mobile IS '登录手机号';
COMMENT ON COLUMN users.role IS '角色：platform_admin/tenant_owner/store_manager/store_operator';

-- 4. 企业实名认证（KYB）表
CREATE TABLE IF NOT EXISTS kyb_verifications (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  company_name TEXT NOT NULL,
  credit_code TEXT NOT NULL,
  legal_person_name TEXT NOT NULL,
  license_cos_key TEXT NOT NULL DEFAULT '',
  fee_order_id TEXT NOT NULL DEFAULT '',
  fee_amount_micros BIGINT NOT NULL DEFAULT 9900000,
  aliyun_check_status TEXT NOT NULL DEFAULT 'PENDING',
  huiyan_check_status TEXT NOT NULL DEFAULT 'PENDING',
  status TEXT NOT NULL DEFAULT 'PENDING',
  remaining_free_attempts INTEGER NOT NULL DEFAULT 2,
  reject_reason TEXT,
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_kyb_tenant_id ON kyb_verifications (tenant_id);
CREATE INDEX IF NOT EXISTS idx_kyb_status ON kyb_verifications (status);
COMMENT ON TABLE kyb_verifications IS '9.9元企业实名认证记录表（阿里云四要素 + 腾讯慧眼核身）';
COMMENT ON COLUMN kyb_verifications.credit_code IS '统一社会信用代码';
COMMENT ON COLUMN kyb_verifications.fee_amount_micros IS '认证礼包支付金额（微元，默认 9,900,000 即 9.9 元）';
COMMENT ON COLUMN kyb_verifications.remaining_free_attempts IS '剩余免费核验试错次数（默认 2 次）';

-- 5. 租户订阅主表
CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  plan_code TEXT NOT NULL,
  billing_cycle TEXT NOT NULL DEFAULT 'MONTHLY',
  status TEXT NOT NULL DEFAULT 'UNVERIFIED',
  pending_plan_code TEXT,
  current_period_start TIMESTAMPTZ NOT NULL,
  current_period_end TIMESTAMPTZ NOT NULL,
  grace_period_end TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_subscriptions_tenant_id ON subscriptions (tenant_id);
CREATE INDEX IF NOT EXISTS idx_subscriptions_status ON subscriptions (status);
COMMENT ON TABLE subscriptions IS '租户订阅主表（四档套餐与生命周期状态机）';
COMMENT ON COLUMN subscriptions.plan_code IS '套餐编码：KYB_TRIAL/STARTER/GROWTH/FLAGSHIP';
COMMENT ON COLUMN subscriptions.billing_cycle IS '计费周期：MONTHLY/QUARTERLY/YEARLY';
COMMENT ON COLUMN subscriptions.pending_plan_code IS '预约下周期生效的降级目标套餐编码';

-- 6. 订阅增购项表（同日对齐）
CREATE TABLE IF NOT EXISTS subscription_addons (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  subscription_id TEXT NOT NULL,
  addon_code TEXT NOT NULL,
  quantity INTEGER NOT NULL DEFAULT 1,
  unit_price_micros BIGINT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_addons_tenant_sub ON subscription_addons (tenant_id, subscription_id);
COMMENT ON TABLE subscription_addons IS '订阅增购 Add-on 表（强制与主订阅同日到期对齐）';
COMMENT ON COLUMN subscription_addons.expires_at IS '到期时间（严格等于主订阅 current_period_end）';

-- 7. 算力积分多 Bucket 池表
CREATE TABLE IF NOT EXISTS credit_buckets (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  bucket_type TEXT NOT NULL,
  priority INTEGER NOT NULL,
  total_points BIGINT NOT NULL,
  remaining_points BIGINT NOT NULL,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_buckets_tenant_priority ON credit_buckets (tenant_id, priority, expires_at);
COMMENT ON TABLE credit_buckets IS '算力积分多优先级桶表（临期赠分/月赠/加油包/透支缓冲）';
COMMENT ON COLUMN credit_buckets.priority IS '扣减优先级：1-临期赠分, 2-当月套餐赠送, 3-付费加油包, 4-私域应急透支缓冲';

-- 8. 算力积分复式记账流水表
CREATE TABLE IF NOT EXISTS credit_ledger (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  bucket_id TEXT,
  idempotency_key TEXT NOT NULL,
  meter_key TEXT NOT NULL,
  entry_type TEXT NOT NULL,
  delta_points BIGINT NOT NULL,
  balance_after_points BIGINT NOT NULL,
  cost_cny_micros BIGINT NOT NULL DEFAULT 0,
  revenue_cny_micros BIGINT NOT NULL DEFAULT 0,
  meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_credit_ledger_idem ON credit_ledger (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS idx_credit_ledger_tenant_time ON credit_ledger (tenant_id, created_at);
COMMENT ON TABLE credit_ledger IS '算力积分复式记账流水表（支持幂等与单笔毛利核算）';
COMMENT ON COLUMN credit_ledger.idempotency_key IS '全局幂等键（同租户唯一，防止重放双扣）';
COMMENT ON COLUMN credit_ledger.cost_cny_micros IS '平台底层采购成本（微元）';
COMMENT ON COLUMN credit_ledger.revenue_cny_micros IS '平台折算收入（微元）';

-- 9. 独立通讯余额复式账本表
CREATE TABLE IF NOT EXISTS telecom_ledger (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  entry_type TEXT NOT NULL,
  delta_micros BIGINT NOT NULL,
  balance_after_micros BIGINT NOT NULL,
  cost_cny_micros BIGINT NOT NULL DEFAULT 0,
  meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_telecom_ledger_idem ON telecom_ledger (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS idx_telecom_ledger_tenant_time ON telecom_ledger (tenant_id, created_at);
COMMENT ON TABLE telecom_ledger IS '独立通讯余额复式账本表（外呼 SIP/短信专用，与算力积分物理隔离）';
COMMENT ON COLUMN telecom_ledger.delta_micros IS '本次变动金额（微元，正为充值负为扣减）';

-- 10. 平台计价倍率热配置表
CREATE TABLE IF NOT EXISTS pricing_rate_cards (
  id TEXT PRIMARY KEY,
  meter_key TEXT NOT NULL,
  display_name TEXT NOT NULL,
  unit_name TEXT NOT NULL,
  base_cost_cny_micros BIGINT NOT NULL,
  points_per_unit BIGINT NOT NULL,
  markup_bps INTEGER NOT NULL DEFAULT 15000,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_pricing_meter_key ON pricing_rate_cards (meter_key);
COMMENT ON TABLE pricing_rate_cards IS '管理端热更新计价倍率配置表';
COMMENT ON COLUMN pricing_rate_cards.markup_bps IS '加价基点（10000 = 1.0x，15000 = 1.5x）';

-- 11. 敏感操作审计日志表
CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  actor_user_id TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  trace_id TEXT NOT NULL,
  before_snapshot JSONB,
  after_snapshot JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_audit_tenant_created ON audit_logs (tenant_id, created_at);
CREATE INDEX IF NOT EXISTS idx_audit_trace_id ON audit_logs (trace_id);
COMMENT ON TABLE audit_logs IS '敏感操作全链路审计日志表';
COMMENT ON COLUMN audit_logs.action IS '操作标识（如 kyb.approve / pricing.update / billing.adjust）';

-- 开启 PostgreSQL Row-Level Security（多租户底层防线）
DO $$
DECLARE
  tbl TEXT;
BEGIN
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
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_policy ON %I', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation_policy ON %I USING (
        current_setting(''app.is_platform_admin'', true) = ''true''
        OR tenant_id = current_setting(''app.current_tenant_id'', true)
      )',
      tbl
    );
  END LOOP;
END $$;
