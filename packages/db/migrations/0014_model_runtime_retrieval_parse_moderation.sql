-- 978: 检索、解析与安全审核模型引擎增量迁移（零物理外键、全中文 COMMENT、幂等 Seed）

-- 1. model_assets 升级：新增 model_type 与类型专属 config_json，并直接移除原 LLM 专属顶层列（方案 B）
ALTER TABLE model_assets
  ADD COLUMN IF NOT EXISTS model_type TEXT NOT NULL DEFAULT 'llm',
  ADD COLUMN IF NOT EXISTS config_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  DROP COLUMN IF EXISTS context_window_tokens,
  DROP COLUMN IF EXISTS max_output_tokens;

COMMENT ON COLUMN model_assets.model_type IS
  '模型主类型（llm/embedding/rerank/ocr/moderation，创建后只读，与 model_key 前缀 1:1 映射并驱动 Manifest 配置）';
COMMENT ON COLUMN model_assets.config_json IS
  '按 model_type 区分的模型专属静态配置 JSONB（如 llm 的 contextWindowTokens/maxOutputTokens、embedding 的维度/批次/家族、ocr 的引擎/页数/格式等）';

CREATE INDEX IF NOT EXISTS idx_mmod_type_status
  ON model_assets (model_type, status);

-- 2. model_routing_profiles 新增向量维度护栏与按套餐分档并发配置
ALTER TABLE model_routing_profiles
  ADD COLUMN IF NOT EXISTS embedding_dimensions INTEGER,
  ADD COLUMN IF NOT EXISTS allow_cross_family_fallback BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS plan_concurrency_json JSONB;

COMMENT ON COLUMN model_routing_profiles.embedding_dimensions IS
  '向量路由策略绑定的固定输出维度（仅 embedding 策略必填，如 1024/1536）';
COMMENT ON COLUMN model_routing_profiles.allow_cross_family_fallback IS
  '是否允许跨向量模型家族 Fallback（默认 false 强阻断，防向量空间污染）';
COMMENT ON COLUMN model_routing_profiles.plan_concurrency_json IS
  '按订阅套餐分档的单租户并发上限覆写 JSONB（如 {"TRIAL":1,"LITE":2,"PRO":5,"ENTERPRISE":10}）';

-- 3. model_invocation_logs 新增复合业务聚合归因列与通用筛选索引
ALTER TABLE model_invocation_logs
  ADD COLUMN IF NOT EXISTS parent_biz_key TEXT,
  ADD COLUMN IF NOT EXISTS parent_hold_id TEXT,
  ADD COLUMN IF NOT EXISTS computed_points INTEGER;

COMMENT ON COLUMN model_invocation_logs.parent_biz_key IS
  '复合业务聚合父业务键（如 kb.ingest；独立调用与平台内部调用为空）';
COMMENT ON COLUMN model_invocation_logs.parent_hold_id IS
  '复合业务聚合父级 995 预冻结单 ID（逻辑外键，用于按父单 100% 账实对账与明细下钻）';
COMMENT ON COLUMN model_invocation_logs.computed_points IS
  '聚合子调用按子模型 985 规则实时核算的折算积分（独立调用时为空，由父单统一扣减）';

CREATE INDEX IF NOT EXISTS idx_minv_parent_hold_id
  ON model_invocation_logs (parent_hold_id)
  WHERE parent_hold_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_minv_billing_mode_created
  ON model_invocation_logs (billing_mode, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_minv_parent_biz_created
  ON model_invocation_logs (parent_biz_key, created_at DESC)
  WHERE parent_biz_key IS NOT NULL;

-- 4. 幂等预置 978 四条系统内置路由策略 Seed（profile_type = 'system' 不可删除）
INSERT INTO model_routing_profiles (
  id, profile_key, display_name, description, profile_type, owner_module,
  trigger_description, required_capabilities, routing_mode,
  fixed_chain_json, fast_chain_json, pro_chain_json,
  default_max_output_tokens, attempt_timeout_ms, total_timeout_ms,
  circuit_failure_threshold, circuit_cooldown_seconds,
  pool_override, tenant_max_concurrency, tenant_rpm_limit, tenant_tpm_limit,
  embedding_dimensions, allow_cross_family_fallback, plan_concurrency_json,
  status, created_by, updated_by
)
VALUES
  (
    'mprf_sys_kb_embedding', 'kb.embedding', '知识库向量化',
    '用于品牌知识库文档切片与查询文本向量化，强制维度一致与入库专用池隔离',
    'system', 'brand_kb', '文档切片入库与知识库检索向量生成',
    '["embedding"]'::jsonb, 'fixed', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    0, 30000, 120000, 5, 60,
    'kb_ingest', 2, 120, 500000,
    1024, FALSE, '{"TRIAL":1,"LITE":2,"PRO":5,"ENTERPRISE":10}'::jsonb,
    'ACTIVE', 'usr_system', 'usr_system'
  ),
  (
    'mprf_sys_kb_rerank', 'kb.rerank', '检索结果重排',
    '对向量与全文混合召回的候选片段按相关性精排，走实时在线池',
    'system', 'brand_kb', '对话 RAG 检索重排',
    '["rerank"]'::jsonb, 'fixed', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    0, 15000, 30000, 5, 60,
    NULL, 5, 120, 200000,
    NULL, FALSE, NULL,
    'ACTIVE', 'usr_system', 'usr_system'
  ),
  (
    'mprf_sys_doc_ocr', 'doc.ocr', '文档解析与识别',
    '用于 PDF/扫描件/图片结构化提取 Markdown，支持商业云/开源自建/VLM 兜底，走入库专用池',
    'system', 'brand_kb', '商家上传 PDF/图片资料解析',
    '["ocr"]'::jsonb, 'fixed', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    4096, 60000, 180000, 5, 60,
    'kb_ingest', 2, 60, 300000,
    NULL, FALSE, '{"TRIAL":1,"LITE":2,"PRO":5,"ENTERPRISE":10}'::jsonb,
    'ACTIVE', 'usr_system', 'usr_system'
  ),
  (
    'mprf_sys_safety_moderation', 'safety.moderation', '内容安全审核',
    '多模态文本与图片底线内容安全审核（涉黄/涉政/暴恐/违禁），全通道不可用时 Fail-Close',
    'system', 'content_safety', '图文素材与对外发布前底线安全审核',
    '["moderation"]'::jsonb, 'fixed', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    512, 15000, 30000, 5, 60,
    NULL, 10, 180, 200000,
    NULL, FALSE, NULL,
    'ACTIVE', 'usr_system', 'usr_system'
  )
ON CONFLICT (profile_key) WHERE deleted_at IS NULL DO NOTHING;

-- 5. 同步刷新 4 个既有枚举列的中文 COMMENT（保持元数据字典与 978 契约一致）
COMMENT ON COLUMN model_providers.protocol IS
  '底层通信协议（对话：openai_chat/openai_responses/anthropic_messages/google_gemini；向量：embedding_openai/embedding_gemini；重排：rerank_standard/dashscope_rerank；解析：ocr_zhipu_layout/ocr_paddle/ocr_cloud_aliyun；审核：moderation_standard/moderation_aliyun）';
COMMENT ON COLUMN model_assets.capabilities IS
  '模型具备的能力标签数组（chat/reasoning/vision/tool_use/structured/logprobs/embedding/rerank/ocr/moderation）';
COMMENT ON COLUMN model_routing_profiles.pool_override IS
  '可选强制覆盖的资源隔离池（standard/priority/platform/kb_ingest）';
COMMENT ON COLUMN model_invocation_logs.billing_mode IS
  '计费归账模式：CREDIT_HOLD_COMMIT（商家独立扣积分）/ AGGREGATED_SUB_CALL（复合业务聚合子调用）/ COST_ONLY（平台仅记成本）';
