-- 0058_lead_assets_viral_ext.sql
-- Feature 931 配套：932 单作品绝对贡献明细表（同事务防死锁与防截底）及 944 触点复合索引

CREATE TABLE IF NOT EXISTS asset_work_contributions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  source_type TEXT NOT NULL,
  source_object_id TEXT NOT NULL,
  impressions BIGINT NOT NULL DEFAULT 0,
  leads BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
COMMENT ON TABLE asset_work_contributions IS '素材单作品绝对贡献明细表（支持同事务幂等 UPSERT 与精准差额冲正）';
COMMENT ON COLUMN asset_work_contributions.id IS '贡献明细主键';
COMMENT ON COLUMN asset_work_contributions.tenant_id IS '所属租户 ID';
COMMENT ON COLUMN asset_work_contributions.asset_id IS '关联 932 素材 ID（逻辑外键）';
COMMENT ON COLUMN asset_work_contributions.source_type IS '来源业务域类型（如 VIRAL_CONTENT）';
COMMENT ON COLUMN asset_work_contributions.source_object_id IS '来源作品唯一标识（如 ViralPublishItemId）';
COMMENT ON COLUMN asset_work_contributions.impressions IS '该作品归因至本素材的绝对曝光/播放贡献';
COMMENT ON COLUMN asset_work_contributions.leads IS '该作品归因至本素材的绝对线索贡献';
COMMENT ON COLUMN asset_work_contributions.updated_at IS '最近一次同步时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_asset_work_contributions_key
  ON asset_work_contributions (tenant_id, asset_id, source_type, source_object_id);
CREATE INDEX IF NOT EXISTS idx_asset_work_contributions_source
  ON asset_work_contributions (tenant_id, source_type, source_object_id);

ALTER TABLE asset_work_contributions ENABLE ROW LEVEL SECURITY;
ALTER TABLE asset_work_contributions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_policy ON asset_work_contributions;
CREATE POLICY tenant_isolation_policy ON asset_work_contributions
  USING (
    current_setting('app.is_platform_admin', true) = 'true'
    OR tenant_id = current_setting('app.current_tenant_id', true)
  )
  WITH CHECK (
    current_setting('app.is_platform_admin', true) = 'true'
    OR tenant_id = current_setting('app.current_tenant_id', true)
  );

-- 944 lead_touchpoints 补齐复合索引，支撑 30 天作品级归因查询与迟到触点重算零全表扫描
CREATE INDEX IF NOT EXISTS idx_lead_touchpoints_source_obj_time
  ON lead_touchpoints (tenant_id, source_object_id, created_at);
CREATE INDEX IF NOT EXISTS idx_lead_touchpoints_lead_time
  ON lead_touchpoints (tenant_id, lead_id, created_at DESC);
