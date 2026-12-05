-- 0009: 985 商品目录、双轨计价引擎与用量计量中心（清除初版 pricing_rate_cards 占位表）
-- 严格遵守 02-database-rls.md：零物理外键 DDL、全表全字段中文 COMMENT、平台级全局表无 tenant_id

-- 1. 清除初版单维度占位表（BR-04）
DROP TABLE IF EXISTS pricing_rate_cards;

-- 2. 商品 SKU 主表（当前生效态 + 版本号递增）
CREATE TABLE IF NOT EXISTS catalog_skus (
  id                TEXT PRIMARY KEY,
  sku_code          TEXT NOT NULL,
  sku_type          TEXT NOT NULL,
  plan_code         TEXT,
  display_name      TEXT NOT NULL,
  description       TEXT NOT NULL DEFAULT '',
  badge_text        TEXT,
  highlight         BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order        INTEGER NOT NULL DEFAULT 100,
  status            TEXT NOT NULL DEFAULT 'DRAFT',
  version           INTEGER NOT NULL DEFAULT 1,
  base_price_micros BIGINT NOT NULL,
  cycle_discounts   JSONB NOT NULL DEFAULT '{}'::jsonb,
  payload           JSONB NOT NULL DEFAULT '{}'::jsonb,
  eligibility_rule  JSONB,
  updated_by        TEXT NOT NULL,
  change_note       TEXT NOT NULL DEFAULT '',
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_catalog_skus_code
  ON catalog_skus (sku_code);

-- BR-13 数据库级硬护栏：同一 plan_code 同时最多允许 1 条 ACTIVE 状态的 PLAN / TRIAL_PACK SKU
CREATE UNIQUE INDEX IF NOT EXISTS uq_catalog_skus_active_plan_code
  ON catalog_skus (plan_code)
  WHERE status = 'ACTIVE' AND plan_code IS NOT NULL AND sku_type IN ('PLAN', 'TRIAL_PACK');

CREATE INDEX IF NOT EXISTS idx_catalog_skus_type_status_sort
  ON catalog_skus (sku_type, status, sort_order);

COMMENT ON TABLE catalog_skus IS '平台商品 SKU 主表（版本化管理四档套餐、认证体验包、积分加油包与 Add-on 增购项）';
COMMENT ON COLUMN catalog_skus.id IS '商品 SKU 主键 Branded ID（sku_ 前缀）';
COMMENT ON COLUMN catalog_skus.sku_code IS '全局唯一商品编码（如 PLAN_STARTER / CREDIT_PACK_500）';
COMMENT ON COLUMN catalog_skus.sku_type IS '商品分类：PLAN-订阅主套餐, TRIAL_PACK-认证体验包, CREDIT_PACK-算力积分加油包, ADDON-同日对齐增购项';
COMMENT ON COLUMN catalog_skus.plan_code IS '绑定套餐编码（KYB_TRIAL/STARTER/GROWTH/FLAGSHIP，仅 PLAN 与 TRIAL_PACK 填写）';
COMMENT ON COLUMN catalog_skus.display_name IS '对外展示名称';
COMMENT ON COLUMN catalog_skus.description IS '商品简述说明';
COMMENT ON COLUMN catalog_skus.badge_text IS '单条主推短角标文案（限 <=8 字，可空）';
COMMENT ON COLUMN catalog_skus.highlight IS '是否主推高亮展示';
COMMENT ON COLUMN catalog_skus.sort_order IS '通用前端展示排序权重（ASC 升序）';
COMMENT ON COLUMN catalog_skus.status IS '商品生命周期状态：DRAFT-草稿, ACTIVE-在售生效, ARCHIVED-已归档停用';
COMMENT ON COLUMN catalog_skus.version IS '当前生效版本号（从 1 开始，每次实质更新递增）';
COMMENT ON COLUMN catalog_skus.base_price_micros IS '基础标价（整数微元，1 元 = 1,000,000 微元，允许 >=0 支持 0 元体验包）';
COMMENT ON COLUMN catalog_skus.cycle_discounts IS '周期折扣与年付赠分配置（JSONB：quarterlyDiscountBps/yearlyDiscountBps/yearlyBonusMonths）';
COMMENT ON COLUMN catalog_skus.payload IS '按商品分类区分的权益与积分配置负载（JSONB）';
COMMENT ON COLUMN catalog_skus.eligibility_rule IS '可选声明式购买资格规则（JSONB：注册天数窗/限购次数/仅首购/KYB要求）';
COMMENT ON COLUMN catalog_skus.updated_by IS '最后修改操作人 ID';
COMMENT ON COLUMN catalog_skus.change_note IS '最近一次变更说明备注';
COMMENT ON COLUMN catalog_skus.created_at IS '创建时间（UTC）';
COMMENT ON COLUMN catalog_skus.updated_at IS '最后更新时间（UTC）';

-- 3. 商品 SKU 不可变历史快照表（append-only，逻辑外键 sku_id 建索引）
CREATE TABLE IF NOT EXISTS catalog_sku_versions (
  id          TEXT PRIMARY KEY,
  sku_id      TEXT NOT NULL,
  sku_code    TEXT NOT NULL,
  version     INTEGER NOT NULL,
  snapshot    JSONB NOT NULL,
  change_note TEXT NOT NULL DEFAULT '',
  created_by  TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_catalog_sku_versions_code_ver
  ON catalog_sku_versions (sku_code, version);

CREATE INDEX IF NOT EXISTS idx_catalog_sku_versions_sku_id
  ON catalog_sku_versions (sku_id, version DESC);

COMMENT ON TABLE catalog_sku_versions IS '商品 SKU 不可变历史快照表（严格 append-only，供历史订单与订阅按版本号追溯）';
COMMENT ON COLUMN catalog_sku_versions.id IS '商品版本快照主键 Branded ID（skuv_ 前缀）';
COMMENT ON COLUMN catalog_sku_versions.sku_id IS '逻辑关联 catalog_skus.id（无物理外键）';
COMMENT ON COLUMN catalog_sku_versions.sku_code IS '商品编码（与 version 构成复合唯一键）';
COMMENT ON COLUMN catalog_sku_versions.version IS '快照版本号';
COMMENT ON COLUMN catalog_sku_versions.snapshot IS '当时完整商品配置不可变 JSONB 快照';
COMMENT ON COLUMN catalog_sku_versions.change_note IS '该版本变更说明';
COMMENT ON COLUMN catalog_sku_versions.created_by IS '快照创建操作人 ID';
COMMENT ON COLUMN catalog_sku_versions.created_at IS '快照创建时间（UTC）';

-- 4. 双轨用量计量计价规则主表（当前生效态 + 版本号递增）
CREATE TABLE IF NOT EXISTS pricing_meters (
  id                TEXT PRIMARY KEY,
  meter_key         TEXT NOT NULL,
  display_name      TEXT NOT NULL,
  mode              TEXT NOT NULL,
  status            TEXT NOT NULL DEFAULT 'DRAFT',
  version           INTEGER NOT NULL DEFAULT 1,
  cost_config       JSONB NOT NULL,
  charge_config     JSONB NOT NULL,
  free_on_failure   BOOLEAN NOT NULL DEFAULT TRUE,
  plan_discount_bps JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by        TEXT NOT NULL,
  change_note       TEXT NOT NULL DEFAULT '',
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_pricing_meters_key
  ON pricing_meters (meter_key);

CREATE INDEX IF NOT EXISTS idx_pricing_meters_status
  ON pricing_meters (status);

COMMENT ON TABLE pricing_meters IS '平台双轨用量计量计价规则主表（解耦 COGS 真实进价与对外积分扣分策略）';
COMMENT ON COLUMN pricing_meters.id IS '计量规则主键 Branded ID（mtr_ 前缀）';
COMMENT ON COLUMN pricing_meters.meter_key IS '全局唯一计量项标识（如 llm.deepseek-chat / geo.probe）';
COMMENT ON COLUMN pricing_meters.display_name IS '管理端与账单展示名称';
COMMENT ON COLUMN pricing_meters.mode IS '计费形态：LLM_TOKEN-大模型多维Token计费, FLAT_UNIT-通用按量按次计费';
COMMENT ON COLUMN pricing_meters.status IS '规则生命周期状态：DRAFT-草稿, ACTIVE-生效中, ARCHIVED-已归档停用';
COMMENT ON COLUMN pricing_meters.version IS '当前生效版本号（从 1 开始，每次实质更新递增）';
COMMENT ON COLUMN pricing_meters.cost_config IS 'COGS 进价成本配置（JSONB：四维Token与峰谷时段 或 单位进价与步长）';
COMMENT ON COLUMN pricing_meters.charge_config IS '对外积分定价策略配置（JSONB：COST_MARKUP 成本加成 或 FIXED_POINTS 固定标价）';
COMMENT ON COLUMN pricing_meters.free_on_failure IS '任务调用失败时是否允许免扣释放预冻结积分';
COMMENT ON COLUMN pricing_meters.plan_discount_bps IS '按套餐编码映射的折扣基点（JSONB，缺省默认 10000 原价）';
COMMENT ON COLUMN pricing_meters.updated_by IS '最后修改操作人 ID';
COMMENT ON COLUMN pricing_meters.change_note IS '最近一次变更说明备注';
COMMENT ON COLUMN pricing_meters.created_at IS '创建时间（UTC）';
COMMENT ON COLUMN pricing_meters.updated_at IS '最后更新时间（UTC）';

-- 5. 计量计价规则不可变历史快照表（append-only，逻辑外键 meter_id 建索引）
CREATE TABLE IF NOT EXISTS pricing_meter_versions (
  id          TEXT PRIMARY KEY,
  meter_id    TEXT NOT NULL,
  meter_key   TEXT NOT NULL,
  version     INTEGER NOT NULL,
  snapshot    JSONB NOT NULL,
  change_note TEXT NOT NULL DEFAULT '',
  created_by  TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_pricing_meter_versions_key_ver
  ON pricing_meter_versions (meter_key, version);

CREATE INDEX IF NOT EXISTS idx_pricing_meter_versions_meter_id
  ON pricing_meter_versions (meter_id, version DESC);

COMMENT ON TABLE pricing_meter_versions IS '计量计价规则不可变历史快照表（严格 append-only，供审计与历史版本回溯）';
COMMENT ON COLUMN pricing_meter_versions.id IS '计量规则快照主键 Branded ID（mtrv_ 前缀）';
COMMENT ON COLUMN pricing_meter_versions.meter_id IS '逻辑关联 pricing_meters.id（无物理外键）';
COMMENT ON COLUMN pricing_meter_versions.meter_key IS '计量项标识（与 version 构成复合唯一键）';
COMMENT ON COLUMN pricing_meter_versions.version IS '快照版本号';
COMMENT ON COLUMN pricing_meter_versions.snapshot IS '当时完整计量规则不可变 JSONB 快照';
COMMENT ON COLUMN pricing_meter_versions.change_note IS '该版本变更说明';
COMMENT ON COLUMN pricing_meter_versions.created_by IS '快照创建操作人 ID';
COMMENT ON COLUMN pricing_meter_versions.created_at IS '快照创建时间（UTC）';

-- 6. 显式授权给 lingshu_app 非超管应用角色（平台级全局配置表，不开启租户 RLS）
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lingshu_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
      catalog_skus,
      catalog_sku_versions,
      pricing_meters,
      pricing_meter_versions
    TO lingshu_app;
  END IF;
END $$;
