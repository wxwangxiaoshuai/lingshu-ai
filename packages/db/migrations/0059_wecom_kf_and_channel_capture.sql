-- 930: 企微官方接入、活码归因与微信客服 7×24 AI 自动承接 10 张业务表
-- 约束：严禁物理外键 DDL；强制 tenant_id 与 FORCE RLS；所有表与字段均带中文 COMMENT

CREATE TABLE IF NOT EXISTS wecom_connections (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  connect_mode text NOT NULL DEFAULT 'SELF_BUILT',
  corp_id text NOT NULL,
  corp_name text NOT NULL,
  agent_id integer NOT NULL,
  encrypted_credentials text NOT NULL,
  key_version text NOT NULL,
  status text NOT NULL DEFAULT 'ACTIVE',
  probe_result_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  config_version integer NOT NULL DEFAULT 1,
  tag_policy_json jsonb NOT NULL DEFAULT '{"groupIds":[],"exclusiveGroupId":null,"overrides":[]}'::jsonb,
  welcome_template_text text NOT NULL DEFAULT '',
  custom_handoff_keywords_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  tag_sync_warning text,
  last_synced_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE wecom_connections IS '企业微信官方连接配置主表（密文托管凭证，支撑免登录回调 corpId 唯一路由）';
COMMENT ON COLUMN wecom_connections.id IS '企微连接唯一 ID（wconn_ 前缀）';
COMMENT ON COLUMN wecom_connections.tenant_id IS '归属租户 ID（逻辑外键，强租户隔离）';
COMMENT ON COLUMN wecom_connections.connect_mode IS '接入模式：SELF_BUILT-企业自建应用、TEMPLATE_AUTH-代开发扫码授权';
COMMENT ON COLUMN wecom_connections.corp_id IS '企业微信 CorpID（激活态全平台唯一）';
COMMENT ON COLUMN wecom_connections.corp_name IS '企业微信企业名称';
COMMENT ON COLUMN wecom_connections.agent_id IS '企业微信自建应用 AgentId';
COMMENT ON COLUMN wecom_connections.encrypted_credentials IS 'AES-256-GCM 密钥环信封加密后的凭证密文';
COMMENT ON COLUMN wecom_connections.key_version IS '当前凭证加密使用的主密钥版本号';
COMMENT ON COLUMN wecom_connections.status IS '连接状态：ACTIVE-已激活、DISCONNECTED-已解绑、ERROR-凭证或权限异常';
COMMENT ON COLUMN wecom_connections.probe_result_json IS '最近一次分项权限与互斥探测结果快照';
COMMENT ON COLUMN wecom_connections.config_version IS '连接与接待规则全局乐观锁版本号';
COMMENT ON COLUMN wecom_connections.tag_policy_json IS '企业授权标签组、互斥组及门店显式空覆盖策略 JSON';
COMMENT ON COLUMN wecom_connections.welcome_template_text IS '新好友 0 积分变量欢迎语模板文本';
COMMENT ON COLUMN wecom_connections.custom_handoff_keywords_json IS '企业自定义转人工关键词数组 JSON';
COMMENT ON COLUMN wecom_connections.tag_sync_warning IS '标签库同步异常提示文案';
COMMENT ON COLUMN wecom_connections.last_synced_at IS '最近一次全量同步客服、成员与标签库时间';
COMMENT ON COLUMN wecom_connections.deleted_at IS '软删除时间';
COMMENT ON COLUMN wecom_connections.created_at IS '创建时间';
COMMENT ON COLUMN wecom_connections.updated_at IS '更新时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_wecom_connections_active_corp
  ON wecom_connections (corp_id)
  WHERE status = 'ACTIVE' AND deleted_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_wecom_connections_active_tenant
  ON wecom_connections (tenant_id)
  WHERE status = 'ACTIVE' AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_wecom_connections_tenant_status
  ON wecom_connections (tenant_id, status);

CREATE TABLE IF NOT EXISTS wecom_kf_accounts (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  connection_id text NOT NULL,
  open_kfid text NOT NULL,
  name text NOT NULL,
  avatar_url text,
  default_store_id text,
  default_servicer_wecom_userid text,
  sync_cursor text,
  is_enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE wecom_kf_accounts IS '微信客服账号表（维护 sync_msg 游标与自然流量默认门店/兜底接待员）';
COMMENT ON COLUMN wecom_kf_accounts.id IS '微信客服账号记录 ID（wkf_ 前缀）';
COMMENT ON COLUMN wecom_kf_accounts.tenant_id IS '归属租户 ID（逻辑外键）';
COMMENT ON COLUMN wecom_kf_accounts.connection_id IS '所属企微连接 ID（逻辑外键）';
COMMENT ON COLUMN wecom_kf_accounts.open_kfid IS '企业微信官方微信客服 open_kfid';
COMMENT ON COLUMN wecom_kf_accounts.name IS '微信客服账号展示名称';
COMMENT ON COLUMN wecom_kf_accounts.avatar_url IS '微信客服头像 URL';
COMMENT ON COLUMN wecom_kf_accounts.default_store_id IS '自然流量默认归属门店 ID（逻辑外键）';
COMMENT ON COLUMN wecom_kf_accounts.default_servicer_wecom_userid IS '转人工默认兜底接待员企微 userid';
COMMENT ON COLUMN wecom_kf_accounts.sync_cursor IS 'kf/sync_msg 官方单调增量同步游标';
COMMENT ON COLUMN wecom_kf_accounts.is_enabled IS '是否启用 AI 接待托管';
COMMENT ON COLUMN wecom_kf_accounts.created_at IS '创建时间';
COMMENT ON COLUMN wecom_kf_accounts.updated_at IS '更新时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_wecom_kf_accounts_conn_open_kfid
  ON wecom_kf_accounts (tenant_id, connection_id, open_kfid);

CREATE INDEX IF NOT EXISTS idx_wecom_kf_accounts_tenant_conn
  ON wecom_kf_accounts (tenant_id, connection_id);

CREATE TABLE IF NOT EXISTS wecom_members (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  connection_id text NOT NULL,
  wecom_userid text NOT NULL,
  name text NOT NULL,
  department_ids_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  bound_user_id text,
  store_id text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE wecom_members IS '企微可见成员缓存与灵枢账号/门店映射表';
COMMENT ON COLUMN wecom_members.id IS '企微成员记录 ID（wmem_ 前缀）';
COMMENT ON COLUMN wecom_members.tenant_id IS '归属租户 ID（逻辑外键）';
COMMENT ON COLUMN wecom_members.connection_id IS '所属企微连接 ID（逻辑外键）';
COMMENT ON COLUMN wecom_members.wecom_userid IS '企业微信成员 userid';
COMMENT ON COLUMN wecom_members.name IS '企微成员姓名';
COMMENT ON COLUMN wecom_members.department_ids_json IS '企微成员所属部门 ID 数组';
COMMENT ON COLUMN wecom_members.bound_user_id IS '可选绑定的灵枢系统用户 ID（逻辑外键）';
COMMENT ON COLUMN wecom_members.store_id IS '归属门店 ID（逻辑外键）';
COMMENT ON COLUMN wecom_members.is_active IS '成员在当前企微可见范围内是否有效';
COMMENT ON COLUMN wecom_members.created_at IS '创建时间';
COMMENT ON COLUMN wecom_members.updated_at IS '更新时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_wecom_members_conn_userid
  ON wecom_members (tenant_id, connection_id, wecom_userid);

CREATE INDEX IF NOT EXISTS idx_wecom_members_tenant_store
  ON wecom_members (tenant_id, store_id);

CREATE TABLE IF NOT EXISTS wecom_corp_tags (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  connection_id text NOT NULL,
  wecom_tag_id text NOT NULL,
  wecom_group_id text NOT NULL,
  group_name text NOT NULL,
  tag_name text NOT NULL,
  is_deleted boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE wecom_corp_tags IS '企微企业标签库缓存表（按稳定 tag_id/group_id 维护，重命名不丢规则）';
COMMENT ON COLUMN wecom_corp_tags.id IS '企微标签记录 ID（wtag_ 前缀）';
COMMENT ON COLUMN wecom_corp_tags.tenant_id IS '归属租户 ID（逻辑外键）';
COMMENT ON COLUMN wecom_corp_tags.connection_id IS '所属企微连接 ID（逻辑外键）';
COMMENT ON COLUMN wecom_corp_tags.wecom_tag_id IS '企业微信官方企业标签 ID';
COMMENT ON COLUMN wecom_corp_tags.wecom_group_id IS '企业微信官方标签组 ID';
COMMENT ON COLUMN wecom_corp_tags.group_name IS '标签组名称';
COMMENT ON COLUMN wecom_corp_tags.tag_name IS '标签名称';
COMMENT ON COLUMN wecom_corp_tags.is_deleted IS '同步标记是否已在企微后台删除';
COMMENT ON COLUMN wecom_corp_tags.created_at IS '创建时间';
COMMENT ON COLUMN wecom_corp_tags.updated_at IS '更新时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_wecom_corp_tags_conn_tag
  ON wecom_corp_tags (tenant_id, connection_id, wecom_tag_id);

CREATE INDEX IF NOT EXISTS idx_wecom_corp_tags_tenant_group
  ON wecom_corp_tags (tenant_id, connection_id, wecom_group_id);

CREATE TABLE IF NOT EXISTS wecom_tag_mappings (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  connection_id text NOT NULL,
  scope_key text NOT NULL,
  match_kind text NOT NULL,
  match_value text NOT NULL,
  wecom_tag_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE wecom_tag_mappings IS '企微意向与转人工固定打标规则映射表（每命中标签一行）';
COMMENT ON COLUMN wecom_tag_mappings.id IS '标签映射记录 ID（wtmap_ 前缀）';
COMMENT ON COLUMN wecom_tag_mappings.tenant_id IS '归属租户 ID（逻辑外键）';
COMMENT ON COLUMN wecom_tag_mappings.connection_id IS '所属企微连接 ID（逻辑外键）';
COMMENT ON COLUMN wecom_tag_mappings.scope_key IS '作用域键：TENANT 表示企业默认，或具体门店 ID';
COMMENT ON COLUMN wecom_tag_mappings.match_kind IS '匹配类型：INTENT-意向等级、HANDOFF-转人工事件';
COMMENT ON COLUMN wecom_tag_mappings.match_value IS '触发值：A / B / C / HANDOFF';
COMMENT ON COLUMN wecom_tag_mappings.wecom_tag_id IS '命中的企业微信标签 ID（逻辑外键）';
COMMENT ON COLUMN wecom_tag_mappings.created_at IS '创建时间';
COMMENT ON COLUMN wecom_tag_mappings.updated_at IS '更新时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_wecom_tag_mappings_scope_trigger_tag
  ON wecom_tag_mappings (tenant_id, connection_id, scope_key, match_kind, match_value, wecom_tag_id);

CREATE INDEX IF NOT EXISTS idx_wecom_tag_mappings_conn_tag
  ON wecom_tag_mappings (tenant_id, connection_id, wecom_tag_id);

CREATE TABLE IF NOT EXISTS wecom_channel_entries (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  connection_id text NOT NULL,
  entry_type text NOT NULL,
  name text NOT NULL,
  store_id text NOT NULL,
  source_channel text NOT NULL,
  kf_account_id text,
  servicer_wecom_userids_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  wecom_config_id text,
  state_code text,
  scene_code text,
  scene_param text,
  qr_code_url text,
  kf_url text,
  intent_tag text,
  promised_offer text,
  entry_version integer NOT NULL DEFAULT 1,
  secret_code text,
  is_enabled boolean NOT NULL DEFAULT true,
  lead_count integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE wecom_channel_entries IS '企微渠道活码与微信客服入口工坊表（停用不硬删历史归因）';
COMMENT ON COLUMN wecom_channel_entries.id IS '渠道入口唯一 ID（wce_ 前缀）';
COMMENT ON COLUMN wecom_channel_entries.tenant_id IS '归属租户 ID（逻辑外键）';
COMMENT ON COLUMN wecom_channel_entries.connection_id IS '所属企微连接 ID（逻辑外键）';
COMMENT ON COLUMN wecom_channel_entries.entry_type IS '入口类型：CONTACT_WAY-企微好友活码、KF_LINK-微信客服获客链接';
COMMENT ON COLUMN wecom_channel_entries.name IS '入口展示名称';
COMMENT ON COLUMN wecom_channel_entries.store_id IS '归属门店 ID（逻辑外键）';
COMMENT ON COLUMN wecom_channel_entries.source_channel IS '来源渠道标识（如 DOUYIN / XHS / GEO_PAGE / OFFLINE）';
COMMENT ON COLUMN wecom_channel_entries.kf_account_id IS '关联微信客服账号 ID（KF_LINK 必填，逻辑外键）';
COMMENT ON COLUMN wecom_channel_entries.servicer_wecom_userids_json IS '接待员工企微 userid 列表';
COMMENT ON COLUMN wecom_channel_entries.wecom_config_id IS '企微官方联系我 config_id';
COMMENT ON COLUMN wecom_channel_entries.state_code IS '好友活码归因 state 参数（<=30 字符）';
COMMENT ON COLUMN wecom_channel_entries.scene_code IS '微信客服链接归因 scene 参数（<=32 字符）';
COMMENT ON COLUMN wecom_channel_entries.scene_param IS '微信客服链接透传 scene_param 参数（<=128 字符）';
COMMENT ON COLUMN wecom_channel_entries.qr_code_url IS '活码二维码图片 URL';
COMMENT ON COLUMN wecom_channel_entries.kf_url IS '微信客服官方获客链接 URL';
COMMENT ON COLUMN wecom_channel_entries.intent_tag IS '入口预设来源意图标签';
COMMENT ON COLUMN wecom_channel_entries.promised_offer IS '入口预约福利唯一维护源（同步 944 default_promised_offer）';
COMMENT ON COLUMN wecom_channel_entries.entry_version IS '入口自身乐观锁版本号';
COMMENT ON COLUMN wecom_channel_entries.secret_code IS '关联的 944 软归因专属暗号（供 931 追爆合规挂载）';
COMMENT ON COLUMN wecom_channel_entries.is_enabled IS '入口是否启用（停用仅置 false 不硬删）';
COMMENT ON COLUMN wecom_channel_entries.lead_count IS '累计归因入池线索数投影';
COMMENT ON COLUMN wecom_channel_entries.created_at IS '创建时间';
COMMENT ON COLUMN wecom_channel_entries.updated_at IS '更新时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_wecom_channel_entries_tenant_state
  ON wecom_channel_entries (tenant_id, state_code)
  WHERE state_code IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_wecom_channel_entries_tenant_scene
  ON wecom_channel_entries (tenant_id, scene_code)
  WHERE scene_code IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_wecom_channel_entries_tenant_store_type
  ON wecom_channel_entries (tenant_id, store_id, entry_type, is_enabled);

CREATE INDEX IF NOT EXISTS idx_wecom_channel_entries_tenant_conn
  ON wecom_channel_entries (tenant_id, connection_id);

CREATE TABLE IF NOT EXISTS wecom_contact_identities (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  connection_id text NOT NULL,
  unionid text,
  kf_external_userid text,
  contact_external_userid text,
  nickname text NOT NULL DEFAULT '微信客户',
  avatar_url text,
  follow_wecom_userid text,
  lead_id text,
  pending_tag_sync boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE wecom_contact_identities IS '微信客服与企微好友跨通道 unionid 身份收敛映射表';
COMMENT ON COLUMN wecom_contact_identities.id IS '客户身份记录 ID（wcid_ 前缀）';
COMMENT ON COLUMN wecom_contact_identities.tenant_id IS '归属租户 ID（逻辑外键）';
COMMENT ON COLUMN wecom_contact_identities.connection_id IS '所属企微连接 ID（逻辑外键）';
COMMENT ON COLUMN wecom_contact_identities.unionid IS '微信跨通道 unionid（用于客服与好友身份合并）';
COMMENT ON COLUMN wecom_contact_identities.kf_external_userid IS '微信客服通道客户 external_userid';
COMMENT ON COLUMN wecom_contact_identities.contact_external_userid IS '企微好友通道客户 external_userid';
COMMENT ON COLUMN wecom_contact_identities.nickname IS '人类可读客户微信昵称';
COMMENT ON COLUMN wecom_contact_identities.avatar_url IS '客户微信头像 URL';
COMMENT ON COLUMN wecom_contact_identities.follow_wecom_userid IS '最近记录的跟进成员企微 userid（仅展示，外写前实时核实）';
COMMENT ON COLUMN wecom_contact_identities.lead_id IS '关联的 944 统一线索 ID（逻辑外键）';
COMMENT ON COLUMN wecom_contact_identities.pending_tag_sync IS '待好友合并补打标签 UI 投影标志';
COMMENT ON COLUMN wecom_contact_identities.created_at IS '创建时间';
COMMENT ON COLUMN wecom_contact_identities.updated_at IS '更新时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_wecom_identity_tenant_unionid
  ON wecom_contact_identities (tenant_id, connection_id, unionid)
  WHERE unionid IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_wecom_identity_tenant_kf_ext
  ON wecom_contact_identities (tenant_id, connection_id, kf_external_userid)
  WHERE kf_external_userid IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_wecom_identity_tenant_contact_ext
  ON wecom_contact_identities (tenant_id, connection_id, contact_external_userid)
  WHERE contact_external_userid IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_wecom_identity_tenant_lead
  ON wecom_contact_identities (tenant_id, lead_id);

CREATE TABLE IF NOT EXISTS wecom_sessions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  connection_id text NOT NULL,
  session_kind text NOT NULL,
  kf_account_id text,
  channel_entry_id text,
  contact_identity_id text NOT NULL,
  lead_id text,
  store_id text NOT NULL,
  host_state text NOT NULL DEFAULT 'AI_HOSTED',
  official_service_state integer NOT NULL DEFAULT 1,
  official_sync_pending boolean NOT NULL DEFAULT false,
  assigned_servicer_wecom_userid text,
  window_expires_at timestamptz,
  window_sent_count integer NOT NULL DEFAULT 0,
  ai_disclosure_sent boolean NOT NULL DEFAULT false,
  muted_until timestamptz,
  mute_reason text,
  mute_remind_sent_at timestamptz,
  mute_version integer NOT NULL DEFAULT 0,
  suggested_reply_text text,
  last_message_preview text NOT NULL DEFAULT '',
  last_message_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE wecom_sessions IS '私域实时托管台会话主表（含 48h/5 条窗口、2h 顺延静音与乐观锁版本）';
COMMENT ON COLUMN wecom_sessions.id IS '私域会话唯一 ID（wsess_ 前缀）';
COMMENT ON COLUMN wecom_sessions.tenant_id IS '归属租户 ID（逻辑外键）';
COMMENT ON COLUMN wecom_sessions.connection_id IS '所属企微连接 ID（逻辑外键）';
COMMENT ON COLUMN wecom_sessions.session_kind IS '会话类型：KF_CHAT-微信客服多轮聊天、CONTACT_WELCOME-新好友欢迎语回执';
COMMENT ON COLUMN wecom_sessions.kf_account_id IS '关联微信客服账号 ID（逻辑外键）';
COMMENT ON COLUMN wecom_sessions.channel_entry_id IS '归因来源活码或客服入口 ID（逻辑外键）';
COMMENT ON COLUMN wecom_sessions.contact_identity_id IS '关联客户身份 ID（逻辑外键）';
COMMENT ON COLUMN wecom_sessions.lead_id IS '关联 944 统一线索 ID（逻辑外键）';
COMMENT ON COLUMN wecom_sessions.store_id IS '归属门店 ID（逻辑外键）';
COMMENT ON COLUMN wecom_sessions.host_state IS '托管状态：AI_HOSTED / PENDING_HUMAN / HUMAN_ACTIVE / WINDOW_LIMITED / CLOSED';
COMMENT ON COLUMN wecom_sessions.official_service_state IS '企微官方会话状态码：0未处理/1智能助手/2待接入池/3人工接待/4已结束';
COMMENT ON COLUMN wecom_sessions.official_sync_pending IS '企微官方状态同步是否待异步补偿';
COMMENT ON COLUMN wecom_sessions.assigned_servicer_wecom_userid IS '当前指派或接管的人工接待员企微 userid';
COMMENT ON COLUMN wecom_sessions.window_expires_at IS '当前 48 小时互动回复窗口截止时间';
COMMENT ON COLUMN wecom_sessions.window_sent_count IS '当前窗口内已主动发送的客服消息条数（上限 5）';
COMMENT ON COLUMN wecom_sessions.ai_disclosure_sent IS '本会话是否已完成 AI 身份透明披露';
COMMENT ON COLUMN wecom_sessions.muted_until IS '人工接管 AI 静音截止时间（每次员工回复顺延 2 小时）';
COMMENT ON COLUMN wecom_sessions.mute_reason IS '触发转人工或静音的原因说明';
COMMENT ON COLUMN wecom_sessions.mute_remind_sent_at IS '到期前 15 分钟企微应用消息提醒已发送时间';
COMMENT ON COLUMN wecom_sessions.mute_version IS '静音与托管态变更乐观锁版本号（防防抖抢话与到期并发撕裂）';
COMMENT ON COLUMN wecom_sessions.suggested_reply_text IS 'AI 为人工接管生成的 1 条参考建议回复';
COMMENT ON COLUMN wecom_sessions.last_message_preview IS '会话列表最新消息预览文本';
COMMENT ON COLUMN wecom_sessions.last_message_at IS '最近一次消息交互时间';
COMMENT ON COLUMN wecom_sessions.created_at IS '创建时间';
COMMENT ON COLUMN wecom_sessions.updated_at IS '更新时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_wecom_sessions_kf_contact
  ON wecom_sessions (tenant_id, kf_account_id, contact_identity_id)
  WHERE session_kind = 'KF_CHAT';

CREATE INDEX IF NOT EXISTS idx_wecom_sessions_tenant_state_last
  ON wecom_sessions (tenant_id, host_state, last_message_at);

CREATE INDEX IF NOT EXISTS idx_wecom_sessions_tenant_store_last
  ON wecom_sessions (tenant_id, store_id, last_message_at);

CREATE INDEX IF NOT EXISTS idx_wecom_sessions_muted_until_id
  ON wecom_sessions (muted_until, id)
  WHERE muted_until IS NOT NULL;

CREATE TABLE IF NOT EXISTS wecom_messages (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  session_id text NOT NULL,
  wecom_msg_id text,
  origin integer NOT NULL,
  direction text NOT NULL,
  msg_type text NOT NULL,
  content_text text NOT NULL DEFAULT '',
  media_meta_json jsonb,
  ai_citations_json jsonb,
  sync_badges_json jsonb,
  replied_by_debounce_seq integer,
  sent_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE wecom_messages IS '私域消息流水表（按 wecom_msg_id 强幂等去重，支撑防抖合并与微胶囊展示）';
COMMENT ON COLUMN wecom_messages.id IS '消息唯一 ID（wmsg_ 前缀）';
COMMENT ON COLUMN wecom_messages.tenant_id IS '归属租户 ID（逻辑外键）';
COMMENT ON COLUMN wecom_messages.session_id IS '所属私域会话 ID（逻辑外键）';
COMMENT ON COLUMN wecom_messages.wecom_msg_id IS '企业微信官方消息 msgid（租户内唯一去重）';
COMMENT ON COLUMN wecom_messages.origin IS '消息来源：3-客户消息、4-系统事件、5-员工原生回复、99-灵枢AI或欢迎语系统发送';
COMMENT ON COLUMN wecom_messages.direction IS '消息方向：INBOUND-客户入站、OUTBOUND-我方出站、SYSTEM-系统事件';
COMMENT ON COLUMN wecom_messages.msg_type IS '消息类型：text / image / voice / event / miniprogram / file / video / location';
COMMENT ON COLUMN wecom_messages.content_text IS '消息正文或转写文本';
COMMENT ON COLUMN wecom_messages.media_meta_json IS '媒体元信息（mediaId、转写摘要或图片尺寸等）';
COMMENT ON COLUMN wecom_messages.ai_citations_json IS 'AI 回复引用的知识库切片或素材库条目列表';
COMMENT ON COLUMN wecom_messages.sync_badges_json IS '同步回写微胶囊标签列表（如已入池/已打标）';
COMMENT ON COLUMN wecom_messages.replied_by_debounce_seq IS '已由某次防抖回复消费的序号（NULL 表示待回复）';
COMMENT ON COLUMN wecom_messages.sent_at IS '消息实际发生时间';
COMMENT ON COLUMN wecom_messages.created_at IS '记录创建时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_wecom_messages_tenant_wecom_msgid
  ON wecom_messages (tenant_id, wecom_msg_id)
  WHERE wecom_msg_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_wecom_messages_tenant_session_sent
  ON wecom_messages (tenant_id, session_id, sent_at);

CREATE INDEX IF NOT EXISTS idx_wecom_messages_unreplied_customer
  ON wecom_messages (tenant_id, session_id, sent_at)
  WHERE origin = 3 AND replied_by_debounce_seq IS NULL;

CREATE TABLE IF NOT EXISTS wecom_action_jobs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  connection_id text NOT NULL,
  store_id text,
  subject_id text NOT NULL,
  kind text NOT NULL,
  source_seq integer NOT NULL DEFAULT 0,
  idempotency_key text NOT NULL,
  status text NOT NULL DEFAULT 'PENDING',
  snapshot_cipher text,
  expires_at timestamptz,
  next_run_at timestamptz NOT NULL DEFAULT now(),
  lease_until timestamptz,
  lease_token text,
  attempts integer NOT NULL DEFAULT 0,
  last_error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE wecom_action_jobs IS '企微持久任务与不可变回执表（覆盖欢迎语、入池、意向抽取、标签同步及配置请求幂等回执）';
COMMENT ON COLUMN wecom_action_jobs.id IS '持久任务唯一 ID（wajob_ 前缀）';
COMMENT ON COLUMN wecom_action_jobs.tenant_id IS '归属租户 ID（逻辑外键）';
COMMENT ON COLUMN wecom_action_jobs.connection_id IS '所属企微连接 ID（逻辑外键）';
COMMENT ON COLUMN wecom_action_jobs.store_id IS '归属门店 ID（逻辑外键，可选）';
COMMENT ON COLUMN wecom_action_jobs.subject_id IS '任务关联主体 ID（如会话 ID、身份 ID 或操作人 ID）';
COMMENT ON COLUMN wecom_action_jobs.kind IS '任务类型：WELCOME / INGEST / TAG / ENRICH / CONFIG_RECEIPT';
COMMENT ON COLUMN wecom_action_jobs.source_seq IS '来源事件序号或防抖轮次序号';
COMMENT ON COLUMN wecom_action_jobs.idempotency_key IS '业务幂等键（同连接同类型下唯一）';
COMMENT ON COLUMN wecom_action_jobs.status IS '任务状态：PENDING / WAIT_SETTLE / READY / SENDING / INVOKING / WAIT_FRIEND / DONE / SKIPPED / UNKNOWN / EXPIRED / FAILED';
COMMENT ON COLUMN wecom_action_jobs.snapshot_cipher IS '加密或脱敏后的不可变快照/短期 welcome_code 载荷';
COMMENT ON COLUMN wecom_action_jobs.expires_at IS '硬窗口过期时间（如欢迎语 20 秒窗截止时间）';
COMMENT ON COLUMN wecom_action_jobs.next_run_at IS '下次可扫描调度执行时间';
COMMENT ON COLUMN wecom_action_jobs.lease_until IS '当前执行租约截止时间';
COMMENT ON COLUMN wecom_action_jobs.lease_token IS '当前执行租约令牌（CAS 校验防并发重入）';
COMMENT ON COLUMN wecom_action_jobs.attempts IS '已尝试执行次数';
COMMENT ON COLUMN wecom_action_jobs.last_error_code IS '最近一次失败错误码';
COMMENT ON COLUMN wecom_action_jobs.created_at IS '创建时间';
COMMENT ON COLUMN wecom_action_jobs.updated_at IS '更新时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_wecom_action_jobs_conn_kind_idem
  ON wecom_action_jobs (tenant_id, connection_id, kind, idempotency_key);

CREATE INDEX IF NOT EXISTS idx_wecom_action_jobs_tenant_subject
  ON wecom_action_jobs (tenant_id, connection_id, subject_id, kind);

CREATE INDEX IF NOT EXISTS idx_wecom_action_jobs_scan_status_run
  ON wecom_action_jobs (kind, status, next_run_at, expires_at);

-- 底层纵深防线：10 张表全部启用 ENABLE / FORCE ROW LEVEL SECURITY
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'wecom_connections',
    'wecom_kf_accounts',
    'wecom_members',
    'wecom_corp_tags',
    'wecom_tag_mappings',
    'wecom_channel_entries',
    'wecom_contact_identities',
    'wecom_sessions',
    'wecom_messages',
    'wecom_action_jobs'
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
