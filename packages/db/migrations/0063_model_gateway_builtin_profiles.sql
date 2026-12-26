-- 926: 模型网关固定 17 条内置策略体系重构、存量平滑回迁与废弃列物理清理（幂等可重入）

-- 1. 初始化 4 档新内置对话策略（若不存在）
INSERT INTO model_routing_profiles (
  id, profile_key, display_name, description, owner_module, trigger_description,
  required_capabilities, modality_policy_json, thinking_policy, routing_mode,
  fixed_chain_json, fast_chain_json, pro_chain_json, auto_tier_rules_json,
  default_max_output_tokens, attempt_timeout_ms, total_timeout_ms,
  status, created_by, updated_by
)
VALUES
  (
    'mprf_builtin_chat_standard', 'chat.standard', '标准经营对话',
    '面向日常经营对话与多步协作的主力档，兼顾响应速度与复杂分析质量',
    'agent', '默认数字员工对话档位及 GEO 一稿多态长文改写',
    '["chat","tool_use"]'::jsonb,
    '{"image":{"mode":"OFF"},"audio":{"mode":"OFF"},"video":{"mode":"OFF"},"document":{"mode":"OFF"}}'::jsonb,
    'user_controlled', 'auto_tier', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    '{"inputCharThreshold":1500,"enableJevRouter":false,"jevTimeoutMs":800}'::jsonb,
    4096, 45000, 90000, 'ACTIVE', 'usr_system_migration', 'usr_system_migration'
  ),
  (
    'mprf_builtin_chat_deep', 'chat.deep', '深度决策对话',
    '面向法务审核、经营参谋与复杂策略推演，默认开启深度推理',
    'agent', '法务合规顾问、多店经营参谋等深度推理数字员工',
    '["chat","tool_use"]'::jsonb,
    '{"image":{"mode":"OFF"},"audio":{"mode":"OFF"},"video":{"mode":"OFF"},"document":{"mode":"OFF"}}'::jsonb,
    'always_on', 'fixed', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, NULL,
    8192, 90000, 180000, 'ACTIVE', 'usr_system_migration', 'usr_system_migration'
  ),
  (
    'mprf_builtin_chat_fast', 'chat.fast', '极速轻量对话',
    '面向高频短对话、企微客服自动回复与轻量后台生成，低延迟低成本',
    'agent', '企微基础客服、语音外呼、企微自动回复/养熟/线索抽取及摘要回退',
    '["chat","tool_use"]'::jsonb,
    '{"image":{"mode":"OFF"},"audio":{"mode":"OFF"},"video":{"mode":"OFF"},"document":{"mode":"OFF"}}'::jsonb,
    'off', 'fixed', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, NULL,
    2048, 30000, 60000, 'ACTIVE', 'usr_system_migration', 'usr_system_migration'
  ),
  (
    'mprf_builtin_chat_multimodal', 'chat.multimodal', '多模态对话',
    '面向图文/音视频理解、创意内容与图片语义识别，保障原生视觉理解能力',
    'agent', '直播场控、知识库图片理解与企微客户发图描述',
    '["chat","tool_use"]'::jsonb,
    '{"image":{"mode":"PRO_NATIVE"},"audio":{"mode":"OFF"},"video":{"mode":"OFF"},"document":{"mode":"OFF"}}'::jsonb,
    'user_controlled', 'auto_tier', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    '{"inputCharThreshold":1500,"enableJevRouter":false,"jevTimeoutMs":800}'::jsonb,
    4096, 45000, 90000, 'ACTIVE', 'usr_system_migration', 'usr_system_migration'
  )
ON CONFLICT (profile_key) WHERE deleted_at IS NULL DO NOTHING;

-- 2. 若 chat.standard 仍为空链，按 chat.default -> chat.general 优先级继承存量已绑定路由配置
WITH legacy_source AS (
  SELECT *
  FROM model_routing_profiles
  WHERE deleted_at IS NULL
    AND profile_key IN ('chat.default', 'chat.general')
    AND (
      jsonb_array_length(fixed_chain_json) > 0
      OR jsonb_array_length(fast_chain_json) > 0
      OR jsonb_array_length(pro_chain_json) > 0
    )
  ORDER BY CASE profile_key WHEN 'chat.default' THEN 1 ELSE 2 END
  LIMIT 1
)
UPDATE model_routing_profiles target
SET
  routing_mode = src.routing_mode,
  fixed_chain_json = src.fixed_chain_json,
  fast_chain_json = src.fast_chain_json,
  pro_chain_json = src.pro_chain_json,
  modality_policy_json = COALESCE(src.modality_policy_json, target.modality_policy_json),
  thinking_policy = src.thinking_policy,
  auto_tier_rules_json = src.auto_tier_rules_json,
  sticky_ttl_seconds = src.sticky_ttl_seconds,
  canary_config_json = src.canary_config_json,
  default_max_output_tokens = src.default_max_output_tokens,
  attempt_timeout_ms = src.attempt_timeout_ms,
  total_timeout_ms = src.total_timeout_ms,
  updated_at = NOW(),
  updated_by = 'usr_system_migration'
FROM legacy_source src
WHERE target.profile_key = 'chat.standard'
  AND target.deleted_at IS NULL
  AND jsonb_array_length(target.fixed_chain_json) = 0
  AND jsonb_array_length(target.fast_chain_json) = 0
  AND jsonb_array_length(target.pro_chain_json) = 0;

-- 3. 清洗所有策略 auto_tier_rules_json 中的废弃键（upgradeOnToolsMinCount / upgradeOnVision / upgradeOnReasoning），并校准旧默认阈值 4000 -> 1500
UPDATE model_routing_profiles
SET auto_tier_rules_json = (
  CASE
    WHEN (auto_tier_rules_json - 'upgradeOnToolsMinCount' - 'upgradeOnVision' - 'upgradeOnReasoning') ->> 'inputCharThreshold' = '4000'
      THEN jsonb_set(auto_tier_rules_json - 'upgradeOnToolsMinCount' - 'upgradeOnVision' - 'upgradeOnReasoning', '{inputCharThreshold}', '1500'::jsonb, true)
    ELSE auto_tier_rules_json - 'upgradeOnToolsMinCount' - 'upgradeOnVision' - 'upgradeOnReasoning'
  END
)
WHERE auto_tier_rules_json IS NOT NULL;

-- 3.5 规范化清洗 13 条系统专用策略存量字段（清除旧版 Seed 写入的 modality_policy_json 及误改的 auto_tier / thinking_policy）
UPDATE model_routing_profiles
SET
  fixed_chain_json = CASE
    WHEN jsonb_array_length(fixed_chain_json) > 0 THEN fixed_chain_json
    WHEN jsonb_array_length(fast_chain_json) > 0 THEN fast_chain_json
    WHEN jsonb_array_length(pro_chain_json) > 0 THEN pro_chain_json
    ELSE fixed_chain_json
  END,
  fast_chain_json = '[]'::jsonb,
  pro_chain_json = '[]'::jsonb,
  routing_mode = 'fixed',
  modality_policy_json = NULL,
  auto_tier_rules_json = NULL,
  thinking_policy = 'off',
  required_capabilities = CASE profile_key
    WHEN 'compliance.rewrite' THEN '["chat","structured"]'::jsonb
    WHEN 'compliance.semantic_review' THEN '["chat","structured"]'::jsonb
    WHEN 'compliance.candidate_scorer' THEN '["jev"]'::jsonb
    WHEN 'kb.embedding' THEN '["embedding"]'::jsonb
    WHEN 'kb.rerank' THEN '["rerank"]'::jsonb
    WHEN 'doc.ocr' THEN '["ocr"]'::jsonb
    WHEN 'safety.moderation' THEN '["moderation"]'::jsonb
    WHEN 'media.image_gen' THEN '["image_gen"]'::jsonb
    WHEN 'media.video_gen' THEN '["video_gen"]'::jsonb
    WHEN 'speech.asr' THEN '["asr"]'::jsonb
    WHEN 'speech.tts' THEN '["tts"]'::jsonb
    WHEN 'jev.default' THEN '["jev"]'::jsonb
    WHEN 'agent.utility' THEN '["chat"]'::jsonb
    ELSE required_capabilities
  END,
  updated_at = NOW(),
  updated_by = 'usr_system_migration'
WHERE deleted_at IS NULL
  AND profile_key IN (
    'compliance.rewrite', 'compliance.semantic_review', 'compliance.candidate_scorer',
    'kb.embedding', 'kb.rerank', 'doc.ocr', 'safety.moderation',
    'media.image_gen', 'media.video_gen', 'speech.asr', 'speech.tts',
    'jev.default', 'agent.utility'
  );

-- 4. 回迁数字员工版本 model_profile_key 至 4 档内置对话策略，并更新列 DDL 默认值
UPDATE agent_preset_versions
SET model_profile_key = CASE
  WHEN agent_code IN ('legal', 'multi_store_brain') THEN 'chat.deep'
  WHEN agent_code IN ('wecom_basic', 'voice_outbound') THEN 'chat.fast'
  WHEN agent_code = 'live_host' THEN 'chat.multimodal'
  ELSE 'chat.standard'
END
WHERE model_profile_key NOT IN ('chat.standard', 'chat.deep', 'chat.fast', 'chat.multimodal');

ALTER TABLE agent_preset_versions
  ALTER COLUMN model_profile_key SET DEFAULT 'chat.standard';

COMMENT ON COLUMN agent_preset_versions.model_profile_key IS
  '绑定的系统内置对话路由策略键（仅限 chat.standard / chat.deep / chat.fast / chat.multimodal）';

-- 5. 物理删除旧策略行（chat.default / chat.general 及全部历史自定义策略）与废弃表列/索引
DELETE FROM model_routing_profiles
WHERE profile_key NOT IN (
  'chat.standard', 'chat.deep', 'chat.fast', 'chat.multimodal',
  'compliance.rewrite', 'compliance.semantic_review', 'compliance.candidate_scorer',
  'kb.embedding', 'kb.rerank', 'doc.ocr', 'safety.moderation',
  'media.image_gen', 'media.video_gen', 'speech.asr', 'speech.tts',
  'jev.default', 'agent.utility'
);

DROP INDEX IF EXISTS idx_mprf_type_status;
ALTER TABLE model_routing_profiles
  DROP COLUMN IF EXISTS pro_required_capabilities,
  DROP COLUMN IF EXISTS profile_type;

COMMENT ON TABLE model_routing_profiles IS
  '模型路由策略表（固定 17 条系统内置策略：4 档数字员工对话 + 13 条系统专用功能）';
COMMENT ON COLUMN model_routing_profiles.modality_policy_json IS
  '对话策略四模态履行契约 JSON（image/audio/video/document，四态：OFF/NATIVE/PRO_NATIVE/BRIDGE）';
COMMENT ON COLUMN model_routing_profiles.auto_tier_rules_json IS
  '双档智能分级规则 JSON（仅保留 inputCharThreshold / enableJevRouter / jevTimeoutMs）';
