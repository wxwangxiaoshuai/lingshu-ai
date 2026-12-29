-- 0068_merchant_cockpit_pins.sql
-- Feature 908：商家液态经营驾驶舱个人 Pin 固定液态视角表（零物理外键、FORCE RLS、全中文注释）

CREATE TABLE IF NOT EXISTS dashboard_pinned_views (
  id              TEXT PRIMARY KEY,
  tenant_id       TEXT NOT NULL,
  user_id         TEXT NOT NULL,
  title           TEXT NOT NULL,
  tool_id         TEXT NOT NULL,
  chart_type      TEXT NOT NULL,
  default_range   TEXT NOT NULL DEFAULT '7D',
  spec_version    INTEGER NOT NULL DEFAULT 1,
  query_spec_json JSONB NOT NULL,
  sort_order      INTEGER NOT NULL DEFAULT 0,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at      TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_dpv_tenant_user_active
  ON dashboard_pinned_views (tenant_id, user_id, sort_order)
  WHERE deleted_at IS NULL;

COMMENT ON TABLE dashboard_pinned_views IS '商家经营驾驶舱个人固定液态视角表（按租户与用户隔离，单人上限3张，0积分实时刷新）';
COMMENT ON COLUMN dashboard_pinned_views.id IS '固定视角主键（dpv_前缀）';
COMMENT ON COLUMN dashboard_pinned_views.tenant_id IS '所属租户 ID（逻辑外键，RLS 隔离键）';
COMMENT ON COLUMN dashboard_pinned_views.user_id IS '所属操作人用户 ID（逻辑外键，个人维度隔离）';
COMMENT ON COLUMN dashboard_pinned_views.title IS '卡片标题（支持用户重命名，1~40字）';
COMMENT ON COLUMN dashboard_pinned_views.tool_id IS '受控只读经营查询工具白名单标识（query_lead_funnel/query_channel_trend/query_channel_ranking/query_store_comparison/query_ai_roi_breakdown/query_exception_summary）';
COMMENT ON COLUMN dashboard_pinned_views.chart_type IS '展示视图形态（TREND/DISTRIBUTION/DONUT/TABLE/KPI）';
COMMENT ON COLUMN dashboard_pinned_views.default_range IS '卡片自身默认时间窗（TODAY/7D/30D）';
COMMENT ON COLUMN dashboard_pinned_views.spec_version IS '受控查询配方协议版本号（当前为 1）';
COMMENT ON COLUMN dashboard_pinned_views.query_spec_json IS '结构化受控只读查询配方 JSON（严禁含自由 SQL）';
COMMENT ON COLUMN dashboard_pinned_views.sort_order IS '个人固定区展示排序序号（0~2）';
COMMENT ON COLUMN dashboard_pinned_views.created_at IS '创建时间（UTC）';
COMMENT ON COLUMN dashboard_pinned_views.updated_at IS '更新时间（UTC）';
COMMENT ON COLUMN dashboard_pinned_views.deleted_at IS '软删除时间（UTC，空表示有效）';

ALTER TABLE dashboard_pinned_views ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard_pinned_views FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS dashboard_pinned_views_tenant_isolation ON dashboard_pinned_views;
CREATE POLICY dashboard_pinned_views_tenant_isolation ON dashboard_pinned_views
  USING (
    current_setting('app.is_platform_admin', true) = 'true'
    OR tenant_id = current_setting('app.current_tenant_id', true)
  )
  WITH CHECK (
    current_setting('app.is_platform_admin', true) = 'true'
    OR tenant_id = current_setting('app.current_tenant_id', true)
  );
