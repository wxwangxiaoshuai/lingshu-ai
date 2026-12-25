-- Feature 927：企微聊天侧边栏 AI 销冠副驾驶与客户群轻运营闭环
-- 严格遵守零物理外键、全中文 COMMENT 与 10 张新增表 FORCE RLS（含 app.is_platform_admin 放行）

-- =====================================================================
-- 1. 既有表最小增量列与索引
-- =====================================================================

ALTER TABLE wecom_connections
  ADD COLUMN IF NOT EXISTS sidebar_domain text,
  ADD COLUMN IF NOT EXISTS sidebar_domain_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS sidebar_allow_all_active_members boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS sidebar_revocation_epoch integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS auto_group_health_enabled boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN wecom_connections.sidebar_domain IS '老板配置的企微侧边栏自有已备案子域名';
COMMENT ON COLUMN wecom_connections.sidebar_domain_verified_at IS '最近一次侧边栏域名校验文件连通性体检通过时间';
COMMENT ON COLUMN wecom_connections.sidebar_allow_all_active_members IS '是否允许企业全部在职成员免绑灵枢账号即开即用侧边栏';
COMMENT ON COLUMN wecom_connections.sidebar_revocation_epoch IS '侧边栏受限会话 O(1) 全局驱逐纪元号';
COMMENT ON COLUMN wecom_connections.auto_group_health_enabled IS '是否开启 946 每日 0 积分社群健康与满员巡检';

ALTER TABLE wecom_members
  ADD COLUMN IF NOT EXISTS last_picked_store_id text;

COMMENT ON COLUMN wecom_members.last_picked_store_id IS '多店未分店成员首次为未入池老客建档时选择的默认门店（仅作 UX 预填）';

ALTER TABLE wecom_contact_identities
  ADD COLUMN IF NOT EXISTS follow_wecom_userids_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS is_friend boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN wecom_contact_identities.follow_wecom_userids_json IS '多销售共客跟进人企微 UserID 去重集合';
COMMENT ON COLUMN wecom_contact_identities.is_friend IS '是否已加企业员工微信好友（隔离仅入群未加微成员）';

-- 历史数据回填：已有 contact_external_userid 的存量好友补齐 is_friend 与多跟进人数组
UPDATE wecom_contact_identities
SET
  is_friend = true,
  follow_wecom_userids_json = CASE
    WHEN follow_wecom_userid IS NOT NULL AND follow_wecom_userid <> '' AND jsonb_array_length(follow_wecom_userids_json) = 0
      THEN jsonb_build_array(follow_wecom_userid)
    ELSE follow_wecom_userids_json
  END
WHERE contact_external_userid IS NOT NULL
  AND is_deleted_by_customer = false
  AND is_friend = false;

ALTER TABLE wecom_channel_entries
  ADD COLUMN IF NOT EXISTS group_chat_ids_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS auto_create_room boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS room_base_name text,
  ADD COLUMN IF NOT EXISTS room_base_id integer;

COMMENT ON COLUMN wecom_channel_entries.group_chat_ids_json IS 'GROUP_JOIN_WAY 客户群活码关联的 1~5 个企微客户群 chat_id 列表';
COMMENT ON COLUMN wecom_channel_entries.auto_create_room IS '客户群满 200 人时是否由企微自动建新群';
COMMENT ON COLUMN wecom_channel_entries.room_base_name IS '企微自动建新群时的群名前缀';
COMMENT ON COLUMN wecom_channel_entries.room_base_id IS '企微自动建新群时的起始编号';

ALTER TABLE wecom_feedback_insights
  ADD COLUMN IF NOT EXISTS submitted_by_wecom_member_id text,
  ADD COLUMN IF NOT EXISTS submitted_by_name text;

COMMENT ON COLUMN wecom_feedback_insights.submitted_by_wecom_member_id IS '侧边栏提交好问答候选时的企微成员逻辑外键';
COMMENT ON COLUMN wecom_feedback_insights.submitted_by_name IS '侧边栏提交好问答候选时的推荐人可读姓名';

CREATE INDEX IF NOT EXISTS idx_wecom_feedback_pending_sidebar
  ON wecom_feedback_insights (tenant_id, created_at DESC)
  WHERE kind = 'SIDEBAR_QA_CANDIDATE' AND status = 'PENDING';

ALTER TABLE lead_activities
  ADD COLUMN IF NOT EXISTS idempotency_key text;

COMMENT ON COLUMN lead_activities.idempotency_key IS '移动端弱网重试防重幂等键（侧边栏推进与撤回写入）';

CREATE UNIQUE INDEX IF NOT EXISTS uq_lead_activities_tenant_idem
  ON lead_activities (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- =====================================================================
-- 2. 新增 10 张业务表（零物理外键）
-- =====================================================================

CREATE TABLE IF NOT EXISTS wecom_domain_verifications (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  connection_id text NOT NULL,
  file_name text NOT NULL,
  file_content text NOT NULL,
  uploaded_by_user_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE wecom_domain_verifications IS '企微侧边栏自有域名 WW_verify_*.txt 校验文件托管表';
COMMENT ON COLUMN wecom_domain_verifications.id IS '校验文件记录主键（wdv_*）';
COMMENT ON COLUMN wecom_domain_verifications.tenant_id IS '归属租户 ID';
COMMENT ON COLUMN wecom_domain_verifications.connection_id IS '归属企微连接逻辑外键';
COMMENT ON COLUMN wecom_domain_verifications.file_name IS '企微校验文件名（全局唯一，防止跨租户覆盖）';
COMMENT ON COLUMN wecom_domain_verifications.file_content IS '校验文件纯文本内容（<=1KB）';
COMMENT ON COLUMN wecom_domain_verifications.uploaded_by_user_id IS '上传人用户 ID（限老板）';

CREATE UNIQUE INDEX IF NOT EXISTS uq_wecom_domain_verify_filename_global
  ON wecom_domain_verifications (file_name);
CREATE UNIQUE INDEX IF NOT EXISTS uq_wecom_domain_verify_tenant_conn
  ON wecom_domain_verifications (tenant_id, connection_id);

CREATE TABLE IF NOT EXISTS wecom_sidebar_ai_usage_monthly (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  month_key text NOT NULL,
  used_count integer NOT NULL DEFAULT 0,
  reply_count integer NOT NULL DEFAULT 0,
  polish_count integer NOT NULL DEFAULT 0,
  note_count integer NOT NULL DEFAULT 0,
  notified_80_at timestamptz,
  notified_100_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE wecom_sidebar_ai_usage_monthly IS 'LITE 套餐侧边栏 AI 助手月度共享体验次数账本与 PLG 触达标记';
COMMENT ON COLUMN wecom_sidebar_ai_usage_monthly.id IS '月度用量记录主键（wsau_*）';
COMMENT ON COLUMN wecom_sidebar_ai_usage_monthly.tenant_id IS '归属租户 ID';
COMMENT ON COLUMN wecom_sidebar_ai_usage_monthly.month_key IS '东八区自然月键 YYYY-MM';
COMMENT ON COLUMN wecom_sidebar_ai_usage_monthly.used_count IS '本月已消耗总次数（帮回+改写+帮记）';
COMMENT ON COLUMN wecom_sidebar_ai_usage_monthly.reply_count IS '本月 AI 帮回消耗次数';
COMMENT ON COLUMN wecom_sidebar_ai_usage_monthly.polish_count IS '本月 AI 改写体检消耗次数';
COMMENT ON COLUMN wecom_sidebar_ai_usage_monthly.note_count IS '本月 AI 帮记消耗次数';
COMMENT ON COLUMN wecom_sidebar_ai_usage_monthly.notified_80_at IS '80% 老板战报触达时间';
COMMENT ON COLUMN wecom_sidebar_ai_usage_monthly.notified_100_at IS '100% 耗尽老板战报触达时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_wecom_sidebar_ai_usage_tenant_month
  ON wecom_sidebar_ai_usage_monthly (tenant_id, month_key);

CREATE TABLE IF NOT EXISTS wecom_sidebar_events (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  store_id text,
  wecom_member_id text NOT NULL,
  member_name text NOT NULL,
  event_kind text NOT NULL,
  capsule_key text,
  lead_id text,
  lead_activity_id text,
  deal_amount_cents bigint,
  reverted_at timestamptz,
  event_date_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE wecom_sidebar_events IS '企微侧边栏采纳与成交助攻事件明细表（180 天滚动保留）';
COMMENT ON COLUMN wecom_sidebar_events.id IS '侧边栏事件主键（wsev_*）';
COMMENT ON COLUMN wecom_sidebar_events.tenant_id IS '归属租户 ID';
COMMENT ON COLUMN wecom_sidebar_events.store_id IS '归属门店逻辑外键（未分店或全租户可空）';
COMMENT ON COLUMN wecom_sidebar_events.wecom_member_id IS '操作企微成员逻辑外键';
COMMENT ON COLUMN wecom_sidebar_events.member_name IS '操作成员可读姓名快照';
COMMENT ON COLUMN wecom_sidebar_events.event_kind IS '事件类型（BRIEF_VIEW/AI_REPLY_ADOPTED/AI_POLISH_ADOPTED/ASSET_SENT/BRAND_CARD_SENT/CRM_PROGRESS）';
COMMENT ON COLUMN wecom_sidebar_events.capsule_key IS '采纳的快捷胶囊键（高采纳 Top 5 统计）';
COMMENT ON COLUMN wecom_sidebar_events.lead_id IS '关联线索逻辑外键';
COMMENT ON COLUMN wecom_sidebar_events.lead_activity_id IS '关联线索推进活动逻辑外键（5 分钟撤回冲销依据）';
COMMENT ON COLUMN wecom_sidebar_events.deal_amount_cents IS '本次推进记录的成交金额（整数分）';
COMMENT ON COLUMN wecom_sidebar_events.reverted_at IS '5 分钟内被销售撤回的时间（非空则从助攻统计剔除）';
COMMENT ON COLUMN wecom_sidebar_events.event_date_key IS '东八区自然日键 YYYY-MM-DD';

CREATE INDEX IF NOT EXISTS idx_wecom_sidebar_events_analytics
  ON wecom_sidebar_events (tenant_id, store_id, event_date_key, event_kind, capsule_key);
CREATE INDEX IF NOT EXISTS idx_wecom_sidebar_events_member_day
  ON wecom_sidebar_events (tenant_id, wecom_member_id, event_date_key);
CREATE INDEX IF NOT EXISTS idx_wecom_sidebar_events_activity
  ON wecom_sidebar_events (tenant_id, lead_activity_id)
  WHERE lead_activity_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS wecom_groups (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  connection_id text NOT NULL,
  chat_id text NOT NULL,
  name text NOT NULL DEFAULT '未命名客户群',
  store_id text,
  owner_wecom_userid text NOT NULL,
  owner_name text NOT NULL DEFAULT '',
  official_status integer NOT NULL DEFAULT 0,
  member_count integer NOT NULL DEFAULT 0,
  external_member_count integer NOT NULL DEFAULT 0,
  joins_7d_count integer NOT NULL DEFAULT 0,
  leaves_7d_count integer NOT NULL DEFAULT 0,
  last_broadcast_at timestamptz,
  health_status text NOT NULL DEFAULT 'HEALTHY',
  last_synced_at timestamptz,
  dismissed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE wecom_groups IS '企微客户群快照与健康度状态表';
COMMENT ON COLUMN wecom_groups.id IS '客户群记录主键（wgrp_*）';
COMMENT ON COLUMN wecom_groups.tenant_id IS '归属租户 ID';
COMMENT ON COLUMN wecom_groups.connection_id IS '归属企微连接逻辑外键';
COMMENT ON COLUMN wecom_groups.chat_id IS '企微官方客户群 chat_id';
COMMENT ON COLUMN wecom_groups.name IS '客户群名称';
COMMENT ON COLUMN wecom_groups.store_id IS '归属门店逻辑外键';
COMMENT ON COLUMN wecom_groups.owner_wecom_userid IS '当前群主企微 UserID';
COMMENT ON COLUMN wecom_groups.owner_name IS '当前群主可读姓名';
COMMENT ON COLUMN wecom_groups.official_status IS '企微官方群状态（0正常/1群主离职/2继承中/3已继承）';
COMMENT ON COLUMN wecom_groups.member_count IS '群当前总人数';
COMMENT ON COLUMN wecom_groups.external_member_count IS '群当前外部客户人数';
COMMENT ON COLUMN wecom_groups.joins_7d_count IS '近 7 天新入群外部成员数';
COMMENT ON COLUMN wecom_groups.leaves_7d_count IS '近 7 天退群外部成员数';
COMMENT ON COLUMN wecom_groups.last_broadcast_at IS '最近一次客户群精准群发触达时间';
COMMENT ON COLUMN wecom_groups.health_status IS '群健康状态（HEALTHY/NEAR_FULL/URGENT_ROTATE/DORMANT）';
COMMENT ON COLUMN wecom_groups.last_synced_at IS '最近一次详情同步时间';
COMMENT ON COLUMN wecom_groups.dismissed_at IS '群解散时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_wecom_groups_conn_chat
  ON wecom_groups (tenant_id, connection_id, chat_id);
CREATE INDEX IF NOT EXISTS idx_wecom_groups_tenant_store_status
  ON wecom_groups (tenant_id, store_id, official_status);
CREATE INDEX IF NOT EXISTS idx_wecom_groups_tenant_owner
  ON wecom_groups (tenant_id, owner_wecom_userid);

CREATE TABLE IF NOT EXISTS wecom_group_members (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  group_id text NOT NULL,
  chat_id text NOT NULL,
  member_type integer NOT NULL,
  member_user_id text NOT NULL,
  unionid text,
  nickname text NOT NULL DEFAULT '群成员',
  join_scene integer,
  join_time timestamptz NOT NULL,
  state_code text,
  left_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE wecom_group_members IS '企微客户群成员快照表（支撑群回调 diff 归因与高意向名单交集查询）';
COMMENT ON COLUMN wecom_group_members.id IS '群成员记录主键（wgmb_*）';
COMMENT ON COLUMN wecom_group_members.tenant_id IS '归属租户 ID';
COMMENT ON COLUMN wecom_group_members.group_id IS '归属客户群逻辑外键';
COMMENT ON COLUMN wecom_group_members.chat_id IS '企微官方客户群 chat_id';
COMMENT ON COLUMN wecom_group_members.member_type IS '成员类型（1企业成员/2外部联系人）';
COMMENT ON COLUMN wecom_group_members.member_user_id IS '企业成员 userid 或外部联系人 external_userid';
COMMENT ON COLUMN wecom_group_members.unionid IS '外部微信 unionid';
COMMENT ON COLUMN wecom_group_members.nickname IS '群内昵称快照';
COMMENT ON COLUMN wecom_group_members.join_scene IS '入群方式（1直接邀请/2邀请链接/3扫码入群）';
COMMENT ON COLUMN wecom_group_members.join_time IS '入群时间';
COMMENT ON COLUMN wecom_group_members.state_code IS '群活码归因 state 参数';
COMMENT ON COLUMN wecom_group_members.left_at IS '退群时间（重入时置 NULL）';

CREATE UNIQUE INDEX IF NOT EXISTS uq_wecom_group_members_group_user
  ON wecom_group_members (tenant_id, group_id, member_user_id);
CREATE INDEX IF NOT EXISTS idx_wecom_group_members_active_chat
  ON wecom_group_members (tenant_id, chat_id)
  WHERE left_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_wecom_group_members_active_user
  ON wecom_group_members (tenant_id, member_user_id)
  WHERE left_at IS NULL;

CREATE TABLE IF NOT EXISTS wecom_group_welcome_templates (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  connection_id text NOT NULL,
  store_id text,
  name text NOT NULL,
  wecom_template_id text,
  content_text text NOT NULL,
  attachment_json jsonb,
  compliance_status text NOT NULL DEFAULT 'PASS',
  last_notified_at timestamptz,
  created_by_user_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE wecom_group_welcome_templates IS '企微客户群入群欢迎语素材库映射表';
COMMENT ON COLUMN wecom_group_welcome_templates.id IS '入群欢迎语模板主键（wgwt_*）';
COMMENT ON COLUMN wecom_group_welcome_templates.tenant_id IS '归属租户 ID';
COMMENT ON COLUMN wecom_group_welcome_templates.connection_id IS '归属企微连接逻辑外键';
COMMENT ON COLUMN wecom_group_welcome_templates.store_id IS '归属门店逻辑外键（全店通用可空）';
COMMENT ON COLUMN wecom_group_welcome_templates.name IS '模板名称';
COMMENT ON COLUMN wecom_group_welcome_templates.wecom_template_id IS '企微官方入群欢迎语 template_id';
COMMENT ON COLUMN wecom_group_welcome_templates.content_text IS '欢迎语正文（经 980 过审）';
COMMENT ON COLUMN wecom_group_welcome_templates.attachment_json IS '可选配图素材或门店名片附件配置';
COMMENT ON COLUMN wecom_group_welcome_templates.compliance_status IS '合规检查状态';
COMMENT ON COLUMN wecom_group_welcome_templates.last_notified_at IS '最近一次通知群主启用时间';
COMMENT ON COLUMN wecom_group_welcome_templates.created_by_user_id IS '创建人用户 ID';

CREATE INDEX IF NOT EXISTS idx_wecom_gw_templates_tenant_conn_store
  ON wecom_group_welcome_templates (tenant_id, connection_id, store_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_wecom_gw_templates_wecom_id
  ON wecom_group_welcome_templates (tenant_id, connection_id, wecom_template_id)
  WHERE wecom_template_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS wecom_group_broadcasts (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  connection_id text NOT NULL,
  store_id text,
  title text NOT NULL,
  trigger_source text NOT NULL DEFAULT 'MANUAL',
  content_text text NOT NULL,
  asset_ids_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  target_chat_ids_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  skipped_summary_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  compliance_status text NOT NULL DEFAULT 'PASS',
  status text NOT NULL DEFAULT 'PENDING_APPROVAL',
  approval_id text,
  quota_consumed boolean NOT NULL DEFAULT false,
  quota_month_key text,
  total_group_count integer NOT NULL DEFAULT 0,
  delivered_group_count integer NOT NULL DEFAULT 0,
  failed_group_count integer NOT NULL DEFAULT 0,
  total_owner_count integer NOT NULL DEFAULT 0,
  confirmed_owner_count integer NOT NULL DEFAULT 0,
  dispatched_at timestamptz,
  last_receipt_synced_at timestamptz,
  created_by_user_id text,
  approved_by_user_id text,
  idempotency_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE wecom_group_broadcasts IS '企微客户群精准合规群发主单与月配额账本表';
COMMENT ON COLUMN wecom_group_broadcasts.id IS '群发主单主键（wgb_*）';
COMMENT ON COLUMN wecom_group_broadcasts.tenant_id IS '归属租户 ID';
COMMENT ON COLUMN wecom_group_broadcasts.connection_id IS '归属企微连接逻辑外键';
COMMENT ON COLUMN wecom_group_broadcasts.store_id IS '归属门店逻辑外键';
COMMENT ON COLUMN wecom_group_broadcasts.title IS '群发主题标题';
COMMENT ON COLUMN wecom_group_broadcasts.trigger_source IS '发起入口（MANUAL/WORKBENCH）';
COMMENT ON COLUMN wecom_group_broadcasts.content_text IS '群发文案正文（100% 过 980）';
COMMENT ON COLUMN wecom_group_broadcasts.asset_ids_json IS '关联 932 实拍素材 ID 数组';
COMMENT ON COLUMN wecom_group_broadcasts.target_chat_ids_json IS '选定的目标客户群 chat_id 列表';
COMMENT ON COLUMN wecom_group_broadcasts.skipped_summary_json IS '起草与审批阶段自动剔除群原因计数';
COMMENT ON COLUMN wecom_group_broadcasts.compliance_status IS '合规闸门结论';
COMMENT ON COLUMN wecom_group_broadcasts.status IS '主单状态（DRAFT/PENDING_APPROVAL/DISPATCHING/SENT/COMPLETED/PARTIAL_FAILED/FAILED/CANCELLED）';
COMMENT ON COLUMN wecom_group_broadcasts.approval_id IS '关联总管家 HITL 审批单逻辑外键';
COMMENT ON COLUMN wecom_group_broadcasts.quota_consumed IS '是否已占用当月套餐群发配额';
COMMENT ON COLUMN wecom_group_broadcasts.quota_month_key IS '配额占用归属月份 YYYY-MM';
COMMENT ON COLUMN wecom_group_broadcasts.idempotency_key IS '创建幂等键';

CREATE UNIQUE INDEX IF NOT EXISTS uq_wecom_gb_tenant_idem
  ON wecom_group_broadcasts (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS idx_wecom_gb_quota
  ON wecom_group_broadcasts (tenant_id, quota_month_key, quota_consumed);
CREATE INDEX IF NOT EXISTS idx_wecom_gb_status_created
  ON wecom_group_broadcasts (tenant_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_wecom_gb_approval
  ON wecom_group_broadcasts (tenant_id, approval_id)
  WHERE approval_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS wecom_group_broadcast_dispatches (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  broadcast_id text NOT NULL,
  connection_id text NOT NULL,
  owner_wecom_userid text NOT NULL,
  owner_name text NOT NULL,
  batch_index integer NOT NULL DEFAULT 0,
  chat_ids_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  claim_id text NOT NULL,
  wecom_msgid text,
  dispatch_status text NOT NULL DEFAULT 'PENDING',
  sent_group_count integer NOT NULL DEFAULT 0,
  failed_group_count integer NOT NULL DEFAULT 0,
  last_nudged_at timestamptz,
  nudge_count integer NOT NULL DEFAULT 0,
  dispatched_at timestamptz,
  confirmed_at timestamptz,
  last_synced_at timestamptz,
  resolution_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_wecom_gb_dispatches_dispatched_at
    CHECK (dispatch_status <> 'DISPATCHED' OR dispatched_at IS NOT NULL)
);

COMMENT ON TABLE wecom_group_broadcast_dispatches IS '企微客户群精准群发按群主每批 <=200 群派发单表';
COMMENT ON COLUMN wecom_group_broadcast_dispatches.id IS '群发派发单主键（wgbd_*）';
COMMENT ON COLUMN wecom_group_broadcast_dispatches.tenant_id IS '归属租户 ID';
COMMENT ON COLUMN wecom_group_broadcast_dispatches.broadcast_id IS '所属群发主单逻辑外键';
COMMENT ON COLUMN wecom_group_broadcast_dispatches.connection_id IS '归属企微连接逻辑外键';
COMMENT ON COLUMN wecom_group_broadcast_dispatches.owner_wecom_userid IS '该批目标群对应的群主企微 UserID';
COMMENT ON COLUMN wecom_group_broadcast_dispatches.owner_name IS '群主可读姓名';
COMMENT ON COLUMN wecom_group_broadcast_dispatches.batch_index IS '同一群主下的分批序号（每批最多 200 个 chat_id）';
COMMENT ON COLUMN wecom_group_broadcast_dispatches.chat_ids_json IS '本批显式提交的 chat_id_list';
COMMENT ON COLUMN wecom_group_broadcast_dispatches.claim_id IS '24h 外部回执暂存箱认领标识';
COMMENT ON COLUMN wecom_group_broadcast_dispatches.wecom_msgid IS '企微 add_msg_template 返回的 msgid';
COMMENT ON COLUMN wecom_group_broadcast_dispatches.dispatch_status IS '批次状态（PENDING/DISPATCHED/CONFIRMED/PARTIAL_FAILED/FAILED/UNKNOWN）';
COMMENT ON COLUMN wecom_group_broadcast_dispatches.dispatched_at IS '企微受理进入 DISPATCHED 的时间（驱动 72h 回执截断窗口）';
COMMENT ON COLUMN wecom_group_broadcast_dispatches.resolution_note IS '952 异常人工裁决备注';

CREATE UNIQUE INDEX IF NOT EXISTS uq_wecom_gb_dispatches_owner_batch
  ON wecom_group_broadcast_dispatches (tenant_id, broadcast_id, owner_wecom_userid, batch_index);
CREATE INDEX IF NOT EXISTS idx_wecom_gb_dispatches_pending
  ON wecom_group_broadcast_dispatches (id)
  WHERE dispatch_status = 'PENDING';
CREATE INDEX IF NOT EXISTS idx_wecom_gb_dispatches_dispatched_poll
  ON wecom_group_broadcast_dispatches (dispatched_at, id)
  WHERE dispatch_status = 'DISPATCHED';
CREATE INDEX IF NOT EXISTS idx_wecom_gb_dispatches_bcast
  ON wecom_group_broadcast_dispatches (tenant_id, broadcast_id);

CREATE TABLE IF NOT EXISTS wecom_group_broadcast_targets (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  broadcast_id text NOT NULL,
  dispatch_id text NOT NULL,
  chat_id text NOT NULL,
  group_name text NOT NULL,
  owner_wecom_userid text NOT NULL,
  sent_date_key text NOT NULL,
  receipt_status text NOT NULL DEFAULT 'QUEUED',
  reject_reason_text text,
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE wecom_group_broadcast_targets IS '企微客户群精准群发单群回执与每群每日 1 次硬上限唯一锁表';
COMMENT ON COLUMN wecom_group_broadcast_targets.id IS '目标群回执主键（wgbt_*）';
COMMENT ON COLUMN wecom_group_broadcast_targets.tenant_id IS '归属租户 ID';
COMMENT ON COLUMN wecom_group_broadcast_targets.broadcast_id IS '所属群发主单逻辑外键';
COMMENT ON COLUMN wecom_group_broadcast_targets.dispatch_id IS '所属群主派发单逻辑外键';
COMMENT ON COLUMN wecom_group_broadcast_targets.chat_id IS '目标客户群 chat_id';
COMMENT ON COLUMN wecom_group_broadcast_targets.group_name IS '目标客户群可读名称快照';
COMMENT ON COLUMN wecom_group_broadcast_targets.owner_wecom_userid IS '目标群主企微 UserID';
COMMENT ON COLUMN wecom_group_broadcast_targets.sent_date_key IS '东八区发送自然日键 YYYY-MM-DD';
COMMENT ON COLUMN wecom_group_broadcast_targets.receipt_status IS '单群回执状态（QUEUED/DELIVERED/REJECTED_DAILY_LIMIT/FAILED）';
COMMENT ON COLUMN wecom_group_broadcast_targets.reject_reason_text IS '企微拒收原因说明';
COMMENT ON COLUMN wecom_group_broadcast_targets.sent_at IS '企微确认送达时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_wecom_gb_targets_bcast_chat
  ON wecom_group_broadcast_targets (tenant_id, broadcast_id, chat_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_wecom_gb_targets_daily_cap
  ON wecom_group_broadcast_targets (tenant_id, chat_id, sent_date_key)
  WHERE receipt_status IN ('QUEUED', 'DELIVERED', 'REJECTED_DAILY_LIMIT');
CREATE INDEX IF NOT EXISTS idx_wecom_gb_targets_dispatch
  ON wecom_group_broadcast_targets (tenant_id, dispatch_id);

CREATE TABLE IF NOT EXISTS wecom_group_owner_daily_stats (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  connection_id text NOT NULL,
  owner_wecom_userid text NOT NULL,
  stat_date_key text NOT NULL,
  chat_total integer NOT NULL DEFAULT 0,
  chat_has_msg integer NOT NULL DEFAULT 0,
  new_chat_cnt integer NOT NULL DEFAULT 0,
  new_member_cnt integer NOT NULL DEFAULT 0,
  member_total integer NOT NULL DEFAULT 0,
  member_has_msg integer NOT NULL DEFAULT 0,
  msg_total integer NOT NULL DEFAULT 0,
  synced_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE wecom_group_owner_daily_stats IS '企微官方 groupchat/statistic 群主级自然日统计表';
COMMENT ON COLUMN wecom_group_owner_daily_stats.id IS '群主日统计主键（wgds_*）';
COMMENT ON COLUMN wecom_group_owner_daily_stats.tenant_id IS '归属租户 ID';
COMMENT ON COLUMN wecom_group_owner_daily_stats.connection_id IS '归属企微连接逻辑外键';
COMMENT ON COLUMN wecom_group_owner_daily_stats.owner_wecom_userid IS '群主企微 UserID';
COMMENT ON COLUMN wecom_group_owner_daily_stats.stat_date_key IS '统计自然日 YYYY-MM-DD';
COMMENT ON COLUMN wecom_group_owner_daily_stats.chat_total IS '群主名下客户群总数';
COMMENT ON COLUMN wecom_group_owner_daily_stats.chat_has_msg IS '当日发过消息的客户群数';
COMMENT ON COLUMN wecom_group_owner_daily_stats.new_chat_cnt IS '当日新增客户群数';
COMMENT ON COLUMN wecom_group_owner_daily_stats.new_member_cnt IS '当日新增群成员数';
COMMENT ON COLUMN wecom_group_owner_daily_stats.member_total IS '群成员总数';
COMMENT ON COLUMN wecom_group_owner_daily_stats.member_has_msg IS '当日发过消息的群成员数';
COMMENT ON COLUMN wecom_group_owner_daily_stats.msg_total IS '当日群消息总数';
COMMENT ON COLUMN wecom_group_owner_daily_stats.synced_at IS '最近同步时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_wecom_group_owner_daily_stat
  ON wecom_group_owner_daily_stats (tenant_id, connection_id, owner_wecom_userid, stat_date_key);
CREATE INDEX IF NOT EXISTS idx_wecom_group_owner_daily_stat_day
  ON wecom_group_owner_daily_stats (tenant_id, stat_date_key);

-- =====================================================================
-- 3. 多租户 FORCE RLS（复用 0061 模板，含 app.is_platform_admin 放行）
-- =====================================================================

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'wecom_domain_verifications',
    'wecom_sidebar_ai_usage_monthly',
    'wecom_sidebar_events',
    'wecom_groups',
    'wecom_group_members',
    'wecom_group_welcome_templates',
    'wecom_group_broadcasts',
    'wecom_group_broadcast_dispatches',
    'wecom_group_broadcast_targets',
    'wecom_group_owner_daily_stats'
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

-- 补齐剩余审计与统计字段中文 COMMENT ON COLUMN
COMMENT ON COLUMN wecom_domain_verifications.created_at IS '创建时间';
COMMENT ON COLUMN wecom_domain_verifications.updated_at IS '更新时间';
COMMENT ON COLUMN wecom_sidebar_ai_usage_monthly.created_at IS '创建时间';
COMMENT ON COLUMN wecom_sidebar_ai_usage_monthly.updated_at IS '更新时间';
COMMENT ON COLUMN wecom_sidebar_events.created_at IS '事件发生时间';
COMMENT ON COLUMN wecom_groups.created_at IS '创建时间';
COMMENT ON COLUMN wecom_groups.updated_at IS '更新时间';
COMMENT ON COLUMN wecom_group_members.created_at IS '创建时间';
COMMENT ON COLUMN wecom_group_members.updated_at IS '更新时间';
COMMENT ON COLUMN wecom_group_welcome_templates.created_at IS '创建时间';
COMMENT ON COLUMN wecom_group_welcome_templates.updated_at IS '更新时间';
COMMENT ON COLUMN wecom_group_broadcasts.total_group_count IS '目标客户群总数';
COMMENT ON COLUMN wecom_group_broadcasts.delivered_group_count IS '已确认触达客户群数';
COMMENT ON COLUMN wecom_group_broadcasts.failed_group_count IS '发送失败客户群数';
COMMENT ON COLUMN wecom_group_broadcasts.total_owner_count IS '涉及群主总人数';
COMMENT ON COLUMN wecom_group_broadcasts.confirmed_owner_count IS '已确认发送群主人数';
COMMENT ON COLUMN wecom_group_broadcasts.dispatched_at IS '首次下发至企微时间';
COMMENT ON COLUMN wecom_group_broadcasts.last_receipt_synced_at IS '最近一次回执同步时间';
COMMENT ON COLUMN wecom_group_broadcasts.created_by_user_id IS '创建人用户ID';
COMMENT ON COLUMN wecom_group_broadcasts.approved_by_user_id IS '审批人用户ID';
COMMENT ON COLUMN wecom_group_broadcasts.created_at IS '创建时间';
COMMENT ON COLUMN wecom_group_broadcasts.updated_at IS '更新时间';
COMMENT ON COLUMN wecom_group_broadcast_dispatches.sent_group_count IS '本批次已发送客户群数';
COMMENT ON COLUMN wecom_group_broadcast_dispatches.failed_group_count IS '本批次发送失败客户群数';
COMMENT ON COLUMN wecom_group_broadcast_dispatches.last_nudged_at IS '最近一次轻催群主时间';
COMMENT ON COLUMN wecom_group_broadcast_dispatches.nudge_count IS '累计轻催次数';
COMMENT ON COLUMN wecom_group_broadcast_dispatches.confirmed_at IS '群主确认发送时间';
COMMENT ON COLUMN wecom_group_broadcast_dispatches.last_synced_at IS '最近一次回执轮询时间';
COMMENT ON COLUMN wecom_group_broadcast_dispatches.created_at IS '创建时间';
COMMENT ON COLUMN wecom_group_broadcast_dispatches.updated_at IS '更新时间';
COMMENT ON COLUMN wecom_group_broadcast_targets.created_at IS '创建时间';
COMMENT ON COLUMN wecom_group_broadcast_targets.updated_at IS '更新时间';
COMMENT ON COLUMN wecom_group_owner_daily_stats.created_at IS '创建时间';
COMMENT ON COLUMN wecom_group_owner_daily_stats.updated_at IS '更新时间';
