-- 0057_viral_content_factory.sql
-- Feature 931: 一键追爆内容工厂与多平台矩阵发布闭环（14 张核心表，零物理外键，全表 FORCE RLS 与中文 COMMENT）

CREATE TABLE IF NOT EXISTS viral_monitors (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT NOT NULL,
  monitor_type TEXT NOT NULL,
  platform TEXT,
  target_value TEXT NOT NULL,
  display_name TEXT NOT NULL,
  sensitivity TEXT NOT NULL DEFAULT 'STANDARD',
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  last_swept_at TIMESTAMPTZ,
  created_by TEXT NOT NULL,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
COMMENT ON TABLE viral_monitors IS '追爆对标账号与行业关键词监控配置表';
COMMENT ON COLUMN viral_monitors.id IS '监控配置主键（vmon_）';
COMMENT ON COLUMN viral_monitors.tenant_id IS '所属租户 ID';
COMMENT ON COLUMN viral_monitors.store_id IS '所属门店 ID';
COMMENT ON COLUMN viral_monitors.monitor_type IS '监控类型（KEYWORD/BENCHMARK_ACCOUNT）';
COMMENT ON COLUMN viral_monitors.platform IS '对标账号所属平台（关键词为空）';
COMMENT ON COLUMN viral_monitors.target_value IS '关键词文本或对标账号标识';
COMMENT ON COLUMN viral_monitors.display_name IS '展示名称';
COMMENT ON COLUMN viral_monitors.sensitivity IS '高潜判定灵敏度（LOOSE/STANDARD/STRICT）';
COMMENT ON COLUMN viral_monitors.status IS '配置状态（ACTIVE/PAUSED_OVER_QUOTA/DISABLED）';
COMMENT ON COLUMN viral_monitors.last_swept_at IS '最近一次巡检完成时间';
COMMENT ON COLUMN viral_monitors.created_by IS '配置委托人用户 ID';
COMMENT ON COLUMN viral_monitors.deleted_at IS '软删除时间';
CREATE UNIQUE INDEX IF NOT EXISTS uq_viral_monitors_active_target
  ON viral_monitors (tenant_id, store_id, monitor_type, platform, target_value) NULLS NOT DISTINCT
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_viral_monitors_tenant_status ON viral_monitors (tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_viral_monitors_store ON viral_monitors (tenant_id, store_id);

CREATE TABLE IF NOT EXISTS viral_radar_items (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT NOT NULL,
  monitor_id TEXT,
  source_type TEXT NOT NULL,
  platform TEXT NOT NULL,
  source_url TEXT,
  source_external_id TEXT,
  canonical_dedup_key TEXT NOT NULL,
  title TEXT NOT NULL,
  author_name TEXT,
  cover_file_id TEXT,
  duration_sec INTEGER,
  image_count INTEGER,
  metrics_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  high_potential_reason TEXT,
  is_high_potential BOOLEAN NOT NULL DEFAULT FALSE,
  broadcasted_at TIMESTAMPTZ,
  recommended_format TEXT NOT NULL DEFAULT 'LIGHT_VIDEO',
  status TEXT NOT NULL DEFAULT 'NEW',
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
COMMENT ON TABLE viral_radar_items IS '爆款雷达发现条目表（行业词热榜与对标账号巡检候选）';
COMMENT ON COLUMN viral_radar_items.id IS '雷达条目主键（vrad_）';
COMMENT ON COLUMN viral_radar_items.tenant_id IS '所属租户 ID';
COMMENT ON COLUMN viral_radar_items.store_id IS '所属门店 ID';
COMMENT ON COLUMN viral_radar_items.monitor_id IS '来源监控配置 ID（逻辑外键）';
COMMENT ON COLUMN viral_radar_items.source_type IS '发现来源类型';
COMMENT ON COLUMN viral_radar_items.platform IS '来源内容平台';
COMMENT ON COLUMN viral_radar_items.source_url IS '原作品核验链接';
COMMENT ON COLUMN viral_radar_items.source_external_id IS '平台外部作品 ID';
COMMENT ON COLUMN viral_radar_items.canonical_dedup_key IS '规范化跨来源去重键';
COMMENT ON COLUMN viral_radar_items.title IS '爆款标题';
COMMENT ON COLUMN viral_radar_items.author_name IS '原作者可读名称';
COMMENT ON COLUMN viral_radar_items.cover_file_id IS '封面图文件 ID';
COMMENT ON COLUMN viral_radar_items.duration_sec IS '视频时长（秒）';
COMMENT ON COLUMN viral_radar_items.image_count IS '图文张数';
COMMENT ON COLUMN viral_radar_items.metrics_json IS '互动数据快照 JSON';
COMMENT ON COLUMN viral_radar_items.high_potential_reason IS '高潜判定依据说明';
COMMENT ON COLUMN viral_radar_items.is_high_potential IS '是否满足高潜爆款阈值';
COMMENT ON COLUMN viral_radar_items.broadcasted_at IS '946 管家播报首次推送时间（防重复播报）';
COMMENT ON COLUMN viral_radar_items.recommended_format IS '推荐重构形态';
COMMENT ON COLUMN viral_radar_items.status IS '候选处理状态（NEW/IGNORED/CONVERTED）';
COMMENT ON COLUMN viral_radar_items.published_at IS '原作品发布时间';
CREATE UNIQUE INDEX IF NOT EXISTS uq_viral_radar_items_dedup
  ON viral_radar_items (tenant_id, store_id, canonical_dedup_key);
CREATE INDEX IF NOT EXISTS idx_viral_radar_items_list
  ON viral_radar_items (tenant_id, store_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_viral_radar_items_monitor
  ON viral_radar_items (tenant_id, monitor_id);

CREATE TABLE IF NOT EXISTS viral_genes (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT,
  scope TEXT NOT NULL DEFAULT 'STORE_ONLY',
  name TEXT NOT NULL,
  hook_type TEXT NOT NULL,
  recommended_format TEXT NOT NULL,
  structure_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  preview_asset_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  reuse_count INTEGER NOT NULL DEFAULT 0,
  total_leads_attributed BIGINT NOT NULL DEFAULT 0,
  total_deals_won BIGINT NOT NULL DEFAULT 0,
  last_reused_at TIMESTAMPTZ,
  source_task_id TEXT,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
COMMENT ON TABLE viral_genes IS '品牌与门店可复用爆款基因库';
COMMENT ON COLUMN viral_genes.id IS '基因主键（vgen_）';
COMMENT ON COLUMN viral_genes.tenant_id IS '所属租户 ID';
COMMENT ON COLUMN viral_genes.store_id IS '所属门店 ID（BRAND_SHARED 时为空）';
COMMENT ON COLUMN viral_genes.scope IS '可见与共享范围（BRAND_SHARED/STORE_ONLY）';
COMMENT ON COLUMN viral_genes.name IS '基因可读名称';
COMMENT ON COLUMN viral_genes.hook_type IS '开场钩子类型';
COMMENT ON COLUMN viral_genes.recommended_format IS '推荐内容形态';
COMMENT ON COLUMN viral_genes.structure_json IS '拆解结构化节奏与模板骨架 JSON';
COMMENT ON COLUMN viral_genes.preview_asset_ids_json IS '预览帧素材 ID 列表';
COMMENT ON COLUMN viral_genes.reuse_count IS '累计复用次数';
COMMENT ON COLUMN viral_genes.total_leads_attributed IS '累计归因线索数';
COMMENT ON COLUMN viral_genes.total_deals_won IS '累计归因成交单数';
COMMENT ON COLUMN viral_genes.last_reused_at IS '最近一次复用时间';
COMMENT ON COLUMN viral_genes.source_task_id IS '来源追爆任务 ID（逻辑外键）';
COMMENT ON COLUMN viral_genes.deleted_at IS '软删除时间';
CREATE INDEX IF NOT EXISTS idx_viral_genes_scope
  ON viral_genes (tenant_id, scope, store_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_viral_genes_source_task
  ON viral_genes (tenant_id, source_task_id);

CREATE TABLE IF NOT EXISTS viral_tasks (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT NOT NULL,
  source_type TEXT NOT NULL,
  radar_item_id TEXT,
  gene_id TEXT,
  title TEXT NOT NULL,
  input_payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  deconstruct_json JSONB,
  status TEXT NOT NULL DEFAULT 'DECONSTRUCTING',
  active_hold_id TEXT,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
COMMENT ON TABLE viral_tasks IS '追爆任务主表（统筹拆解、生成、审批与矩阵发布汇总状态）';
COMMENT ON COLUMN viral_tasks.id IS '任务主键（vtsk_）';
COMMENT ON COLUMN viral_tasks.tenant_id IS '所属租户 ID';
COMMENT ON COLUMN viral_tasks.store_id IS '所属门店 ID';
COMMENT ON COLUMN viral_tasks.source_type IS '来源类型（手动链接/截图/口播/雷达/基因复用）';
COMMENT ON COLUMN viral_tasks.radar_item_id IS '关联雷达条目 ID（逻辑外键）';
COMMENT ON COLUMN viral_tasks.gene_id IS '关联复用基因 ID（逻辑外键）';
COMMENT ON COLUMN viral_tasks.title IS '追爆任务可读标题';
COMMENT ON COLUMN viral_tasks.input_payload_json IS '原始输入脱敏载荷 JSON';
COMMENT ON COLUMN viral_tasks.deconstruct_json IS '结构化爆款拆解结果 JSON';
COMMENT ON COLUMN viral_tasks.status IS '父级追爆任务汇总态';
COMMENT ON COLUMN viral_tasks.active_hold_id IS '当前活跃积分预冻结 ID';
COMMENT ON COLUMN viral_tasks.created_by IS '创建人用户 ID';
CREATE INDEX IF NOT EXISTS idx_viral_tasks_list
  ON viral_tasks (tenant_id, store_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_viral_tasks_radar
  ON viral_tasks (tenant_id, radar_item_id);
CREATE INDEX IF NOT EXISTS idx_viral_tasks_gene
  ON viral_tasks (tenant_id, gene_id);

CREATE TABLE IF NOT EXISTS viral_drafts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  platform TEXT NOT NULL,
  content_format TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  content_snapshot_hash TEXT NOT NULL,
  title TEXT NOT NULL,
  body_text TEXT NOT NULL DEFAULT '',
  sections_json JSONB NOT NULL DEFAULT '{"opening":"","body":"","cta":""}'::jsonb,
  hashtags_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  script_text TEXT NOT NULL DEFAULT '',
  storyboard_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  video_pack_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  rendered_video_file_id TEXT,
  rendered_cover_file_id TEXT,
  rendered_for_version INTEGER,
  attribution_source_object_id TEXT NOT NULL,
  attribution_hook_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  compliance_status TEXT NOT NULL DEFAULT 'PASS',
  compliance_result_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  diff_check_status TEXT NOT NULL DEFAULT 'PASS',
  diff_summary TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
COMMENT ON TABLE viral_drafts IS '追爆多平台差异化草稿表（含三段差异化结构、分镜与合规结果）';
COMMENT ON COLUMN viral_drafts.id IS '草稿主键（vdft_）';
COMMENT ON COLUMN viral_drafts.tenant_id IS '所属租户 ID';
COMMENT ON COLUMN viral_drafts.store_id IS '所属门店 ID';
COMMENT ON COLUMN viral_drafts.task_id IS '所属追爆任务 ID（逻辑外键）';
COMMENT ON COLUMN viral_drafts.platform IS '目标平台';
COMMENT ON COLUMN viral_drafts.content_format IS '内容形态（IMAGE_NOTE/LIGHT_VIDEO/SPOKEN_SCRIPT）';
COMMENT ON COLUMN viral_drafts.version IS '草稿乐观锁版本号（改稿递增）';
COMMENT ON COLUMN viral_drafts.content_snapshot_hash IS '内容层快照 SHA-256 哈希';
COMMENT ON COLUMN viral_drafts.title IS '草稿标题';
COMMENT ON COLUMN viral_drafts.body_text IS '正文内容';
COMMENT ON COLUMN viral_drafts.sections_json IS '开场/主体/引导三段结构化文本（供 BR-16 差异化门禁）';
COMMENT ON COLUMN viral_drafts.hashtags_json IS '话题标签数组';
COMMENT ON COLUMN viral_drafts.script_text IS '口播脚本文本';
COMMENT ON COLUMN viral_drafts.storyboard_json IS '3-6 张分镜卡片流配置 JSON';
COMMENT ON COLUMN viral_drafts.video_pack_json IS '视频路径/音色/BGM/字幕样式包装配置 JSON';
COMMENT ON COLUMN viral_drafts.rendered_video_file_id IS '最新合成成片文件 ID';
COMMENT ON COLUMN viral_drafts.rendered_cover_file_id IS '最新合成封面文件 ID';
COMMENT ON COLUMN viral_drafts.rendered_for_version IS '当前成片对应的草稿版本号';
COMMENT ON COLUMN viral_drafts.attribution_source_object_id IS '944 作品归因对象 ID（vwrk_）';
COMMENT ON COLUMN viral_drafts.attribution_hook_json IS '944 归因钩子配置 JSON（暗号/活码/页面参数）';
COMMENT ON COLUMN viral_drafts.compliance_status IS '980 合规状态（PASS/WARNING/BLOCKED）';
COMMENT ON COLUMN viral_drafts.compliance_result_json IS '980 合规命中详情 JSON';
COMMENT ON COLUMN viral_drafts.diff_check_status IS '跨平台差异化门禁状态（PASS/BLOCKED）';
COMMENT ON COLUMN viral_drafts.diff_summary IS '跨平台差异化比对说明';
CREATE UNIQUE INDEX IF NOT EXISTS uq_viral_drafts_task_platform_format
  ON viral_drafts (tenant_id, task_id, platform, content_format);
CREATE INDEX IF NOT EXISTS idx_viral_drafts_task
  ON viral_drafts (tenant_id, store_id, task_id);

CREATE TABLE IF NOT EXISTS viral_approvals (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  draft_id TEXT NOT NULL,
  draft_version INTEGER NOT NULL,
  platform TEXT NOT NULL,
  account_slot_id TEXT NOT NULL,
  scheduled_at TIMESTAMPTZ,
  target_snapshot_hash TEXT NOT NULL,
  requester_user_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING',
  decided_by TEXT,
  decided_at TIMESTAMPTZ,
  decision_note TEXT,
  idempotency_key TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
COMMENT ON TABLE viral_approvals IS '追爆独立发布审批表（承接 /viral 页面与工作台双入口审批）';
COMMENT ON COLUMN viral_approvals.id IS '审批单主键（vapp_）';
COMMENT ON COLUMN viral_approvals.tenant_id IS '所属租户 ID';
COMMENT ON COLUMN viral_approvals.store_id IS '所属门店 ID';
COMMENT ON COLUMN viral_approvals.task_id IS '所属追爆任务 ID（逻辑外键）';
COMMENT ON COLUMN viral_approvals.draft_id IS '送审草稿 ID（逻辑外键）';
COMMENT ON COLUMN viral_approvals.draft_version IS '送审时草稿版本号';
COMMENT ON COLUMN viral_approvals.platform IS '目标平台';
COMMENT ON COLUMN viral_approvals.account_slot_id IS '目标桌面账号槽位 ID（逻辑外键）';
COMMENT ON COLUMN viral_approvals.scheduled_at IS '预约排期时间（立即发布为空）';
COMMENT ON COLUMN viral_approvals.target_snapshot_hash IS '目标级快照哈希（内容+平台+槽位+排期）';
COMMENT ON COLUMN viral_approvals.requester_user_id IS '送审人用户 ID';
COMMENT ON COLUMN viral_approvals.status IS '审批单状态（PENDING/APPROVED/REJECTED/SUPERSEDED/CANCELLED）';
COMMENT ON COLUMN viral_approvals.decided_by IS '审批裁决人用户 ID';
COMMENT ON COLUMN viral_approvals.decided_at IS '审批裁决时间';
COMMENT ON COLUMN viral_approvals.decision_note IS '审批备注或退回原因';
COMMENT ON COLUMN viral_approvals.idempotency_key IS '送审幂等键';
CREATE UNIQUE INDEX IF NOT EXISTS uq_viral_approvals_pending_target
  ON viral_approvals (tenant_id, draft_id, account_slot_id) WHERE status = 'PENDING';
CREATE UNIQUE INDEX IF NOT EXISTS uq_viral_approvals_idem
  ON viral_approvals (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS idx_viral_approvals_list
  ON viral_approvals (tenant_id, store_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_viral_approvals_draft_status
  ON viral_approvals (tenant_id, draft_id, status);

CREATE TABLE IF NOT EXISTS viral_audio_tracks (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  audio_hash TEXT NOT NULL,
  voice_id TEXT NOT NULL,
  cos_file_id TEXT NOT NULL,
  duration_ms INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
COMMENT ON TABLE viral_audio_tracks IS '追爆分镜 TTS 音轨缓存表（免重跑省分真源，容灾音色禁写）';
COMMENT ON COLUMN viral_audio_tracks.id IS '音轨缓存主键（vaud_）';
COMMENT ON COLUMN viral_audio_tracks.tenant_id IS '所属租户 ID';
COMMENT ON COLUMN viral_audio_tracks.audio_hash IS '规范化文本与音色组合 SHA-256 哈希';
COMMENT ON COLUMN viral_audio_tracks.voice_id IS '音色标识';
COMMENT ON COLUMN viral_audio_tracks.cos_file_id IS 'COS 音频文件 ID';
COMMENT ON COLUMN viral_audio_tracks.duration_ms IS '音频时长（毫秒）';
CREATE UNIQUE INDEX IF NOT EXISTS uq_viral_audio_tracks_hash
  ON viral_audio_tracks (tenant_id, audio_hash);

CREATE TABLE IF NOT EXISTS viral_render_jobs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT NOT NULL,
  draft_id TEXT NOT NULL,
  draft_version INTEGER NOT NULL,
  light_video_path TEXT NOT NULL,
  reused_tts_count INTEGER NOT NULL DEFAULT 0,
  synthesized_tts_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'QUEUED',
  hold_id TEXT,
  settlement_status TEXT NOT NULL DEFAULT 'PENDING',
  settlement_payload_json JSONB,
  output_video_file_id TEXT,
  output_cover_file_id TEXT,
  duration_ms INTEGER,
  error_code TEXT,
  error_message TEXT,
  idempotency_key TEXT,
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
COMMENT ON TABLE viral_render_jobs IS '零时间轴轻量自动成片任务表（支持产物落库与聚合结算解耦）';
COMMENT ON COLUMN viral_render_jobs.id IS '渲染任务主键（vrnd_）';
COMMENT ON COLUMN viral_render_jobs.tenant_id IS '所属租户 ID';
COMMENT ON COLUMN viral_render_jobs.store_id IS '所属门店 ID';
COMMENT ON COLUMN viral_render_jobs.draft_id IS '所属草稿 ID（逻辑外键）';
COMMENT ON COLUMN viral_render_jobs.draft_version IS '渲染对应的草稿版本号';
COMMENT ON COLUMN viral_render_jobs.light_video_path IS '轻量成片路径（PHOTO_KEN_BURNS/CLIPS_MONTAGE/TALKING_HEAD_WRAP）';
COMMENT ON COLUMN viral_render_jobs.reused_tts_count IS '命中缓存复用音轨分镜数';
COMMENT ON COLUMN viral_render_jobs.synthesized_tts_count IS '新合成 TTS 分镜数';
COMMENT ON COLUMN viral_render_jobs.status IS '渲染任务状态（QUEUED/RUNNING/SUCCEEDED/FAILED/CANCELLED）';
COMMENT ON COLUMN viral_render_jobs.hold_id IS '978 父级聚合积分预冻结 ID';
COMMENT ON COLUMN viral_render_jobs.settlement_status IS '聚合结算状态（PENDING/SETTLED/RELEASED）';
COMMENT ON COLUMN viral_render_jobs.settlement_payload_json IS '待补结的 978 聚合结算载荷 JSON';
COMMENT ON COLUMN viral_render_jobs.output_video_file_id IS '输出 MP4 成片文件 ID';
COMMENT ON COLUMN viral_render_jobs.output_cover_file_id IS '输出封面文件 ID';
COMMENT ON COLUMN viral_render_jobs.duration_ms IS '成片总时长（毫秒）';
COMMENT ON COLUMN viral_render_jobs.error_code IS '失败错误码';
COMMENT ON COLUMN viral_render_jobs.error_message IS '失败可读原因';
COMMENT ON COLUMN viral_render_jobs.idempotency_key IS '客户端渲染请求幂等键（同租户防并发重放共享 Hold）';
CREATE UNIQUE INDEX IF NOT EXISTS uq_viral_render_jobs_tenant_idem
  ON viral_render_jobs (tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_viral_render_jobs_draft_ver
  ON viral_render_jobs (tenant_id, draft_id, draft_version);
CREATE INDEX IF NOT EXISTS idx_viral_render_jobs_pending_settlement
  ON viral_render_jobs (settlement_status, finished_at) WHERE settlement_status = 'PENDING';

CREATE TABLE IF NOT EXISTS viral_publish_items (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  draft_id TEXT NOT NULL,
  draft_version INTEGER NOT NULL,
  target_snapshot_hash TEXT NOT NULL,
  approval_id TEXT,
  platform TEXT NOT NULL,
  account_slot_id TEXT NOT NULL,
  account_display_name TEXT NOT NULL,
  authorizer_user_id TEXT NOT NULL,
  scheduled_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'SCHEDULED',
  desktop_execution_id TEXT,
  stage_started_at TIMESTAMPTZ,
  submit_attempted BOOLEAN NOT NULL DEFAULT FALSE,
  failure_confirmed_unsubmitted BOOLEAN NOT NULL DEFAULT FALSE,
  published_url TEXT,
  platform_work_id TEXT,
  evidence_file_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  duplicate_evidence_json JSONB,
  attribution_sync_status TEXT NOT NULL DEFAULT 'PENDING',
  metrics_status TEXT NOT NULL DEFAULT 'SCHEDULED',
  next_collect_window TEXT,
  next_collect_due_at TIMESTAMPTZ,
  latest_metrics_json JSONB,
  hidden_from_list BOOLEAN NOT NULL DEFAULT FALSE,
  idempotency_key TEXT NOT NULL,
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
COMMENT ON TABLE viral_publish_items IS '追爆矩阵发布明细表（保守防重发状态机、回采调度与最新指标投影）';
COMMENT ON COLUMN viral_publish_items.id IS '发布明细主键（vpub_）';
COMMENT ON COLUMN viral_publish_items.tenant_id IS '所属租户 ID';
COMMENT ON COLUMN viral_publish_items.store_id IS '所属门店 ID';
COMMENT ON COLUMN viral_publish_items.task_id IS '所属追爆任务 ID（逻辑外键）';
COMMENT ON COLUMN viral_publish_items.draft_id IS '所属草稿 ID（逻辑外键）';
COMMENT ON COLUMN viral_publish_items.draft_version IS '发布时草稿版本号';
COMMENT ON COLUMN viral_publish_items.target_snapshot_hash IS '目标级快照哈希';
COMMENT ON COLUMN viral_publish_items.approval_id IS '关联审批单 ID（逻辑外键）';
COMMENT ON COLUMN viral_publish_items.platform IS '目标发布平台';
COMMENT ON COLUMN viral_publish_items.account_slot_id IS '目标桌面账号槽位 ID（逻辑外键）';
COMMENT ON COLUMN viral_publish_items.account_display_name IS '发布账号可读名称';
COMMENT ON COLUMN viral_publish_items.authorizer_user_id IS '最终确认/批准发布的有权人用户 ID';
COMMENT ON COLUMN viral_publish_items.scheduled_at IS '预约发布时间（立即发布为空）';
COMMENT ON COLUMN viral_publish_items.status IS '发布明细状态机状态';
COMMENT ON COLUMN viral_publish_items.desktop_execution_id IS '关联 935 桌面端执行 ID（逻辑外键）';
COMMENT ON COLUMN viral_publish_items.stage_started_at IS '当前阶段云端开始时间（15m/30m 超时锚点）';
COMMENT ON COLUMN viral_publish_items.submit_attempted IS '是否已尝试点击最终发布提交';
COMMENT ON COLUMN viral_publish_items.failure_confirmed_unsubmitted IS '是否已获明确提交前中止或平台拒发证据';
COMMENT ON COLUMN viral_publish_items.published_url IS '已发布作品真实外链';
COMMENT ON COLUMN viral_publish_items.platform_work_id IS '平台作品唯一 ID';
COMMENT ON COLUMN viral_publish_items.evidence_file_ids_json IS '发布留证截图文件 ID 列表';
COMMENT ON COLUMN viral_publish_items.duplicate_evidence_json IS '迟到双成功冲突双份留证 JSON';
COMMENT ON COLUMN viral_publish_items.attribution_sync_status IS '944 归因规则同步状态（PENDING/SYNCED/FAILED）';
COMMENT ON COLUMN viral_publish_items.metrics_status IS '互动回采状态（SCHEDULED/COLLECTED/UNAVAILABLE/FAILED）';
COMMENT ON COLUMN viral_publish_items.next_collect_window IS '下一待采衰减窗口（24H/72H/168H）';
COMMENT ON COLUMN viral_publish_items.next_collect_due_at IS '下一回采到期时间';
COMMENT ON COLUMN viral_publish_items.latest_metrics_json IS '冗余最新有效互动指标（消除 ROI 列表 N+1）';
COMMENT ON COLUMN viral_publish_items.hidden_from_list IS '是否已在默认任务列表归档隐藏';
COMMENT ON COLUMN viral_publish_items.idempotency_key IS '发布明细幂等键';
COMMENT ON COLUMN viral_publish_items.published_at IS '作品实际发布成功时间';
CREATE UNIQUE INDEX IF NOT EXISTS uq_viral_publish_items_idem
  ON viral_publish_items (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS idx_viral_publish_items_store_status
  ON viral_publish_items (tenant_id, store_id, status);
CREATE INDEX IF NOT EXISTS idx_viral_publish_items_task
  ON viral_publish_items (tenant_id, task_id);
CREATE INDEX IF NOT EXISTS idx_viral_publish_items_desktop_exec
  ON viral_publish_items (tenant_id, desktop_execution_id);
CREATE INDEX IF NOT EXISTS idx_viral_publish_items_timeout_scan
  ON viral_publish_items (status, stage_started_at)
  WHERE status IN ('DISPATCHING', 'PUBLISHING', 'NEED_HUMAN');
CREATE INDEX IF NOT EXISTS idx_viral_publish_items_metrics_due
  ON viral_publish_items (next_collect_due_at)
  WHERE status = 'PUBLISHED' AND metrics_status = 'SCHEDULED' AND next_collect_due_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_viral_publish_items_attr_retry
  ON viral_publish_items (updated_at)
  WHERE status = 'PUBLISHED' AND attribution_sync_status IN ('PENDING', 'FAILED');
CREATE INDEX IF NOT EXISTS idx_viral_publish_items_sched_due
  ON viral_publish_items (scheduled_at)
  WHERE status = 'SCHEDULED';

CREATE TABLE IF NOT EXISTS viral_asset_reservations (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT NOT NULL,
  publish_item_id TEXT NOT NULL,
  platform TEXT NOT NULL,
  account_slot_id TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  released_at TIMESTAMPTZ
);
COMMENT ON TABLE viral_asset_reservations IS '追爆排期与发布素材原子占位表（防同账号同素材并发撞车）';
COMMENT ON COLUMN viral_asset_reservations.id IS '占位主键（vres_）';
COMMENT ON COLUMN viral_asset_reservations.tenant_id IS '所属租户 ID';
COMMENT ON COLUMN viral_asset_reservations.store_id IS '所属门店 ID';
COMMENT ON COLUMN viral_asset_reservations.publish_item_id IS '所属发布明细 ID（逻辑外键）';
COMMENT ON COLUMN viral_asset_reservations.platform IS '目标发布平台';
COMMENT ON COLUMN viral_asset_reservations.account_slot_id IS '目标账号槽位 ID';
COMMENT ON COLUMN viral_asset_reservations.asset_id IS '关联 932 素材 ID（逻辑外键）';
COMMENT ON COLUMN viral_asset_reservations.status IS '占位状态（ACTIVE/RELEASED/CONVERTED_COOLDOWN）';
COMMENT ON COLUMN viral_asset_reservations.released_at IS '占位释放时间';
CREATE UNIQUE INDEX IF NOT EXISTS uq_viral_asset_reservations_active
  ON viral_asset_reservations (tenant_id, platform, account_slot_id, asset_id)
  WHERE status = 'ACTIVE';
CREATE INDEX IF NOT EXISTS idx_viral_asset_reservations_pub
  ON viral_asset_reservations (tenant_id, publish_item_id);

CREATE TABLE IF NOT EXISTS viral_trial_publish_ledgers (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT NOT NULL,
  period_start TIMESTAMPTZ NOT NULL,
  period_end TIMESTAMPTZ NOT NULL,
  publish_item_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'RESERVED',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
COMMENT ON TABLE viral_trial_publish_ledgers IS 'TRIAL 体验版单周期 3 次发布原子预占与消费流水表';
COMMENT ON COLUMN viral_trial_publish_ledgers.id IS '体验预占主键（vtpl_）';
COMMENT ON COLUMN viral_trial_publish_ledgers.tenant_id IS '所属租户 ID';
COMMENT ON COLUMN viral_trial_publish_ledgers.store_id IS '所属门店 ID';
COMMENT ON COLUMN viral_trial_publish_ledgers.period_start IS '体验周期开始时间（含）';
COMMENT ON COLUMN viral_trial_publish_ledgers.period_end IS '体验周期结束时间（不含）';
COMMENT ON COLUMN viral_trial_publish_ledgers.publish_item_id IS '关联发布明细 ID（逻辑外键）';
COMMENT ON COLUMN viral_trial_publish_ledgers.status IS '预占状态（RESERVED/CONSUMED/RELEASED/OVERFLOW_ANOMALY）';
CREATE UNIQUE INDEX IF NOT EXISTS uq_viral_trial_publish_ledgers_pub
  ON viral_trial_publish_ledgers (tenant_id, publish_item_id);
CREATE INDEX IF NOT EXISTS idx_viral_trial_publish_ledgers_period
  ON viral_trial_publish_ledgers (tenant_id, period_start, period_end, status);

CREATE TABLE IF NOT EXISTS viral_metrics_snapshots (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT NOT NULL,
  publish_item_id TEXT NOT NULL,
  window_type TEXT NOT NULL,
  revision BIGINT NOT NULL,
  collected_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL,
  impressions BIGINT,
  plays BIGINT,
  likes BIGINT,
  collects BIGINT,
  comments BIGINT,
  shares BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
COMMENT ON TABLE viral_metrics_snapshots IS '已发作品衰减窗口互动数据快照表（24H/72H/168H/MANUAL）';
COMMENT ON COLUMN viral_metrics_snapshots.id IS '快照主键（vmts_）';
COMMENT ON COLUMN viral_metrics_snapshots.tenant_id IS '所属租户 ID';
COMMENT ON COLUMN viral_metrics_snapshots.store_id IS '所属门店 ID';
COMMENT ON COLUMN viral_metrics_snapshots.publish_item_id IS '关联发布明细 ID（逻辑外键）';
COMMENT ON COLUMN viral_metrics_snapshots.window_type IS '采集窗口类型（24H/72H/168H/MANUAL）';
COMMENT ON COLUMN viral_metrics_snapshots.revision IS '单调递增修订序号';
COMMENT ON COLUMN viral_metrics_snapshots.collected_at IS '采集时间';
COMMENT ON COLUMN viral_metrics_snapshots.status IS '采集结果状态（COLLECTED/SKIPPED/UNAVAILABLE/FAILED）';
COMMENT ON COLUMN viral_metrics_snapshots.impressions IS '曝光量（缺失为 NULL，0 为有效值）';
COMMENT ON COLUMN viral_metrics_snapshots.plays IS '播放量（缺失为 NULL，0 为有效值）';
COMMENT ON COLUMN viral_metrics_snapshots.likes IS '点赞量';
COMMENT ON COLUMN viral_metrics_snapshots.collects IS '收藏量';
COMMENT ON COLUMN viral_metrics_snapshots.comments IS '评论量';
COMMENT ON COLUMN viral_metrics_snapshots.shares IS '转发量';
CREATE INDEX IF NOT EXISTS idx_viral_metrics_snapshots_pub_time
  ON viral_metrics_snapshots (tenant_id, publish_item_id, collected_at DESC, revision DESC);

CREATE TABLE IF NOT EXISTS viral_metrics_sync_baselines (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT NOT NULL,
  publish_item_id TEXT NOT NULL,
  gene_id TEXT NOT NULL,
  metric_key TEXT NOT NULL,
  confirmed_value BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
COMMENT ON TABLE viral_metrics_sync_baselines IS '追爆基因库线索与成交指标幂等冲正基线表';
COMMENT ON COLUMN viral_metrics_sync_baselines.id IS '基线主键（vmsb_）';
COMMENT ON COLUMN viral_metrics_sync_baselines.tenant_id IS '所属租户 ID';
COMMENT ON COLUMN viral_metrics_sync_baselines.store_id IS '所属门店 ID';
COMMENT ON COLUMN viral_metrics_sync_baselines.publish_item_id IS '关联发布明细 ID（逻辑外键）';
COMMENT ON COLUMN viral_metrics_sync_baselines.gene_id IS '关联爆款基因 ID（逻辑外键）';
COMMENT ON COLUMN viral_metrics_sync_baselines.metric_key IS '指标键（LEAD/DEAL）';
COMMENT ON COLUMN viral_metrics_sync_baselines.confirmed_value IS '最近已确认写入基因库的绝对贡献值';
CREATE UNIQUE INDEX IF NOT EXISTS uq_viral_metrics_sync_baselines_key
  ON viral_metrics_sync_baselines (tenant_id, publish_item_id, gene_id, metric_key);

CREATE TABLE IF NOT EXISTS viral_reconcile_audits (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT NOT NULL,
  publish_item_id TEXT NOT NULL,
  operator_user_id TEXT NOT NULL,
  conclusion TEXT NOT NULL,
  evidence_ref_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
COMMENT ON TABLE viral_reconcile_audits IS '待核实防重发人工核实审计记录表';
COMMENT ON COLUMN viral_reconcile_audits.id IS '核实审计主键（vrec_）';
COMMENT ON COLUMN viral_reconcile_audits.tenant_id IS '所属租户 ID';
COMMENT ON COLUMN viral_reconcile_audits.store_id IS '所属门店 ID';
COMMENT ON COLUMN viral_reconcile_audits.publish_item_id IS '关联发布明细 ID（逻辑外键）';
COMMENT ON COLUMN viral_reconcile_audits.operator_user_id IS '核实操作人用户 ID';
COMMENT ON COLUMN viral_reconcile_audits.conclusion IS '核实结论（CONFIRMED_PUBLISHED/CONFIRMED_UNSUBMITTED/STILL_UNKNOWN）';
COMMENT ON COLUMN viral_reconcile_audits.evidence_ref_json IS '核实凭据与说明 JSON';
CREATE INDEX IF NOT EXISTS idx_viral_reconcile_audits_pub
  ON viral_reconcile_audits (tenant_id, publish_item_id, created_at DESC);

-- 全量 14 张表时间戳列中文 COMMENT 补齐
COMMENT ON COLUMN viral_monitors.created_at IS '创建时间';
COMMENT ON COLUMN viral_monitors.updated_at IS '更新时间';
COMMENT ON COLUMN viral_radar_items.created_at IS '创建时间';
COMMENT ON COLUMN viral_radar_items.updated_at IS '更新时间';
COMMENT ON COLUMN viral_genes.created_at IS '创建时间';
COMMENT ON COLUMN viral_genes.updated_at IS '更新时间';
COMMENT ON COLUMN viral_tasks.created_at IS '创建时间';
COMMENT ON COLUMN viral_tasks.updated_at IS '更新时间';
COMMENT ON COLUMN viral_drafts.created_at IS '创建时间';
COMMENT ON COLUMN viral_drafts.updated_at IS '更新时间';
COMMENT ON COLUMN viral_approvals.created_at IS '创建时间';
COMMENT ON COLUMN viral_audio_tracks.created_at IS '创建时间';
COMMENT ON COLUMN viral_render_jobs.started_at IS '开始渲染时间';
COMMENT ON COLUMN viral_render_jobs.finished_at IS '渲染结束时间';
COMMENT ON COLUMN viral_render_jobs.created_at IS '创建时间';
COMMENT ON COLUMN viral_publish_items.created_at IS '创建时间';
COMMENT ON COLUMN viral_publish_items.updated_at IS '更新时间';
COMMENT ON COLUMN viral_asset_reservations.created_at IS '创建时间';
COMMENT ON COLUMN viral_trial_publish_ledgers.created_at IS '创建时间';
COMMENT ON COLUMN viral_trial_publish_ledgers.updated_at IS '更新时间';
COMMENT ON COLUMN viral_metrics_snapshots.created_at IS '创建时间';
COMMENT ON COLUMN viral_metrics_sync_baselines.updated_at IS '更新时间';
COMMENT ON COLUMN viral_reconcile_audits.created_at IS '创建时间';

-- 全量 14 张表强制开启行级安全（FORCE RLS）与多租户隔离策略
DO $$
DECLARE
  tbl TEXT;
  viral_tables TEXT[] := ARRAY[
    'viral_monitors',
    'viral_radar_items',
    'viral_genes',
    'viral_tasks',
    'viral_drafts',
    'viral_approvals',
    'viral_audio_tracks',
    'viral_render_jobs',
    'viral_publish_items',
    'viral_asset_reservations',
    'viral_trial_publish_ledgers',
    'viral_metrics_snapshots',
    'viral_metrics_sync_baselines',
    'viral_reconcile_audits'
  ];
BEGIN
  FOREACH tbl IN ARRAY viral_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_policy ON %I', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation_policy ON %I USING (current_setting(''app.is_platform_admin'', true) = ''true'' OR tenant_id = current_setting(''app.current_tenant_id'', true)) WITH CHECK (current_setting(''app.is_platform_admin'', true) = ''true'' OR tenant_id = current_setting(''app.current_tenant_id'', true))',
      tbl
    );
  END LOOP;
END $$;
