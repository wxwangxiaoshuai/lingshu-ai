-- 935: 桌面端 WSS 信令网关与 Electron 指纹浏览器执行端表结构与默认配额更新
-- 约束：严禁物理外键 DDL；强制 tenant_id 与 FORCE RLS；所有表与字段均带中文 COMMENT

CREATE TABLE IF NOT EXISTS desktop_devices (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  store_id text,
  device_name text NOT NULL,
  platform text NOT NULL,
  os_version text NOT NULL,
  app_version text NOT NULL,
  token_hash text NOT NULL,
  status text NOT NULL DEFAULT 'ACTIVE',
  paused boolean NOT NULL DEFAULT false,
  last_seen_at timestamptz,
  bound_by_user_id text NOT NULL,
  revoked_at timestamptz,
  revoked_by_user_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

COMMENT ON TABLE desktop_devices IS '桌面执行端设备主表（凭据零上云，仅存设备长期密钥 SHA-256 哈希）';
COMMENT ON COLUMN desktop_devices.id IS '桌面设备唯一 ID（ddev_ 前缀）';
COMMENT ON COLUMN desktop_devices.tenant_id IS '归属租户 ID（逻辑外键，强租户隔离）';
COMMENT ON COLUMN desktop_devices.store_id IS '归属门店 ID（逻辑外键；单店自动填默认门店）';
COMMENT ON COLUMN desktop_devices.device_name IS '人类可读设备名称';
COMMENT ON COLUMN desktop_devices.platform IS '操作系统平台：macos / windows';
COMMENT ON COLUMN desktop_devices.os_version IS '操作系统版本';
COMMENT ON COLUMN desktop_devices.app_version IS '桌面端应用版本号';
COMMENT ON COLUMN desktop_devices.token_hash IS '设备长期密钥 SHA-256 十六进制哈希（云端零明文存储）';
COMMENT ON COLUMN desktop_devices.status IS '设备状态：ACTIVE-已绑定生效、REVOKED-已解绑吊销';
COMMENT ON COLUMN desktop_devices.paused IS '急停暂停接单镜像状态';
COMMENT ON COLUMN desktop_devices.last_seen_at IS '最近一次上线或节流心跳时间';
COMMENT ON COLUMN desktop_devices.bound_by_user_id IS '确认绑定的管理员用户 ID';
COMMENT ON COLUMN desktop_devices.revoked_at IS '解绑吊销时间';
COMMENT ON COLUMN desktop_devices.revoked_by_user_id IS '执行解绑的管理员用户 ID';
COMMENT ON COLUMN desktop_devices.created_at IS '创建时间';
COMMENT ON COLUMN desktop_devices.updated_at IS '更新时间';
COMMENT ON COLUMN desktop_devices.deleted_at IS '软删除时间';

CREATE INDEX IF NOT EXISTS idx_desktop_devices_tenant_status ON desktop_devices (tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_desktop_devices_tenant_store ON desktop_devices (tenant_id, store_id);

CREATE TABLE IF NOT EXISTS desktop_slots (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  device_id text NOT NULL,
  store_id text,
  platform text NOT NULL,
  account_label text NOT NULL,
  purpose text NOT NULL DEFAULT 'GENERAL',
  health text NOT NULL DEFAULT 'LOGIN_EXPIRED',
  last_health_at timestamptz,
  metadata_version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

COMMENT ON TABLE desktop_slots IS '独立指纹浏览器账号槽位元信息表（登录态与凭据严格留本地）';
COMMENT ON COLUMN desktop_slots.id IS '账号槽位唯一 ID（dslot_ 前缀）';
COMMENT ON COLUMN desktop_slots.tenant_id IS '归属租户 ID（逻辑外键）';
COMMENT ON COLUMN desktop_slots.device_id IS '所属桌面设备 ID（逻辑外键）';
COMMENT ON COLUMN desktop_slots.store_id IS '归属门店 ID（逻辑外键，端云双向同步）';
COMMENT ON COLUMN desktop_slots.platform IS '渠道平台：zhihu / xiaohongshu / douyin / wechat_mp / generic';
COMMENT ON COLUMN desktop_slots.account_label IS '商家可读账号备注名';
COMMENT ON COLUMN desktop_slots.purpose IS '用途枚举：GENERAL / CONTENT_PUBLISH / GEO_PROBE';
COMMENT ON COLUMN desktop_slots.health IS '健康态：READY / BUSY / LOGIN_EXPIRED / NEED_HUMAN';
COMMENT ON COLUMN desktop_slots.last_health_at IS '最近一次健康态上报时间';
COMMENT ON COLUMN desktop_slots.metadata_version IS '端云双向同步乐观版本号';
COMMENT ON COLUMN desktop_slots.created_at IS '创建时间';
COMMENT ON COLUMN desktop_slots.updated_at IS '更新时间';
COMMENT ON COLUMN desktop_slots.deleted_at IS '软删除时间';

CREATE INDEX IF NOT EXISTS idx_desktop_slots_tenant_device ON desktop_slots (tenant_id, device_id);
CREATE INDEX IF NOT EXISTS idx_desktop_slots_tenant_route ON desktop_slots (tenant_id, store_id, platform, purpose);
CREATE INDEX IF NOT EXISTS idx_desktop_slots_tenant_health ON desktop_slots (tenant_id, health);

CREATE TABLE IF NOT EXISTS desktop_executions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  device_id text NOT NULL,
  slot_id text,
  store_id text,
  turn_id text,
  ledger_entry_id text,
  idempotency_key text NOT NULL,
  action_scope text NOT NULL DEFAULT 'BROWSER_SLOT',
  action_code text NOT NULL,
  dispatch_mode text NOT NULL,
  status text NOT NULL,
  task_title text NOT NULL,
  args_json jsonb NOT NULL,
  result_json jsonb,
  evidence_refs_json jsonb,
  error_code text,
  error_message text,
  queued_expires_at timestamptz,
  dispatched_at timestamptz,
  running_deadline_at timestamptz,
  human_deadline_at timestamptz,
  acked_at timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  created_by_user_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE desktop_executions IS '端侧任务执行与 24h 离线待领统一表（单槽位由唯一部分索引保证强一致串行）';
COMMENT ON COLUMN desktop_executions.id IS '端侧执行记录 ID（dexec_ 前缀）';
COMMENT ON COLUMN desktop_executions.tenant_id IS '归属租户 ID（逻辑外键）';
COMMENT ON COLUMN desktop_executions.device_id IS '目标桌面设备 ID（逻辑外键）';
COMMENT ON COLUMN desktop_executions.slot_id IS '目标账号槽位 ID（BROWSER_SLOT 必填；DEVICE_LOCAL 预留可空）';
COMMENT ON COLUMN desktop_executions.store_id IS '任务归属门店 ID（逻辑外键）';
COMMENT ON COLUMN desktop_executions.turn_id IS '关联工作台 Turn ID';
COMMENT ON COLUMN desktop_executions.ledger_entry_id IS '关联 agent_ledger_entries.id（Brain-Hands executionId）';
COMMENT ON COLUMN desktop_executions.idempotency_key IS '同租户业务幂等键';
COMMENT ON COLUMN desktop_executions.action_scope IS '动作作用域：BROWSER_SLOT / DEVICE_LOCAL';
COMMENT ON COLUMN desktop_executions.action_code IS '动作代码：web.probe / zhihu.article';
COMMENT ON COLUMN desktop_executions.dispatch_mode IS '派发模式：SYNC_REALTIME / OFFLINE_DEFERRED';
COMMENT ON COLUMN desktop_executions.status IS '执行状态：QUEUED_OFFLINE / DISPATCHING / RUNNING / NEED_HUMAN / COMPLETED / FAILED / CANCELLED / EXPIRED / RECONCILE_REQUIRED';
COMMENT ON COLUMN desktop_executions.task_title IS '人类可读任务标题';
COMMENT ON COLUMN desktop_executions.args_json IS '脱敏执行参数（严禁含凭据）';
COMMENT ON COLUMN desktop_executions.result_json IS '执行摘要与平台链接（迟到回调仅追加 lateCallback 子键）';
COMMENT ON COLUMN desktop_executions.evidence_refs_json IS '存证截图 fileId 与元信息列表';
COMMENT ON COLUMN desktop_executions.error_code IS '失败或取消错误码';
COMMENT ON COLUMN desktop_executions.error_message IS '失败或取消中文说明';
COMMENT ON COLUMN desktop_executions.queued_expires_at IS '离线待领 24h 过期时刻';
COMMENT ON COLUMN desktop_executions.dispatched_at IS '进入 DISPATCHING 的时刻（30s 滞留兜底）';
COMMENT ON COLUMN desktop_executions.running_deadline_at IS '在线执行 15m 超时时刻（仅 ack 后写入，NEED_HUMAN 置 NULL）';
COMMENT ON COLUMN desktop_executions.human_deadline_at IS '本地人工接管 10m 超时时刻';
COMMENT ON COLUMN desktop_executions.acked_at IS '桌面端 ack 时间';
COMMENT ON COLUMN desktop_executions.started_at IS '开始执行时间';
COMMENT ON COLUMN desktop_executions.finished_at IS '终态完成时间';
COMMENT ON COLUMN desktop_executions.created_by_user_id IS '发起用户 ID（定时托管可空）';
COMMENT ON COLUMN desktop_executions.created_at IS '创建时间';
COMMENT ON COLUMN desktop_executions.updated_at IS '更新时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_desktop_executions_tenant_idem
  ON desktop_executions (tenant_id, idempotency_key);

CREATE UNIQUE INDEX IF NOT EXISTS uq_desktop_executions_active_slot
  ON desktop_executions (tenant_id, slot_id)
  WHERE slot_id IS NOT NULL AND status IN ('DISPATCHING', 'RUNNING', 'NEED_HUMAN');

CREATE INDEX IF NOT EXISTS idx_desktop_executions_tenant_device_status
  ON desktop_executions (tenant_id, device_id, status);

CREATE INDEX IF NOT EXISTS idx_desktop_executions_offline_sweep
  ON desktop_executions (status, queued_expires_at, id)
  WHERE status = 'QUEUED_OFFLINE';

CREATE INDEX IF NOT EXISTS idx_desktop_executions_dispatching_sweep
  ON desktop_executions (status, dispatched_at, id)
  WHERE status = 'DISPATCHING';

CREATE INDEX IF NOT EXISTS idx_desktop_executions_running_sweep
  ON desktop_executions (status, running_deadline_at, id)
  WHERE status = 'RUNNING';

CREATE INDEX IF NOT EXISTS idx_desktop_executions_human_sweep
  ON desktop_executions (status, human_deadline_at, id)
  WHERE status = 'NEED_HUMAN';

CREATE INDEX IF NOT EXISTS idx_desktop_executions_tenant_ledger
  ON desktop_executions (tenant_id, ledger_entry_id);

-- 底层纵深防线：ENABLE / FORCE ROW LEVEL SECURITY
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['desktop_devices', 'desktop_slots', 'desktop_executions']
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

-- 幂等更新存量 catalog_skus 默认桌面端/槽位配额模板（不修改已签约租户 entitlements_snapshot）
UPDATE catalog_skus
SET payload = jsonb_set(jsonb_set(payload, '{maxDesktopNodes}', '1'::jsonb), '{maxSocialAccounts}', '3'::jsonb),
    updated_at = now()
WHERE sku_code = 'TRIAL_PACK_990';

UPDATE catalog_skus
SET payload = jsonb_set(jsonb_set(payload, '{maxDesktopNodes}', '3'::jsonb), '{maxSocialAccounts}', '15'::jsonb),
    updated_at = now()
WHERE sku_code = 'PLAN_LITE';

UPDATE catalog_skus
SET payload = jsonb_set(jsonb_set(payload, '{maxDesktopNodes}', '15'::jsonb), '{maxSocialAccounts}', '60'::jsonb),
    updated_at = now()
WHERE sku_code = 'PLAN_PRO';

UPDATE catalog_skus
SET payload = jsonb_set(jsonb_set(payload, '{maxDesktopNodes}', '50'::jsonb), '{maxSocialAccounts}', '300'::jsonb),
    updated_at = now()
WHERE sku_code = 'PLAN_ENTERPRISE';
