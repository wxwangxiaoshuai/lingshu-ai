-- 0010: 984 订阅生命周期、商业履约与权益中心（含全仓去 KYB 化存量数据清洗）
-- 严格遵守 02-database-rls.md：零物理外键 DDL、全表全字段中文 COMMENT、新表 FORCE RLS 与 lingshu_app 授权

-- 1. 扩展 subscriptions 主表字段、默认值与索引
ALTER TABLE subscriptions
  ALTER COLUMN status SET DEFAULT 'INACTIVE';

ALTER TABLE subscriptions
  ADD COLUMN IF NOT EXISTS sku_code TEXT,
  ADD COLUMN IF NOT EXISTS sku_version INTEGER,
  ADD COLUMN IF NOT EXISTS plan_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS pending_effective_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS pending_billing_cycle TEXT,
  ADD COLUMN IF NOT EXISTS pending_plan_snapshot JSONB,
  ADD COLUMN IF NOT EXISTS pending_order_id TEXT,
  ADD COLUMN IF NOT EXISTS frozen_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_order_id TEXT,
  ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;

CREATE INDEX IF NOT EXISTS idx_subscriptions_status_period_end
  ON subscriptions (status, current_period_end);

CREATE INDEX IF NOT EXISTS idx_subscriptions_pending_effective
  ON subscriptions (pending_effective_at)
  WHERE status = 'PENDING_DOWNGRADE' AND pending_effective_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_subscriptions_grace_end
  ON subscriptions (grace_period_end)
  WHERE status = 'GRACE_PERIOD';

CREATE INDEX IF NOT EXISTS idx_subscriptions_frozen_at
  ON subscriptions (frozen_at)
  WHERE status = 'FROZEN_READONLY';

COMMENT ON COLUMN subscriptions.plan_code IS '套餐编码：TRIAL-新手体验版, STARTER-单店启航版, GROWTH-全域增长版, FLAGSHIP-连锁旗舰版';
COMMENT ON COLUMN subscriptions.status IS '订阅生命周期状态：INACTIVE-未订阅, TRIAL-体验期, ACTIVE-生效中, PENDING_DOWNGRADE-预约降级, GRACE_PERIOD-宽限期, FROZEN_READONLY-只读冻结, ARCHIVED-已归档';
COMMENT ON COLUMN subscriptions.sku_code IS '当前绑定商品 SKU 编码（如 TRIAL_PACK_990 / PLAN_GROWTH）';
COMMENT ON COLUMN subscriptions.sku_version IS '当前绑定商品 SKU 版本号';
COMMENT ON COLUMN subscriptions.plan_snapshot IS '当前生效主套餐权益与配额不可变 JSONB 快照';
COMMENT ON COLUMN subscriptions.pending_effective_at IS '已提前续费预约降级的精确生效切换时刻（UTC；NULL 表示仅预约未续费，到期进宽限期）';
COMMENT ON COLUMN subscriptions.pending_billing_cycle IS '已提前续费预约降级的目标计费周期（MONTHLY/QUARTERLY/YEARLY）';
COMMENT ON COLUMN subscriptions.pending_plan_snapshot IS '已提前续费预约降级的目标套餐权益快照（JSONB）';
COMMENT ON COLUMN subscriptions.pending_order_id IS '触发预约降级承接的续费订单 ID（逻辑外键）';
COMMENT ON COLUMN subscriptions.frozen_at IS '进入 FROZEN_READONLY 时刻（UTC，供 90 天冷归档守护任务判定）';
COMMENT ON COLUMN subscriptions.last_order_id IS '最近一次驱动生效的 994 订单 ID 或线下人工单号（逻辑外键）';
COMMENT ON COLUMN subscriptions.version IS '行级乐观锁版本号';

-- 2. 扩展 subscription_addons 表字段与索引
ALTER TABLE subscription_addons
  ADD COLUMN IF NOT EXISTS sku_code TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS sku_version INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN IF NOT EXISTS source_order_id TEXT,
  ADD COLUMN IF NOT EXISTS quota_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_addons_tenant_status_exp
  ON subscription_addons (tenant_id, status, expires_at);

CREATE INDEX IF NOT EXISTS idx_addons_tenant_source_order
  ON subscription_addons (tenant_id, source_order_id)
  WHERE source_order_id IS NOT NULL;

COMMENT ON COLUMN subscription_addons.sku_code IS '关联商品目录 Add-on SKU 编码（如 ADDON_EXTRA_STORE）';
COMMENT ON COLUMN subscription_addons.sku_version IS '购买时刻 Add-on SKU 版本号';
COMMENT ON COLUMN subscription_addons.status IS '增购项状态：ACTIVE-生效中, EXPIRED-已到期, REVOKED-已退款撤销';
COMMENT ON COLUMN subscription_addons.source_order_id IS '来源订单 ID 或人工开通单号（逻辑外键）';
COMMENT ON COLUMN subscription_addons.quota_snapshot IS '购买时刻固化的配额增量快照（JSONB：deltaStores/deltaSubAccounts 等）';
COMMENT ON COLUMN subscription_addons.revoked_at IS '退款撤销时刻（UTC）';
COMMENT ON COLUMN subscription_addons.updated_at IS '最后更新时间（UTC）';

-- 3. 新增 subscription_credit_schedules（按月发分与提前续费发分计划表）
CREATE TABLE IF NOT EXISTS subscription_credit_schedules (
  id                    TEXT PRIMARY KEY,
  tenant_id             TEXT NOT NULL,
  subscription_id       TEXT NOT NULL,
  source_order_id       TEXT NOT NULL,
  period_index          INTEGER NOT NULL,
  grant_type            TEXT NOT NULL DEFAULT 'MONTHLY_GRANT',
  grant_points          BIGINT NOT NULL,
  scheduled_at          TIMESTAMPTZ NOT NULL,
  bucket_expires_at     TIMESTAMPTZ NOT NULL,
  status                TEXT NOT NULL DEFAULT 'PENDING',
  idempotency_key       TEXT NOT NULL,
  cancelled_by_order_id TEXT,
  credit_ledger_id      TEXT,
  granted_at            TIMESTAMPTZ,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_sub_credit_sched_idem
  ON subscription_credit_schedules (tenant_id, idempotency_key);

CREATE INDEX IF NOT EXISTS idx_sub_credit_sched_due
  ON subscription_credit_schedules (scheduled_at)
  WHERE status = 'PENDING';

CREATE INDEX IF NOT EXISTS idx_sub_credit_sched_sub
  ON subscription_credit_schedules (tenant_id, subscription_id, status);

CREATE INDEX IF NOT EXISTS idx_sub_credit_sched_cancelled_by
  ON subscription_credit_schedules (tenant_id, cancelled_by_order_id)
  WHERE cancelled_by_order_id IS NOT NULL;

COMMENT ON TABLE subscription_credit_schedules IS '订阅按月发分与提前续费发分计划表（支撑季/年付逐月发分、提前续费延迟入账与升级退款精准恢复）';
COMMENT ON COLUMN subscription_credit_schedules.id IS '发分计划主键 Branded ID（sgs_ 前缀）';
COMMENT ON COLUMN subscription_credit_schedules.tenant_id IS '所属租户 ID（逻辑外键）';
COMMENT ON COLUMN subscription_credit_schedules.subscription_id IS '关联主订阅 ID（逻辑外键）';
COMMENT ON COLUMN subscription_credit_schedules.source_order_id IS '来源订单 ID 或人工开通单号（透传至 995 sourceRefId，逻辑外键）';
COMMENT ON COLUMN subscription_credit_schedules.period_index IS '计划发分期号（季付 2..3、年付 2..12、提前续费 1..N）';
COMMENT ON COLUMN subscription_credit_schedules.grant_type IS '发分类型：MONTHLY_GRANT-周期月赠积分, YEARLY_BONUS-提前续费年付额外赠分';
COMMENT ON COLUMN subscription_credit_schedules.grant_points IS '本期计划发放积分点数（BIGINT > 0）';
COMMENT ON COLUMN subscription_credit_schedules.scheduled_at IS '计划触达发分时刻（UTC）';
COMMENT ON COLUMN subscription_credit_schedules.bucket_expires_at IS '发放后积分桶到期时刻（UTC）';
COMMENT ON COLUMN subscription_credit_schedules.status IS '计划状态：PENDING-待发放, GRANTED-已发放, CANCELLED-已取消';
COMMENT ON COLUMN subscription_credit_schedules.idempotency_key IS '确定性发分幂等键（同租户唯一）';
COMMENT ON COLUMN subscription_credit_schedules.cancelled_by_order_id IS '取消该计划的升级或退款订单 ID（支撑升级退款精准恢复原未发计划）';
COMMENT ON COLUMN subscription_credit_schedules.credit_ledger_id IS '995 发放成功返回的积分流水 ID（逻辑外键）';
COMMENT ON COLUMN subscription_credit_schedules.granted_at IS '实际发分完成时刻（UTC）';
COMMENT ON COLUMN subscription_credit_schedules.created_at IS '创建时间（UTC）';
COMMENT ON COLUMN subscription_credit_schedules.updated_at IS '最后更新时间（UTC）';

-- 4. 新增 subscription_refund_records（商业退款试算、门禁与客诉折让审计表）
CREATE TABLE IF NOT EXISTS subscription_refund_records (
  id                   TEXT PRIMARY KEY,
  tenant_id            TEXT NOT NULL,
  order_id             TEXT NOT NULL,
  refund_order_id      TEXT,
  idempotency_key      TEXT NOT NULL,
  refund_mode          TEXT NOT NULL,
  target_line_item_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  amount_micros        BIGINT NOT NULL,
  reason               TEXT NOT NULL,
  calc_snapshot        JSONB NOT NULL DEFAULT '{}'::jsonb,
  rollback_status      TEXT NOT NULL DEFAULT 'PENDING',
  operator_user_id     TEXT NOT NULL,
  settled_at           TIMESTAMPTZ,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_sub_refund_rec_tenant_idem
  ON subscription_refund_records (tenant_id, idempotency_key);

CREATE INDEX IF NOT EXISTS idx_sub_refund_rec_order
  ON subscription_refund_records (tenant_id, order_id, created_at);

CREATE INDEX IF NOT EXISTS idx_sub_refund_rec_refund_order
  ON subscription_refund_records (tenant_id, refund_order_id)
  WHERE refund_order_id IS NOT NULL;

COMMENT ON TABLE subscription_refund_records IS '订阅商业退款试算、门禁校验与客诉折让审计记录表（不污染 994 底座表）';
COMMENT ON COLUMN subscription_refund_records.id IS '商业退款记录主键 Branded ID（srf_ 前缀）';
COMMENT ON COLUMN subscription_refund_records.tenant_id IS '所属租户 ID（逻辑外键）';
COMMENT ON COLUMN subscription_refund_records.order_id IS '关联 994 商业订单 ID（逻辑外键）';
COMMENT ON COLUMN subscription_refund_records.refund_order_id IS '关联 994 退款单 ID（逻辑外键，创建后回填）';
COMMENT ON COLUMN subscription_refund_records.idempotency_key IS '与 994 退款单共享的商业退款幂等键（同租户唯一）';
COMMENT ON COLUMN subscription_refund_records.refund_mode IS '商业退款模式：STANDARD_REVOKE-标准撤销退款, GOODWILL_ALLOWANCE-客诉折让旁路';
COMMENT ON COLUMN subscription_refund_records.target_line_item_ids IS '本次退款覆盖的订单明细行 ID 列表（JSONB 数组）';
COMMENT ON COLUMN subscription_refund_records.amount_micros IS '本次申请退款金额（微元 BIGINT）';
COMMENT ON COLUMN subscription_refund_records.reason IS '管理员填写的退款原因说明';
COMMENT ON COLUMN subscription_refund_records.calc_snapshot IS '退款发起时刻的策略试算快照（JSONB）';
COMMENT ON COLUMN subscription_refund_records.rollback_status IS '逆向回滚状态：PENDING-待回调, ROLLED_BACK-已回滚, SKIPPED_GOODWILL-折让跳过, FAILED-明确失败';
COMMENT ON COLUMN subscription_refund_records.operator_user_id IS '发起退款的平台管理员用户 ID';
COMMENT ON COLUMN subscription_refund_records.settled_at IS '回滚或跳过完成时刻（UTC）';
COMMENT ON COLUMN subscription_refund_records.created_at IS '创建时间（UTC）';
COMMENT ON COLUMN subscription_refund_records.updated_at IS '最后更新时间（UTC）';

-- 5. 新表开启 ENABLE + FORCE ROW LEVEL SECURITY 并授权应用角色 lingshu_app
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'subscription_credit_schedules',
    'subscription_refund_records'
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

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lingshu_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
      subscription_credit_schedules,
      subscription_refund_records
    TO lingshu_app;
  END IF;
END $$;

-- 6. FR-CHG-01 全仓存量历史枚举去 KYB 化幂等数据清洗
ALTER TABLE tenants
  ALTER COLUMN status SET DEFAULT 'INACTIVE';

COMMENT ON COLUMN tenants.status IS '租户生命周期状态：INACTIVE-未订阅, TRIAL-体验期, ACTIVE-生效中, GRACE_PERIOD-宽限期, FROZEN_READONLY-只读冻结, ARCHIVED-已归档';

UPDATE tenants
SET status = 'INACTIVE', updated_at = NOW()
WHERE status = 'UNVERIFIED';

UPDATE tenants
SET status = 'TRIAL', updated_at = NOW()
WHERE status = 'KYB_TRIAL';

UPDATE tenants
SET entitlements_snapshot = jsonb_set(entitlements_snapshot, '{planCode}', '"TRIAL"'::jsonb, false),
    updated_at = NOW()
WHERE entitlements_snapshot->>'planCode' = 'KYB_TRIAL';

UPDATE subscriptions
SET status = 'INACTIVE', updated_at = NOW()
WHERE status = 'UNVERIFIED';

UPDATE subscriptions
SET status = 'TRIAL', updated_at = NOW()
WHERE status = 'KYB_TRIAL';

UPDATE subscriptions
SET plan_code = 'TRIAL', updated_at = NOW()
WHERE plan_code = 'KYB_TRIAL';

UPDATE subscriptions
SET pending_plan_code = 'TRIAL', updated_at = NOW()
WHERE pending_plan_code = 'KYB_TRIAL';

-- 985 商品目录与版本快照清洗（TRIAL_KYB_990 -> TRIAL_PACK_990、KYB_TRIAL -> TRIAL、认证体验版 -> 新手体验版）
UPDATE catalog_skus
SET sku_code = 'TRIAL_PACK_990',
    plan_code = CASE WHEN plan_code = 'KYB_TRIAL' THEN 'TRIAL' ELSE plan_code END,
    display_name = replace(display_name, '认证体验', '新手体验'),
    description = replace(description, '认证体验', '新手体验'),
    eligibility_rule = CASE
      WHEN eligibility_rule IS NOT NULL THEN (eligibility_rule - 'requireKybApproved')
      ELSE NULL
    END,
    updated_at = NOW()
WHERE sku_code = 'TRIAL_KYB_990'
  AND NOT EXISTS (SELECT 1 FROM catalog_skus WHERE sku_code = 'TRIAL_PACK_990');

UPDATE catalog_skus
SET plan_code = 'TRIAL',
    display_name = replace(display_name, '认证体验', '新手体验'),
    description = replace(description, '认证体验', '新手体验'),
    updated_at = NOW()
WHERE plan_code = 'KYB_TRIAL';

UPDATE catalog_sku_versions
SET sku_code = 'TRIAL_PACK_990',
    snapshot = replace(
      replace(replace(snapshot::text, 'TRIAL_KYB_990', 'TRIAL_PACK_990'), 'KYB_TRIAL', 'TRIAL'),
      '认证体验',
      '新手体验'
    )::jsonb
WHERE sku_code = 'TRIAL_KYB_990'
  AND NOT EXISTS (
    SELECT 1 FROM catalog_sku_versions v2
    WHERE v2.sku_code = 'TRIAL_PACK_990' AND v2.version = catalog_sku_versions.version
  );

UPDATE pricing_meters
SET plan_discount_bps = (plan_discount_bps - 'KYB_TRIAL') || jsonb_build_object('TRIAL', plan_discount_bps->'KYB_TRIAL'),
    updated_at = NOW()
WHERE plan_discount_bps ? 'KYB_TRIAL';

UPDATE pricing_meter_versions
SET snapshot = replace(snapshot::text, '"KYB_TRIAL"', '"TRIAL"')::jsonb
WHERE snapshot::text LIKE '%"KYB_TRIAL"%';
