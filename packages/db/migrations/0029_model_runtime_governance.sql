-- 955: 模型运行时治理、会话粘滞、轻量灰度、上游漂移巡检与精细观测大盘增量迁移
-- 零物理外键、全中文 COMMENT、幂等可重入

-- 1. model_providers：记录最近一次上游 /models 漂移巡检状态与跳过/失败原因
ALTER TABLE model_providers
  ADD COLUMN IF NOT EXISTS last_drift_checked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_drift_check_status TEXT,
  ADD COLUMN IF NOT EXISTS last_drift_check_message TEXT;

COMMENT ON COLUMN model_providers.last_drift_checked_at IS '最近一次上游模型漂移巡检完成时间';
COMMENT ON COLUMN model_providers.last_drift_check_status IS '最近一次上游巡检状态：OK/SKIPPED_UNSUPPORTED/FAILED_TIMEOUT/FAILED_ERROR';
COMMENT ON COLUMN model_providers.last_drift_check_message IS '上游巡检跳过或失败的人类可读原因说明';

-- 2. model_assets：上游漂移状态、确定性指纹、差异详情与忽略降噪快照
ALTER TABLE model_assets
  ADD COLUMN IF NOT EXISTS drift_status TEXT NOT NULL DEFAULT 'NORMAL',
  ADD COLUMN IF NOT EXISTS drift_fingerprint TEXT,
  ADD COLUMN IF NOT EXISTS drift_details_json JSONB,
  ADD COLUMN IF NOT EXISTS drift_detected_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS ignored_drift_fingerprint TEXT,
  ADD COLUMN IF NOT EXISTS ignored_drift_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS ignored_drift_by TEXT;

COMMENT ON COLUMN model_assets.drift_status IS '上游模型漂移状态：NORMAL 正常 / UPSTREAM_MISSING 上游已下线 / CAPABILITY_DRIFT 能力待核对';
COMMENT ON COLUMN model_assets.drift_fingerprint IS '确定性漂移快照指纹（missing:{providerModelId} 或 cap:{sha256前16位}），正常时为 NULL';
COMMENT ON COLUMN model_assets.drift_details_json IS '能力漂移结构化差异详情（checkedAt 与 diffs 列表）';
COMMENT ON COLUMN model_assets.drift_detected_at IS '最近检测到当前漂移状态的时间';
COMMENT ON COLUMN model_assets.ignored_drift_fingerprint IS '运维已忽略的漂移指纹；与 drift_fingerprint 一致时静默降噪';
COMMENT ON COLUMN model_assets.ignored_drift_at IS '运维忽略当前漂移的时间';
COMMENT ON COLUMN model_assets.ignored_drift_by IS '执行忽略当前漂移的操作人用户 ID（逻辑关联 users.id）';

CREATE INDEX IF NOT EXISTS idx_mmod_drift_status
  ON model_assets (drift_status)
  WHERE deleted_at IS NULL AND drift_status <> 'NORMAL';

-- 3. model_routing_profiles：会话粘滞滑动热窗与策略级轻量灰度配置
ALTER TABLE model_routing_profiles
  ADD COLUMN IF NOT EXISTS sticky_ttl_seconds INTEGER NOT NULL DEFAULT 900,
  ADD COLUMN IF NOT EXISTS canary_config_json JSONB;

COMMENT ON COLUMN model_routing_profiles.sticky_ttl_seconds IS '会话粘滞滑动热窗秒数（0 表示关闭，开启范围 60..7200，默认 900s = 15 分钟）';
COMMENT ON COLUMN model_routing_profiles.canary_config_json IS '策略级轻量灰度分流配置 JSON（enabled/percent/whitelistTenantIds/目标模型/startedAt）';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_mprf_sticky_ttl_seconds'
      AND conrelid = 'model_routing_profiles'::regclass
  ) THEN
    ALTER TABLE model_routing_profiles
      ADD CONSTRAINT chk_mprf_sticky_ttl_seconds
      CHECK (sticky_ttl_seconds = 0 OR (sticky_ttl_seconds >= 60 AND sticky_ttl_seconds <= 7200));
  END IF;
END
$$;

-- 4. model_invocation_logs：流量泳道、粘滞命中、灰度回退、JEV 裁决耗时与会话检索表达式索引
ALTER TABLE model_invocation_logs
  ADD COLUMN IF NOT EXISTS traffic_lane TEXT NOT NULL DEFAULT 'primary',
  ADD COLUMN IF NOT EXISTS sticky_hit BOOLEAN,
  ADD COLUMN IF NOT EXISTS canary_fallback BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS tier_decision_latency_ms INTEGER;

COMMENT ON COLUMN model_invocation_logs.traffic_lane IS '模型调用流量泳道：primary 主链 / canary 灰度';
COMMENT ON COLUMN model_invocation_logs.sticky_hit IS '会话粘滞是否命中（true 命中 / false 未命中或打破 / NULL 未启用、无 affinityKey 或灰度泳道）';
COMMENT ON COLUMN model_invocation_logs.canary_fallback IS '灰度泳道候选失败或熔断后自动回退主链标记';
COMMENT ON COLUMN model_invocation_logs.tier_decision_latency_ms IS '智能分级自定义语义路由（JEV）单次裁决耗时（毫秒，仅调用 customRouter 时记录）';

CREATE INDEX IF NOT EXISTS idx_minv_session_id
  ON model_invocation_logs ((agent_trace_json->>'sessionId'))
  WHERE agent_trace_json IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_minv_turn_id
  ON model_invocation_logs ((agent_trace_json->>'turnId'))
  WHERE agent_trace_json IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_minv_lane_created
  ON model_invocation_logs (traffic_lane, created_at DESC)
  WHERE traffic_lane = 'canary';
