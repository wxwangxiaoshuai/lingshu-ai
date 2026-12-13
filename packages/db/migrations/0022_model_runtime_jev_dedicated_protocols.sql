-- 959：JEV 轻量裁决专用协议与双层兜底观测列及存量策略平滑兼容迁移（幂等、零物理外键）

ALTER TABLE model_invocation_logs
  ADD COLUMN IF NOT EXISTS jev_engine_tier text;

COMMENT ON COLUMN model_invocation_logs.jev_engine_tier IS
  '轻量裁决实际命中的引擎层级：dedicated_model / llm_logprobs / llm_structured_fallback';

-- BR-07：若存量环境 compliance.candidate_scorer 已绑定 LLM 模型，先幂等为这些已绑定 LLM 补齐 jev 能力标签
UPDATE model_assets AS a
SET capabilities = a.capabilities || '["jev"]'::jsonb,
    updated_at = NOW()
WHERE a.deleted_at IS NULL
  AND a.model_type = 'llm'
  AND a.thinking_mode <> 'always_on'
  AND NOT (a.capabilities ? 'jev')
  AND a.model_key IN (
    SELECT jsonb_array_elements_text(p.fixed_chain_json)
    FROM model_routing_profiles AS p
    WHERE p.profile_key = 'compliance.candidate_scorer'
      AND p.deleted_at IS NULL
  );

-- 将存量 compliance.candidate_scorer 策略契约升级为 ['jev']（保留其既有 fixed_chain_json 绑定）
UPDATE model_routing_profiles
SET required_capabilities = '["jev"]'::jsonb,
    modality_policy_json = NULL,
    updated_at = NOW()
WHERE profile_key = 'compliance.candidate_scorer'
  AND deleted_at IS NULL
  AND (
    required_capabilities <> '["jev"]'::jsonb
    OR modality_policy_json IS NOT NULL
  );
