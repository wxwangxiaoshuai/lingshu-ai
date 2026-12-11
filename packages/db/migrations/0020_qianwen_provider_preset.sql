-- 预置渠道「阿里云百炼」改接千问AI平台：默认地址、展示名、短编码与已落库的模型键一并迁移。
-- 文档解析与内容安全仍走各自接口，不改协议、不改地址。
-- 只替换模型键中的渠道短编码段，积分流水金额与状态保持不变。
-- 须由超级用户或 BYPASSRLS 执行，否则租户表 FORCE RLS 会把历史键更新滤成 0 行。

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_roles
    WHERE rolname = current_user
      AND (rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION '千问渠道迁移必须由超级用户或 BYPASSRLS 角色执行，当前角色 % 受 FORCE RLS 限制', current_user;
  END IF;
END $$;

COMMENT ON COLUMN model_providers.preset IS '供应商预设类型（deepseek/aliyun_bailian=千问AI平台/volcengine_ark/moonshot_kimi/zhipu_glm/custom）';

CREATE FUNCTION ls_rewrite_qianwen_key(src text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT replace(replace(replace(replace(replace(replace(replace(
    COALESCE(src, ''),
    '.aliyun_bailian.', '.qianwen.'),
    '.bailian_rerank.', '.qianwen_rerank.'),
    '.bailian_emb.', '.qianwen_emb.'),
    '.bailian_img.', '.qianwen_img.'),
    '.bailian_vid.', '.qianwen_vid.'),
    '.bailian_asr.', '.qianwen_asr.'),
    '.bailian_tts.', '.qianwen_tts.');
$$;

UPDATE model_providers
SET
  base_url = CASE
    WHEN base_url LIKE 'https://dashscope.aliyuncs.com%'
      AND protocol IN (
        'openai_chat',
        'openai_responses',
        'embedding_openai',
        'dashscope_rerank',
        'dashscope_image_async',
        'dashscope_video_async',
        'dashscope_asr_async',
        'dashscope_tts'
      )
    THEN replace(base_url, 'https://dashscope.aliyuncs.com', 'https://maas.qianwenaiapi.com')
    ELSE base_url
  END,
  display_name = CASE display_name
    WHEN '阿里云百炼' THEN '千问'
    WHEN '阿里云百炼万相' THEN '千问万相'
    WHEN '阿里云百炼万相视频' THEN '千问万相视频'
    WHEN '阿里云百炼语音' THEN '千问语音'
    ELSE display_name
  END,
  provider_code = CASE provider_code
    WHEN 'aliyun_bailian' THEN 'qianwen'
    WHEN 'bailian_emb' THEN 'qianwen_emb'
    WHEN 'bailian_rerank' THEN 'qianwen_rerank'
    WHEN 'bailian_img' THEN 'qianwen_img'
    WHEN 'bailian_vid' THEN 'qianwen_vid'
    WHEN 'bailian_asr' THEN 'qianwen_asr'
    WHEN 'bailian_tts' THEN 'qianwen_tts'
    ELSE provider_code
  END,
  updated_at = NOW()
WHERE deleted_at IS NULL
  AND protocol NOT IN ('moderation_aliyun', 'ocr_cloud_aliyun')
  AND (
    provider_code IN (
      'aliyun_bailian',
      'bailian_emb',
      'bailian_rerank',
      'bailian_img',
      'bailian_vid',
      'bailian_asr',
      'bailian_tts'
    )
    OR display_name IN ('阿里云百炼', '阿里云百炼万相', '阿里云百炼万相视频', '阿里云百炼语音')
    OR (
      base_url LIKE 'https://dashscope.aliyuncs.com%'
      AND protocol IN (
        'openai_chat',
        'openai_responses',
        'embedding_openai',
        'dashscope_rerank',
        'dashscope_image_async',
        'dashscope_video_async',
        'dashscope_asr_async',
        'dashscope_tts'
      )
    )
  );

UPDATE model_assets
SET
  model_key = ls_rewrite_qianwen_key(model_key),
  updated_at = NOW()
WHERE ls_rewrite_qianwen_key(model_key) <> model_key;

UPDATE model_routing_profiles
SET
  fixed_chain_json = ls_rewrite_qianwen_key(fixed_chain_json::text)::jsonb,
  fast_chain_json = ls_rewrite_qianwen_key(fast_chain_json::text)::jsonb,
  pro_chain_json = ls_rewrite_qianwen_key(pro_chain_json::text)::jsonb,
  updated_at = NOW()
WHERE ls_rewrite_qianwen_key(fixed_chain_json::text) <> fixed_chain_json::text
   OR ls_rewrite_qianwen_key(fast_chain_json::text) <> fast_chain_json::text
   OR ls_rewrite_qianwen_key(pro_chain_json::text) <> pro_chain_json::text;

UPDATE model_invocation_logs
SET
  model_key = ls_rewrite_qianwen_key(model_key),
  fallback_trace_json = ls_rewrite_qianwen_key(fallback_trace_json::text)::jsonb
WHERE ls_rewrite_qianwen_key(model_key) <> model_key
   OR ls_rewrite_qianwen_key(fallback_trace_json::text) <> fallback_trace_json::text;

UPDATE model_async_jobs
SET
  model_key = ls_rewrite_qianwen_key(model_key),
  updated_at = NOW()
WHERE model_key IS NOT NULL
  AND ls_rewrite_qianwen_key(model_key) <> model_key;

UPDATE pricing_meters
SET
  meter_key = ls_rewrite_qianwen_key(meter_key),
  display_name = CASE
    WHEN display_name = '阿里云百炼 Qwen-Max 旗舰模型' THEN '千问 Qwen-Max 旗舰模型'
    ELSE display_name
  END,
  updated_at = NOW()
WHERE ls_rewrite_qianwen_key(meter_key) <> meter_key
   OR display_name = '阿里云百炼 Qwen-Max 旗舰模型';

UPDATE pricing_meter_versions
SET meter_key = ls_rewrite_qianwen_key(meter_key)
WHERE ls_rewrite_qianwen_key(meter_key) <> meter_key;

UPDATE credit_holds
SET
  meter_key = ls_rewrite_qianwen_key(meter_key),
  updated_at = NOW()
WHERE ls_rewrite_qianwen_key(meter_key) <> meter_key;

UPDATE credit_ledger
SET meter_key = ls_rewrite_qianwen_key(meter_key)
WHERE ls_rewrite_qianwen_key(meter_key) <> meter_key;

UPDATE knowledge_bases
SET embedding_model_key = ls_rewrite_qianwen_key(embedding_model_key)
WHERE ls_rewrite_qianwen_key(embedding_model_key) <> embedding_model_key;

UPDATE kb_chunk_vectors
SET embedding_model_key = ls_rewrite_qianwen_key(embedding_model_key)
WHERE ls_rewrite_qianwen_key(embedding_model_key) <> embedding_model_key;

UPDATE kb_reindex_jobs
SET
  from_model_key = ls_rewrite_qianwen_key(from_model_key),
  target_model_key = ls_rewrite_qianwen_key(target_model_key)
WHERE ls_rewrite_qianwen_key(from_model_key) <> from_model_key
   OR ls_rewrite_qianwen_key(target_model_key) <> target_model_key;

UPDATE connector_invocation_audits
SET meter_key = ls_rewrite_qianwen_key(meter_key)
WHERE meter_key IS NOT NULL
  AND ls_rewrite_qianwen_key(meter_key) <> meter_key;

DROP FUNCTION ls_rewrite_qianwen_key(text);
