-- 979: 全模态模型执行底座核心、路由策略与脱敏观测表
-- 硬约束：零物理外键、全表全列中文 COMMENT、多租户观测表 FORCE RLS 纵深防线

-- 1. 模型渠道配置表（平台级配置）
CREATE TABLE IF NOT EXISTS model_providers (
  id TEXT PRIMARY KEY,
  provider_code TEXT NOT NULL,
  display_name TEXT NOT NULL,
  preset TEXT NOT NULL DEFAULT 'custom',
  protocol TEXT NOT NULL,
  base_url TEXT NOT NULL,
  encrypted_api_key TEXT NOT NULL,
  api_key_mask TEXT NOT NULL,
  custom_headers_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  default_timeout_ms INTEGER NOT NULL DEFAULT 60000,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  last_probe_at TIMESTAMPTZ,
  last_probe_status TEXT,
  last_probe_latency_ms INTEGER,
  created_by TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);

COMMENT ON TABLE model_providers IS '模型上游供应商渠道配置表（存储协议类型、接入地址与 AES-256-GCM 加密凭证）';
COMMENT ON COLUMN model_providers.id IS '模型渠道主键 Branded ID（mprv_前缀）';
COMMENT ON COLUMN model_providers.provider_code IS '渠道唯一短编码（小写字母数字下划线连字符，用于拼接 model_key）';
COMMENT ON COLUMN model_providers.display_name IS '渠道中文展示名称';
COMMENT ON COLUMN model_providers.preset IS '供应商预设类型（deepseek/aliyun_bailian/volcengine_ark/moonshot_kimi/zhipu_glm/custom）';
COMMENT ON COLUMN model_providers.protocol IS '底层通信协议（openai_responses/openai_chat/anthropic_messages/google_gemini）';
COMMENT ON COLUMN model_providers.base_url IS '上游模型服务 API 根地址';
COMMENT ON COLUMN model_providers.encrypted_api_key IS 'AES-256-GCM 加密后的上游 API Key 密文（v1:iv:tag:ct）';
COMMENT ON COLUMN model_providers.api_key_mask IS '脱敏后的 API Key 掩码（如 sk-****7a9f），供运营台展示';
COMMENT ON COLUMN model_providers.custom_headers_json IS '附加自定义 HTTP 请求头 JSON 对象';
COMMENT ON COLUMN model_providers.default_timeout_ms IS '渠道默认单次请求超时时间（毫秒）';
COMMENT ON COLUMN model_providers.status IS '渠道状态：ACTIVE（启用）或 DISABLED（停用）';
COMMENT ON COLUMN model_providers.last_probe_at IS '最近一次联通性探活时间（UTC）';
COMMENT ON COLUMN model_providers.last_probe_status IS '最近一次探活结果状态（OK/FAILED）';
COMMENT ON COLUMN model_providers.last_probe_latency_ms IS '最近一次探活耗时（毫秒）';
COMMENT ON COLUMN model_providers.created_by IS '创建人用户 ID（逻辑外键）';
COMMENT ON COLUMN model_providers.updated_by IS '最后更新人用户 ID（逻辑外键）';
COMMENT ON COLUMN model_providers.created_at IS '创建时间（UTC）';
COMMENT ON COLUMN model_providers.updated_at IS '更新时间（UTC）';
COMMENT ON COLUMN model_providers.deleted_at IS '软删除时间（UTC）';

CREATE UNIQUE INDEX IF NOT EXISTS uq_mprv_provider_code
  ON model_providers (provider_code)
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_mprv_status
  ON model_providers (status);

-- 2. 模型资产目录表（平台级配置，1:1 对齐 985 pricing_meters.meter_key）
CREATE TABLE IF NOT EXISTS model_assets (
  id TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL,
  model_key TEXT NOT NULL,
  provider_model_id TEXT NOT NULL,
  model_slug TEXT NOT NULL,
  display_name TEXT NOT NULL,
  capabilities JSONB NOT NULL DEFAULT '["chat"]'::jsonb,
  context_window_tokens INTEGER NOT NULL DEFAULT 128000,
  max_output_tokens INTEGER NOT NULL DEFAULT 8192,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  created_by TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);

COMMENT ON TABLE model_assets IS '平台可用模型资产目录表（model_key 与 985 pricing_meters.meter_key 1:1 绑定且只读锁定）';
COMMENT ON COLUMN model_assets.id IS '模型资产主键 Branded ID（mmod_前缀）';
COMMENT ON COLUMN model_assets.provider_id IS '所属渠道 ID（逻辑外键，指向 model_providers.id）';
COMMENT ON COLUMN model_assets.model_key IS '全局唯一模型标识（llm.<providerCode>.<modelSlug>，创建后只读锁定并作为 985 meter_key）';
COMMENT ON COLUMN model_assets.provider_model_id IS '上游厂商原生模型标识（如 deepseek-chat / qwen-max）';
COMMENT ON COLUMN model_assets.model_slug IS '规范化后的模型短标识片段';
COMMENT ON COLUMN model_assets.display_name IS '模型中文展示名称';
COMMENT ON COLUMN model_assets.capabilities IS '模型具备的能力标签数组（chat/reasoning/vision/tool_use/structured/logprobs）';
COMMENT ON COLUMN model_assets.context_window_tokens IS '模型最大上下文窗口 Token 数';
COMMENT ON COLUMN model_assets.max_output_tokens IS '模型单次最大输出 Token 硬顶';
COMMENT ON COLUMN model_assets.status IS '模型状态：ACTIVE（启用）或 DISABLED（停用）';
COMMENT ON COLUMN model_assets.created_by IS '创建人用户 ID（逻辑外键）';
COMMENT ON COLUMN model_assets.updated_by IS '最后更新人用户 ID（逻辑外键）';
COMMENT ON COLUMN model_assets.created_at IS '创建时间（UTC）';
COMMENT ON COLUMN model_assets.updated_at IS '更新时间（UTC）';
COMMENT ON COLUMN model_assets.deleted_at IS '软删除时间（UTC）';

CREATE UNIQUE INDEX IF NOT EXISTS uq_mmod_model_key
  ON model_assets (model_key)
  WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_mmod_provider_model
  ON model_assets (provider_id, provider_model_id)
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_mmod_provider
  ON model_assets (provider_id);
CREATE INDEX IF NOT EXISTS idx_mmod_status
  ON model_assets (status);

-- 3. 模型路由策略表（支持系统内置与自定义策略、固定主备与 2 档智能分级）
CREATE TABLE IF NOT EXISTS model_routing_profiles (
  id TEXT PRIMARY KEY,
  profile_key TEXT NOT NULL,
  display_name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  profile_type TEXT NOT NULL DEFAULT 'custom',
  owner_module TEXT NOT NULL DEFAULT 'custom',
  trigger_description TEXT NOT NULL DEFAULT '',
  required_capabilities JSONB NOT NULL DEFAULT '["chat"]'::jsonb,
  routing_mode TEXT NOT NULL DEFAULT 'fixed',
  fixed_chain_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  fast_chain_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  pro_chain_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  auto_tier_rules_json JSONB,
  default_max_output_tokens INTEGER NOT NULL DEFAULT 4096,
  attempt_timeout_ms INTEGER NOT NULL DEFAULT 45000,
  total_timeout_ms INTEGER NOT NULL DEFAULT 90000,
  circuit_failure_threshold INTEGER NOT NULL DEFAULT 5,
  circuit_cooldown_seconds INTEGER NOT NULL DEFAULT 60,
  pool_override TEXT,
  tenant_max_concurrency INTEGER NOT NULL DEFAULT 5,
  tenant_rpm_limit INTEGER NOT NULL DEFAULT 60,
  tenant_tpm_limit INTEGER NOT NULL DEFAULT 200000,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  created_by TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);

COMMENT ON TABLE model_routing_profiles IS '模型路由策略表（支持系统内置策略与自定义策略，提供固定主备链与 fast/pro 2 档智能分级）';
COMMENT ON COLUMN model_routing_profiles.id IS '路由策略主键 Branded ID（mprf_前缀）';
COMMENT ON COLUMN model_routing_profiles.profile_key IS '路由策略唯一标识（如 compliance.rewrite / chat.general）';
COMMENT ON COLUMN model_routing_profiles.display_name IS '路由策略中文展示名称';
COMMENT ON COLUMN model_routing_profiles.description IS '策略业务说明';
COMMENT ON COLUMN model_routing_profiles.profile_type IS '策略类型：system（系统内置，禁止删除）或 custom（运营自定义）';
COMMENT ON COLUMN model_routing_profiles.owner_module IS '归属业务模块标识（如 compliance / general / custom）';
COMMENT ON COLUMN model_routing_profiles.trigger_description IS '触发场景中文说明，便于运营理解';
COMMENT ON COLUMN model_routing_profiles.required_capabilities IS '该策略要求的最低模型能力标签数组';
COMMENT ON COLUMN model_routing_profiles.routing_mode IS '路由模式：fixed（固定主备链）或 auto_tier（2 档智能分级）';
COMMENT ON COLUMN model_routing_profiles.fixed_chain_json IS '固定主备模式下有序候选 model_key 列表';
COMMENT ON COLUMN model_routing_profiles.fast_chain_json IS '智能分级模式下 fast 极速省钱档候选 model_key 列表';
COMMENT ON COLUMN model_routing_profiles.pro_chain_json IS '智能分级模式下 pro 旗舰强推理档候选 model_key 列表';
COMMENT ON COLUMN model_routing_profiles.auto_tier_rules_json IS '2 档智能分级确定性规则 JSON 配置';
COMMENT ON COLUMN model_routing_profiles.default_max_output_tokens IS '策略默认最大输出 Token 数';
COMMENT ON COLUMN model_routing_profiles.attempt_timeout_ms IS '单次模型尝试超时时间（毫秒）';
COMMENT ON COLUMN model_routing_profiles.total_timeout_ms IS '包含回退在内的总超时预算（毫秒）';
COMMENT ON COLUMN model_routing_profiles.circuit_failure_threshold IS '触发分布式熔断的连续失败次数阈值';
COMMENT ON COLUMN model_routing_profiles.circuit_cooldown_seconds IS '熔断打开后的冷却探测秒数';
COMMENT ON COLUMN model_routing_profiles.pool_override IS '可选强制覆盖的资源隔离池（standard/priority/platform）';
COMMENT ON COLUMN model_routing_profiles.tenant_max_concurrency IS '单租户并发槽位上限';
COMMENT ON COLUMN model_routing_profiles.tenant_rpm_limit IS '单租户每分钟请求数上限';
COMMENT ON COLUMN model_routing_profiles.tenant_tpm_limit IS '单租户每分钟 Token 上限';
COMMENT ON COLUMN model_routing_profiles.status IS '策略状态：ACTIVE（启用）或 DISABLED（停用）';
COMMENT ON COLUMN model_routing_profiles.created_by IS '创建人用户 ID（逻辑外键）';
COMMENT ON COLUMN model_routing_profiles.updated_by IS '最后更新人用户 ID（逻辑外键）';
COMMENT ON COLUMN model_routing_profiles.created_at IS '创建时间（UTC）';
COMMENT ON COLUMN model_routing_profiles.updated_at IS '更新时间（UTC）';
COMMENT ON COLUMN model_routing_profiles.deleted_at IS '软删除时间（UTC）';

CREATE UNIQUE INDEX IF NOT EXISTS uq_mprf_profile_key
  ON model_routing_profiles (profile_key)
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_mprf_type_status
  ON model_routing_profiles (profile_type, status);

-- 4. 模型调用脱敏观测日志表（多租户业务观测表）
CREATE TABLE IF NOT EXISTS model_invocation_logs (
  id TEXT PRIMARY KEY,
  trace_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  call_mode TEXT NOT NULL,
  profile_key TEXT,
  routing_mode TEXT,
  resolved_tier TEXT,
  tier_decision_source TEXT,
  capability_family TEXT NOT NULL,
  resource_pool TEXT NOT NULL,
  provider_id TEXT,
  model_key TEXT NOT NULL,
  protocol TEXT NOT NULL,
  fallback_trace_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  input_uncached_tokens INTEGER NOT NULL DEFAULT 0,
  input_cached_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  reasoning_tokens INTEGER NOT NULL DEFAULT 0,
  ttft_ms INTEGER,
  total_latency_ms INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  error_code TEXT,
  billing_mode TEXT NOT NULL,
  hold_id TEXT,
  ledger_id TEXT,
  charged_points INTEGER NOT NULL DEFAULT 0,
  cost_cny_micros BIGINT NOT NULL DEFAULT 0,
  cost_unpriced BOOLEAN NOT NULL DEFAULT FALSE,
  json_repair_level TEXT,
  jev_calibrated BOOLEAN,
  redacted_request_body TEXT,
  redacted_response_body TEXT,
  body_encryption_key_id TEXT,
  body_purged_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE model_invocation_logs IS '模型调用脱敏观测明细表（正文大字段 30 天置空，结构化指标与成本保留 180 天）';
COMMENT ON COLUMN model_invocation_logs.id IS '调用观测主键 Branded ID（minv_前缀）';
COMMENT ON COLUMN model_invocation_logs.trace_id IS '全链路追踪 ID（逻辑外键）';
COMMENT ON COLUMN model_invocation_logs.idempotency_key IS '本次模型调用幂等键';
COMMENT ON COLUMN model_invocation_logs.tenant_id IS '归属租户 ID（逻辑外键，商家租户或 tn_platform）';
COMMENT ON COLUMN model_invocation_logs.user_id IS '发起调用的用户或系统操作人 ID（逻辑外键）';
COMMENT ON COLUMN model_invocation_logs.call_mode IS '调用模式：profile（按路由策略）或 model（指定具体模型）';
COMMENT ON COLUMN model_invocation_logs.profile_key IS '命中的路由策略键（直指模型时为 NULL）';
COMMENT ON COLUMN model_invocation_logs.routing_mode IS '路由模式快照（fixed/auto_tier）';
COMMENT ON COLUMN model_invocation_logs.resolved_tier IS '智能分级最终命中档位（fast/pro）';
COMMENT ON COLUMN model_invocation_logs.tier_decision_source IS '分级决策来源（fixed/direct_model/explicit_hint/rule_engine/custom_router/tier_escalation）';
COMMENT ON COLUMN model_invocation_logs.capability_family IS '调用能力族（chat.invoke/chat.stream/jev.choice/jev.noul/jev.score）';
COMMENT ON COLUMN model_invocation_logs.resource_pool IS '限流资源隔离池（standard/priority/platform）';
COMMENT ON COLUMN model_invocation_logs.provider_id IS '最终执行渠道 ID（逻辑外键，指向 model_providers.id）';
COMMENT ON COLUMN model_invocation_logs.model_key IS '最终执行或尝试的模型标识（llm.<providerCode>.<modelSlug>）';
COMMENT ON COLUMN model_invocation_logs.protocol IS '最终执行底层协议类型';
COMMENT ON COLUMN model_invocation_logs.fallback_trace_json IS '候选模型尝试与切换轨迹 JSON 数组';
COMMENT ON COLUMN model_invocation_logs.input_uncached_tokens IS '未命中缓存的输入 Token 数（对齐 985 计费第一维）';
COMMENT ON COLUMN model_invocation_logs.input_cached_tokens IS '命中缓存的输入 Token 数（对齐 985 计费第二维）';
COMMENT ON COLUMN model_invocation_logs.cache_write_tokens IS '写入缓存的输入 Token 数（对齐 985 计费第三维）';
COMMENT ON COLUMN model_invocation_logs.output_tokens IS '输出 Token 数（对齐 985 计费第四维，不二次加总 reasoning_tokens）';
COMMENT ON COLUMN model_invocation_logs.reasoning_tokens IS '独立观测的深度思考 Token 数';
COMMENT ON COLUMN model_invocation_logs.ttft_ms IS '首字延迟 TTFT（毫秒，同步调用可为空）';
COMMENT ON COLUMN model_invocation_logs.total_latency_ms IS '总执行耗时（毫秒）';
COMMENT ON COLUMN model_invocation_logs.status IS '调用终态：SUCCEEDED/FAILED/ABORTED';
COMMENT ON COLUMN model_invocation_logs.error_code IS '失败时的归一化标准错误码';
COMMENT ON COLUMN model_invocation_logs.billing_mode IS '计费归账模式：CREDIT_HOLD_COMMIT（商家扣积分）或 COST_ONLY（平台仅记成本）';
COMMENT ON COLUMN model_invocation_logs.hold_id IS '995 积分预冻结 ID（逻辑外键，COST_ONLY 时为空）';
COMMENT ON COLUMN model_invocation_logs.ledger_id IS '995 积分结算流水 ID（逻辑外键，COST_ONLY 时为空）';
COMMENT ON COLUMN model_invocation_logs.charged_points IS '本次实际扣减商家能量点数（整型）';
COMMENT ON COLUMN model_invocation_logs.cost_cny_micros IS '本次估算或结算的人民币采购成本（整型微元，1元=1000000微元）';
COMMENT ON COLUMN model_invocation_logs.cost_unpriced IS '平台调用未匹配到生效 985 计价规则标记（true 时成本记 0）';
COMMENT ON COLUMN model_invocation_logs.json_repair_level IS '结构化输出 JSON 修复级别（NONE/L1/L2/L3/FAILED）';
COMMENT ON COLUMN model_invocation_logs.jev_calibrated IS 'Jev 决策是否由 logprobs 概率校准产出（非 Jev 调用为空）';
COMMENT ON COLUMN model_invocation_logs.redacted_request_body IS '脱敏清洗后的请求正文摘要（30 天后定时置空）';
COMMENT ON COLUMN model_invocation_logs.redacted_response_body IS '脱敏清洗后的响应正文摘要（30 天后定时置空）';
COMMENT ON COLUMN model_invocation_logs.body_encryption_key_id IS '预留正文信封加密密钥版本标识位（MVP 为空）';
COMMENT ON COLUMN model_invocation_logs.body_purged_at IS '正文大字段被 30 天定时清理任务置空的时间（UTC）';
COMMENT ON COLUMN model_invocation_logs.created_at IS '调用记录创建时间（UTC）';

CREATE INDEX IF NOT EXISTS idx_minv_created_at
  ON model_invocation_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_minv_tenant_created
  ON model_invocation_logs (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_minv_model_created
  ON model_invocation_logs (model_key, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_minv_profile_created
  ON model_invocation_logs (profile_key, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_minv_trace_id
  ON model_invocation_logs (trace_id);

-- RLS 纵深防线与 lingshu_app 角色授权
DO $$
BEGIN
  ALTER TABLE model_invocation_logs ENABLE ROW LEVEL SECURITY;
  ALTER TABLE model_invocation_logs FORCE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS tenant_isolation_policy ON model_invocation_logs;
  CREATE POLICY tenant_isolation_policy ON model_invocation_logs
    USING (
      current_setting('app.is_platform_admin', true) = 'true'
      OR tenant_id = current_setting('app.current_tenant_id', true)
    )
    WITH CHECK (
      current_setting('app.is_platform_admin', true) = 'true'
      OR tenant_id = current_setting('app.current_tenant_id', true)
    );

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lingshu_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON
      model_providers,
      model_assets,
      model_routing_profiles,
      model_invocation_logs
    TO lingshu_app;
  END IF;
END $$;
