-- 977: 异步 AIGC 媒资与语音模型引擎迁移（零物理外键、全中文 COMMENT、FORCE RLS、幂等 Seed）

-- 1. 新建范式 B 异步模型作业表（model_async_jobs）
CREATE TABLE IF NOT EXISTS model_async_jobs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  plan_code TEXT,
  trace_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  capability_family TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING',
  call_mode TEXT NOT NULL,
  profile_key TEXT,
  provider_id TEXT,
  model_key TEXT,
  protocol TEXT,
  vendor_task_id TEXT,
  billing_mode TEXT NOT NULL,
  hold_id TEXT,
  parent_biz_key TEXT,
  parent_hold_id TEXT,
  free_on_failure BOOLEAN NOT NULL DEFAULT TRUE,
  enable_output_moderation BOOLEAN NOT NULL DEFAULT FALSE,
  billing_multiplier_bps INTEGER NOT NULL DEFAULT 10000,
  callback_token_hash TEXT NOT NULL,
  cancel_requested BOOLEAN NOT NULL DEFAULT FALSE,
  biz_type TEXT,
  biz_ref_id TEXT,
  retried_from_job_id TEXT,
  input_summary_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  worker_payload_json JSONB,
  output_files_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  result_json JSONB,
  usage_json JSONB,
  billing_summary_json JSONB,
  fallback_trace_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  error_code TEXT,
  error_message TEXT,
  poll_count INTEGER NOT NULL DEFAULT 0,
  transfer_attempts INTEGER NOT NULL DEFAULT 0,
  next_poll_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  finished_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE model_async_jobs IS '范式 B 异步长耗时模型作业主表（支持文生图/图生视频/长语音转写与合成，启用 FORCE RLS）';
COMMENT ON COLUMN model_async_jobs.id IS '异步模型作业主键 Branded ID（majob_前缀）';
COMMENT ON COLUMN model_async_jobs.tenant_id IS '归属租户 ID（逻辑外键，商家租户或 tn_platform，FORCE RLS 隔离键）';
COMMENT ON COLUMN model_async_jobs.user_id IS '发起作业的用户或系统操作人 ID（逻辑外键）';
COMMENT ON COLUMN model_async_jobs.actor_role IS '提交时固化的发起人角色（供 Worker 重建 TenantContext）';
COMMENT ON COLUMN model_async_jobs.plan_code IS '提交时固化的租户订阅套餐编码快照（可空，供异步终态计费折扣对齐）';
COMMENT ON COLUMN model_async_jobs.trace_id IS '全链路追踪 ID（逻辑外键）';
COMMENT ON COLUMN model_async_jobs.idempotency_key IS '租户内提交幂等键（联合唯一约束防并发双提）';
COMMENT ON COLUMN model_async_jobs.capability_family IS '异步能力族（media.image_gen/media.video_gen/speech.asr/speech.tts）';
COMMENT ON COLUMN model_async_jobs.status IS '作业状态（PENDING/QUEUED/RUNNING/TRANSFERRING/SUCCEEDED/FAILED/TIMEOUT/CANCELLED）';
COMMENT ON COLUMN model_async_jobs.call_mode IS '调用模式：profile（按路由策略）或 model（指定具体模型）';
COMMENT ON COLUMN model_async_jobs.profile_key IS '命中的路由策略键（直指模型时为空）';
COMMENT ON COLUMN model_async_jobs.provider_id IS '已锁定的执行渠道 ID（逻辑外键，PENDING 占位期可空，QUEUED 固化）';
COMMENT ON COLUMN model_async_jobs.model_key IS '已锁定的模型标识（逻辑外键，PENDING 占位期可空，QUEUED 固化）';
COMMENT ON COLUMN model_async_jobs.protocol IS '已锁定的底层通信协议（PENDING 占位期可空，QUEUED 固化）';
COMMENT ON COLUMN model_async_jobs.vendor_task_id IS '上游模型厂商返回的异步任务号（受理后固化，严禁重提）';
COMMENT ON COLUMN model_async_jobs.billing_mode IS '计费模式（CREDIT_HOLD_COMMIT/AGGREGATED_SUB_CALL/COST_ONLY）';
COMMENT ON COLUMN model_async_jobs.hold_id IS '995 积分预冻结单 ID（逻辑外键，可空）';
COMMENT ON COLUMN model_async_jobs.parent_biz_key IS '复合业务聚合父业务键（可空）';
COMMENT ON COLUMN model_async_jobs.parent_hold_id IS '复合业务聚合父冻结单 ID（逻辑外键，可空）';
COMMENT ON COLUMN model_async_jobs.free_on_failure IS '失败免扣积分标志（提交时按 985 规则固化）';
COMMENT ON COLUMN model_async_jobs.enable_output_moderation IS '是否开启成品内容安全复检（提交时按路由策略固化）';
COMMENT ON COLUMN model_async_jobs.billing_multiplier_bps IS '规格计费倍率整数万分比（默认 10000 表示 1.0x）';
COMMENT ON COLUMN model_async_jobs.callback_token_hash IS 'Webhook 防伪唤醒 Token 的 SHA-256 哈希值（严禁存明文）';
COMMENT ON COLUMN model_async_jobs.cancel_requested IS '是否已请求业务侧取消（上游不可撤销时静默停止推送但后台继续追踪结算）';
COMMENT ON COLUMN model_async_jobs.biz_type IS '业务终态回调路由类型标识（可空）';
COMMENT ON COLUMN model_async_jobs.biz_ref_id IS '上层业务关联单据 ID（逻辑外键，可空）';
COMMENT ON COLUMN model_async_jobs.retried_from_job_id IS '管理端重新发起时的源失败作业 ID（自引用逻辑外键，可空）';
COMMENT ON COLUMN model_async_jobs.input_summary_json IS '脱敏后的输入参数与规格摘要 JSONB（供管理端结构化展示）';
COMMENT ON COLUMN model_async_jobs.worker_payload_json IS '延迟执行协议内部载荷（仅 image_openai 使用，终态置 NULL 清空，管理端禁返）';
COMMENT ON COLUMN model_async_jobs.output_files_json IS '已转存至 993 租户隔离 COS 的成品文件元数据列表 JSONB（仅存 fileId）';
COMMENT ON COLUMN model_async_jobs.result_json IS '结构化业务结果 JSONB（如 ASR 分句时间轴、视频元信息等）';
COMMENT ON COLUMN model_async_jobs.usage_json IS '计量消耗明细 JSONB（物理量/等效量/字符口径）';
COMMENT ON COLUMN model_async_jobs.billing_summary_json IS '终态积分与采购成本结算结果 JSONB（chargedPoints/costCnyMicros/ledgerId）';
COMMENT ON COLUMN model_async_jobs.fallback_trace_json IS 'Submit 阶段候选模型尝试与切换轨迹 JSONB';
COMMENT ON COLUMN model_async_jobs.error_code IS '终态失败或超时归一化标准错误码（可空）';
COMMENT ON COLUMN model_async_jobs.error_message IS '终态脱敏中文错误说明（可空）';
COMMENT ON COLUMN model_async_jobs.poll_count IS '已执行的轮询或查单次数';
COMMENT ON COLUMN model_async_jobs.transfer_attempts IS 'COS 成品流式转存已重试次数（上限 3 次）';
COMMENT ON COLUMN model_async_jobs.next_poll_at IS '下次预期轮询时间（供 5 分钟守护任务发现失联任务）';
COMMENT ON COLUMN model_async_jobs.expires_at IS '模态最大允许生存截止时间（超期由守护任务置 TIMEOUT 并释放 Hold）';
COMMENT ON COLUMN model_async_jobs.finished_at IS '进入终态的完成时间（UTC）';
COMMENT ON COLUMN model_async_jobs.created_at IS '作业创建时间（UTC）';
COMMENT ON COLUMN model_async_jobs.updated_at IS '作业最后更新时间（UTC）';

CREATE UNIQUE INDEX IF NOT EXISTS uq_majob_tenant_idem
  ON model_async_jobs (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS idx_majob_poll_scan
  ON model_async_jobs (status, next_poll_at)
  WHERE status IN ('QUEUED', 'RUNNING', 'TRANSFERRING');
CREATE INDEX IF NOT EXISTS idx_majob_expires_scan
  ON model_async_jobs (status, expires_at)
  WHERE status IN ('PENDING', 'QUEUED', 'RUNNING', 'TRANSFERRING');
CREATE INDEX IF NOT EXISTS idx_majob_tenant_created
  ON model_async_jobs (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_majob_status_cap_created
  ON model_async_jobs (status, capability_family, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_majob_retried_from
  ON model_async_jobs (retried_from_job_id)
  WHERE retried_from_job_id IS NOT NULL;

-- 2. model_routing_profiles 增量列：成品安全复检开关与跨渠道音色回退开关
ALTER TABLE model_routing_profiles
  ADD COLUMN IF NOT EXISTS enable_output_moderation BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS allow_voice_fallback BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN model_routing_profiles.enable_output_moderation IS
  '是否对生成的图片与视频封面自动执行 978 内容安全复检（默认 false）';
COMMENT ON COLUMN model_routing_profiles.allow_voice_fallback IS
  '语音合成跨渠道容灾时是否允许回退备模型默认音色（默认 false，防静默换音色）';

-- 3. model_invocation_logs 增量列：异步作业关联 ID 与规格计费倍率
ALTER TABLE model_invocation_logs
  ADD COLUMN IF NOT EXISTS async_job_id TEXT,
  ADD COLUMN IF NOT EXISTS billing_multiplier_bps INTEGER NOT NULL DEFAULT 10000;

COMMENT ON COLUMN model_invocation_logs.async_job_id IS
  '关联范式 B 异步作业 ID（逻辑外键，指向 model_async_jobs.id，同步调用为空）';
COMMENT ON COLUMN model_invocation_logs.billing_multiplier_bps IS
  '本次调用应用的规格计费倍率整数万分比（默认 10000 表示 1.0x）';

CREATE INDEX IF NOT EXISTS idx_minv_async_job_id
  ON model_invocation_logs (async_job_id)
  WHERE async_job_id IS NOT NULL;

-- 4. FORCE RLS 纵深防线与 lingshu_app 角色授权
DO $$
BEGIN
  ALTER TABLE model_async_jobs ENABLE ROW LEVEL SECURITY;
  ALTER TABLE model_async_jobs FORCE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS tenant_isolation_policy ON model_async_jobs;
  CREATE POLICY tenant_isolation_policy ON model_async_jobs
    USING (
      current_setting('app.is_platform_admin', true) = 'true'
      OR tenant_id = current_setting('app.current_tenant_id', true)
    )
    WITH CHECK (
      current_setting('app.is_platform_admin', true) = 'true'
      OR tenant_id = current_setting('app.current_tenant_id', true)
    );

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lingshu_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON model_async_jobs TO lingshu_app;
  END IF;
END $$;

-- 5. 幂等预置 977 四条系统内置路由策略 Seed（profile_type = 'system' 不可删除）
INSERT INTO model_routing_profiles (
  id, profile_key, display_name, description, profile_type, owner_module,
  trigger_description, required_capabilities, routing_mode,
  fixed_chain_json, fast_chain_json, pro_chain_json,
  default_max_output_tokens, attempt_timeout_ms, total_timeout_ms,
  circuit_failure_threshold, circuit_cooldown_seconds,
  pool_override, tenant_max_concurrency, tenant_rpm_limit, tenant_tpm_limit,
  embedding_dimensions, allow_cross_family_fallback, enable_output_moderation, allow_voice_fallback,
  plan_concurrency_json, status, created_by, updated_by
)
VALUES
  (
    'mprf_sys_media_image_gen', 'media.image_gen', '图像生成与编辑',
    '用于追爆内容工厂与商品视觉图像生成/编辑，走媒资异步专用池隔离',
    'system', 'content_factory', '文生图与图生图异步生成请求',
    '["image_gen"]'::jsonb, 'fixed', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    0, 60000, 600000, 5, 60,
    'media_async', 2, 60, 200000,
    NULL, FALSE, FALSE, FALSE,
    '{"TRIAL":1,"LITE":2,"PRO":5,"ENTERPRISE":10}'::jsonb,
    'ACTIVE', 'usr_system', 'usr_system'
  ),
  (
    'mprf_sys_media_video_gen', 'media.video_gen', 'AI 视频生成',
    '用于 AIGC 短视频生成（支持文生视频、首尾帧与原生音效），走媒资异步专用池隔离',
    'system', 'short_video', 'AIGC 短视频异步生成请求',
    '["video_gen"]'::jsonb, 'fixed', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    0, 60000, 1800000, 5, 60,
    'media_async', 2, 30, 200000,
    NULL, FALSE, FALSE, FALSE,
    '{"TRIAL":1,"LITE":2,"PRO":4,"ENTERPRISE":8}'::jsonb,
    'ACTIVE', 'usr_system', 'usr_system'
  ),
  (
    'mprf_sys_speech_asr', 'speech.asr', '离线语音转写',
    '用于音视频内容转写与知识入库（短音频同步快捷走实时池，长音视频走媒资异步池）',
    'system', 'brand_kb', '音频与视频语音转写请求',
    '["asr"]'::jsonb, 'fixed', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    0, 60000, 1800000, 5, 60,
    'media_async', 2, 60, 200000,
    NULL, FALSE, FALSE, FALSE,
    '{"TRIAL":1,"LITE":2,"PRO":5,"ENTERPRISE":10}'::jsonb,
    'ACTIVE', 'usr_system', 'usr_system'
  ),
  (
    'mprf_sys_speech_tts', 'speech.tts', '语音合成配音',
    '用于口播配音与语音交互合成（短文本同步直出走实时池，长文本异步自动切媒资异步池）',
    'system', 'content_factory', '文本转语音合成请求',
    '["tts"]'::jsonb, 'fixed', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    0, 30000, 600000, 5, 60,
    NULL, 5, 120, 200000,
    NULL, FALSE, FALSE, FALSE,
    NULL,
    'ACTIVE', 'usr_system', 'usr_system'
  )
ON CONFLICT (profile_key) WHERE deleted_at IS NULL DO NOTHING;

-- 6. 同步刷新既有枚举列中文 COMMENT（与 977 全模态契约保持一致）
COMMENT ON COLUMN model_providers.protocol IS
  '底层通信协议（对话：openai_chat/openai_responses/anthropic_messages/google_gemini；向量：embedding_openai/embedding_gemini；重排：rerank_standard/dashscope_rerank；解析：ocr_zhipu_layout/ocr_paddle/ocr_cloud_aliyun；审核：moderation_standard/moderation_aliyun；生图：image_openai/dashscope_image_async；生视频：dashscope_video_async/ark_video_async/zhipu_video_async；转写：asr_openai/dashscope_asr_async；合成：tts_openai/dashscope_tts；实时语音预留：realtime_ws）';
COMMENT ON COLUMN model_assets.model_type IS
  '模型主类型（llm/embedding/rerank/ocr/moderation/image_gen/video_gen/asr/tts/realtime_voice，创建后只读，与 model_key 前缀 1:1 映射）';
COMMENT ON COLUMN model_assets.capabilities IS
  '模型具备的能力标签数组（chat/reasoning/vision/tool_use/structured/logprobs/embedding/rerank/ocr/moderation/image_gen/image_edit/video_gen/asr/tts/realtime_voice）';
COMMENT ON COLUMN model_routing_profiles.pool_override IS
  '可选强制覆盖的资源隔离池（standard/priority/platform/kb_ingest/media_async）';
