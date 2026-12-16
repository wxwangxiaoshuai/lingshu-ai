-- 950: 数字员工四元能力闭环与职业档案升级（零物理外键、全中文 COMMENT、FORCE RLS、零历史兼容残留）

-- ============================================================================
-- 1. 新增强租户表：tenant_agent_bindings（单表收口 KB 精准绑定、私有技能归属与置顶）
-- ============================================================================
CREATE TABLE IF NOT EXISTS tenant_agent_bindings (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  agent_code TEXT NOT NULL,
  bound_kb_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  assigned_skill_codes JSONB NOT NULL DEFAULT '[]'::jsonb,
  pinned_skill_codes JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE tenant_agent_bindings IS '租户级数字员工能力绑定表（收口精准知识库绑定、门店私有技能归属与置顶常用招式）';
COMMENT ON COLUMN tenant_agent_bindings.id IS '租户员工能力绑定主键（Branded ID 前缀 abind_）';
COMMENT ON COLUMN tenant_agent_bindings.tenant_id IS '所属租户 ID（逻辑外键，RLS 隔离列）';
COMMENT ON COLUMN tenant_agent_bindings.agent_code IS '数字员工编码（逻辑外键指向 agent_presets.agent_code）';
COMMENT ON COLUMN tenant_agent_bindings.bound_kb_ids IS '商家为该员工精准绑定的知识库 ID 数组；为空时自动继承平台 kb_policy';
COMMENT ON COLUMN tenant_agent_bindings.assigned_skill_codes IS '归属给该员工的门店私有技能编码数组';
COMMENT ON COLUMN tenant_agent_bindings.pinned_skill_codes IS '置顶至档案 Tab 1 常用招式的私有技能编码数组（上限 2 席，为 assigned_skill_codes 子集）';
COMMENT ON COLUMN tenant_agent_bindings.updated_by IS '最近修改人用户 ID';
COMMENT ON COLUMN tenant_agent_bindings.created_at IS '创建时间（UTC）';
COMMENT ON COLUMN tenant_agent_bindings.updated_at IS '更新时间（UTC）';

CREATE UNIQUE INDEX IF NOT EXISTS ux_tenant_agent_bindings_tenant_agent
  ON tenant_agent_bindings (tenant_id, agent_code);
CREATE INDEX IF NOT EXISTS idx_tenant_agent_bindings_tenant
  ON tenant_agent_bindings (tenant_id);
CREATE INDEX IF NOT EXISTS idx_tenant_agent_bindings_bound_kbs_gin
  ON tenant_agent_bindings USING GIN (bound_kb_ids jsonb_path_ops);
CREATE INDEX IF NOT EXISTS idx_tenant_agent_bindings_assigned_skills_gin
  ON tenant_agent_bindings USING GIN (assigned_skill_codes jsonb_path_ops);

ALTER TABLE tenant_agent_bindings ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_agent_bindings FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_policy ON tenant_agent_bindings;
CREATE POLICY tenant_isolation_policy ON tenant_agent_bindings USING (
  tenant_id = current_setting('app.current_tenant_id', true)
  OR current_setting('app.is_platform_admin', true) = 'true'
);
GRANT SELECT, INSERT, UPDATE, DELETE ON tenant_agent_bindings TO lingshu_app;

-- ============================================================================
-- 2. 扩展 agent_skills：标准技能分类 + 交付示例（SSOT）+ 一键试用指令
-- ============================================================================
ALTER TABLE agent_skills
  ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'general',
  ADD COLUMN IF NOT EXISTS sample_output_title TEXT,
  ADD COLUMN IF NOT EXISTS sample_output_content TEXT,
  ADD COLUMN IF NOT EXISTS starter_prompt TEXT;

COMMENT ON COLUMN agent_skills.category IS '7 类标准技能分类：content_growth/customer_followup/sales_conversion/business_analytics/compliance_risk/system_ops/general（system_ops 仅平台可见并默认绑定总管家）';
COMMENT ON COLUMN agent_skills.sample_output_title IS '面向商家展示的交付示例标题（D1 SSOT）';
COMMENT ON COLUMN agent_skills.sample_output_content IS '面向商家展示的交付示例正文（保留换行，建议 <= 2000 字）';
COMMENT ON COLUMN agent_skills.starter_prompt IS '点击「试用示例」时预填给总管家的任务指令（<= 500 字）';

CREATE INDEX IF NOT EXISTS idx_agent_skills_tenant_category
  ON agent_skills (tenant_id, category)
  WHERE deleted_at IS NULL;

-- ============================================================================
-- 3. 扩展 agent_preset_versions：精选招式 + 三态连接器/知识库策略 + 档案引导，并彻底移除旧列 allow_external_connectors
-- ============================================================================
ALTER TABLE agent_preset_versions
  ADD COLUMN IF NOT EXISTS featured_skill_codes JSONB,
  ADD COLUMN IF NOT EXISTS connector_policy JSONB NOT NULL DEFAULT '{"mode":"ALL","allowedCategories":[],"allowedConnectorIds":[]}'::jsonb,
  ADD COLUMN IF NOT EXISTS kb_policy JSONB NOT NULL DEFAULT '{"mode":"ALL","recommendedBizScopes":[],"recommendedPlatformKbIds":[]}'::jsonb,
  ADD COLUMN IF NOT EXISTS profile_guide JSONB;

-- 按旧列 allow_external_connectors = false 回填 connector_policy 为 NONE，随后立即删除旧列（零技术债）
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_name = 'agent_preset_versions'
      AND column_name = 'allow_external_connectors'
  ) THEN
    UPDATE agent_preset_versions
    SET connector_policy = '{"mode":"NONE","allowedCategories":[],"allowedConnectorIds":[]}'::jsonb
    WHERE allow_external_connectors = FALSE;
  END IF;
END $$;

ALTER TABLE agent_preset_versions
  DROP COLUMN IF EXISTS allow_external_connectors;

COMMENT ON COLUMN agent_preset_versions.featured_skill_codes IS '员工卡片与职业档案 Tab 1 精选招式有序 skillCode 数组（Top 3~4）';
COMMENT ON COLUMN agent_preset_versions.connector_policy IS '三态连接器权限上界策略 JSONB：{mode: NONE|ALL|ALLOWLIST, allowedCategories, allowedConnectorIds}';
COMMENT ON COLUMN agent_preset_versions.kb_policy IS '三态知识库默认检索策略 JSONB：{mode: NONE|ALL|SCOPED, recommendedBizScopes, recommendedPlatformKbIds}';
COMMENT ON COLUMN agent_preset_versions.profile_guide IS '职业档案 Tab 1 开始前需要什么三项人话摘要 JSONB：{userProvides, dataScopeSummary, boundarySummary}';

-- ============================================================================
-- 4. 扩展 knowledge_bases：平台官方库行业归属 + 业务分类标准化
-- ============================================================================
ALTER TABLE knowledge_bases
  ADD COLUMN IF NOT EXISTS industry TEXT;

COMMENT ON COLUMN knowledge_bases.industry IS '平台官方库行业归属（仅 PLATFORM_SHARED 生效）：复用 TENANT_INDUSTRIES 8 大行业枚举，NULL 表示全行业通用';
COMMENT ON COLUMN knowledge_bases.biz_scope IS '知识库 6+1 标准业务分类：brand_product/marketing_campaign/service_faq/sales_script/compliance_legal/store_operations/general';

CREATE INDEX IF NOT EXISTS idx_knowledge_bases_platform_industry
  ON knowledge_bases (scope, industry, status)
  WHERE deleted_at IS NULL;

-- ============================================================================
-- 5. 存量分类数据一次性标准化清洗（代码层零历史兼容映射）
-- ============================================================================
UPDATE agent_presets
SET category = CASE category
  WHEN 'ORCHESTRATION' THEN 'ORCHESTRATION'
  WHEN 'CONTENT_GROWTH' THEN 'CONTENT_GROWTH'
  WHEN 'CUSTOMER_FOLLOWUP' THEN 'CUSTOMER_FOLLOWUP'
  WHEN 'SALES_CONVERSION' THEN 'SALES_CONVERSION'
  WHEN 'BUSINESS_ANALYTICS' THEN 'BUSINESS_ANALYTICS'
  WHEN 'COMPLIANCE_RISK' THEN 'COMPLIANCE_RISK'
  WHEN 'GROWTH' THEN 'CONTENT_GROWTH'
  WHEN 'SERVICE' THEN 'CUSTOMER_FOLLOWUP'
  WHEN 'CUSTOM' THEN 'SALES_CONVERSION'
  WHEN 'ANALYTICS' THEN 'BUSINESS_ANALYTICS'
  WHEN 'COMPLIANCE' THEN 'COMPLIANCE_RISK'
  ELSE 'CONTENT_GROWTH'
END;

ALTER TABLE agent_presets
  ALTER COLUMN category SET DEFAULT 'CONTENT_GROWTH';

UPDATE connectors
SET category = 'office_general'
WHERE category IS NULL
   OR category NOT IN (
     'social_media',
     'local_life',
     'crm_im',
     'voice_comm',
     'ecommerce_live',
     'data_bi',
     'office_general'
   );

ALTER TABLE connectors
  ALTER COLUMN category SET DEFAULT 'office_general';

UPDATE knowledge_bases
SET biz_scope = 'general'
WHERE biz_scope IS NULL
   OR biz_scope NOT IN (
     'brand_product',
     'marketing_campaign',
     'service_faq',
     'sales_script',
     'compliance_legal',
     'store_operations',
     'general'
   );

ALTER TABLE knowledge_bases
  ALTER COLUMN biz_scope SET DEFAULT 'general',
  ALTER COLUMN biz_scope SET NOT NULL;
