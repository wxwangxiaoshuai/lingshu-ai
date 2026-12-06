-- 982: 商业模式 v2 底座重构与业务扩展点位预留（幂等迁移脚本）
-- 强制约束：严禁任何物理外键 DDL；所有新增表与字段带完整中文 COMMENT；多租户表开启 ENABLE + FORCE RLS

-- 1. catalog_skus 增加销售渠道列
ALTER TABLE catalog_skus
  ADD COLUMN IF NOT EXISTS purchase_channel TEXT NOT NULL DEFAULT 'SELF_SERVE';

COMMENT ON COLUMN catalog_skus.sku_code IS '全局唯一商品编码（如 PLAN_LITE / PLAN_PRO / PLAN_ENTERPRISE / CREDIT_PACK_500）';
COMMENT ON COLUMN catalog_skus.sku_type IS '商品分类：PLAN-订阅主套餐, TRIAL_PACK-面试体验包, CREDIT_PACK-能量点加油包';
COMMENT ON COLUMN catalog_skus.plan_code IS '绑定套餐编码（TRIAL/LITE/PRO/ENTERPRISE，仅 PLAN 与 TRIAL_PACK 填写）';
COMMENT ON COLUMN catalog_skus.purchase_channel IS '销售渠道：SELF_SERVE-商家自助购买, CONTACT_SALES-大客户联系销售线下签约';

-- 2. subscriptions 增加首月特惠防套利标记与当期实付金额
ALTER TABLE subscriptions
  ADD COLUMN IF NOT EXISTS has_ever_subscribed_formal BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS current_period_paid_micros BIGINT;

COMMENT ON COLUMN subscriptions.plan_code IS '套餐编码：TRIAL-面试体验版, LITE-轻量获客组, PRO-全能增长小队, ENTERPRISE-企业定制版';
COMMENT ON COLUMN subscriptions.sku_code IS '当前绑定商品 SKU 编码（如 TRIAL_PACK_990 / PLAN_LITE / PLAN_PRO / PLAN_ENTERPRISE）';
COMMENT ON COLUMN subscriptions.has_ever_subscribed_formal IS '是否曾开通或支付过正式主套餐（LITE/PRO/ENTERPRISE），一经置 true 永不回退，用于首月特惠防套利';
COMMENT ON COLUMN subscriptions.current_period_paid_micros IS '当前计费周期生效订单实际实付金额（微元），用于途中升档残值按实付折算，兼容首月特惠与大客户合同价';

-- 3. 存量四档枚举幂等映射与旧 Add-on 清理
UPDATE subscriptions
SET plan_code = 'LITE', updated_at = NOW()
WHERE plan_code = 'STARTER';

UPDATE subscriptions
SET plan_code = 'PRO', updated_at = NOW()
WHERE plan_code IN ('GROWTH', 'FLAGSHIP');

UPDATE subscriptions
SET pending_plan_code = 'LITE', updated_at = NOW()
WHERE pending_plan_code = 'STARTER';

UPDATE subscriptions
SET pending_plan_code = 'PRO', updated_at = NOW()
WHERE pending_plan_code IN ('GROWTH', 'FLAGSHIP');

UPDATE subscriptions
SET has_ever_subscribed_formal = TRUE, updated_at = NOW()
WHERE has_ever_subscribed_formal = FALSE
  AND (
    plan_code IN ('LITE', 'PRO', 'ENTERPRISE')
    OR status IN ('ACTIVE', 'PENDING_DOWNGRADE', 'GRACE_PERIOD')
  );

-- 清洗 tenants.entitlements_snapshot 中的旧 planCode 与 maxStorageGb -> freeStorageGb
UPDATE tenants
SET entitlements_snapshot =
      (entitlements_snapshot - 'maxStorageGb')
      || CASE
           WHEN entitlements_snapshot ? 'maxStorageGb'
             THEN jsonb_build_object('freeStorageGb', entitlements_snapshot->'maxStorageGb')
           ELSE '{}'::jsonb
         END
      || CASE entitlements_snapshot->>'planCode'
           WHEN 'STARTER' THEN '{"planCode":"LITE"}'::jsonb
           WHEN 'GROWTH' THEN '{"planCode":"PRO"}'::jsonb
           WHEN 'FLAGSHIP' THEN '{"planCode":"PRO"}'::jsonb
           ELSE '{}'::jsonb
         END,
    updated_at = NOW()
WHERE entitlements_snapshot IS NOT NULL
  AND (
    entitlements_snapshot ? 'maxStorageGb'
    OR entitlements_snapshot->>'planCode' IN ('STARTER', 'GROWTH', 'FLAGSHIP')
  );

-- 清理旧 Add-on 与旧档位预置 SKU 及版本快照（随后由 985 幂等 Seed 补齐 PLAN_LITE / PLAN_PRO / PLAN_ENTERPRISE）
DELETE FROM catalog_sku_versions
WHERE sku_code IN (
  'PLAN_STARTER', 'PLAN_GROWTH', 'PLAN_FLAGSHIP',
  'ADDON_EXTRA_STORE', 'ADDON_EXTRA_DESKTOP', 'ADDON_EXTRA_SOCIAL_5', 'ADDON_EXTRA_STORAGE_50G'
);

DELETE FROM catalog_skus
WHERE sku_type = 'ADDON'
   OR sku_code IN ('PLAN_STARTER', 'PLAN_GROWTH', 'PLAN_FLAGSHIP');

-- DR-01：显式同步既有 TRIAL_PACK_990 与 CREDIT_PACK_*（防止 985 幂等 Seed 跳过已存在编码导致软上限滞留旧值 1）
UPDATE catalog_skus
SET display_name = '面试体验礼包',
    description = '一次性面试体验算力礼包，含 5,000 能量点（30 天有效）',
    payload = jsonb_build_object(
      'maxStores', 3,
      'maxSubAccounts', 10,
      'maxDesktopNodes', 2,
      'maxSocialAccounts', 10,
      'freeStorageGb', 2,
      'cloudConcurrencyLimit', 1,
      'creditPackDiscountBps', 10000,
      'carryoverRateBps', 0,
      'allowTempHire', false,
      'grantPoints', 5000,
      'validDays', 30,
      'features', jsonb_build_array('orchestrator', 'growth_trial')
    ),
    updated_at = NOW()
WHERE sku_code = 'TRIAL_PACK_990';

UPDATE catalog_skus
SET display_name = CASE sku_code
      WHEN 'CREDIT_PACK_100' THEN '能量点加油包（1 万点）'
      WHEN 'CREDIT_PACK_500' THEN '能量点加油包（5.5 万点）'
      WHEN 'CREDIT_PACK_2000' THEN '能量点加油包（24 万点）'
      ELSE display_name
    END,
    description = CASE sku_code
      WHEN 'CREDIT_PACK_100' THEN '发放 10,000 能量点，365 天有效（PRO 及大客户享档位折扣）'
      WHEN 'CREDIT_PACK_500' THEN '发放 55,000 能量点，365 天有效（PRO 及大客户享档位折扣）'
      WHEN 'CREDIT_PACK_2000' THEN '发放 240,000 能量点，365 天有效（PRO 及大客户享档位折扣）'
      ELSE description
    END,
    updated_at = NOW()
WHERE sku_code IN ('CREDIT_PACK_100', 'CREDIT_PACK_500', 'CREDIT_PACK_2000');

-- 迁移既有计量规则 plan_discount_bps 键名（STARTER -> LITE, GROWTH/FLAGSHIP -> PRO, 补齐 ENTERPRISE）
UPDATE pricing_meters
SET plan_discount_bps = jsonb_build_object(
      'TRIAL', COALESCE((plan_discount_bps->>'TRIAL')::int, 10000),
      'LITE', COALESCE((plan_discount_bps->>'LITE')::int, (plan_discount_bps->>'STARTER')::int, 10000),
      'PRO', COALESCE((plan_discount_bps->>'PRO')::int, (plan_discount_bps->>'GROWTH')::int, 10000),
      'ENTERPRISE', COALESCE((plan_discount_bps->>'ENTERPRISE')::int, (plan_discount_bps->>'FLAGSHIP')::int, 10000)
    ),
    updated_at = NOW();

-- 4. 彻底删除 subscription_addons 表
DROP TABLE IF EXISTS subscription_addons;

-- 5. DR-03：为 credit_buckets 新增业务无关通用局部索引，支撑结转扫描命中索引
CREATE INDEX IF NOT EXISTS idx_credit_buckets_source_expires
  ON credit_buckets (source_domain, source_type, expires_at)
  WHERE expires_at IS NOT NULL;

-- 6. 新增月赠 50% 单周期结转处理记录表（984 专属，逻辑外键，无物理 FK，启用 FORCE RLS）
CREATE TABLE IF NOT EXISTS subscription_credit_carryovers (
  id                 TEXT PRIMARY KEY,
  tenant_id          TEXT NOT NULL,
  source_bucket_id   TEXT NOT NULL,
  source_order_id    TEXT NOT NULL,
  expired_points     BIGINT NOT NULL,
  carryover_rate_bps INTEGER NOT NULL,
  carryover_points   BIGINT NOT NULL,
  status             TEXT NOT NULL,
  skip_reason        TEXT,
  carryover_bucket_id TEXT,
  credit_ledger_id   TEXT,
  processed_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_sub_carryover_tenant_source_bucket
  ON subscription_credit_carryovers (tenant_id, source_bucket_id);

CREATE INDEX IF NOT EXISTS idx_sub_carryover_tenant_time
  ON subscription_credit_carryovers (tenant_id, processed_at);

COMMENT ON TABLE subscription_credit_carryovers IS '正式订阅原始月赠积分 50% 单周期结转处理记录表（每原桶至多评估一次，防竞态与重复发放）';
COMMENT ON COLUMN subscription_credit_carryovers.id IS '结转处理记录主键 Branded ID（scr_ 前缀）';
COMMENT ON COLUMN subscription_credit_carryovers.tenant_id IS '所属租户 ID（逻辑外键，RLS 隔离键）';
COMMENT ON COLUMN subscription_credit_carryovers.source_bucket_id IS '来源原始月赠积分桶 ID（逻辑外键，与 tenant_id 复合唯一）';
COMMENT ON COLUMN subscription_credit_carryovers.source_order_id IS '来源订单 ID 或人工开通单号（用于退款联动追溯）';
COMMENT ON COLUMN subscription_credit_carryovers.expired_points IS '原桶到期核销时的真实未用过期点数（取自 995 不可变 EXPIRE 流水）';
COMMENT ON COLUMN subscription_credit_carryovers.carryover_rate_bps IS '结转时刻应用的结转比例基点（如 5000 表示 50%）';
COMMENT ON COLUMN subscription_credit_carryovers.carryover_points IS '本次实际结转发放点数（SKIPPED 时为 0）';
COMMENT ON COLUMN subscription_credit_carryovers.status IS '处理状态：GRANTED-已发放结转桶, SKIPPED-不满足条件已跳过';
COMMENT ON COLUMN subscription_credit_carryovers.skip_reason IS '跳过原因（如 EXPIRED_ZERO / CARRYOVER_ZERO / SUBSCRIPTION_INELIGIBLE）';
COMMENT ON COLUMN subscription_credit_carryovers.carryover_bucket_id IS '995 新建结转积分桶 ID（逻辑外键，GRANTED 时填充）';
COMMENT ON COLUMN subscription_credit_carryovers.credit_ledger_id IS '995 结转入账流水 ID（逻辑外键，GRANTED 时填充）';
COMMENT ON COLUMN subscription_credit_carryovers.processed_at IS '结转处理完成时刻（UTC）';
COMMENT ON COLUMN subscription_credit_carryovers.created_at IS '创建时间（UTC）';

-- 7. 新表开启 ENABLE + FORCE ROW LEVEL SECURITY 并授权应用角色 lingshu_app
DO $$
BEGIN
  ALTER TABLE subscription_credit_carryovers ENABLE ROW LEVEL SECURITY;
  ALTER TABLE subscription_credit_carryovers FORCE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS tenant_isolation_policy ON subscription_credit_carryovers;
  CREATE POLICY tenant_isolation_policy ON subscription_credit_carryovers
    USING (
      current_setting('app.is_platform_admin', true) = 'true'
      OR tenant_id = current_setting('app.current_tenant_id', true)
    )
    WITH CHECK (
      current_setting('app.is_platform_admin', true) = 'true'
      OR tenant_id = current_setting('app.current_tenant_id', true)
    );

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lingshu_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE subscription_credit_carryovers TO lingshu_app;
  END IF;
END $$;
