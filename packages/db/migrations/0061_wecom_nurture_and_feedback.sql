-- Feature 928: 企微智能沉默唤醒、合规朋友圈养熟与私域反哺闭环
-- 严格遵守：逻辑外键（严禁 FOREIGN KEY / REFERENCES）、全表全字段中文 COMMENT、ENABLE + FORCE RLS

-- 1) 既有 930 表增量列
ALTER TABLE wecom_connections
  ADD COLUMN IF NOT EXISTS auto_wakeup_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS auto_moments_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS last_contact_sync_at timestamptz;

COMMENT ON COLUMN wecom_connections.auto_wakeup_enabled IS '沉默唤醒自动巡检开关（联动 946 主动托管）';
COMMENT ON COLUMN wecom_connections.auto_moments_enabled IS '合规朋友圈自动周排期开关（联动 946 主动托管）';
COMMENT ON COLUMN wecom_connections.last_contact_sync_at IS '最近一次存量外部联系人合规同步完成时间';

ALTER TABLE wecom_contact_identities
  ADD COLUMN IF NOT EXISTS corp_tag_ids_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS contact_synced_at timestamptz,
  ADD COLUMN IF NOT EXISTS is_deleted_by_customer boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN wecom_contact_identities.corp_tag_ids_json IS '存量同步或打标后的企微企业标签 ID 列表（支撑无对话老客降级按标签分组）';
COMMENT ON COLUMN wecom_contact_identities.contact_synced_at IS '该外部联系人最近一次存量同步时间';
COMMENT ON COLUMN wecom_contact_identities.is_deleted_by_customer IS '官方回执返回非好友或已删好友标记（重加好友或同步重拉时重置为 false）';

ALTER TABLE wecom_sessions
  ADD COLUMN IF NOT EXISTS contact_way_pushed_at timestamptz;

COMMENT ON COLUMN wecom_sessions.contact_way_pushed_at IS '微信客服会话推送顾问活码时间（与 A/B 级意向双向触发记忆欢迎语预生成）';

-- 同步更新 proactive_routines.routine_type 注释以反映 928 新增 3 类巡检
COMMENT ON COLUMN proactive_routines.routine_type IS '托管场景类型：BUSINESS_BRIEF / CUSTOM_ROUTINE / GEO_PERIODIC_PROBE / VIRAL_BENCHMARK_SWEEP / CREDIT_LOW_ALERT / APPROVAL_EXPIRY_ALERT / DESKTOP_OFFLINE_ALERT / WECOM_WAKEUP_SCAN / WECOM_MOMENTS_SCHEDULE / WECOM_FEEDBACK_CLUSTER';

-- 2) 存量外部联系人同步任务表
CREATE TABLE IF NOT EXISTS wecom_contact_sync_runs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  connection_id text NOT NULL,
  trigger_source text NOT NULL,
  filter_tag_ids_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'RUNNING',
  member_user_ids_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  cursor_member_idx integer NOT NULL DEFAULT 0,
  cursor_next_page text,
  synced_count integer NOT NULL DEFAULT 0,
  merged_count integer NOT NULL DEFAULT 0,
  skipped_count integer NOT NULL DEFAULT 0,
  retry_count integer NOT NULL DEFAULT 0,
  next_retry_at timestamptz,
  max_cap integer NOT NULL DEFAULT 5000,
  last_error_code text,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  created_by_user_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE wecom_contact_sync_runs IS '企微存量外部联系人分页断点同步任务表（0 积分，单次上限 5000 人）';
COMMENT ON COLUMN wecom_contact_sync_runs.id IS '同步任务唯一 ID（wcsync_ 前缀）';
COMMENT ON COLUMN wecom_contact_sync_runs.tenant_id IS '归属租户 ID（逻辑外键）';
COMMENT ON COLUMN wecom_contact_sync_runs.connection_id IS '所属企微连接 ID（逻辑外键）';
COMMENT ON COLUMN wecom_contact_sync_runs.trigger_source IS '触发来源：MANUAL-手动触发 / DAILY_CRON-每日定时增量';
COMMENT ON COLUMN wecom_contact_sync_runs.filter_tag_ids_json IS '可选按企微企业标签过滤的标签 ID 列表';
COMMENT ON COLUMN wecom_contact_sync_runs.status IS '同步状态：RUNNING / PAUSED_RATE_LIMIT / COMPLETED / CAP_REACHED / FAILED / CANCELLED';
COMMENT ON COLUMN wecom_contact_sync_runs.member_user_ids_json IS '本次任务快照的在职已授权成员企微 userid 列表';
COMMENT ON COLUMN wecom_contact_sync_runs.cursor_member_idx IS '当前断点成员数组下标';
COMMENT ON COLUMN wecom_contact_sync_runs.cursor_next_page IS '企微 batch/get_by_user 分页续传游标';
COMMENT ON COLUMN wecom_contact_sync_runs.synced_count IS '本次新入池客户数';
COMMENT ON COLUMN wecom_contact_sync_runs.merged_count IS '本次归并已有线索数';
COMMENT ON COLUMN wecom_contact_sync_runs.skipped_count IS '本次跳过人数';
COMMENT ON COLUMN wecom_contact_sync_runs.retry_count IS '僵尸恢复或频控重试累计次数（上限 3 次）';
COMMENT ON COLUMN wecom_contact_sync_runs.next_retry_at IS '频控退避下次可续传时间';
COMMENT ON COLUMN wecom_contact_sync_runs.max_cap IS '单次同步人数硬上限（默认 5000）';
COMMENT ON COLUMN wecom_contact_sync_runs.last_error_code IS '最近一次中断或失败错误码';
COMMENT ON COLUMN wecom_contact_sync_runs.started_at IS '任务启动时间';
COMMENT ON COLUMN wecom_contact_sync_runs.finished_at IS '任务结束时间';
COMMENT ON COLUMN wecom_contact_sync_runs.created_by_user_id IS '手动发起人用户 ID（逻辑外键）';
COMMENT ON COLUMN wecom_contact_sync_runs.created_at IS '创建时间';
COMMENT ON COLUMN wecom_contact_sync_runs.updated_at IS '更新时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_wecom_sync_runs_active_conn
  ON wecom_contact_sync_runs (tenant_id, connection_id)
  WHERE status IN ('RUNNING', 'PAUSED_RATE_LIMIT');

CREATE INDEX IF NOT EXISTS idx_wecom_sync_runs_tenant_created
  ON wecom_contact_sync_runs (tenant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_wecom_sync_runs_stale_poll
  ON wecom_contact_sync_runs (status, updated_at)
  WHERE status IN ('RUNNING', 'PAUSED_RATE_LIMIT');

-- 3) 智能沉默唤醒方案主表
CREATE TABLE IF NOT EXISTS wecom_wakeup_campaigns (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  connection_id text NOT NULL,
  store_id text,
  title text NOT NULL,
  trigger_source text NOT NULL DEFAULT 'MANUAL',
  tiers_json jsonb NOT NULL DEFAULT '["D3","D7","D15"]'::jsonb,
  intent_levels_json jsonb NOT NULL DEFAULT '["A","B","C"]'::jsonb,
  status text NOT NULL DEFAULT 'DRAFT',
  eligible_count integer NOT NULL DEFAULT 0,
  skipped_summary_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  groups_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  draft_recipients_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  approval_id text,
  quota_consumed boolean NOT NULL DEFAULT false,
  quota_month_key text,
  total_staff_count integer NOT NULL DEFAULT 0,
  confirmed_staff_count integer NOT NULL DEFAULT 0,
  delivered_customer_count integer NOT NULL DEFAULT 0,
  replied_72h_count integer NOT NULL DEFAULT 0,
  progressed_72h_count integer NOT NULL DEFAULT 0,
  dispatched_at timestamptz,
  last_receipt_synced_at timestamptz,
  created_by_user_id text,
  approved_by_user_id text,
  idempotency_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE wecom_wakeup_campaigns IS '企微智能沉默唤醒方案主表（按批次扣 1 次月度配额，groups_json 仅存分组摘要）';
COMMENT ON COLUMN wecom_wakeup_campaigns.id IS '沉默唤醒方案唯一 ID（wwcamp_ 前缀）';
COMMENT ON COLUMN wecom_wakeup_campaigns.tenant_id IS '归属租户 ID（逻辑外键）';
COMMENT ON COLUMN wecom_wakeup_campaigns.connection_id IS '所属企微连接 ID（逻辑外键）';
COMMENT ON COLUMN wecom_wakeup_campaigns.store_id IS '归属门店 ID（逻辑外键，null 表示多店汇总）';
COMMENT ON COLUMN wecom_wakeup_campaigns.title IS '可读业务方案标题';
COMMENT ON COLUMN wecom_wakeup_campaigns.trigger_source IS '触发来源：MANUAL / ROUTINE / WORKBENCH';
COMMENT ON COLUMN wecom_wakeup_campaigns.tiers_json IS '勾选的静默梯队列表（D3/D7/D15）';
COMMENT ON COLUMN wecom_wakeup_campaigns.intent_levels_json IS '勾选的客户意向等级（A/B/C）';
COMMENT ON COLUMN wecom_wakeup_campaigns.status IS '方案状态：DRAFT / PENDING_APPROVAL / DISPATCHING / SENT / PARTIAL_FAILED / FAILED / UNKNOWN / CANCELLED';
COMMENT ON COLUMN wecom_wakeup_campaigns.eligible_count IS '前置防骚扰过滤后可触达客户人数';
COMMENT ON COLUMN wecom_wakeup_campaigns.skipped_summary_json IS '防骚扰跳过人数按原因汇总 JSON';
COMMENT ON COLUMN wecom_wakeup_campaigns.groups_json IS '话术分组摘要列表（最多 5 组，不含全量客户数组）';
COMMENT ON COLUMN wecom_wakeup_campaigns.draft_recipients_json IS '待审批态互斥目标客户暂存列表（批准入库 recipients 后清空）';
COMMENT ON COLUMN wecom_wakeup_campaigns.approval_id IS '关联工作台 HITL 审批单 ID（逻辑外键，hitl_ 前缀）';
COMMENT ON COLUMN wecom_wakeup_campaigns.quota_consumed IS '是否已占用当月沉默唤醒批次配额（整批全败回滚为 false）';
COMMENT ON COLUMN wecom_wakeup_campaigns.quota_month_key IS '配额核算东八区月份键 YYYY-MM';
COMMENT ON COLUMN wecom_wakeup_campaigns.total_staff_count IS '本批次涉及跟进员工总数';
COMMENT ON COLUMN wecom_wakeup_campaigns.confirmed_staff_count IS '已在手机企微确认发送的员工数';
COMMENT ON COLUMN wecom_wakeup_campaigns.delivered_customer_count IS '实际送达客户数';
COMMENT ON COLUMN wecom_wakeup_campaigns.replied_72h_count IS '送达后 72 小时内回聊客户数';
COMMENT ON COLUMN wecom_wakeup_campaigns.progressed_72h_count IS '送达后 72 小时内 944 线索阶段前移数';
COMMENT ON COLUMN wecom_wakeup_campaigns.dispatched_at IS '审批批准下发时间';
COMMENT ON COLUMN wecom_wakeup_campaigns.last_receipt_synced_at IS '最近一次官方回执回采时间';
COMMENT ON COLUMN wecom_wakeup_campaigns.created_by_user_id IS '创建人用户 ID（逻辑外键）';
COMMENT ON COLUMN wecom_wakeup_campaigns.approved_by_user_id IS '审批人用户 ID（逻辑外键）';
COMMENT ON COLUMN wecom_wakeup_campaigns.idempotency_key IS '起草请求幂等键';
COMMENT ON COLUMN wecom_wakeup_campaigns.created_at IS '创建时间';
COMMENT ON COLUMN wecom_wakeup_campaigns.updated_at IS '更新时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_wecom_wakeup_campaigns_tenant_idem
  ON wecom_wakeup_campaigns (tenant_id, idempotency_key);

CREATE INDEX IF NOT EXISTS idx_wecom_wakeup_campaigns_quota
  ON wecom_wakeup_campaigns (tenant_id, quota_month_key, quota_consumed);

CREATE INDEX IF NOT EXISTS idx_wecom_wakeup_campaigns_list
  ON wecom_wakeup_campaigns (tenant_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_wecom_wakeup_campaigns_approval
  ON wecom_wakeup_campaigns (tenant_id, approval_id)
  WHERE approval_id IS NOT NULL;

-- 4) 沉默唤醒按员工与分组派发子任务表
CREATE TABLE IF NOT EXISTS wecom_wakeup_dispatches (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  campaign_id text NOT NULL,
  connection_id text NOT NULL,
  group_key text NOT NULL,
  wecom_userid text NOT NULL,
  staff_name text NOT NULL,
  wecom_msgid text,
  claim_id text NOT NULL,
  target_count integer NOT NULL DEFAULT 0,
  dispatch_status text NOT NULL DEFAULT 'PENDING',
  sent_count integer NOT NULL DEFAULT 0,
  rejected_count integer NOT NULL DEFAULT 0,
  last_nudged_at timestamptz,
  nudge_count integer NOT NULL DEFAULT 0,
  dispatched_at timestamptz,
  confirmed_at timestamptz,
  last_synced_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE wecom_wakeup_dispatches IS '企微沉默唤醒按员工与分组拆分的企业群发派发子任务表';
COMMENT ON COLUMN wecom_wakeup_dispatches.id IS '派发子任务唯一 ID（wwdisp_ 前缀）';
COMMENT ON COLUMN wecom_wakeup_dispatches.tenant_id IS '归属租户 ID（逻辑外键）';
COMMENT ON COLUMN wecom_wakeup_dispatches.campaign_id IS '所属唤醒方案 ID（逻辑外键）';
COMMENT ON COLUMN wecom_wakeup_dispatches.connection_id IS '所属企微连接 ID（逻辑外键）';
COMMENT ON COLUMN wecom_wakeup_dispatches.group_key IS '所属话术分组键';
COMMENT ON COLUMN wecom_wakeup_dispatches.wecom_userid IS '执行跟进员工企微 userid';
COMMENT ON COLUMN wecom_wakeup_dispatches.staff_name IS '执行员工姓名快照';
COMMENT ON COLUMN wecom_wakeup_dispatches.wecom_msgid IS '企微官方 add_msg_template 返回的 msgid';
COMMENT ON COLUMN wecom_wakeup_dispatches.claim_id IS '外部操作回执暂存箱确定性幂等标识';
COMMENT ON COLUMN wecom_wakeup_dispatches.target_count IS '本子任务覆盖客户人数';
COMMENT ON COLUMN wecom_wakeup_dispatches.dispatch_status IS '派发状态：PENDING / DISPATCHED / CONFIRMED / PARTIAL_REJECTED / FAILED / UNKNOWN / STAFF_RESIGNED';
COMMENT ON COLUMN wecom_wakeup_dispatches.sent_count IS '官方回执已送达人数';
COMMENT ON COLUMN wecom_wakeup_dispatches.rejected_count IS '官方回执拒发人数';
COMMENT ON COLUMN wecom_wakeup_dispatches.last_nudged_at IS '最近一次 0 积分轻催时间';
COMMENT ON COLUMN wecom_wakeup_dispatches.nudge_count IS '累计轻催次数';
COMMENT ON COLUMN wecom_wakeup_dispatches.dispatched_at IS '官方受理下发时间';
COMMENT ON COLUMN wecom_wakeup_dispatches.confirmed_at IS '员工手机端确认发送时间';
COMMENT ON COLUMN wecom_wakeup_dispatches.last_synced_at IS '最近一次官方回执同步时间';
COMMENT ON COLUMN wecom_wakeup_dispatches.created_at IS '创建时间';
COMMENT ON COLUMN wecom_wakeup_dispatches.updated_at IS '更新时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_wecom_wakeup_dispatches_key
  ON wecom_wakeup_dispatches (tenant_id, campaign_id, group_key, wecom_userid);

CREATE INDEX IF NOT EXISTS idx_wecom_wakeup_dispatches_poll_active
  ON wecom_wakeup_dispatches (dispatch_status, last_synced_at)
  WHERE dispatch_status IN ('PENDING', 'DISPATCHED');

-- 5) 沉默唤醒逐客互斥归组与频控明细表
CREATE TABLE IF NOT EXISTS wecom_wakeup_recipients (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  campaign_id text NOT NULL,
  dispatch_id text NOT NULL,
  group_key text NOT NULL,
  lead_id text NOT NULL,
  external_userid text NOT NULL,
  wecom_userid text NOT NULL,
  sent_month_key text NOT NULL,
  sent_date_key text NOT NULL,
  receipt_status text NOT NULL DEFAULT 'QUEUED',
  reject_reason_text text,
  touched_at timestamptz NOT NULL,
  replied_within_72h boolean NOT NULL DEFAULT false,
  progressed_within_72h boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE wecom_wakeup_recipients IS '企微沉默唤醒逐客互斥归组、东八区防骚扰频控与 72h 归因明细表';
COMMENT ON COLUMN wecom_wakeup_recipients.id IS '接收人明细唯一 ID（wwrcpt_ 前缀）';
COMMENT ON COLUMN wecom_wakeup_recipients.tenant_id IS '归属租户 ID（逻辑外键）';
COMMENT ON COLUMN wecom_wakeup_recipients.campaign_id IS '所属唤醒方案 ID（逻辑外键）';
COMMENT ON COLUMN wecom_wakeup_recipients.dispatch_id IS '所属派发子任务 ID（逻辑外键）';
COMMENT ON COLUMN wecom_wakeup_recipients.group_key IS '归属话术分组键';
COMMENT ON COLUMN wecom_wakeup_recipients.lead_id IS '关联 944 统一线索 ID（逻辑外键）';
COMMENT ON COLUMN wecom_wakeup_recipients.external_userid IS '企微外部联系人 external_userid';
COMMENT ON COLUMN wecom_wakeup_recipients.wecom_userid IS '负责发送的企微员工 userid';
COMMENT ON COLUMN wecom_wakeup_recipients.sent_month_key IS '东八区触达月份键 YYYY-MM';
COMMENT ON COLUMN wecom_wakeup_recipients.sent_date_key IS '东八区触达日期键 YYYY-MM-DD';
COMMENT ON COLUMN wecom_wakeup_recipients.receipt_status IS '回执状态：QUEUED / DELIVERED / REJECTED_MONTHLY_LIMIT / REJECTED_DAILY_LIMIT / REJECTED_NOT_FRIEND / FAILED';
COMMENT ON COLUMN wecom_wakeup_recipients.reject_reason_text IS '官方拒发中文原因说明';
COMMENT ON COLUMN wecom_wakeup_recipients.touched_at IS '触达时间戳（用于东八区日/月/跨月 3 天冷却窗计算）';
COMMENT ON COLUMN wecom_wakeup_recipients.replied_within_72h IS '送达后 72 小时内是否回聊';
COMMENT ON COLUMN wecom_wakeup_recipients.progressed_within_72h IS '送达后 72 小时内 944 线索阶段是否前移';
COMMENT ON COLUMN wecom_wakeup_recipients.created_at IS '创建时间';
COMMENT ON COLUMN wecom_wakeup_recipients.updated_at IS '更新时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_wecom_wakeup_recipients_camp_ext
  ON wecom_wakeup_recipients (tenant_id, campaign_id, external_userid);

CREATE INDEX IF NOT EXISTS idx_wecom_wakeup_recipients_freq
  ON wecom_wakeup_recipients (tenant_id, external_userid, touched_at DESC)
  WHERE receipt_status IN ('QUEUED', 'DELIVERED');

CREATE INDEX IF NOT EXISTS idx_wecom_wakeup_recipients_dispatch
  ON wecom_wakeup_recipients (tenant_id, dispatch_id);

CREATE INDEX IF NOT EXISTS idx_wecom_wakeup_recipients_72h
  ON wecom_wakeup_recipients (tenant_id, lead_id, touched_at);

-- 6) 合规朋友圈养熟排期与回执表
CREATE TABLE IF NOT EXISTS wecom_moments_tasks (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  connection_id text NOT NULL,
  store_id text,
  batch_key text,
  trigger_source text NOT NULL DEFAULT 'MANUAL',
  rhythm text NOT NULL DEFAULT 'DAILY_LIFE',
  scheduled_date text NOT NULL,
  dispatched_date_key text,
  content_text text NOT NULL,
  asset_ids_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  target_wecom_user_ids_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  visible_tag_ids_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  compliance_status text NOT NULL DEFAULT 'PASS',
  compliance_summary text,
  status text NOT NULL DEFAULT 'DRAFT',
  approval_id text,
  claim_id text,
  wecom_job_id text,
  wecom_moment_id text,
  quota_consumed boolean NOT NULL DEFAULT false,
  quota_month_key text,
  total_staff_count integer NOT NULL DEFAULT 0,
  published_staff_count integer NOT NULL DEFAULT 0,
  visible_customer_count integer NOT NULL DEFAULT 0,
  staff_results_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  dispatched_at timestamptz,
  last_receipt_synced_at timestamptz,
  created_by_user_id text,
  approved_by_user_id text,
  idempotency_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE wecom_moments_tasks IS '企微合规朋友圈养熟周排期与员工发表回执表（按员工东八区实际下发日限 3 条）';
COMMENT ON COLUMN wecom_moments_tasks.id IS '朋友圈任务唯一 ID（wmom_ 前缀）';
COMMENT ON COLUMN wecom_moments_tasks.tenant_id IS '归属租户 ID（逻辑外键）';
COMMENT ON COLUMN wecom_moments_tasks.connection_id IS '所属企微连接 ID（逻辑外键）';
COMMENT ON COLUMN wecom_moments_tasks.store_id IS '归属门店 ID（逻辑外键）';
COMMENT ON COLUMN wecom_moments_tasks.batch_key IS '同批周排期批次标识';
COMMENT ON COLUMN wecom_moments_tasks.trigger_source IS '触发来源：MANUAL / ROUTINE / WORKBENCH';
COMMENT ON COLUMN wecom_moments_tasks.rhythm IS '内容节律：DAILY_LIFE-门店日常 / CASE_QA-案例答疑 / LIGHT_OFFER-轻量福利';
COMMENT ON COLUMN wecom_moments_tasks.scheduled_date IS '草稿排期东八区日期 YYYY-MM-DD';
COMMENT ON COLUMN wecom_moments_tasks.dispatched_date_key IS '实际审批下发东八区日期 YYYY-MM-DD（用于员工日限 3 条硬门禁）';
COMMENT ON COLUMN wecom_moments_tasks.content_text IS '朋友圈正文文案';
COMMENT ON COLUMN wecom_moments_tasks.asset_ids_json IS '关联 932 素材 ID 列表（0~9 张，下发时实时复核合规并换取企微临时媒体）';
COMMENT ON COLUMN wecom_moments_tasks.target_wecom_user_ids_json IS '目标执行员工企微 userid 列表';
COMMENT ON COLUMN wecom_moments_tasks.visible_tag_ids_json IS '可见客户企业标签 ID 列表';
COMMENT ON COLUMN wecom_moments_tasks.compliance_status IS '980 合规状态：PASS / WARN / BLOCK';
COMMENT ON COLUMN wecom_moments_tasks.compliance_summary IS '980 合规绿标摘要说明';
COMMENT ON COLUMN wecom_moments_tasks.status IS '任务状态：DRAFT / PENDING_APPROVAL / DISPATCHING / SENT / PARTIAL_FAILED / FAILED / UNKNOWN / CANCELLED';
COMMENT ON COLUMN wecom_moments_tasks.approval_id IS '关联工作台 HITL 审批单 ID（逻辑外键）';
COMMENT ON COLUMN wecom_moments_tasks.claim_id IS '外部操作回执暂存箱确定性幂等标识';
COMMENT ON COLUMN wecom_moments_tasks.wecom_job_id IS '企微官方 add_moment_task 返回的 jobid';
COMMENT ON COLUMN wecom_moments_tasks.wecom_moment_id IS '企微官方异步创建的 moment_id';
COMMENT ON COLUMN wecom_moments_tasks.quota_consumed IS '是否已占用当月朋友圈条数配额';
COMMENT ON COLUMN wecom_moments_tasks.quota_month_key IS '配额核算东八区月份键 YYYY-MM';
COMMENT ON COLUMN wecom_moments_tasks.total_staff_count IS '目标执行员工总数';
COMMENT ON COLUMN wecom_moments_tasks.published_staff_count IS '已在手机端确认发表的员工数';
COMMENT ON COLUMN wecom_moments_tasks.visible_customer_count IS '触达可见客户人数';
COMMENT ON COLUMN wecom_moments_tasks.staff_results_json IS '逐员工发表回执明细 JSON（列表查询默认投影排除）';
COMMENT ON COLUMN wecom_moments_tasks.dispatched_at IS '审批批准下发时间';
COMMENT ON COLUMN wecom_moments_tasks.last_receipt_synced_at IS '最近一次官方回执回采时间';
COMMENT ON COLUMN wecom_moments_tasks.created_by_user_id IS '创建人用户 ID（逻辑外键）';
COMMENT ON COLUMN wecom_moments_tasks.approved_by_user_id IS '审批人用户 ID（逻辑外键）';
COMMENT ON COLUMN wecom_moments_tasks.idempotency_key IS '起草请求幂等键';
COMMENT ON COLUMN wecom_moments_tasks.created_at IS '创建时间';
COMMENT ON COLUMN wecom_moments_tasks.updated_at IS '更新时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_wecom_moments_tasks_tenant_idem
  ON wecom_moments_tasks (tenant_id, idempotency_key);

CREATE INDEX IF NOT EXISTS idx_wecom_moments_tasks_quota
  ON wecom_moments_tasks (tenant_id, quota_month_key, quota_consumed);

CREATE INDEX IF NOT EXISTS idx_wecom_moments_tasks_dispatch_date
  ON wecom_moments_tasks (tenant_id, dispatched_date_key, status)
  WHERE dispatched_date_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_wecom_moments_tasks_poll_active
  ON wecom_moments_tasks (status, last_receipt_synced_at)
  WHERE status IN ('DISPATCHING', 'SENT', 'PARTIAL_FAILED');

CREATE INDEX IF NOT EXISTS idx_wecom_moments_tasks_approval
  ON wecom_moments_tasks (tenant_id, approval_id)
  WHERE approval_id IS NOT NULL;

-- 7) 私域高频未答盲区与流失抗拒点洞察表
CREATE TABLE IF NOT EXISTS wecom_feedback_insights (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  store_id text,
  kind text NOT NULL,
  cluster_fingerprint text NOT NULL,
  window_start_at timestamptz NOT NULL,
  window_end_at timestamptz NOT NULL,
  title text NOT NULL,
  hit_count integer NOT NULL DEFAULT 1,
  masked_sample_quotes_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  suggested_target text NOT NULL,
  suggested_title text NOT NULL,
  suggested_content text NOT NULL,
  status text NOT NULL DEFAULT 'PENDING',
  applied_targets_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  ignored_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE wecom_feedback_insights IS '企微私域高频未答盲区与 LOST 抗拒点聚类洞察及反哺沉淀表';
COMMENT ON COLUMN wecom_feedback_insights.id IS '洞察记录唯一 ID（wfbk_ 前缀）';
COMMENT ON COLUMN wecom_feedback_insights.tenant_id IS '归属租户 ID（逻辑外键）';
COMMENT ON COLUMN wecom_feedback_insights.store_id IS '归属门店 ID（逻辑外键，null 表示全租户汇总）';
COMMENT ON COLUMN wecom_feedback_insights.kind IS '洞察类型：KF_BLIND_SPOT-高频未答盲区 / LOST_OBJECTION-流失抗拒点';
COMMENT ON COLUMN wecom_feedback_insights.cluster_fingerprint IS '同窗口聚类去重指纹';
COMMENT ON COLUMN wecom_feedback_insights.window_start_at IS '聚类统计窗口起始时间';
COMMENT ON COLUMN wecom_feedback_insights.window_end_at IS '聚类统计窗口截止时间';
COMMENT ON COLUMN wecom_feedback_insights.title IS '聚类问题或抗拒点标题';
COMMENT ON COLUMN wecom_feedback_insights.hit_count IS '命中次数';
COMMENT ON COLUMN wecom_feedback_insights.masked_sample_quotes_json IS '已脱敏的典型客户原声摘要列表';
COMMENT ON COLUMN wecom_feedback_insights.suggested_target IS '推荐反哺去向：KB_QA / GEO_FAQ_DRAFT / VIRAL_TOPIC_DRAFT';
COMMENT ON COLUMN wecom_feedback_insights.suggested_title IS '推荐反哺标题草稿';
COMMENT ON COLUMN wecom_feedback_insights.suggested_content IS '推荐反哺正文草稿';
COMMENT ON COLUMN wecom_feedback_insights.status IS '洞察状态：PENDING / FEEDBACK_APPLIED / IGNORED';
COMMENT ON COLUMN wecom_feedback_insights.applied_targets_json IS '已反哺目标及幂等产物引用映射 JSON';
COMMENT ON COLUMN wecom_feedback_insights.ignored_at IS '标记忽略时间';
COMMENT ON COLUMN wecom_feedback_insights.created_at IS '创建时间';
COMMENT ON COLUMN wecom_feedback_insights.updated_at IS '更新时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_wecom_feedback_insights_fp
  ON wecom_feedback_insights (tenant_id, kind, cluster_fingerprint, window_end_at);

CREATE INDEX IF NOT EXISTS idx_wecom_feedback_insights_list
  ON wecom_feedback_insights (tenant_id, status, hit_count DESC);

-- 8) 底层纵深防线：6 张新表全部启用 ENABLE / FORCE ROW LEVEL SECURITY
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'wecom_contact_sync_runs',
    'wecom_wakeup_campaigns',
    'wecom_wakeup_dispatches',
    'wecom_wakeup_recipients',
    'wecom_moments_tasks',
    'wecom_feedback_insights'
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
