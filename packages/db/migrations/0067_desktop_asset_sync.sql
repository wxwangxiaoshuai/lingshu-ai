-- Feature 922：桌面端本机授权目录素材同步与智能扩客直通
-- 严格遵守零物理外键、全中文 COMMENT 与新增表 FORCE RLS（含 app.is_platform_admin 放行）

-- =====================================================================
-- 1. 授权目录脱敏元数据表（desktop_asset_folders）
-- =====================================================================

CREATE TABLE IF NOT EXISTS desktop_asset_folders (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  device_id text NOT NULL,
  scope text NOT NULL DEFAULT 'STORE_ONLY',
  store_id text,
  display_name text NOT NULL,
  location_hint text NOT NULL,
  is_default_drop_box boolean NOT NULL DEFAULT false,
  auto_watch_enabled boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'ACTIVE',
  last_sync_at timestamptz,
  last_sync_status text,
  last_sync_summary_json jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

COMMENT ON TABLE desktop_asset_folders IS '桌面端本机授权素材目录脱敏元数据表（严禁存储本机绝对路径，仅存可读名与位置提示）';
COMMENT ON COLUMN desktop_asset_folders.id IS '授权目录主键（dfld_ 前缀）';
COMMENT ON COLUMN desktop_asset_folders.tenant_id IS '所属租户 ID（多租户强隔离，逻辑外键）';
COMMENT ON COLUMN desktop_asset_folders.device_id IS '所属桌面设备 ID（逻辑外键 -> desktop_devices.id）';
COMMENT ON COLUMN desktop_asset_folders.scope IS '素材归属范围：BRAND_SHARED-品牌通用, STORE_ONLY-仅限指定门店';
COMMENT ON COLUMN desktop_asset_folders.store_id IS '归属门店 ID（逻辑外键 -> stores.id，STORE_ONLY 时必填）';
COMMENT ON COLUMN desktop_asset_folders.display_name IS '目录可读名称（如「灵枢素材箱」）';
COMMENT ON COLUMN desktop_asset_folders.location_hint IS '脱敏位置提示（如「电脑桌面 → 灵枢素材箱」，严禁存本机绝对路径）';
COMMENT ON COLUMN desktop_asset_folders.is_default_drop_box IS '是否为本设备默认拖拽投递箱';
COMMENT ON COLUMN desktop_asset_folders.auto_watch_enabled IS '用户期望开启的后台自动监听开关（实际生效受套餐门禁约束）';
COMMENT ON COLUMN desktop_asset_folders.status IS '目录状态：ACTIVE-正常, DIRECTORY_MISSING-目录缺失待自愈, REMOVED-已解除授权';
COMMENT ON COLUMN desktop_asset_folders.last_sync_at IS '最近一次同步完成时间（UTC）';
COMMENT ON COLUMN desktop_asset_folders.last_sync_status IS '最近一次同步批次终态：SYNCING/COMPLETED/PARTIAL_BLOCKED/FAILED/CANCELLED';
COMMENT ON COLUMN desktop_asset_folders.last_sync_summary_json IS '最近一次同步统计摘要 JSON';
COMMENT ON COLUMN desktop_asset_folders.created_at IS '创建时间（UTC）';
COMMENT ON COLUMN desktop_asset_folders.updated_at IS '更新时间（UTC）';
COMMENT ON COLUMN desktop_asset_folders.deleted_at IS '软删除时间（UTC，NULL 表示未删除）';

CREATE INDEX IF NOT EXISTS idx_desktop_asset_folders_tenant_device
  ON desktop_asset_folders (tenant_id, device_id)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_desktop_asset_folders_tenant_store
  ON desktop_asset_folders (tenant_id, store_id)
  WHERE deleted_at IS NULL;

-- =====================================================================
-- 2. 同步批次与播报追踪表（desktop_asset_sync_batches）
-- =====================================================================

CREATE TABLE IF NOT EXISTS desktop_asset_sync_batches (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  device_id text NOT NULL,
  folder_id text,
  store_id text,
  execution_id text,
  trigger_source text NOT NULL,
  understand_mode text NOT NULL,
  status text NOT NULL DEFAULT 'SYNCING',
  uploaded_asset_ids text[] NOT NULL DEFAULT '{}'::text[],
  stats_json jsonb NOT NULL,
  skip_reasons_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  broadcast_status text NOT NULL DEFAULT 'PENDING',
  broadcast_item_id text,
  idempotency_key text NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE desktop_asset_sync_batches IS '桌面素材同步批次与 946 主动播报追踪表';
COMMENT ON COLUMN desktop_asset_sync_batches.id IS '同步批次主键（dsync_ 前缀）';
COMMENT ON COLUMN desktop_asset_sync_batches.tenant_id IS '所属租户 ID（多租户强隔离，逻辑外键）';
COMMENT ON COLUMN desktop_asset_sync_batches.device_id IS '所属桌面设备 ID（逻辑外键 -> desktop_devices.id）';
COMMENT ON COLUMN desktop_asset_sync_batches.folder_id IS '所属授权目录 ID（逻辑外键 -> desktop_asset_folders.id，NULL 表示整机同步）';
COMMENT ON COLUMN desktop_asset_sync_batches.store_id IS '批次归属门店 ID（逻辑外键 -> stores.id）';
COMMENT ON COLUMN desktop_asset_sync_batches.execution_id IS '关联桌面端执行记录 ID（逻辑外键 -> desktop_executions.id）';
COMMENT ON COLUMN desktop_asset_sync_batches.trigger_source IS '触发来源：MANUAL/AUTO_WATCH/WEB_REMOTE/AGENT_CHAT/DRAG_DROP';
COMMENT ON COLUMN desktop_asset_sync_batches.understand_mode IS '理解策略：LATEST_20/ALL/STORED_ONLY';
COMMENT ON COLUMN desktop_asset_sync_batches.status IS '批次状态：SYNCING/COMPLETED/PARTIAL_BLOCKED/FAILED/CANCELLED';
COMMENT ON COLUMN desktop_asset_sync_batches.uploaded_asset_ids IS '本批新入库素材 ID 列表（media_assets.id）';
COMMENT ON COLUMN desktop_asset_sync_batches.stats_json IS '批次统计摘要 JSON（uploaded/dedupSkipped/filterSkipped/quotaBlocked/failed/storedOnly/complianceBlocked）';
COMMENT ON COLUMN desktop_asset_sync_batches.skip_reasons_json IS '去研发化跳过原因采样 JSON 数组（最多 20 条）';
COMMENT ON COLUMN desktop_asset_sync_batches.broadcast_status IS '播报处理状态：PENDING/EMITTED/SKIPPED_RATE_LIMIT/SKIPPED_PLAN/SKIPPED_EMPTY';
COMMENT ON COLUMN desktop_asset_sync_batches.broadcast_item_id IS '关联管家播报条目 ID（逻辑外键 -> proactive_broadcast_items.id）';
COMMENT ON COLUMN desktop_asset_sync_batches.idempotency_key IS '批次幂等键（同租户唯一）';
COMMENT ON COLUMN desktop_asset_sync_batches.started_at IS '同步开始时间（UTC）';
COMMENT ON COLUMN desktop_asset_sync_batches.finished_at IS '同步完成时间（UTC）';
COMMENT ON COLUMN desktop_asset_sync_batches.created_at IS '创建时间（UTC）';
COMMENT ON COLUMN desktop_asset_sync_batches.updated_at IS '更新时间（UTC）';

CREATE UNIQUE INDEX IF NOT EXISTS uq_desktop_asset_sync_batches_tenant_idem
  ON desktop_asset_sync_batches (tenant_id, idempotency_key);

CREATE INDEX IF NOT EXISTS idx_desktop_asset_sync_batches_tenant_device_recent
  ON desktop_asset_sync_batches (tenant_id, device_id, created_at DESC);

-- =====================================================================
-- 3. media_assets 活跃指纹部分索引（支撑毫秒级范围化去重）
-- =====================================================================

CREATE INDEX IF NOT EXISTS idx_media_assets_tenant_fingerprint_active
  ON media_assets (tenant_id, fingerprint)
  WHERE status IN ('ACTIVE', 'ARCHIVED_REF');

-- =====================================================================
-- 4. 多租户 FORCE RLS 纵深策略
-- =====================================================================

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'desktop_asset_folders',
    'desktop_asset_sync_batches'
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
