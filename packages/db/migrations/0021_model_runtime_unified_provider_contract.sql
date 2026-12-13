-- 963: 统一厂商多能力发现与路由策略强一致契约（全库清零重构，零物理外键）

-- 1. 清零既有模型网关配置表（BR-01：无历史兼容负担，全库清零重建；观测日志与异步作业表保持完整）
TRUNCATE TABLE model_providers, model_assets, model_routing_profiles;

-- 2. 重构 model_providers：物理删除单能力拆分脏字段 protocol / base_url，新增 custom 专属单端点与能力域覆写
ALTER TABLE model_providers
  DROP COLUMN IF EXISTS protocol,
  DROP COLUMN IF EXISTS base_url,
  ADD COLUMN IF NOT EXISTS custom_protocol TEXT,
  ADD COLUMN IF NOT EXISTS custom_base_url TEXT,
  ADD COLUMN IF NOT EXISTS capability_overrides_json JSONB NOT NULL DEFAULT '{}'::jsonb;

COMMENT ON TABLE model_providers IS
  '统一厂商模型渠道账号表（963 一厂商一账号收纳，内置厂商多能力域自动解析，custom 使用单端点；零物理外键）';
COMMENT ON COLUMN model_providers.custom_protocol IS
  '自定义单能力渠道通信协议（仅 preset=custom 时必填；内置统一厂商为 NULL）';
COMMENT ON COLUMN model_providers.custom_base_url IS
  '自定义单能力渠道基础地址（仅 preset=custom 时必填；内置统一厂商为 NULL）';
COMMENT ON COLUMN model_providers.capability_overrides_json IS
  '内置厂商按能力域（ModelType）的局部覆写配置 JSON：{ [modelType]: { protocol?, baseUrl?, encryptedApiKey?, apiKeyMask?, customHeaders? } }';

-- 3. 升级 model_assets：能力模型 v2（三态思考模式、协议覆写、能力来源、人工锁与 L3 微探针实测证据）
ALTER TABLE model_assets
  ADD COLUMN IF NOT EXISTS protocol_override TEXT,
  ADD COLUMN IF NOT EXISTS thinking_mode TEXT NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS capability_source TEXT NOT NULL DEFAULT 'heuristic',
  ADD COLUMN IF NOT EXISTS locked_fields_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS last_probed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS probe_evidence_json JSONB;

COMMENT ON COLUMN model_assets.capabilities IS
  '模型具备的能力标签数组（含 963 新增 audio_in/video_in/file_in，总计 19 类）';
COMMENT ON COLUMN model_assets.protocol_override IS
  '单模型级通信协议覆写（如 openai_responses / image_openai），为空时继承厂商能力域默认协议';
COMMENT ON COLUMN model_assets.thinking_mode IS
  '深度思考模式：none-不支持思考, always_on-始终开启, toggleable-支持参数开关';
COMMENT ON COLUMN model_assets.capability_source IS
  '能力元数据主来源：manual-人工锁定, probed-已实测, vendor_native-厂商原生, open_catalog-开放字典, heuristic-智能推断';
COMMENT ON COLUMN model_assets.locked_fields_json IS
  '运营人工锁定字段列表 JSON（capabilities / thinkingMode / configJson），锁定字段永不被自动发现或探针覆盖';
COMMENT ON COLUMN model_assets.last_probed_at IS
  '最近一次 L3 真实能力微探针执行时间（UTC）';
COMMENT ON COLUMN model_assets.probe_evidence_json IS
  '各能力项最近实测证据 JSON：{ [item]: { status: supported|unsupported|error, probedAt, errorReason?, thinkingModeDetected? } }';

-- 4. 升级 model_routing_profiles：auto_tier 强链附加必填能力、四模态履行契约与三档深度思考契约
ALTER TABLE model_routing_profiles
  ADD COLUMN IF NOT EXISTS pro_required_capabilities JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS modality_policy_json JSONB,
  ADD COLUMN IF NOT EXISTS thinking_policy TEXT NOT NULL DEFAULT 'off';

COMMENT ON COLUMN model_routing_profiles.pro_required_capabilities IS
  'auto_tier 强链（Pro）专属附加必填能力集合 JSON；命中后不降级回退至快链';
COMMENT ON COLUMN model_routing_profiles.modality_policy_json IS
  '对话策略四模态履行契约 JSON：{ image, audio, video, document }，每项 { mode: OFF|NATIVE|BRIDGE, bridgeProfileKey? }（video 禁 BRIDGE）';
COMMENT ON COLUMN model_routing_profiles.thinking_policy IS
  '对话策略三档深度思考契约：off-关闭思考, user_controlled-用户可控, always_on-强制开启';
