-- Feature 903：合同履约台账、15套高频模板起草、企业法务底线记忆与企微客诉上报闭环
-- 严禁物理外键（无 FOREIGN KEY / REFERENCES）；逻辑外键全建复合索引；全表与全字段中文 COMMENT；开启 FORCE RLS

-- 1. 合同履约台账主表
CREATE TABLE IF NOT EXISTS legal_contract_ledgers (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT,
  created_by TEXT NOT NULL,
  source_type VARCHAR(24) NOT NULL DEFAULT 'MANUAL',
  source_review_id TEXT,
  source_draft_id TEXT,
  renewed_from_ledger_id TEXT,
  title VARCHAR(200) NOT NULL,
  contract_type VARCHAR(32) NOT NULL DEFAULT 'OTHER',
  counterparty_name VARCHAR(200) NOT NULL,
  amount_cents BIGINT,
  amount_text VARCHAR(120),
  effective_date DATE,
  expiry_date DATE,
  auto_renew BOOLEAN NOT NULL DEFAULT FALSE,
  auto_renew_notice_days INTEGER,
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE',
  source_file_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);

COMMENT ON TABLE legal_contract_ledgers IS '合同履约台账主表（零物理外键，支持总部级 store_id IS NULL 与门店级隔离）';
COMMENT ON COLUMN legal_contract_ledgers.id IS '主键 Branded ID（lcl_xxx）';
COMMENT ON COLUMN legal_contract_ledgers.tenant_id IS '所属租户 ID（多租户强隔离键）';
COMMENT ON COLUMN legal_contract_ledgers.store_id IS '归属门店 ID（NULL 表示总部级合同，仅老板可见）';
COMMENT ON COLUMN legal_contract_ledgers.created_by IS '创建人用户 ID（逻辑外键）';
COMMENT ON COLUMN legal_contract_ledgers.source_type IS '入账来源：REVIEW_905-905审阅转入, TEMPLATE_903-模板起草转入, UPLOAD_AI-历史合同AI提取, MANUAL-手工补录';
COMMENT ON COLUMN legal_contract_ledgers.source_review_id IS '关联 905 审查记录 ID（逻辑外键，未删唯一防重复转入）';
COMMENT ON COLUMN legal_contract_ledgers.source_draft_id IS '关联 903 模板起草记录 ID（逻辑外键，未删唯一防重复转入）';
COMMENT ON COLUMN legal_contract_ledgers.renewed_from_ledger_id IS '续约前序台账 ID（逻辑外键，用于续约链溯源）';
COMMENT ON COLUMN legal_contract_ledgers.title IS '合同可读名称';
COMMENT ON COLUMN legal_contract_ledgers.contract_type IS '合同类型枚举（如 LEASE/LABOR/SUPPLY/FRANCHISE/OTHER）';
COMMENT ON COLUMN legal_contract_ledgers.counterparty_name IS '签约相对方名称';
COMMENT ON COLUMN legal_contract_ledgers.amount_cents IS '合同金额（整数分，严禁浮点）';
COMMENT ON COLUMN legal_contract_ledgers.amount_text IS '合同金额展示文案（如阶梯租金/按实结算）';
COMMENT ON COLUMN legal_contract_ledgers.effective_date IS '合同生效自然日';
COMMENT ON COLUMN legal_contract_ledgers.expiry_date IS '合同到期自然日';
COMMENT ON COLUMN legal_contract_ledgers.auto_renew IS '是否包含自动续约条款';
COMMENT ON COLUMN legal_contract_ledgers.auto_renew_notice_days IS '自动续约提前书面解约通知天数';
COMMENT ON COLUMN legal_contract_ledgers.status IS '履约状态：ACTIVE-履约中, EXPIRING_SOON-30天内临期, PENDING_DATE-待补充关键日期, RENEWED-已续约, TERMINATED-已终止结清';
COMMENT ON COLUMN legal_contract_ledgers.source_file_ids IS '关联原件文件 ID 列表（JSONB 数组，软删时入队 COS 销毁）';
COMMENT ON COLUMN legal_contract_ledgers.notes IS '补充备注';
COMMENT ON COLUMN legal_contract_ledgers.created_at IS '创建时间';
COMMENT ON COLUMN legal_contract_ledgers.updated_at IS '更新时间';
COMMENT ON COLUMN legal_contract_ledgers.deleted_at IS '软删除时间';

CREATE INDEX IF NOT EXISTS idx_legal_ledgers_tenant_store_status
  ON legal_contract_ledgers (tenant_id, store_id, status) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_legal_ledgers_tenant_source_review
  ON legal_contract_ledgers (tenant_id, source_review_id)
  WHERE deleted_at IS NULL AND source_review_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_legal_ledgers_tenant_source_draft
  ON legal_contract_ledgers (tenant_id, source_draft_id)
  WHERE deleted_at IS NULL AND source_draft_id IS NOT NULL;

ALTER TABLE legal_contract_ledgers ENABLE ROW LEVEL SECURITY;
ALTER TABLE legal_contract_ledgers FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS legal_contract_ledgers_tenant_isolation ON legal_contract_ledgers;
CREATE POLICY legal_contract_ledgers_tenant_isolation ON legal_contract_ledgers
  USING (current_setting('app.is_platform_admin', true) = 'true' OR tenant_id = current_setting('app.current_tenant_id', true))
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true' OR tenant_id = current_setting('app.current_tenant_id', true));

-- 2. 合同履约关键期限节点表（单合同应用层硬上限 12 个；内嵌 3 档幂等时间戳）
CREATE TABLE IF NOT EXISTS legal_ledger_nodes (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  ledger_id TEXT NOT NULL,
  node_type VARCHAR(32) NOT NULL,
  label VARCHAR(120) NOT NULL,
  due_date DATE NOT NULL,
  amount_cents BIGINT,
  status VARCHAR(24) NOT NULL DEFAULT 'PENDING',
  alert_d30_sent_at TIMESTAMPTZ,
  alert_d15_sent_at TIMESTAMPTZ,
  alert_d7_sent_at TIMESTAMPTZ,
  resolved_at TIMESTAMPTZ,
  resolved_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE legal_ledger_nodes IS '合同履约关键期限节点表（4类核心期限 + 30/15/7天内嵌幂等已发戳）';
COMMENT ON COLUMN legal_ledger_nodes.id IS '主键 Branded ID（lln_xxx）';
COMMENT ON COLUMN legal_ledger_nodes.tenant_id IS '所属租户 ID（多租户强隔离键）';
COMMENT ON COLUMN legal_ledger_nodes.ledger_id IS '所属台账 ID（逻辑外键）';
COMMENT ON COLUMN legal_ledger_nodes.node_type IS '节点类型：CONTRACT_EXPIRY-合同到期, AUTO_RENEW_NOTICE-自动续约解约通知截止, PAYMENT_DUE-收付款节点, WARRANTY_OR_PROBATION-质保或试用期届满';
COMMENT ON COLUMN legal_ledger_nodes.label IS '节点可读名称';
COMMENT ON COLUMN legal_ledger_nodes.due_date IS '目标到期自然日（按 Asia/Shanghai 比较）';
COMMENT ON COLUMN legal_ledger_nodes.amount_cents IS '节点关联收付款金额（整数分，可选）';
COMMENT ON COLUMN legal_ledger_nodes.status IS '节点状态：PENDING-待提醒/处理, DONE-已处理, IGNORED-忽略本次';
COMMENT ON COLUMN legal_ledger_nodes.alert_d30_sent_at IS '提前 30 天档位已推送时间（原子幂等占位戳）';
COMMENT ON COLUMN legal_ledger_nodes.alert_d15_sent_at IS '提前 15 天档位已推送时间（原子幂等占位戳）';
COMMENT ON COLUMN legal_ledger_nodes.alert_d7_sent_at IS '提前 7 天档位已推送时间（原子幂等占位戳）';
COMMENT ON COLUMN legal_ledger_nodes.resolved_at IS '节点消警处理时间';
COMMENT ON COLUMN legal_ledger_nodes.resolved_by IS '节点消警操作人用户 ID';
COMMENT ON COLUMN legal_ledger_nodes.created_at IS '创建时间';
COMMENT ON COLUMN legal_ledger_nodes.updated_at IS '更新时间';

CREATE INDEX IF NOT EXISTS idx_legal_ledger_nodes_tenant_ledger
  ON legal_ledger_nodes (tenant_id, ledger_id);
CREATE INDEX IF NOT EXISTS idx_legal_ledger_nodes_sweep
  ON legal_ledger_nodes (tenant_id, status, due_date) WHERE status = 'PENDING';

ALTER TABLE legal_ledger_nodes ENABLE ROW LEVEL SECURITY;
ALTER TABLE legal_ledger_nodes FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS legal_ledger_nodes_tenant_isolation ON legal_ledger_nodes;
CREATE POLICY legal_ledger_nodes_tenant_isolation ON legal_ledger_nodes
  USING (current_setting('app.is_platform_admin', true) = 'true' OR tenant_id = current_setting('app.current_tenant_id', true))
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true' OR tenant_id = current_setting('app.current_tenant_id', true));

-- 3. 15 套高频模板起草记录表
CREATE TABLE IF NOT EXISTS legal_template_drafts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT,
  created_by TEXT NOT NULL,
  template_code VARCHAR(64) NOT NULL,
  title VARCHAR(200) NOT NULL,
  contract_type VARCHAR(32) NOT NULL DEFAULT 'OTHER',
  mode VARCHAR(24) NOT NULL DEFAULT 'STANDARD',
  variables_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  special_requirement TEXT,
  rendered_clauses_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  applied_playbook_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  custom_summary TEXT,
  charged_points INTEGER NOT NULL DEFAULT 0,
  linked_ledger_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);

COMMENT ON TABLE legal_template_drafts IS '903 高频模板问答起草档案表（支持标准填表0分导出与AI定制后0分微调重导）';
COMMENT ON COLUMN legal_template_drafts.id IS '主键 Branded ID（ltd_xxx）';
COMMENT ON COLUMN legal_template_drafts.tenant_id IS '所属租户 ID（多租户强隔离键）';
COMMENT ON COLUMN legal_template_drafts.store_id IS '归属门店 ID（NULL 表示总部级文书）';
COMMENT ON COLUMN legal_template_drafts.created_by IS '起草人用户 ID（逻辑外键）';
COMMENT ON COLUMN legal_template_drafts.template_code IS '15 套静态模板编码';
COMMENT ON COLUMN legal_template_drafts.title IS '起草文书标题';
COMMENT ON COLUMN legal_template_drafts.contract_type IS '合同类型枚举';
COMMENT ON COLUMN legal_template_drafts.mode IS '生成模式：STANDARD-标准填表(0积分), AI_CUSTOM-AI立场定制融合底线(按LLM_TOKEN实耗)';
COMMENT ON COLUMN legal_template_drafts.variables_json IS '5-8 项问答变量快照（JSONB）';
COMMENT ON COLUMN legal_template_drafts.special_requirement IS 'AI 定制模式用户补充立场与特殊约定';
COMMENT ON COLUMN legal_template_drafts.rendered_clauses_json IS '结构化条款数组，支持生成后右侧行内微调并0积分重导.docx';
COMMENT ON COLUMN legal_template_drafts.applied_playbook_ids IS '本次起草命中的企业法务底线 ID 快照（JSONB 数组）';
COMMENT ON COLUMN legal_template_drafts.custom_summary IS 'AI 定制改动要点摘要';
COMMENT ON COLUMN legal_template_drafts.charged_points IS '本次生成实耗积分（标准填表恒为 0）';
COMMENT ON COLUMN legal_template_drafts.linked_ledger_id IS '已一键转入的履约台账 ID（逻辑外键）';
COMMENT ON COLUMN legal_template_drafts.created_at IS '创建时间';
COMMENT ON COLUMN legal_template_drafts.updated_at IS '更新时间';
COMMENT ON COLUMN legal_template_drafts.deleted_at IS '软删除时间';

CREATE INDEX IF NOT EXISTS idx_legal_template_drafts_tenant_created
  ON legal_template_drafts (tenant_id, created_at DESC) WHERE deleted_at IS NULL;

ALTER TABLE legal_template_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE legal_template_drafts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS legal_template_drafts_tenant_isolation ON legal_template_drafts;
CREATE POLICY legal_template_drafts_tenant_isolation ON legal_template_drafts
  USING (current_setting('app.is_platform_admin', true) = 'true' OR tenant_id = current_setting('app.current_tenant_id', true))
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true' OR tenant_id = current_setting('app.current_tenant_id', true));

-- 4. 企业法务底线记忆表（Playbook，8预置 + 最多12自定义 = 20条硬上限）
CREATE TABLE IF NOT EXISTS legal_playbook_rules (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  preset_code VARCHAR(64),
  title VARCHAR(120) NOT NULL,
  rule_text TEXT NOT NULL,
  param_value VARCHAR(120),
  contract_types JSONB NOT NULL DEFAULT '["ALL"]'::jsonb,
  source VARCHAR(24) NOT NULL DEFAULT 'MANUAL',
  source_review_id TEXT,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);

COMMENT ON TABLE legal_playbook_rules IS '企业法务底线记忆表（Playbook，8预置不可删+最多12自定义=总计上限20条）';
COMMENT ON COLUMN legal_playbook_rules.id IS '主键 Branded ID（lpb_xxx）';
COMMENT ON COLUMN legal_playbook_rules.tenant_id IS '所属租户 ID（多租户强隔离键）';
COMMENT ON COLUMN legal_playbook_rules.preset_code IS '预置底线编码（自定义条目为NULL，租户内部分唯一）';
COMMENT ON COLUMN legal_playbook_rules.title IS '底线标题';
COMMENT ON COLUMN legal_playbook_rules.rule_text IS '底线规则正文';
COMMENT ON COLUMN legal_playbook_rules.param_value IS '预置底线可调参数值（自定义为 NULL）';
COMMENT ON COLUMN legal_playbook_rules.contract_types IS '适用合同类型数组（ALL 或具体类型集合）';
COMMENT ON COLUMN legal_playbook_rules.source IS '来源：PRESET-系统预置, MANUAL-手动新增, REVIEW_PROMOTED-905审阅台沉淀';
COMMENT ON COLUMN legal_playbook_rules.source_review_id IS '沉淀来源 905 审查记录 ID（逻辑外键，可选）';
COMMENT ON COLUMN legal_playbook_rules.enabled IS '是否启用参与后续审查与起草';
COMMENT ON COLUMN legal_playbook_rules.created_by IS '创建人用户 ID（仅老板可维护）';
COMMENT ON COLUMN legal_playbook_rules.created_at IS '创建时间';
COMMENT ON COLUMN legal_playbook_rules.updated_at IS '更新时间';
COMMENT ON COLUMN legal_playbook_rules.deleted_at IS '软删除时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_legal_playbook_tenant_preset
  ON legal_playbook_rules (tenant_id, preset_code)
  WHERE deleted_at IS NULL AND preset_code IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_legal_playbook_tenant_enabled
  ON legal_playbook_rules (tenant_id, enabled) WHERE deleted_at IS NULL;

ALTER TABLE legal_playbook_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE legal_playbook_rules FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS legal_playbook_rules_tenant_isolation ON legal_playbook_rules;
CREATE POLICY legal_playbook_rules_tenant_isolation ON legal_playbook_rules
  USING (current_setting('app.is_platform_admin', true) = 'true' OR tenant_id = current_setting('app.current_tenant_id', true))
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true' OR tenant_id = current_setting('app.current_tenant_id', true));

-- 5. 扩展既有 legal_dispute_cases 支撑 927 客诉上报与 PC 端弹窗闭环
ALTER TABLE legal_dispute_cases
  ADD COLUMN IF NOT EXISTS status VARCHAR(24) NOT NULL DEFAULT 'OPEN',
  ADD COLUMN IF NOT EXISTS source_channel VARCHAR(32) NOT NULL DEFAULT 'WORKBENCH',
  ADD COLUMN IF NOT EXISTS customer_name VARCHAR(120),
  ADD COLUMN IF NOT EXISTS external_user_id VARCHAR(128),
  ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS resolved_by TEXT;

COMMENT ON COLUMN legal_dispute_cases.status IS '处理状态：OPEN-待处理, RESOLVED-已妥善处理';
COMMENT ON COLUMN legal_dispute_cases.source_channel IS '来源渠道：WORKBENCH-工作台, WECOM_SIDEBAR-927企微侧边栏上报, LEGAL_PAGE-法务工作台';
COMMENT ON COLUMN legal_dispute_cases.customer_name IS '客户可读昵称/称呼（严禁裸ID展示）';
COMMENT ON COLUMN legal_dispute_cases.external_user_id IS '企微外部联系人 ID（仅用于防重与链路关联，前端严禁裸露展示）';
COMMENT ON COLUMN legal_dispute_cases.resolved_at IS '标记已妥善处理时间';
COMMENT ON COLUMN legal_dispute_cases.resolved_by IS '标记已妥善处理操作人用户 ID';

CREATE INDEX IF NOT EXISTS idx_legal_dispute_cases_open_radar
  ON legal_dispute_cases (tenant_id, status, store_id) WHERE deleted_at IS NULL AND status = 'OPEN';
CREATE INDEX IF NOT EXISTS idx_legal_dispute_cases_tenant_ext_created
  ON legal_dispute_cases (tenant_id, external_user_id, created_at DESC)
  WHERE deleted_at IS NULL AND external_user_id IS NOT NULL;

-- 6. 扩展 927 企微侧边栏月度 AI 计数表，支撑客诉急救 kind = 'COMPLAINT_AID'
ALTER TABLE wecom_sidebar_ai_usage_monthly
  ADD COLUMN IF NOT EXISTS complaint_aid_count INTEGER NOT NULL DEFAULT 0;
COMMENT ON COLUMN wecom_sidebar_ai_usage_monthly.complaint_aid_count IS '927 企微侧边栏单聊客诉急救本月调用次数';

-- 7. 存量库归档旧 4 条打包固定价法务计价规则（保留历史流水外键语义，不物理删除）
UPDATE pricing_meters
SET status = 'ARCHIVED', updated_at = NOW()
WHERE meter_key IN (
  'legal.contract_review',
  'legal.contract_diff',
  'legal.company_risk_check',
  'legal.marketing_audit'
) AND status <> 'ARCHIVED';

-- 8. 彻底清理 905 孤立体验次数特例表（FR-C01）
DROP TABLE IF EXISTS legal_trial_quotas;
