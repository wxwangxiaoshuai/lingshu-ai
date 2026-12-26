-- Feature 923：地图拓客全闭环（B2B 官方地图找客与 C 端门店 POI 竞品雷达）
-- 严格遵守零物理外键、全中文 COMMENT 与 3 张新增表 FORCE RLS（含 app.is_platform_admin 放行）

-- =====================================================================
-- 1. 地图拓客配额账本表（map_quota_ledgers）
-- =====================================================================

CREATE TABLE IF NOT EXISTS map_quota_ledgers (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  period_key text NOT NULL,
  reserved_count integer NOT NULL DEFAULT 0,
  used_count integer NOT NULL DEFAULT 0,
  custom_limit_override integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE map_quota_ledgers IS '地图拓客与门店 POI 竞品雷达配额账本表（含 reserved_count 原子预占防并发穿透）';
COMMENT ON COLUMN map_quota_ledgers.id IS '配额账本主键（mmq_ 前缀）';
COMMENT ON COLUMN map_quota_ledgers.tenant_id IS '所属租户 ID（逻辑外键）';
COMMENT ON COLUMN map_quota_ledgers.period_key IS '周期键：体验版为 TRIAL_LIFETIME，正式版为东八区 YYYY-MM';
COMMENT ON COLUMN map_quota_ledgers.reserved_count IS '当前在途预占次数（事务外执行成功转入 used_count，失败或 0 结果释放）';
COMMENT ON COLUMN map_quota_ledgers.used_count IS '已消耗有效检索或体检次数（上游失败或 0 结果不计入）';
COMMENT ON COLUMN map_quota_ledgers.custom_limit_override IS '企业版单租户月度配额定制覆写（NULL 表示按套餐默认）';
COMMENT ON COLUMN map_quota_ledgers.created_at IS '创建时间（UTC）';
COMMENT ON COLUMN map_quota_ledgers.updated_at IS '更新时间（UTC）';

CREATE UNIQUE INDEX IF NOT EXISTS uq_map_quota_ledgers_tenant_period
  ON map_quota_ledgers (tenant_id, period_key);

-- =====================================================================
-- 2. B2B 地图找客批次快照表（map_prospect_batches）
-- =====================================================================

CREATE TABLE IF NOT EXISTS map_prospect_batches (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  store_id text,
  created_by_user_id text NOT NULL,
  city text NOT NULL,
  district_label text NOT NULL,
  industry_keyword text NOT NULL,
  radius_meters integer NOT NULL,
  center_lat double precision,
  center_lng double precision,
  provider_code text NOT NULL,
  cache_hit boolean NOT NULL DEFAULT false,
  batch_tag text NOT NULL,
  stats_json jsonb NOT NULL,
  items_json jsonb NOT NULL,
  imported_poi_keys_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  imported_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE map_prospect_batches IS 'B2B 官方地图找客批次快照表（保存清洗统计、候选商户双破冰话术与已入 944 指纹）';
COMMENT ON COLUMN map_prospect_batches.id IS '地图找客批次主键（msb_ 前缀）';
COMMENT ON COLUMN map_prospect_batches.tenant_id IS '所属租户 ID（逻辑外键）';
COMMENT ON COLUMN map_prospect_batches.store_id IS '归属门店 ID（逻辑外键，多店场景按属地分派）';
COMMENT ON COLUMN map_prospect_batches.created_by_user_id IS '发起操作人用户 ID（逻辑外键）';
COMMENT ON COLUMN map_prospect_batches.city IS '检索城市名称';
COMMENT ON COLUMN map_prospect_batches.district_label IS '商圈或中心点可读名称';
COMMENT ON COLUMN map_prospect_batches.industry_keyword IS '行业或业态检索关键词';
COMMENT ON COLUMN map_prospect_batches.radius_meters IS '检索半径（米）';
COMMENT ON COLUMN map_prospect_batches.center_lat IS '检索中心纬度（GCJ-02 归一化）';
COMMENT ON COLUMN map_prospect_batches.center_lng IS '检索中心经度（GCJ-02 归一化）';
COMMENT ON COLUMN map_prospect_batches.provider_code IS '实际命中的图商编码：AMAP / BAIDU_MAP / PAYG_LBS';
COMMENT ON COLUMN map_prospect_batches.cache_hit IS '是否命中平台 24 小时脱敏网格缓存';
COMMENT ON COLUMN map_prospect_batches.batch_tag IS '自动生成的扫街批次可读标签';
COMMENT ON COLUMN map_prospect_batches.stats_json IS '清洗统计 JSON（原始数、连锁过滤数、944 老客过滤数、无电话数等）';
COMMENT ON COLUMN map_prospect_batches.items_json IS '清洗后候选商户明细数组（含坐标、公开电话、双破冰话术）';
COMMENT ON COLUMN map_prospect_batches.imported_poi_keys_json IS '已幂等入 944 线索池的商户指纹数组';
COMMENT ON COLUMN map_prospect_batches.imported_at IS '最近一次批量入 944 线索池时间';
COMMENT ON COLUMN map_prospect_batches.created_at IS '创建时间（UTC）';
COMMENT ON COLUMN map_prospect_batches.updated_at IS '更新时间（UTC）';

CREATE INDEX IF NOT EXISTS idx_map_prospect_batches_tenant_created
  ON map_prospect_batches (tenant_id, created_at);
CREATE INDEX IF NOT EXISTS idx_map_prospect_batches_tenant_store
  ON map_prospect_batches (tenant_id, store_id, created_at);

-- =====================================================================
-- 3. C 端门店 POI 体检与商圈竞品雷达历史快照表（map_poi_radar_snapshots）
-- =====================================================================

CREATE TABLE IF NOT EXISTS map_poi_radar_snapshots (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  store_id text NOT NULL,
  trigger_source text NOT NULL,
  actual_radius_meters integer NOT NULL,
  expanded_to_5km boolean NOT NULL DEFAULT false,
  desktop_enhanced boolean NOT NULL DEFAULT false,
  enhancement_status text NOT NULL DEFAULT 'NONE',
  desktop_execution_id text,
  source_session_id text,
  source_surface_id text,
  health_score integer NOT NULL,
  own_poi_summary_json jsonb NOT NULL,
  competitors_json jsonb NOT NULL,
  pain_points_json jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE map_poi_radar_snapshots IS 'C 端门店 POI 一致性体检与 3km/5km 商圈竞品雷达历史快照表';
COMMENT ON COLUMN map_poi_radar_snapshots.id IS '门店 POI 竞品雷达快照主键（mpr_ 前缀）';
COMMENT ON COLUMN map_poi_radar_snapshots.tenant_id IS '所属租户 ID（逻辑外键）';
COMMENT ON COLUMN map_poi_radar_snapshots.store_id IS '被体检门店 ID（逻辑外键）';
COMMENT ON COLUMN map_poi_radar_snapshots.trigger_source IS '触发来源：CHAT / GEO_PANEL / PROACTIVE_ROUTINE';
COMMENT ON COLUMN map_poi_radar_snapshots.actual_radius_meters IS '实际生效半径（3000 或自动扩圈 5000）';
COMMENT ON COLUMN map_poi_radar_snapshots.expanded_to_5km IS '是否因 3km 竞品不足 3 家自动扩圈至 5km';
COMMENT ON COLUMN map_poi_radar_snapshots.desktop_enhanced IS '是否已完成桌面端大众点评/抖音公开评价增强';
COMMENT ON COLUMN map_poi_radar_snapshots.enhancement_status IS '桌面端异步增强状态：NONE / PENDING / COMPLETED / DEGRADED';
COMMENT ON COLUMN map_poi_radar_snapshots.desktop_execution_id IS '关联的异步桌面端 poi.reviews.scan 执行任务 ID';
COMMENT ON COLUMN map_poi_radar_snapshots.source_session_id IS '发起该快照的工作台会话 ID（用于异步回执追加 card/state_updated）';
COMMENT ON COLUMN map_poi_radar_snapshots.source_surface_id IS '发起该快照的 A2UI 卡片 Surface ID';
COMMENT ON COLUMN map_poi_radar_snapshots.health_score IS '自家门店 POI 一致性健康分（0-100）';
COMMENT ON COLUMN map_poi_radar_snapshots.own_poi_summary_json IS '4 平台核查摘要与官方认领 3 步指引快照';
COMMENT ON COLUMN map_poi_radar_snapshots.competitors_json IS '商圈 Top 竞品清单（含口碑软肋与反杀卖点）';
COMMENT ON COLUMN map_poi_radar_snapshots.pain_points_json IS 'AI 提炼的竞品差评软肋与合规反杀卖点数组';
COMMENT ON COLUMN map_poi_radar_snapshots.created_at IS '创建时间（UTC）';
COMMENT ON COLUMN map_poi_radar_snapshots.updated_at IS '更新时间（UTC）';

CREATE INDEX IF NOT EXISTS idx_map_poi_radar_snapshots_tenant_store_created
  ON map_poi_radar_snapshots (tenant_id, store_id, created_at);
CREATE INDEX IF NOT EXISTS idx_map_poi_radar_snapshots_desktop_exec
  ON map_poi_radar_snapshots (tenant_id, desktop_execution_id);

-- =====================================================================
-- 4. 既有表轻量扩展（stores 经纬度缓存 & geo_poi_audits 核验来源与认领指引）
-- =====================================================================

ALTER TABLE stores ADD COLUMN IF NOT EXISTS latitude double precision;
ALTER TABLE stores ADD COLUMN IF NOT EXISTS longitude double precision;
COMMENT ON COLUMN stores.latitude IS '门店经地理编码归一化后的 GCJ-02 纬度缓存';
COMMENT ON COLUMN stores.longitude IS '门店经地理编码归一化后的 GCJ-02 经度缓存';

ALTER TABLE geo_poi_audits ADD COLUMN IF NOT EXISTS source_mode text NOT NULL DEFAULT 'OFFICIAL_MAP_API';
ALTER TABLE geo_poi_audits ADD COLUMN IF NOT EXISTS claim_guide_json jsonb NOT NULL DEFAULT '[]'::jsonb;
COMMENT ON COLUMN geo_poi_audits.source_mode IS 'POI 核验来源模式：OFFICIAL_MAP_API / DESKTOP_VERIFIED / OPEN_WEB_FALLBACK';
COMMENT ON COLUMN geo_poi_audits.claim_guide_json IS '平台官方认领 3 步指引 JSON 数组';

-- =====================================================================
-- 5. 多租户 FORCE RLS 纵深策略
-- =====================================================================

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'map_quota_ledgers',
    'map_prospect_batches',
    'map_poi_radar_snapshots'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (current_setting(''app.is_platform_admin'', true) = ''true'' OR tenant_id = current_setting(''app.current_tenant_id'', true)) WITH CHECK (current_setting(''app.is_platform_admin'', true) = ''true'' OR tenant_id = current_setting(''app.current_tenant_id'', true))',
      t
    );
  END LOOP;
END $$;
