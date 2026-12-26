-- Feature 924：公域评论区高意向线索挖掘与私域承接闭环
-- 严格遵守零物理外键、全中文 COMMENT 与 3 张新增表 FORCE RLS（含 app.is_platform_admin 放行）

-- =====================================================================
-- 1. 公域评论区巡检批次表（comment_scan_batches）
-- =====================================================================

CREATE TABLE IF NOT EXISTS comment_scan_batches (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  store_id text NOT NULL,
  mode text NOT NULL,
  platform text NOT NULL,
  work_url text,
  work_id text,
  work_title text NOT NULL DEFAULT '自家近期作品评论区',
  work_author_name text,
  desktop_execution_id text,
  routine_id text,
  routine_run_id text,
  trigger_source text NOT NULL DEFAULT 'MANUAL',
  status text NOT NULL DEFAULT 'RUNNING',
  quota_plan_code text NOT NULL,
  total_scanned integer NOT NULL DEFAULT 0,
  new_deduped_count integer NOT NULL DEFAULT 0,
  high_intent_count integer NOT NULL DEFAULT 0,
  local_high_count integer NOT NULL DEFAULT 0,
  medium_intent_count integer NOT NULL DEFAULT 0,
  locked_count integer NOT NULL DEFAULT 0,
  risk_circuit_open boolean NOT NULL DEFAULT false,
  atmosphere_summary text,
  hook_suggestion text,
  created_by_user_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE comment_scan_batches IS '公域评论区只读巡检批次表（记录双轨模式、配额计次、风控保底与 946 同轮汇总）';
COMMENT ON COLUMN comment_scan_batches.id IS '巡检批次主键（cmtb_ 前缀）';
COMMENT ON COLUMN comment_scan_batches.tenant_id IS '所属租户 ID（多租户隔离）';
COMMENT ON COLUMN comment_scan_batches.store_id IS '归属门店 ID（逻辑外键）';
COMMENT ON COLUMN comment_scan_batches.mode IS '巡检轨道：OWN_WORKS-自家作品盯梢, TARGET_WORK-同行或同城爆款深挖';
COMMENT ON COLUMN comment_scan_batches.platform IS '来源平台：douyin-抖音, xiaohongshu-小红书, wechat_channels-视频号, zhihu-知乎';
COMMENT ON COLUMN comment_scan_batches.work_url IS '目标作品链接（自家作品批量巡检时可为空）';
COMMENT ON COLUMN comment_scan_batches.work_id IS '平台作品唯一标识';
COMMENT ON COLUMN comment_scan_batches.work_title IS '作品可读标题（用于工作台雷达卡与线索池展示）';
COMMENT ON COLUMN comment_scan_batches.work_author_name IS '作品作者昵称';
COMMENT ON COLUMN comment_scan_batches.desktop_execution_id IS '关联桌面端执行记录 ID（逻辑外键 -> desktop_executions.id）';
COMMENT ON COLUMN comment_scan_batches.routine_id IS '关联 946 主动托管任务 ID（逻辑外键 -> proactive_routines.id，可空）';
COMMENT ON COLUMN comment_scan_batches.routine_run_id IS '关联 946 当轮执行记录 ID（逻辑外键 -> proactive_routine_runs.id，用于多账号异步终态齐备汇总）';
COMMENT ON COLUMN comment_scan_batches.trigger_source IS '触发来源：MANUAL-工作台手动, ROUTINE-946 定时自动巡检';
COMMENT ON COLUMN comment_scan_batches.status IS '批次状态：RUNNING-采集中, COMPLETED-已完成, PARTIAL_RISK-风控部分保底完成, FAILED-失败（不计入配额）';
COMMENT ON COLUMN comment_scan_batches.quota_plan_code IS '触发时租户生效套餐编码：TRIAL/LITE/PRO/ENTERPRISE';
COMMENT ON COLUMN comment_scan_batches.total_scanned IS '桌面端本次原始采集评论总数';
COMMENT ON COLUMN comment_scan_batches.new_deduped_count IS '去重后新增进入 AI 分析的评论数';
COMMENT ON COLUMN comment_scan_batches.high_intent_count IS 'AI 识别的 A 级高意向评论总数';
COMMENT ON COLUMN comment_scan_batches.local_high_count IS '命中门店同城 IP 属地的 A 级高意向评论数';
COMMENT ON COLUMN comment_scan_batches.medium_intent_count IS 'AI 识别的 B 级一般咨询评论数';
COMMENT ON COLUMN comment_scan_batches.locked_count IS '受 TRIAL 体验版同行明文上限锁定的 A 级评论数';
COMMENT ON COLUMN comment_scan_batches.risk_circuit_open IS '采集过程中是否触发平台验证码或频控熔断保底';
COMMENT ON COLUMN comment_scan_batches.atmosphere_summary IS 'AI 生成的本批评论区氛围摘要（0 意向时辅助引导）';
COMMENT ON COLUMN comment_scan_batches.hook_suggestion IS '结合 931 内容工厂给出的评论区转化钩子建议';
COMMENT ON COLUMN comment_scan_batches.created_by_user_id IS '手动发起人用户 ID（定时任务为空）';
COMMENT ON COLUMN comment_scan_batches.created_at IS '创建时间';
COMMENT ON COLUMN comment_scan_batches.updated_at IS '更新时间';

CREATE INDEX IF NOT EXISTS idx_comment_scan_batches_tenant_quota
  ON comment_scan_batches (tenant_id, mode, trigger_source, created_at);
CREATE INDEX IF NOT EXISTS idx_comment_scan_batches_tenant_exec
  ON comment_scan_batches (tenant_id, desktop_execution_id);
CREATE INDEX IF NOT EXISTS idx_comment_scan_batches_tenant_routine
  ON comment_scan_batches (tenant_id, routine_id, created_at);
CREATE INDEX IF NOT EXISTS idx_comment_scan_batches_tenant_routine_run
  ON comment_scan_batches (tenant_id, routine_run_id);

-- =====================================================================
-- 2. 公域评论线索明细与去重表（comment_lead_items）
-- =====================================================================

CREATE TABLE IF NOT EXISTS comment_lead_items (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  store_id text NOT NULL,
  batch_id text NOT NULL,
  scan_mode text NOT NULL,
  platform text NOT NULL,
  work_id text NOT NULL,
  work_url text NOT NULL,
  work_title text NOT NULL,
  external_comment_id text,
  dedup_fingerprint text NOT NULL,
  author_nickname text NOT NULL,
  author_nickname_norm text NOT NULL,
  author_profile_url text,
  external_account_id text,
  ip_location text,
  is_local_match boolean NOT NULL DEFAULT false,
  comment_text text NOT NULL,
  comment_published_at timestamptz,
  like_count integer NOT NULL DEFAULT 0,
  reply_count integer NOT NULL DEFAULT 0,
  intent_level text NOT NULL,
  intent_tags_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  public_reply_friendly text,
  public_reply_professional text,
  private_reply_script text,
  edited_reply_text text,
  compliance_passed boolean NOT NULL DEFAULT false,
  action_status text NOT NULL DEFAULT 'PENDING',
  replied_at timestamptz,
  lead_id text,
  merged_wecom_lead_id text,
  is_locked_by_plan boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE comment_lead_items IS '公域评论线索明细与幂等去重表（支撑双轨分层入池、双话术双检、TRIAL 动态解锁与 7 天软归因）';
COMMENT ON COLUMN comment_lead_items.id IS '评论线索明细主键（cmti_ 前缀）';
COMMENT ON COLUMN comment_lead_items.tenant_id IS '所属租户 ID（多租户隔离）';
COMMENT ON COLUMN comment_lead_items.store_id IS '归属门店 ID（企业版支持按属地自动分派）';
COMMENT ON COLUMN comment_lead_items.batch_id IS '所属巡检批次 ID（逻辑外键 -> comment_scan_batches.id）';
COMMENT ON COLUMN comment_lead_items.scan_mode IS '来源轨道：OWN_WORKS-自家作品, TARGET_WORK-同行或同城爆款';
COMMENT ON COLUMN comment_lead_items.platform IS '来源平台：douyin/xiaohongshu/wechat_channels/zhihu';
COMMENT ON COLUMN comment_lead_items.work_id IS '来源作品标识';
COMMENT ON COLUMN comment_lead_items.work_url IS '来源作品或评论页安全链接';
COMMENT ON COLUMN comment_lead_items.work_title IS '来源作品可读标题';
COMMENT ON COLUMN comment_lead_items.external_comment_id IS '平台原生评论 ID（部分 DOM 兜底场景可为空）';
COMMENT ON COLUMN comment_lead_items.dedup_fingerprint IS 'SHA-256 截断 32 位幂等去重指纹';
COMMENT ON COLUMN comment_lead_items.author_nickname IS '评论者公开昵称原文';
COMMENT ON COLUMN comment_lead_items.author_nickname_norm IS '去表情符号与空白小写化后的昵称（供 7 天软归因检索）';
COMMENT ON COLUMN comment_lead_items.author_profile_url IS '评论者公开主页链接（可空）';
COMMENT ON COLUMN comment_lead_items.external_account_id IS '评论者平台账号标识（可空）';
COMMENT ON COLUMN comment_lead_items.ip_location IS '评论者公开 IP 属地原文';
COMMENT ON COLUMN comment_lead_items.is_local_match IS '是否命中当前门店同城 IP 属地';
COMMENT ON COLUMN comment_lead_items.comment_text IS '评论正文内容';
COMMENT ON COLUMN comment_lead_items.comment_published_at IS '评论原始发布时间（可空）';
COMMENT ON COLUMN comment_lead_items.like_count IS '评论点赞数';
COMMENT ON COLUMN comment_lead_items.reply_count IS '评论子回复数';
COMMENT ON COLUMN comment_lead_items.intent_level IS 'AI 意向分级：A-高意向, B-一般咨询, C-无效水评';
COMMENT ON COLUMN comment_lead_items.intent_tags_json IS 'AI 提取的意图标签数组（如问价/问地址/求链接/预约）';
COMMENT ON COLUMN comment_lead_items.public_reply_friendly IS '公域防吞评回复话术（亲切自然版）';
COMMENT ON COLUMN comment_lead_items.public_reply_professional IS '公域防吞评回复话术（专业详尽版）';
COMMENT ON COLUMN comment_lead_items.private_reply_script IS '私信承接与企微引流话术（含 934 预约短链）';
COMMENT ON COLUMN comment_lead_items.edited_reply_text IS '商家行内微调并二次合规通过后的回复话术';
COMMENT ON COLUMN comment_lead_items.compliance_passed IS '是否通过防吞评确定性词表与 980 合规闸门双重检测';
COMMENT ON COLUMN comment_lead_items.action_status IS '商家处理状态：PENDING-待处理, REPLIED-已回复, IGNORED-已忽略';
COMMENT ON COLUMN comment_lead_items.replied_at IS '商家标记已回复时间（用于 7 天软归因窗口检索）';
COMMENT ON COLUMN comment_lead_items.lead_id IS '已入池的 944 线索 ID（逻辑外键 -> leads.id，可空）';
COMMENT ON COLUMN comment_lead_items.merged_wecom_lead_id IS '7 天昵称软归因合并目标企微线索 ID（逻辑外键 -> leads.id，可空）';
COMMENT ON COLUMN comment_lead_items.is_locked_by_plan IS '生成时是否因 TRIAL 同行前 3 条限制标记锁定（渲染与入池结合实时套餐动态解锁）';
COMMENT ON COLUMN comment_lead_items.created_at IS '创建时间';
COMMENT ON COLUMN comment_lead_items.updated_at IS '更新时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_comment_lead_items_tenant_fingerprint
  ON comment_lead_items (tenant_id, dedup_fingerprint);
CREATE INDEX IF NOT EXISTS idx_comment_lead_items_tenant_batch
  ON comment_lead_items (tenant_id, batch_id, intent_level, is_local_match);
CREATE INDEX IF NOT EXISTS idx_comment_lead_items_soft_match
  ON comment_lead_items (tenant_id, action_status, replied_at);
CREATE INDEX IF NOT EXISTS idx_comment_lead_items_tenant_lead
  ON comment_lead_items (tenant_id, lead_id);

-- =====================================================================
-- 3. 租户评论挖掘偏好与 946 巡检槽位配置表（comment_mining_preferences）
-- =====================================================================

CREATE TABLE IF NOT EXISTS comment_mining_preferences (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  reply_mode text NOT NULL DEFAULT 'LIGHT_COPY',
  prefill_risk_acked_at timestamptz,
  prefill_risk_acked_by_user_id text,
  patrol_slot_ids_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE comment_mining_preferences IS '租户公域评论挖掘偏好与 946 自动巡检槽位配置表';
COMMENT ON COLUMN comment_mining_preferences.id IS '偏好配置主键（cmtp_ 前缀）';
COMMENT ON COLUMN comment_mining_preferences.tenant_id IS '所属租户 ID（租户唯一）';
COMMENT ON COLUMN comment_mining_preferences.reply_mode IS '回复模式：LIGHT_COPY-轻路径一键复制直达, DESKTOP_PREFILL-桌面端辅助定位预填草稿';
COMMENT ON COLUMN comment_mining_preferences.prefill_risk_acked_at IS '首次开启桌面端辅助定位时的风险知情确认时间';
COMMENT ON COLUMN comment_mining_preferences.prefill_risk_acked_by_user_id IS '确认风险知情的操作人用户 ID（限老板或店长）';
COMMENT ON COLUMN comment_mining_preferences.patrol_slot_ids_json IS '946 PUBLIC_COMMENT_PATROL 绑定的目标巡检桌面槽位 ID 列表（PRO<=2, ENTERPRISE<=10）';
COMMENT ON COLUMN comment_mining_preferences.created_at IS '创建时间';
COMMENT ON COLUMN comment_mining_preferences.updated_at IS '更新时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_comment_mining_prefs_tenant
  ON comment_mining_preferences (tenant_id);

-- =====================================================================
-- 4. 多租户 FORCE RLS 纵深策略
-- =====================================================================

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'comment_scan_batches',
    'comment_lead_items',
    'comment_mining_preferences'
  ]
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
