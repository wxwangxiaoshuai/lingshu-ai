-- 0070_legal_compliance_workbench.sql
-- Feature 905：平台内置付费连接器（SYSTEM_INTERNAL）扩展与 AI 法务合规工作台 6 张新表
-- 遵循铁律：零物理外键（FOREIGN KEY / REFERENCES）、全中文 COMMENT、FORCE ROW LEVEL SECURITY

-- ============================================================================
-- 1. 扩展既有 connectors 与 connector_invocation_audits
-- ============================================================================

ALTER TABLE connectors
  ADD COLUMN IF NOT EXISTS visibility VARCHAR(32) NOT NULL DEFAULT 'MARKETPLACE';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_connectors_visibility_scope'
  ) THEN
    ALTER TABLE connectors
      ADD CONSTRAINT chk_connectors_visibility_scope
      CHECK (
        visibility IN ('MARKETPLACE', 'SYSTEM_INTERNAL')
        AND (
          visibility <> 'SYSTEM_INTERNAL'
          OR (owner_scope = 'PLATFORM' AND auth_scope IN ('NONE', 'PLATFORM_SHARED'))
        )
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_connectors_visibility_status
  ON connectors (owner_scope, visibility, status)
  WHERE deleted_at IS NULL;

COMMENT ON COLUMN connectors.visibility IS '连接器可见范围（MARKETPLACE 商家市场可见 / SYSTEM_INTERNAL 平台内部底座，仅限 PLATFORM+PLATFORM_SHARED/NONE）';

ALTER TABLE connector_invocation_audits
  ADD COLUMN IF NOT EXISTS cache_hit BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS estimated_cost_micros INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_cia_connector_created
  ON connector_invocation_audits (connector_id, created_at DESC);

COMMENT ON COLUMN connector_invocation_audits.cache_hit IS '是否命中平台级 24 小时脱敏响应缓存（供管理端近 7 天命中率统计）';
COMMENT ON COLUMN connector_invocation_audits.estimated_cost_micros IS '预估上游采购成本（微元整数，命中缓存为 0）';

-- ============================================================================
-- 2. legal_contract_reviews：合同深度审查与协同改稿主表
-- ============================================================================

CREATE TABLE IF NOT EXISTS legal_contract_reviews (
  id                       TEXT PRIMARY KEY,
  tenant_id                TEXT NOT NULL,
  store_id                 TEXT,
  created_by               TEXT NOT NULL,
  source_channel           VARCHAR(32) NOT NULL DEFAULT 'LEGAL_PAGE',
  file_format              VARCHAR(32) NOT NULL,
  source_file_ids          JSONB NOT NULL DEFAULT '[]'::jsonb,
  title                    VARCHAR(200) NOT NULL,
  contract_type            VARCHAR(32) NOT NULL DEFAULT 'OTHER',
  my_party_role            VARCHAR(120),
  counterparty_name        VARCHAR(200),
  is_natural_person        BOOLEAN NOT NULL DEFAULT FALSE,
  strictness               VARCHAR(32) NOT NULL DEFAULT 'BALANCED',
  enabled_checklist        JSONB NOT NULL DEFAULT '[]'::jsonb,
  custom_focus             TEXT,
  status                   VARCHAR(40) NOT NULL DEFAULT 'QUICK_SCANNED',
  current_step             INTEGER NOT NULL DEFAULT 0,
  deal_status              VARCHAR(32) NOT NULL DEFAULT 'REVIEWED',
  billing_stage            VARCHAR(32) NOT NULL DEFAULT 'NONE',
  billing_hold_id          TEXT,
  held_points              INTEGER NOT NULL DEFAULT 0,
  qcc_stage_points         INTEGER NOT NULL DEFAULT 0,
  charged_points           INTEGER NOT NULL DEFAULT 0,
  is_trial_free            BOOLEAN NOT NULL DEFAULT FALSE,
  authority_degraded       BOOLEAN NOT NULL DEFAULT FALSE,
  company_check_id         TEXT,
  counterparty_candidates  JSONB NOT NULL DEFAULT '[]'::jsonb,
  awaiting_confirm_until   TIMESTAMPTZ,
  core_elements            JSONB NOT NULL DEFAULT '{}'::jsonb,
  off_paper_pitfalls       JSONB NOT NULL DEFAULT '[]'::jsonb,
  clauses                  JSONB NOT NULL DEFAULT '[]'::jsonb,
  findings                 JSONB NOT NULL DEFAULT '[]'::jsonb,
  citations                JSONB NOT NULL DEFAULT '[]'::jsonb,
  summary                  TEXT,
  error_message            TEXT,
  followup_used_count      INTEGER NOT NULL DEFAULT 0,
  retry_company_count      INTEGER NOT NULL DEFAULT 0,
  cancel_requested_at      TIMESTAMPTZ,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at               TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_lcr_tenant_store_created
  ON legal_contract_reviews (tenant_id, store_id, created_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_lcr_tenant_creator
  ON legal_contract_reviews (tenant_id, created_by, created_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_lcr_awaiting_confirm
  ON legal_contract_reviews (status, awaiting_confirm_until)
  WHERE status = 'AWAITING_COUNTERPARTY_CONFIRM' AND deleted_at IS NULL;

COMMENT ON TABLE legal_contract_reviews IS 'AI 法务官合同深度审查与协同改稿主表（含 3 秒快扫、异步 4 步进度、纸面外防坑、Redline 决策与折后阶段实耗结算状态）';
COMMENT ON COLUMN legal_contract_reviews.id IS '合同审查主键（lcr_前缀）';
COMMENT ON COLUMN legal_contract_reviews.tenant_id IS '所属租户 ID（逻辑外键，RLS 隔离键）';
COMMENT ON COLUMN legal_contract_reviews.store_id IS '归属门店 ID（逻辑外键，可空表示总部）';
COMMENT ON COLUMN legal_contract_reviews.created_by IS '发起人用户 ID（逻辑外键）';
COMMENT ON COLUMN legal_contract_reviews.source_channel IS '发起来源渠道（LEGAL_PAGE / WORKBENCH）';
COMMENT ON COLUMN legal_contract_reviews.file_format IS '合同原件格式（DOCX / PDF / IMAGE_SET）';
COMMENT ON COLUMN legal_contract_reviews.source_file_ids IS 'COS 原件 FileId 列表（含页面排序与旋转角度）';
COMMENT ON COLUMN legal_contract_reviews.title IS '合同名称';
COMMENT ON COLUMN legal_contract_reviews.contract_type IS '合同类型（LEASE / SUPPLY / FRANCHISE / BRAND_LICENSE / LABOR / SERVICE / PARTNERSHIP / OTHER）';
COMMENT ON COLUMN legal_contract_reviews.my_party_role IS '我方立场或主体角色名称';
COMMENT ON COLUMN legal_contract_reviews.counterparty_name IS '签约相对方名称';
COMMENT ON COLUMN legal_contract_reviews.is_natural_person IS '相对方是否为自然人（true 时跳过企查查）';
COMMENT ON COLUMN legal_contract_reviews.strictness IS '审查严格度（BALANCED 商业平衡 / STRICT 强防御）';
COMMENT ON COLUMN legal_contract_reviews.enabled_checklist IS '用户勾选的审查清单项列表';
COMMENT ON COLUMN legal_contract_reviews.custom_focus IS '用户补充的自定义重点关注说明';
COMMENT ON COLUMN legal_contract_reviews.status IS '异步审查状态（QUICK_SCANNED / QUEUED / RUNNING / AWAITING_COUNTERPARTY_CONFIRM / COMPLETED / FAILED / CANCELLED）';
COMMENT ON COLUMN legal_contract_reviews.current_step IS '当前进度步数（1~4，供前端 2s 条件轮询 StepRail 渲染）';
COMMENT ON COLUMN legal_contract_reviews.deal_status IS '合同商务跟进状态（REVIEWED / NEGOTIATING / FINALIZED）';
COMMENT ON COLUMN legal_contract_reviews.billing_stage IS '单调递增计费阶段（NONE / QCC_DONE / REVIEW_STARTED，供取消实耗结算）';
COMMENT ON COLUMN legal_contract_reviews.billing_hold_id IS '985 计费预冻结 HoldId（逻辑外键）';
COMMENT ON COLUMN legal_contract_reviews.held_points IS '预冻结时的真实折后积分（中途取消实耗结算上限）';
COMMENT ON COLUMN legal_contract_reviews.qcc_stage_points IS '按同折扣率锁定的企查查阶段实耗上限（不超过 held_points）';
COMMENT ON COLUMN legal_contract_reviews.charged_points IS '最终实际结算扣除积分';
COMMENT ON COLUMN legal_contract_reviews.is_trial_free IS '本次是否消耗 TRIAL 套餐一次性免费体验配额';
COMMENT ON COLUMN legal_contract_reviews.authority_degraded IS '北大法宝是否降级至 906 官方合规知识库';
COMMENT ON COLUMN legal_contract_reviews.company_check_id IS '关联的合作方背调档案 ID（lcc_前缀，逻辑外键）';
COMMENT ON COLUMN legal_contract_reviews.counterparty_candidates IS '相对方简称未命中时企查查返回的前 3 候选全称列表';
COMMENT ON COLUMN legal_contract_reviews.awaiting_confirm_until IS '简称暂挂确认截止时间（默认 30 分钟后自动释放 Hold）';
COMMENT ON COLUMN legal_contract_reviews.core_elements IS '可人工修正的 6 项核心交易要素 JSONB（平滑衔接二期 903 台账）';
COMMENT ON COLUMN legal_contract_reviews.off_paper_pitfalls IS '纸面外三大防坑检出项 JSONB（留白项/缺失附件/私户收款）';
COMMENT ON COLUMN legal_contract_reviews.clauses IS '解析后的结构化条款列表（含段落索引供 OOXML 原位锚定）';
COMMENT ON COLUMN legal_contract_reviews.findings IS '结构化风险批注、采纳决策、微调文本与追问记录 JSONB';
COMMENT ON COLUMN legal_contract_reviews.citations IS '经北大法宝白名单核验的法源引用数组 JSONB';
COMMENT ON COLUMN legal_contract_reviews.summary IS '审查总评摘要';
COMMENT ON COLUMN legal_contract_reviews.error_message IS '异常失败原因说明';
COMMENT ON COLUMN legal_contract_reviews.followup_used_count IS '已消耗的单条风险免费追问次数（上限 5 次）';
COMMENT ON COLUMN legal_contract_reviews.retry_company_count IS '名称未命中免费重试次数（上限 1 次）';
COMMENT ON COLUMN legal_contract_reviews.cancel_requested_at IS '用户请求中途终止审查的时间';
COMMENT ON COLUMN legal_contract_reviews.created_at IS '创建时间（UTC）';
COMMENT ON COLUMN legal_contract_reviews.updated_at IS '更新时间（UTC）';
COMMENT ON COLUMN legal_contract_reviews.deleted_at IS '软删除时间（UTC，同步触发 COS 原件物理销毁）';

ALTER TABLE legal_contract_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE legal_contract_reviews FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS legal_contract_reviews_tenant_isolation ON legal_contract_reviews;
CREATE POLICY legal_contract_reviews_tenant_isolation ON legal_contract_reviews
  USING (current_setting('app.is_platform_admin', true) = 'true' OR tenant_id = current_setting('app.current_tenant_id', true))
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true' OR tenant_id = current_setting('app.current_tenant_id', true));

-- ============================================================================
-- 3. legal_contract_diffs：合同终版防篡改语义比对表
-- ============================================================================

CREATE TABLE IF NOT EXISTS legal_contract_diffs (
  id                    TEXT PRIMARY KEY,
  tenant_id             TEXT NOT NULL,
  store_id              TEXT,
  created_by            TEXT NOT NULL,
  title                 VARCHAR(200) NOT NULL,
  v1_source_review_id   TEXT,
  v1_source_mode        VARCHAR(32) NOT NULL DEFAULT 'UPLOAD',
  v1_file_ids           JSONB NOT NULL DEFAULT '[]'::jsonb,
  v1_text_snapshot      JSONB NOT NULL DEFAULT '[]'::jsonb,
  v2_file_ids           JSONB NOT NULL DEFAULT '[]'::jsonb,
  status                VARCHAR(32) NOT NULL DEFAULT 'QUEUED',
  is_substantively_same BOOLEAN NOT NULL DEFAULT FALSE,
  high_risk_count       INTEGER NOT NULL DEFAULT 0,
  diff_items            JSONB NOT NULL DEFAULT '[]'::jsonb,
  summary               TEXT,
  billing_hold_id       TEXT,
  charged_points        INTEGER NOT NULL DEFAULT 0,
  is_trial_free         BOOLEAN NOT NULL DEFAULT FALSE,
  error_message         TEXT,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at            TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_lcd_tenant_store_created
  ON legal_contract_diffs (tenant_id, store_id, created_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_lcd_tenant_v1_review
  ON legal_contract_diffs (tenant_id, v1_source_review_id)
  WHERE v1_source_review_id IS NOT NULL AND deleted_at IS NULL;

COMMENT ON TABLE legal_contract_diffs IS 'AI 法务官合同终版防篡改语义比对表（内置 V1 文本快照，不受原件销毁影响）';
COMMENT ON COLUMN legal_contract_diffs.id IS '防篡改比对主键（lcd_前缀）';
COMMENT ON COLUMN legal_contract_diffs.tenant_id IS '所属租户 ID（逻辑外键，RLS 隔离键）';
COMMENT ON COLUMN legal_contract_diffs.store_id IS '归属门店 ID（逻辑外键）';
COMMENT ON COLUMN legal_contract_diffs.created_by IS '发起人用户 ID（逻辑外键）';
COMMENT ON COLUMN legal_contract_diffs.title IS '比对记录标题';
COMMENT ON COLUMN legal_contract_diffs.v1_source_review_id IS '一键串联预置来源的合同审查 ID（lcr_前缀，逻辑外键）';
COMMENT ON COLUMN legal_contract_diffs.v1_source_mode IS '基准稿 V1 来源模式（UPLOAD / CLEAN_SNAPSHOT / ORIGINAL）';
COMMENT ON COLUMN legal_contract_diffs.v1_file_ids IS '基准稿 V1 文件 ID 列表';
COMMENT ON COLUMN legal_contract_diffs.v1_text_snapshot IS '创建比对时固化的 V1 文本段落快照（保障原件销毁后历史比对完整可读）';
COMMENT ON COLUMN legal_contract_diffs.v2_file_ids IS '对方发回的待签稿 V2 文件 ID 列表';
COMMENT ON COLUMN legal_contract_diffs.status IS '比对状态（QUEUED / RUNNING / COMPLETED / FAILED）';
COMMENT ON COLUMN legal_contract_diffs.is_substantively_same IS '去除页眉页脚与版式噪声后是否实质完全一致';
COMMENT ON COLUMN legal_contract_diffs.high_risk_count IS '高危实质篡改条数';
COMMENT ON COLUMN legal_contract_diffs.diff_items IS '结构化条款差异明细与法律影响解读 JSONB';
COMMENT ON COLUMN legal_contract_diffs.summary IS '比对总评摘要';
COMMENT ON COLUMN legal_contract_diffs.billing_hold_id IS '985 计费预冻结 HoldId（逻辑外键）';
COMMENT ON COLUMN legal_contract_diffs.charged_points IS '实际结算扣除积分';
COMMENT ON COLUMN legal_contract_diffs.is_trial_free IS '是否消耗 TRIAL 套餐免费体验配额';
COMMENT ON COLUMN legal_contract_diffs.error_message IS '失败原因说明';
COMMENT ON COLUMN legal_contract_diffs.created_at IS '创建时间（UTC）';
COMMENT ON COLUMN legal_contract_diffs.updated_at IS '更新时间（UTC）';
COMMENT ON COLUMN legal_contract_diffs.deleted_at IS '软删除时间（UTC）';

ALTER TABLE legal_contract_diffs ENABLE ROW LEVEL SECURITY;
ALTER TABLE legal_contract_diffs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS legal_contract_diffs_tenant_isolation ON legal_contract_diffs;
CREATE POLICY legal_contract_diffs_tenant_isolation ON legal_contract_diffs
  USING (current_setting('app.is_platform_admin', true) = 'true' OR tenant_id = current_setting('app.current_tenant_id', true))
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true' OR tenant_id = current_setting('app.current_tenant_id', true));

-- ============================================================================
-- 4. legal_company_checks：合作方工商与司法风控背调表
-- ============================================================================

CREATE TABLE IF NOT EXISTS legal_company_checks (
  id                 TEXT PRIMARY KEY,
  tenant_id          TEXT NOT NULL,
  store_id           TEXT,
  created_by         TEXT NOT NULL,
  company_name       VARCHAR(200) NOT NULL,
  credit_code        VARCHAR(64),
  is_natural_person  BOOLEAN NOT NULL DEFAULT FALSE,
  risk_level         VARCHAR(32) NOT NULL DEFAULT 'UNVERIFIED',
  trademark_checked  BOOLEAN NOT NULL DEFAULT FALSE,
  trademark_summary  JSONB,
  risk_snapshot      JSONB NOT NULL DEFAULT '{}'::jsonb,
  triggers           JSONB NOT NULL DEFAULT '[]'::jsonb,
  suggested_terms    JSONB NOT NULL DEFAULT '[]'::jsonb,
  degraded           BOOLEAN NOT NULL DEFAULT FALSE,
  charged_points     INTEGER NOT NULL DEFAULT 0,
  checked_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  cache_free_until   TIMESTAMPTZ NOT NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at         TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_lcc_tenant_company_checked
  ON legal_company_checks (tenant_id, company_name, checked_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_lcc_tenant_store_created
  ON legal_company_checks (tenant_id, store_id, created_at DESC)
  WHERE deleted_at IS NULL;

COMMENT ON TABLE legal_company_checks IS '签约合作方工商与司法风控背调档案表（支持同租户 24 小时免费回看）';
COMMENT ON COLUMN legal_company_checks.id IS '合作方背调主键（lcc_前缀）';
COMMENT ON COLUMN legal_company_checks.tenant_id IS '所属租户 ID（逻辑外键，RLS 隔离键）';
COMMENT ON COLUMN legal_company_checks.store_id IS '归属门店 ID（逻辑外键）';
COMMENT ON COLUMN legal_company_checks.created_by IS '发起人用户 ID（逻辑外键）';
COMMENT ON COLUMN legal_company_checks.company_name IS '被核验企业全称或自然人姓名';
COMMENT ON COLUMN legal_company_checks.credit_code IS '统一社会信用代码';
COMMENT ON COLUMN legal_company_checks.is_natural_person IS '是否为自然人（true 时跳过企查查）';
COMMENT ON COLUMN legal_company_checks.risk_level IS '风控红绿灯评级（RED / YELLOW / GREEN / UNVERIFIED）';
COMMENT ON COLUMN legal_company_checks.trademark_checked IS '是否触发加盟/品牌授权商标 3 维核验';
COMMENT ON COLUMN legal_company_checks.trademark_summary IS '商标状态、核定类别与权利人一致性核验摘要 JSONB';
COMMENT ON COLUMN legal_company_checks.risk_snapshot IS '工商与司法风险结构化摘要 JSONB';
COMMENT ON COLUMN legal_company_checks.triggers IS '命中风控触发原因列表 JSONB';
COMMENT ON COLUMN legal_company_checks.suggested_terms IS '建议付款与账期底线条款列表 JSONB';
COMMENT ON COLUMN legal_company_checks.degraded IS '企查查服务不可用时是否触发降级';
COMMENT ON COLUMN legal_company_checks.charged_points IS '实际扣除积分（同租户 24h 回看为 0）';
COMMENT ON COLUMN legal_company_checks.checked_at IS '核验完成时间（UTC）';
COMMENT ON COLUMN legal_company_checks.cache_free_until IS '同租户 24 小时免费回看截止时间（UTC）';
COMMENT ON COLUMN legal_company_checks.created_at IS '创建时间（UTC）';
COMMENT ON COLUMN legal_company_checks.updated_at IS '更新时间（UTC）';
COMMENT ON COLUMN legal_company_checks.deleted_at IS '软删除时间（UTC）';

ALTER TABLE legal_company_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE legal_company_checks FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS legal_company_checks_tenant_isolation ON legal_company_checks;
CREATE POLICY legal_company_checks_tenant_isolation ON legal_company_checks
  USING (current_setting('app.is_platform_admin', true) = 'true' OR tenant_id = current_setting('app.current_tenant_id', true))
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true' OR tenant_id = current_setting('app.current_tenant_id', true));

-- ============================================================================
-- 5. legal_marketing_audits：营销图文与海报合规深审留痕表
-- ============================================================================

CREATE TABLE IF NOT EXISTS legal_marketing_audits (
  id                     TEXT PRIMARY KEY,
  tenant_id              TEXT NOT NULL,
  created_by             TEXT NOT NULL,
  source_channel         VARCHAR(32) NOT NULL DEFAULT 'LEGAL_PAGE',
  source_ref_id          TEXT,
  platform               VARCHAR(32) NOT NULL DEFAULT 'DOUYIN',
  input_text             TEXT NOT NULL,
  image_file_ids         JSONB NOT NULL DEFAULT '[]'::jsonb,
  verdict                VARCHAR(24) NOT NULL DEFAULT 'PASS',
  dfa_hits               JSONB NOT NULL DEFAULT '[]'::jsonb,
  semantic_findings      JSONB NOT NULL DEFAULT '[]'::jsonb,
  rewrites               JSONB NOT NULL DEFAULT '{"safe":"","engaging":""}'::jsonb,
  promo_rules            TEXT,
  extracted_atomic_words JSONB NOT NULL DEFAULT '[]'::jsonb,
  pushed_words           JSONB NOT NULL DEFAULT '[]'::jsonb,
  citations              JSONB NOT NULL DEFAULT '[]'::jsonb,
  authority_degraded     BOOLEAN NOT NULL DEFAULT FALSE,
  charged_points         INTEGER NOT NULL DEFAULT 0,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at             TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_lma_tenant_created
  ON legal_marketing_audits (tenant_id, created_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_lma_tenant_source
  ON legal_marketing_audits (tenant_id, source_channel, source_ref_id)
  WHERE deleted_at IS NULL;

COMMENT ON TABLE legal_marketing_audits IS '营销文案与海报合规深度体检留痕表（贯通 /legal、931 追爆、934 AI 搜索获客与工作台）';
COMMENT ON COLUMN legal_marketing_audits.id IS '营销深审留痕主键（lma_前缀）';
COMMENT ON COLUMN legal_marketing_audits.tenant_id IS '所属租户 ID（逻辑外键，RLS 隔离键）';
COMMENT ON COLUMN legal_marketing_audits.created_by IS '送审人用户 ID（逻辑外键）';
COMMENT ON COLUMN legal_marketing_audits.source_channel IS '送审来源渠道（LEGAL_PAGE / VIRAL / GEO / WORKBENCH）';
COMMENT ON COLUMN legal_marketing_audits.source_ref_id IS '来源业务草稿或任务 ID（逻辑外键）';
COMMENT ON COLUMN legal_marketing_audits.platform IS '拟发布渠道平台（DOUYIN / XHS / MEITUAN / WECHAT / OFFLINE）';
COMMENT ON COLUMN legal_marketing_audits.input_text IS '送审营销文案或活动规则原文';
COMMENT ON COLUMN legal_marketing_audits.image_file_ids IS '随审海报/菜单图片 FileId 列表（最多 5 张）';
COMMENT ON COLUMN legal_marketing_audits.verdict IS '合规体检结论（PASS / WARN / BLOCK）';
COMMENT ON COLUMN legal_marketing_audits.dfa_hits IS '980 DFA 词库初筛命中词列表 JSONB';
COMMENT ON COLUMN legal_marketing_audits.semantic_findings IS 'AI 语义违规分析、证据等级与法源引用键 JSONB';
COMMENT ON COLUMN legal_marketing_audits.rewrites IS '双版安全改写稿（safe 稳妥版 / engaging 种草版）JSONB';
COMMENT ON COLUMN legal_marketing_audits.promo_rules IS '配套生成的合规促销活动细则';
COMMENT ON COLUMN legal_marketing_audits.extracted_atomic_words IS 'AI 提炼的原子高危短词列表（供反哺 980 词库）';
COMMENT ON COLUMN legal_marketing_audits.pushed_words IS '已一键反哺写入 980 企业禁用词库的词条记录';
COMMENT ON COLUMN legal_marketing_audits.citations IS '经核验的法条与真实市监行政处罚案例 JSONB';
COMMENT ON COLUMN legal_marketing_audits.authority_degraded IS '北大法宝是否降级至 906 官方合规知识库';
COMMENT ON COLUMN legal_marketing_audits.charged_points IS '实际扣除积分';
COMMENT ON COLUMN legal_marketing_audits.created_at IS '创建时间（UTC）';
COMMENT ON COLUMN legal_marketing_audits.updated_at IS '更新时间（UTC）';
COMMENT ON COLUMN legal_marketing_audits.deleted_at IS '软删除时间（UTC）';

ALTER TABLE legal_marketing_audits ENABLE ROW LEVEL SECURITY;
ALTER TABLE legal_marketing_audits FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS legal_marketing_audits_tenant_isolation ON legal_marketing_audits;
CREATE POLICY legal_marketing_audits_tenant_isolation ON legal_marketing_audits
  USING (current_setting('app.is_platform_admin', true) = 'true' OR tenant_id = current_setting('app.current_tenant_id', true))
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true' OR tenant_id = current_setting('app.current_tenant_id', true));

-- ============================================================================
-- 6. legal_dispute_cases：纠纷与用工研判及落袋文书档案表
-- ============================================================================

CREATE TABLE IF NOT EXISTS legal_dispute_cases (
  id               TEXT PRIMARY KEY,
  tenant_id        TEXT NOT NULL,
  store_id         TEXT,
  created_by       TEXT NOT NULL,
  case_type        VARCHAR(32) NOT NULL,
  title            VARCHAR(200) NOT NULL,
  city             VARCHAR(64),
  facts            JSONB NOT NULL DEFAULT '{}'::jsonb,
  playbook_payload JSONB NOT NULL,
  citations        JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at       TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_ldc_tenant_created
  ON legal_dispute_cases (tenant_id, created_at DESC)
  WHERE deleted_at IS NULL;

COMMENT ON TABLE legal_dispute_cases IS 'AI 法务官用工辞退、12315 客诉、尾款催收与侵权维权研判及落袋文书档案表';
COMMENT ON COLUMN legal_dispute_cases.id IS '研判档案主键（ldc_前缀）';
COMMENT ON COLUMN legal_dispute_cases.tenant_id IS '所属租户 ID（逻辑外键，RLS 隔离键）';
COMMENT ON COLUMN legal_dispute_cases.store_id IS '归属门店 ID（逻辑外键）';
COMMENT ON COLUMN legal_dispute_cases.created_by IS '发起人用户 ID（逻辑外键）';
COMMENT ON COLUMN legal_dispute_cases.case_type IS '研判场景类型（LABOR_DISMISS / LABOR_DAILY / COMPLAINT_12315 / DEBT / IPR_LETTER）';
COMMENT ON COLUMN legal_dispute_cases.title IS '研判案件标题';
COMMENT ON COLUMN legal_dispute_cases.city IS '门店所属省市（用于匹配地方口径）';
COMMENT ON COLUMN legal_dispute_cases.facts IS '通过 A2UI 轻快选补齐的关键事实 JSONB';
COMMENT ON COLUMN legal_dispute_cases.playbook_payload IS '定性、赔付区间、禁说雷区、安全话术、取证清单与落袋文书草稿 JSONB';
COMMENT ON COLUMN legal_dispute_cases.citations IS '经核验的地方判例与法规引用 JSONB';
COMMENT ON COLUMN legal_dispute_cases.created_at IS '创建时间（UTC）';
COMMENT ON COLUMN legal_dispute_cases.updated_at IS '更新时间（UTC）';
COMMENT ON COLUMN legal_dispute_cases.deleted_at IS '软删除时间（UTC）';

ALTER TABLE legal_dispute_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE legal_dispute_cases FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS legal_dispute_cases_tenant_isolation ON legal_dispute_cases;
CREATE POLICY legal_dispute_cases_tenant_isolation ON legal_dispute_cases
  USING (current_setting('app.is_platform_admin', true) = 'true' OR tenant_id = current_setting('app.current_tenant_id', true))
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true' OR tenant_id = current_setting('app.current_tenant_id', true));

-- ============================================================================
-- 7. legal_trial_quotas：TRIAL 套餐生命周期一次性体验配额表
-- ============================================================================

CREATE TABLE IF NOT EXISTS legal_trial_quotas (
  id         TEXT PRIMARY KEY,
  tenant_id  TEXT NOT NULL,
  meter_key  VARCHAR(64) NOT NULL,
  max_count  INTEGER NOT NULL,
  used_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_ltq_tenant_meter
  ON legal_trial_quotas (tenant_id, meter_key);

COMMENT ON TABLE legal_trial_quotas IS 'TRIAL 体验版租户法务功能生命周期一次性免费配额表';
COMMENT ON COLUMN legal_trial_quotas.id IS '体验配额主键（ltq_前缀）';
COMMENT ON COLUMN legal_trial_quotas.tenant_id IS '所属租户 ID（逻辑外键，RLS 隔离键）';
COMMENT ON COLUMN legal_trial_quotas.meter_key IS '985 法务计量键（legal.contract_review 等 4 项）';
COMMENT ON COLUMN legal_trial_quotas.max_count IS '生命周期免费体验次数上限（1 / 1 / 2 / 3）';
COMMENT ON COLUMN legal_trial_quotas.used_count IS '已消耗次数（进入执行即计入，仅排队取消或系统失败回滚）';
COMMENT ON COLUMN legal_trial_quotas.created_at IS '创建时间（UTC）';
COMMENT ON COLUMN legal_trial_quotas.updated_at IS '更新时间（UTC）';

ALTER TABLE legal_trial_quotas ENABLE ROW LEVEL SECURITY;
ALTER TABLE legal_trial_quotas FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS legal_trial_quotas_tenant_isolation ON legal_trial_quotas;
CREATE POLICY legal_trial_quotas_tenant_isolation ON legal_trial_quotas
  USING (current_setting('app.is_platform_admin', true) = 'true' OR tenant_id = current_setting('app.current_tenant_id', true))
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true' OR tenant_id = current_setting('app.current_tenant_id', true));
