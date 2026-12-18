-- 0044: 统一线索模块与跨 Agent 线索交接总线（Feature 944）
-- 严格遵守零物理外键 DDL，全表全字段中文 COMMENT，支持多租户隔离与 RLS 纵深防线

-- 1. 统一线索主表
CREATE TABLE IF NOT EXISTS leads (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  phone_ciphertext TEXT NULL,
  phone_masked TEXT NULL,
  phone_hash TEXT NULL,
  wecom_external_user_id TEXT NULL,
  external_platform TEXT NULL,
  external_account_id TEXT NULL,
  contact_note TEXT NULL,
  status TEXT NOT NULL DEFAULT 'NEW',
  intent_level TEXT NOT NULL DEFAULT 'B',
  assignee_user_id TEXT NULL,
  first_touch_channel TEXT NOT NULL,
  first_touch_attribution_mode TEXT NOT NULL,
  first_touch_object_type TEXT NULL,
  first_touch_object_id TEXT NULL,
  first_touch_object_name TEXT NULL,
  first_touch_engine TEXT NULL,
  first_touch_intent_tag TEXT NULL,
  first_touch_rule_id TEXT NULL,
  first_touch_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_touch_channel TEXT NOT NULL,
  last_touch_attribution_mode TEXT NOT NULL,
  last_touch_object_type TEXT NULL,
  last_touch_object_id TEXT NULL,
  last_touch_object_name TEXT NULL,
  last_touch_engine TEXT NULL,
  last_touch_intent_tag TEXT NULL,
  promised_offer TEXT NULL,
  touchpoint_count INTEGER NOT NULL DEFAULT 1,
  last_touch_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  handoff_state TEXT NOT NULL DEFAULT 'NONE',
  latest_handoff_id TEXT NULL,
  handoff_target_agent_code TEXT NULL,
  handoff_degraded_reason TEXT NULL,
  handoff_degraded_code TEXT NULL,
  deal_amount_cents BIGINT NULL,
  deal_count INTEGER NOT NULL DEFAULT 0,
  won_at TIMESTAMPTZ NULL,
  lost_reason TEXT NULL,
  invalid_reason TEXT NULL,
  close_note TEXT NULL,
  last_followed_at TIMESTAMPTZ NULL,
  next_follow_up_at TIMESTAMPTZ NULL,
  sla_alerted_at TIMESTAMPTZ NULL,
  followup_alerted_at TIMESTAMPTZ NULL,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ NULL
);

COMMENT ON TABLE leads IS '多租户统一线索池主表（支持多触点去重合拢、首末触归因与跨 Agent 交接态追踪）';
COMMENT ON COLUMN leads.id IS '线索主键 Branded ID（ld_*）';
COMMENT ON COLUMN leads.tenant_id IS '所属租户 ID（逻辑外键）';
COMMENT ON COLUMN leads.store_id IS '归属门店 ID（逻辑外键，单店自动补默认主门店）';
COMMENT ON COLUMN leads.customer_name IS '客户称呼（人类可读主展示，缺省兜底为未知潜客）';
COMMENT ON COLUMN leads.phone_ciphertext IS '客户手机号 AES-256-GCM 密文';
COMMENT ON COLUMN leads.phone_masked IS '脱敏手机号（如 138****5678），列表与日志默认展示';
COMMENT ON COLUMN leads.phone_hash IS '租户加盐归一化手机号 HMAC-SHA256 哈希，用于去重与精确检索';
COMMENT ON COLUMN leads.wecom_external_user_id IS '企微外部联系人 ID，用于第二优先级去重合拢';
COMMENT ON COLUMN leads.external_platform IS '外部平台编码（如 XIAOHONGSHU、DOUYIN），与 external_account_id 组合去重';
COMMENT ON COLUMN leads.external_account_id IS '外部平台账号 ID，第三优先级去重合拢';
COMMENT ON COLUMN leads.contact_note IS '补充联系方式或备注（无手机号/外部账号时必填）';
COMMENT ON COLUMN leads.status IS '6 态生命周期：NEW / CONTACTING / QUALIFIED / WON / LOST / INVALID';
COMMENT ON COLUMN leads.intent_level IS '意向等级：A(高) / B(中) / C(低)';
COMMENT ON COLUMN leads.assignee_user_id IS '当前人工跟进人用户 ID（逻辑外键，首次跟进自动绑定）';
COMMENT ON COLUMN leads.first_touch_channel IS '首触来源渠道编码（开放注册键，合拢后永不覆盖）';
COMMENT ON COLUMN leads.first_touch_attribution_mode IS '首触归因方式：STRONG / SOFT / DIRECT';
COMMENT ON COLUMN leads.first_touch_object_type IS '首触上游业务对象类型（开放字符串）';
COMMENT ON COLUMN leads.first_touch_object_id IS '首触上游业务对象 ID';
COMMENT ON COLUMN leads.first_touch_object_name IS '首触上游业务对象可读名称快照';
COMMENT ON COLUMN leads.first_touch_engine IS '首触来源引擎（如 DOUBAO / DEEPSEEK / KIMI）';
COMMENT ON COLUMN leads.first_touch_intent_tag IS '首触意图标签或核心诉求';
COMMENT ON COLUMN leads.first_touch_rule_id IS '首触命中的归因规则 ID（逻辑外键）';
COMMENT ON COLUMN leads.first_touch_at IS '首次触达时间（UTC，不可变）';
COMMENT ON COLUMN leads.last_touch_channel IS '末触来源渠道编码（每次合拢更新）';
COMMENT ON COLUMN leads.last_touch_attribution_mode IS '末触归因方式：STRONG / SOFT / DIRECT';
COMMENT ON COLUMN leads.last_touch_object_type IS '末触上游业务对象类型';
COMMENT ON COLUMN leads.last_touch_object_id IS '末触上游业务对象 ID';
COMMENT ON COLUMN leads.last_touch_object_name IS '末触上游业务对象可读名称快照';
COMMENT ON COLUMN leads.last_touch_engine IS '末触来源引擎';
COMMENT ON COLUMN leads.last_touch_intent_tag IS '最新意图标签';
COMMENT ON COLUMN leads.promised_offer IS '页面或活动承诺给客户的福利或权益';
COMMENT ON COLUMN leads.touchpoint_count IS '累计触达次数';
COMMENT ON COLUMN leads.last_touch_at IS '最近一次触达时间（UTC）';
COMMENT ON COLUMN leads.handoff_state IS '跨 Agent 交接状态：NONE / DISPATCHED / ACCEPTED / COMPLETED / DEGRADED';
COMMENT ON COLUMN leads.latest_handoff_id IS '最近一次关联的 agent_handoffs.id（逻辑外键）';
COMMENT ON COLUMN leads.handoff_target_agent_code IS '最近交接目标数字员工编码';
COMMENT ON COLUMN leads.handoff_degraded_reason IS '交接降级中文原因（仅 DEGRADED 时有值）';
COMMENT ON COLUMN leads.handoff_degraded_code IS '交接降级程序化编码（INSUFFICIENT_CREDITS / AGENT_UNAVAILABLE / NO_ROUTE / HANDOFF_FAILED）';
COMMENT ON COLUMN leads.deal_amount_cents IS '已核算成交总额（整数分；未填金额为 NULL 不记 0）';
COMMENT ON COLUMN leads.deal_count IS '已核算成交笔数（追加成交时递增）';
COMMENT ON COLUMN leads.won_at IS '首次成交时间（UTC）';
COMMENT ON COLUMN leads.lost_reason IS '真实流失原因枚举（仅 LOST 有效）';
COMMENT ON COLUMN leads.invalid_reason IS '无效流量原因枚举（仅 INVALID 有效）';
COMMENT ON COLUMN leads.close_note IS '流失或无效补充备注';
COMMENT ON COLUMN leads.last_followed_at IS '最近一次人工跟进时间（为空表示尚未首响）';
COMMENT ON COLUMN leads.next_follow_up_at IS '预约下次跟进时间（UTC）';
COMMENT ON COLUMN leads.sla_alerted_at IS '最近一次超 SLA 未首响播报时间（24h 冷却去重）';
COMMENT ON COLUMN leads.followup_alerted_at IS '最近一次预约到期播报时间（24h 冷却去重）';
COMMENT ON COLUMN leads.metadata_json IS '扩展业务元数据 JSON';
COMMENT ON COLUMN leads.created_at IS '创建时间';
COMMENT ON COLUMN leads.updated_at IS '更新时间';
COMMENT ON COLUMN leads.deleted_at IS '软删除时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_leads_tenant_phone_hash
  ON leads (tenant_id, phone_hash)
  WHERE deleted_at IS NULL AND phone_hash IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_leads_tenant_wecom_uid
  ON leads (tenant_id, wecom_external_user_id)
  WHERE deleted_at IS NULL AND wecom_external_user_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_leads_tenant_ext_account
  ON leads (tenant_id, external_platform, external_account_id)
  WHERE deleted_at IS NULL AND external_platform IS NOT NULL AND external_account_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_leads_tenant_list
  ON leads (tenant_id, status, last_touch_at DESC, id DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_leads_tenant_store_touch
  ON leads (tenant_id, store_id, first_touch_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_leads_tenant_channel_first
  ON leads (tenant_id, first_touch_channel, first_touch_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_leads_tenant_handoff_state
  ON leads (tenant_id, handoff_state, updated_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_leads_sla_scan
  ON leads (status, intent_level, last_followed_at, first_touch_at)
  WHERE deleted_at IS NULL AND last_followed_at IS NULL AND status = 'NEW';

CREATE INDEX IF NOT EXISTS idx_leads_followup_scan
  ON leads (next_follow_up_at)
  WHERE deleted_at IS NULL AND next_follow_up_at IS NOT NULL AND status IN ('NEW', 'CONTACTING', 'QUALIFIED');

-- 2. 不可变触点明细表
CREATE TABLE IF NOT EXISTS lead_touchpoints (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  lead_id TEXT NOT NULL,
  store_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  source_channel TEXT NOT NULL,
  attribution_mode TEXT NOT NULL,
  matched_rule_id TEXT NULL,
  raw_code_or_param TEXT NULL,
  source_object_type TEXT NULL,
  source_object_id TEXT NULL,
  source_object_name TEXT NULL,
  source_engine TEXT NULL,
  intent_tag TEXT NULL,
  promised_offer TEXT NULL,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  touched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE lead_touchpoints IS '线索不可变多触点归因明细表（记录每次获客触达与幂等防重）';
COMMENT ON COLUMN lead_touchpoints.id IS '触点主键（ltp_*）';
COMMENT ON COLUMN lead_touchpoints.tenant_id IS '所属租户 ID（逻辑外键）';
COMMENT ON COLUMN lead_touchpoints.lead_id IS '关联线索 ID（逻辑外键）';
COMMENT ON COLUMN lead_touchpoints.store_id IS '本次触达门店 ID（逻辑外键）';
COMMENT ON COLUMN lead_touchpoints.idempotency_key IS '入池幂等键（租户内唯一，防并发重放）';
COMMENT ON COLUMN lead_touchpoints.source_channel IS '本次触达来源渠道编码';
COMMENT ON COLUMN lead_touchpoints.attribution_mode IS '归因方式：STRONG / SOFT / DIRECT';
COMMENT ON COLUMN lead_touchpoints.matched_rule_id IS '命中的归因规则 ID（逻辑外键）';
COMMENT ON COLUMN lead_touchpoints.raw_code_or_param IS '原始页面参数、活码标识或暗号词';
COMMENT ON COLUMN lead_touchpoints.source_object_type IS '上游业务对象类型';
COMMENT ON COLUMN lead_touchpoints.source_object_id IS '上游业务对象 ID';
COMMENT ON COLUMN lead_touchpoints.source_object_name IS '上游业务对象可读名称快照';
COMMENT ON COLUMN lead_touchpoints.source_engine IS '来源 AI 引擎或平台引擎';
COMMENT ON COLUMN lead_touchpoints.intent_tag IS '本次触达意图标签';
COMMENT ON COLUMN lead_touchpoints.promised_offer IS '本次触达承诺福利';
COMMENT ON COLUMN lead_touchpoints.metadata_json IS '本次触达扩展载荷 JSON';
COMMENT ON COLUMN lead_touchpoints.touched_at IS '触达时间（UTC）';
COMMENT ON COLUMN lead_touchpoints.created_at IS '落库时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_lead_touchpoints_tenant_idem
  ON lead_touchpoints (tenant_id, idempotency_key);

CREATE INDEX IF NOT EXISTS idx_lead_touchpoints_tenant_lead
  ON lead_touchpoints (tenant_id, lead_id, touched_at DESC);

-- 3. 不可变活动与成交/交接流水表
CREATE TABLE IF NOT EXISTS lead_activities (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  lead_id TEXT NOT NULL,
  activity_type TEXT NOT NULL,
  actor_type TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  from_status TEXT NULL,
  to_status TEXT NULL,
  amount_cents BIGINT NULL,
  handoff_id TEXT NULL,
  summary TEXT NOT NULL,
  payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE lead_activities IS '线索不可变跟进、状态跃迁、成交流水与跨 Agent 交接时间轴表';
COMMENT ON COLUMN lead_activities.id IS '活动主键（lac_*）';
COMMENT ON COLUMN lead_activities.tenant_id IS '所属租户 ID（逻辑外键）';
COMMENT ON COLUMN lead_activities.lead_id IS '关联线索 ID（逻辑外键）';
COMMENT ON COLUMN lead_activities.activity_type IS '活动类型：NOTE / STATUS_CHANGE / DEAL_RECORDED / ATTRIBUTION_CORRECTED / HANDOFF_DISPATCHED / HANDOFF_COMPLETED / HANDOFF_DEGRADED / REPEAT_INQUIRY_WON';
COMMENT ON COLUMN lead_activities.actor_type IS '操作主体类型：USER / AGENT / SYSTEM';
COMMENT ON COLUMN lead_activities.actor_id IS '操作人用户 ID、数字员工编码或系统标识';
COMMENT ON COLUMN lead_activities.actor_name IS '操作主体可读名称快照';
COMMENT ON COLUMN lead_activities.from_status IS '状态变更前值（仅 STATUS_CHANGE）';
COMMENT ON COLUMN lead_activities.to_status IS '状态变更后值（仅 STATUS_CHANGE）';
COMMENT ON COLUMN lead_activities.amount_cents IS '本次追加成交额（整数分，仅 DEAL_RECORDED）';
COMMENT ON COLUMN lead_activities.handoff_id IS '关联交接单 ID（仅 HANDOFF_*）';
COMMENT ON COLUMN lead_activities.summary IS '人类可读中文摘要';
COMMENT ON COLUMN lead_activities.payload_json IS '结构化详情 JSON（如首响破冰建议、降级原因码、归因纠偏前后值）';
COMMENT ON COLUMN lead_activities.created_at IS '记录时间';

CREATE INDEX IF NOT EXISTS idx_lead_activities_tenant_lead
  ON lead_activities (tenant_id, lead_id, created_at DESC, id DESC);

-- 4. 归因规则表
CREATE TABLE IF NOT EXISTS lead_attribution_rules (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT NULL,
  name TEXT NOT NULL,
  rule_type TEXT NOT NULL,
  match_value TEXT NOT NULL,
  target_channel TEXT NOT NULL,
  source_object_type TEXT NULL,
  source_object_id TEXT NULL,
  source_object_name TEXT NULL,
  source_engine TEXT NULL,
  default_intent_tag TEXT NULL,
  default_intent_level TEXT NULL,
  default_promised_offer TEXT NULL,
  default_agent_code TEXT NULL,
  is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ NULL
);

COMMENT ON TABLE lead_attribution_rules IS '线索强/软归因规则配置表（页面参数、独立活码、专属暗号）';
COMMENT ON COLUMN lead_attribution_rules.id IS '归因规则主键（lar_*）';
COMMENT ON COLUMN lead_attribution_rules.tenant_id IS '所属租户 ID（逻辑外键）';
COMMENT ON COLUMN lead_attribution_rules.store_id IS '绑定门店 ID（NULL 表示归入默认主门店）';
COMMENT ON COLUMN lead_attribution_rules.name IS '规则可读名称';
COMMENT ON COLUMN lead_attribution_rules.rule_type IS '规则类型：PAGE_PARAM / QRCODE / SECRET_CODE';
COMMENT ON COLUMN lead_attribution_rules.match_value IS '匹配值（参数值、活码标识或精准暗号词）';
COMMENT ON COLUMN lead_attribution_rules.target_channel IS '命中后映射的来源渠道编码';
COMMENT ON COLUMN lead_attribution_rules.source_object_type IS '映射的上游业务对象类型';
COMMENT ON COLUMN lead_attribution_rules.source_object_id IS '映射的上游业务对象 ID';
COMMENT ON COLUMN lead_attribution_rules.source_object_name IS '映射的上游业务对象可读名称';
COMMENT ON COLUMN lead_attribution_rules.source_engine IS '映射的来源引擎';
COMMENT ON COLUMN lead_attribution_rules.default_intent_tag IS '命中后默认意图标签';
COMMENT ON COLUMN lead_attribution_rules.default_intent_level IS '命中后默认意向等级（A / B / C）';
COMMENT ON COLUMN lead_attribution_rules.default_promised_offer IS '命中后默认承诺福利';
COMMENT ON COLUMN lead_attribution_rules.default_agent_code IS '命中后优先交接的目标数字员工编码';
COMMENT ON COLUMN lead_attribution_rules.is_enabled IS '是否启用';
COMMENT ON COLUMN lead_attribution_rules.created_by IS '创建人用户 ID（逻辑外键）';
COMMENT ON COLUMN lead_attribution_rules.created_at IS '创建时间';
COMMENT ON COLUMN lead_attribution_rules.updated_at IS '更新时间';
COMMENT ON COLUMN lead_attribution_rules.deleted_at IS '软删除时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_lead_attr_rules_active_match
  ON lead_attribution_rules (tenant_id, rule_type, lower(btrim(match_value)))
  WHERE deleted_at IS NULL AND is_enabled = TRUE;

CREATE INDEX IF NOT EXISTS idx_lead_attr_rules_tenant
  ON lead_attribution_rules (tenant_id, is_enabled)
  WHERE deleted_at IS NULL;

-- 5. 自动交接路由与防漏单 SLA 配置表
CREATE TABLE IF NOT EXISTS lead_routing_configs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT NULL,
  auto_handoff_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  default_agent_code TEXT NULL,
  high_intent_sla_minutes INTEGER NOT NULL DEFAULT 15,
  normal_sla_minutes INTEGER NOT NULL DEFAULT 120,
  updated_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE lead_routing_configs IS '线索自动交接默认数字员工路由与防漏单 SLA 阈值配置表';
COMMENT ON COLUMN lead_routing_configs.id IS '配置主键（lrc_*）';
COMMENT ON COLUMN lead_routing_configs.tenant_id IS '所属租户 ID（逻辑外键）';
COMMENT ON COLUMN lead_routing_configs.store_id IS '适用门店 ID（NULL 表示租户级默认兜底配置）';
COMMENT ON COLUMN lead_routing_configs.auto_handoff_enabled IS '新线索入池是否默认自动触发交接';
COMMENT ON COLUMN lead_routing_configs.default_agent_code IS '默认承接数字员工编码';
COMMENT ON COLUMN lead_routing_configs.high_intent_sla_minutes IS 'A 级高意向线索未首响超时阈值（分钟）';
COMMENT ON COLUMN lead_routing_configs.normal_sla_minutes IS 'B/C 级普通新线索未首响超时阈值（分钟）';
COMMENT ON COLUMN lead_routing_configs.updated_by IS '最后修改人用户 ID（逻辑外键）';
COMMENT ON COLUMN lead_routing_configs.created_at IS '创建时间';
COMMENT ON COLUMN lead_routing_configs.updated_at IS '更新时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_lead_routing_tenant_default
  ON lead_routing_configs (tenant_id)
  WHERE store_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_lead_routing_tenant_store
  ON lead_routing_configs (tenant_id, store_id)
  WHERE store_id IS NOT NULL;

-- 6. 存量表 agent_handoffs 增量扩展（通用业务实体关联 + 无源会话支持，100% 兼容 960）
ALTER TABLE agent_handoffs ADD COLUMN IF NOT EXISTS biz_entity_type TEXT NULL;
ALTER TABLE agent_handoffs ADD COLUMN IF NOT EXISTS biz_entity_id TEXT NULL;
ALTER TABLE agent_handoffs ALTER COLUMN source_session_id DROP NOT NULL;
ALTER TABLE agent_handoffs ALTER COLUMN source_thread_id DROP NOT NULL;
ALTER TABLE agent_handoffs ALTER COLUMN source_turn_id DROP NOT NULL;
ALTER TABLE agent_handoffs ALTER COLUMN root_session_id DROP NOT NULL;

COMMENT ON COLUMN agent_handoffs.biz_entity_type IS '关联业务实体类型（如 LEAD，供无源会话交接防环与终态分发）';
COMMENT ON COLUMN agent_handoffs.biz_entity_id IS '关联业务实体主键（逻辑外键，如 leads.id）';

CREATE INDEX IF NOT EXISTS idx_agent_handoffs_tenant_biz_entity
  ON agent_handoffs (tenant_id, biz_entity_type, biz_entity_id, created_at DESC)
  WHERE biz_entity_id IS NOT NULL;

-- 7. 底层 RLS 纵深防线（5 张新表统一启用 FORCE RLS）
ALTER TABLE leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE leads FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS leads_tenant_isolation ON leads;
CREATE POLICY leads_tenant_isolation ON leads
  USING (
    current_setting('app.is_platform_admin', true) = 'true'
    OR tenant_id = current_setting('app.current_tenant_id', true)
  )
  WITH CHECK (
    current_setting('app.is_platform_admin', true) = 'true'
    OR tenant_id = current_setting('app.current_tenant_id', true)
  );

ALTER TABLE lead_touchpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE lead_touchpoints FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS lead_touchpoints_tenant_isolation ON lead_touchpoints;
CREATE POLICY lead_touchpoints_tenant_isolation ON lead_touchpoints
  USING (
    current_setting('app.is_platform_admin', true) = 'true'
    OR tenant_id = current_setting('app.current_tenant_id', true)
  )
  WITH CHECK (
    current_setting('app.is_platform_admin', true) = 'true'
    OR tenant_id = current_setting('app.current_tenant_id', true)
  );

ALTER TABLE lead_activities ENABLE ROW LEVEL SECURITY;
ALTER TABLE lead_activities FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS lead_activities_tenant_isolation ON lead_activities;
CREATE POLICY lead_activities_tenant_isolation ON lead_activities
  USING (
    current_setting('app.is_platform_admin', true) = 'true'
    OR tenant_id = current_setting('app.current_tenant_id', true)
  )
  WITH CHECK (
    current_setting('app.is_platform_admin', true) = 'true'
    OR tenant_id = current_setting('app.current_tenant_id', true)
  );

ALTER TABLE lead_attribution_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE lead_attribution_rules FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS lead_attribution_rules_tenant_isolation ON lead_attribution_rules;
CREATE POLICY lead_attribution_rules_tenant_isolation ON lead_attribution_rules
  USING (
    current_setting('app.is_platform_admin', true) = 'true'
    OR tenant_id = current_setting('app.current_tenant_id', true)
  )
  WITH CHECK (
    current_setting('app.is_platform_admin', true) = 'true'
    OR tenant_id = current_setting('app.current_tenant_id', true)
  );

ALTER TABLE lead_routing_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE lead_routing_configs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS lead_routing_configs_tenant_isolation ON lead_routing_configs;
CREATE POLICY lead_routing_configs_tenant_isolation ON lead_routing_configs
  USING (
    current_setting('app.is_platform_admin', true) = 'true'
    OR tenant_id = current_setting('app.current_tenant_id', true)
  )
  WITH CHECK (
    current_setting('app.is_platform_admin', true) = 'true'
    OR tenant_id = current_setting('app.current_tenant_id', true)
  );
