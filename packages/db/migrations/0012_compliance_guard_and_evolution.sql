-- 980: 全域合规闸门、多层词库底座与双层可进化静态改写候选表
-- 硬约束：零物理外键、全表全列中文 COMMENT、显式 owner_scope 约束、FORCE RLS 读写分离策略

-- 1. 合规词库主表
CREATE TABLE IF NOT EXISTS compliance_dictionaries (
  id TEXT PRIMARY KEY,
  owner_scope TEXT NOT NULL,
  tenant_id TEXT,
  layer TEXT NOT NULL,
  code TEXT,
  name TEXT NOT NULL,
  industry TEXT,
  channel TEXT NOT NULL DEFAULT 'GENERAL',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  description TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ,
  CONSTRAINT chk_cdict_owner_scope CHECK (
    (owner_scope = 'PLATFORM' AND tenant_id IS NULL)
    OR (owner_scope = 'TENANT' AND tenant_id IS NOT NULL)
  )
);

COMMENT ON TABLE compliance_dictionaries IS '全域合规词库主表（平台基础/行业/渠道词库与租户黑白名单）';
COMMENT ON COLUMN compliance_dictionaries.id IS '词库主键 Branded ID（cdict_前缀）';
COMMENT ON COLUMN compliance_dictionaries.owner_scope IS '归属域：PLATFORM（平台公开词库）或 TENANT（租户私有词库）';
COMMENT ON COLUMN compliance_dictionaries.tenant_id IS '所属租户 ID（逻辑外键，PLATFORM 时为 NULL，TENANT 时必填）';
COMMENT ON COLUMN compliance_dictionaries.layer IS '五层词库分类：PLATFORM_BASE/PLATFORM_INDUSTRY/PLATFORM_CHANNEL/TENANT_BLACKLIST/TENANT_WHITELIST';
COMMENT ON COLUMN compliance_dictionaries.code IS '平台词库稳定编码，供幂等 Seed 与运维索引';
COMMENT ON COLUMN compliance_dictionaries.name IS '词库中文名称';
COMMENT ON COLUMN compliance_dictionaries.industry IS '适用行业编码（复用 TENANT_INDUSTRIES，可空）';
COMMENT ON COLUMN compliance_dictionaries.channel IS '适用渠道编码（默认 GENERAL）';
COMMENT ON COLUMN compliance_dictionaries.is_active IS '是否启用';
COMMENT ON COLUMN compliance_dictionaries.description IS '词库说明';
COMMENT ON COLUMN compliance_dictionaries.created_at IS '创建时间（UTC）';
COMMENT ON COLUMN compliance_dictionaries.updated_at IS '更新时间（UTC）';
COMMENT ON COLUMN compliance_dictionaries.deleted_at IS '软删除时间（UTC）';

CREATE UNIQUE INDEX IF NOT EXISTS uq_cdict_platform_code
  ON compliance_dictionaries (code)
  WHERE owner_scope = 'PLATFORM' AND deleted_at IS NULL AND code IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_cdict_tenant_layer
  ON compliance_dictionaries (owner_scope, tenant_id, layer);

-- 2. 合规词条明细表
CREATE TABLE IF NOT EXISTS compliance_word_entries (
  id TEXT PRIMARY KEY,
  dictionary_id TEXT NOT NULL,
  owner_scope TEXT NOT NULL,
  tenant_id TEXT,
  word TEXT NOT NULL,
  normalized_word TEXT NOT NULL,
  match_mode TEXT NOT NULL DEFAULT 'CONTAINS',
  safe_phrases JSONB NOT NULL DEFAULT '[]'::jsonb,
  severity TEXT NOT NULL DEFAULT 'BLOCK',
  allow_tenant_whitelist BOOLEAN NOT NULL DEFAULT FALSE,
  category TEXT NOT NULL DEFAULT '广告法通用',
  legal_basis TEXT NOT NULL DEFAULT '中华人民共和国广告法相关规定',
  suggested_replacement TEXT,
  qualification_note TEXT,
  qualification_file_id TEXT,
  expires_at TIMESTAMPTZ,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ,
  CONSTRAINT chk_cword_owner_scope CHECK (
    (owner_scope = 'PLATFORM' AND tenant_id IS NULL)
    OR (owner_scope = 'TENANT' AND tenant_id IS NOT NULL)
  )
);

COMMENT ON TABLE compliance_word_entries IS '全域合规词条明细表（支持防误杀边界、安全排除词组与持证白名单有效期）';
COMMENT ON COLUMN compliance_word_entries.id IS '词条主键 Branded ID（cword_前缀）';
COMMENT ON COLUMN compliance_word_entries.dictionary_id IS '所属词库 ID（逻辑外键，指向 compliance_dictionaries.id）';
COMMENT ON COLUMN compliance_word_entries.owner_scope IS '归属域冗余列：PLATFORM 或 TENANT，支撑单表过滤与 RLS';
COMMENT ON COLUMN compliance_word_entries.tenant_id IS '所属租户 ID（逻辑外键，PLATFORM 为 NULL，TENANT 必填）';
COMMENT ON COLUMN compliance_word_entries.word IS '原始词条文本';
COMMENT ON COLUMN compliance_word_entries.normalized_word IS '抗变体归一化后的词条文本，用于去重与 DFA 编译';
COMMENT ON COLUMN compliance_word_entries.match_mode IS '匹配模式：CONTAINS（子串）或 WORD_BOUNDARY（英文数字词边界）';
COMMENT ON COLUMN compliance_word_entries.safe_phrases IS '安全排除词组 JSON 数组（如["第一时间"]），防止正常表达误杀';
COMMENT ON COLUMN compliance_word_entries.severity IS '严重级别：BLOCK（硬拦截）或 WARN（告警）';
COMMENT ON COLUMN compliance_word_entries.allow_tenant_whitelist IS '是否允许租户持证加白（默认 false，仅平台行业词可开放）';
COMMENT ON COLUMN compliance_word_entries.category IS '违规分类标签（如广告法极限词、引流词）';
COMMENT ON COLUMN compliance_word_entries.legal_basis IS '中文法规或平台规范依据';
COMMENT ON COLUMN compliance_word_entries.suggested_replacement IS '平台或租户默认建议替换词';
COMMENT ON COLUMN compliance_word_entries.qualification_note IS '持证白名单资质说明（租户白名单必填）';
COMMENT ON COLUMN compliance_word_entries.qualification_file_id IS '持证白名单资质文件 ID（逻辑外键，指向 storage_files.id）';
COMMENT ON COLUMN compliance_word_entries.expires_at IS '资质有效期截止时间（UTC，过期后 DFA 自动停止豁免）';
COMMENT ON COLUMN compliance_word_entries.is_active IS '是否启用';
COMMENT ON COLUMN compliance_word_entries.created_by IS '创建人用户 ID（逻辑外键）';
COMMENT ON COLUMN compliance_word_entries.created_at IS '创建时间（UTC）';
COMMENT ON COLUMN compliance_word_entries.updated_at IS '更新时间（UTC）';
COMMENT ON COLUMN compliance_word_entries.deleted_at IS '软删除时间（UTC）';

CREATE UNIQUE INDEX IF NOT EXISTS uq_cword_dict_norm
  ON compliance_word_entries (dictionary_id, normalized_word)
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_cword_scope_tenant_active
  ON compliance_word_entries (owner_scope, tenant_id, is_active);
CREATE INDEX IF NOT EXISTS idx_cword_dict_id
  ON compliance_word_entries (dictionary_id);

-- 3. 租户合规策略配置表（1:1）
CREATE TABLE IF NOT EXISTS compliance_tenant_policies (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  reach_start_minute INTEGER NOT NULL DEFAULT 510,
  reach_end_minute INTEGER NOT NULL DEFAULT 1200,
  updated_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_cpol_reach_window CHECK (
    reach_start_minute >= 480
    AND reach_end_minute <= 1260
    AND reach_start_minute < reach_end_minute
  )
);

COMMENT ON TABLE compliance_tenant_policies IS '租户级合规策略配置表（触达时段只严不宽配置）';
COMMENT ON COLUMN compliance_tenant_policies.id IS '策略主键 Branded ID（cpol_前缀）';
COMMENT ON COLUMN compliance_tenant_policies.tenant_id IS '所属租户 ID（逻辑外键，单租户唯一）';
COMMENT ON COLUMN compliance_tenant_policies.reach_start_minute IS '东八区每日允许触达起始分钟数（默认 510 即 08:30，不得早于 480 即 08:00）';
COMMENT ON COLUMN compliance_tenant_policies.reach_end_minute IS '东八区每日允许触达截止分钟数（默认 1200 即 20:00，不得晚于 1260 即 21:00）';
COMMENT ON COLUMN compliance_tenant_policies.updated_by IS '最后修改人用户 ID（逻辑外键）';
COMMENT ON COLUMN compliance_tenant_policies.created_at IS '创建时间（UTC）';
COMMENT ON COLUMN compliance_tenant_policies.updated_at IS '更新时间（UTC）';

CREATE UNIQUE INDEX IF NOT EXISTS uq_cpol_tenant_id
  ON compliance_tenant_policies (tenant_id);

-- 4. 双层可进化静态改写候选表
CREATE TABLE IF NOT EXISTS compliance_rewrite_candidates (
  id TEXT PRIMARY KEY,
  owner_scope TEXT NOT NULL,
  tenant_id TEXT,
  normalized_word TEXT NOT NULL,
  candidate_replacement TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'CANDIDATE',
  source TEXT NOT NULL DEFAULT 'LLM_EVOLVED',
  accepted_count INTEGER NOT NULL DEFAULT 0,
  rejected_count INTEGER NOT NULL DEFAULT 0,
  wilson_score_bps INTEGER NOT NULL DEFAULT 0,
  decision_confidence_bps INTEGER,
  decision_reason TEXT,
  distinct_tenant_count INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_crwc_owner_scope CHECK (
    (owner_scope = 'PLATFORM' AND tenant_id IS NULL)
    OR (owner_scope = 'TENANT' AND tenant_id IS NOT NULL)
  )
);

COMMENT ON TABLE compliance_rewrite_candidates IS '双层可进化静态改写候选池（租户隔离候选与平台聚合候选）';
COMMENT ON COLUMN compliance_rewrite_candidates.id IS '候选记录主键 Branded ID（crwc_前缀）';
COMMENT ON COLUMN compliance_rewrite_candidates.owner_scope IS '归属域：PLATFORM 或 TENANT';
COMMENT ON COLUMN compliance_rewrite_candidates.tenant_id IS '所属租户 ID（逻辑外键，PLATFORM 为 NULL，TENANT 必填）';
COMMENT ON COLUMN compliance_rewrite_candidates.normalized_word IS '对应违禁词归一化形式';
COMMENT ON COLUMN compliance_rewrite_candidates.candidate_replacement IS '候选静态替换短语';
COMMENT ON COLUMN compliance_rewrite_candidates.status IS '候选状态：CANDIDATE/ACTIVE/ARCHIVED/REJECTED';
COMMENT ON COLUMN compliance_rewrite_candidates.source IS '候选来源：LLM_EVOLVED/ADMIN_CURATED/MERCHANT_EDITED';
COMMENT ON COLUMN compliance_rewrite_candidates.accepted_count IS '商家累计采纳次数';
COMMENT ON COLUMN compliance_rewrite_candidates.rejected_count IS '商家累计拒绝次数';
COMMENT ON COLUMN compliance_rewrite_candidates.wilson_score_bps IS 'Wilson 置信下界采纳分（整型万分比 0..10000）';
COMMENT ON COLUMN compliance_rewrite_candidates.decision_confidence_bps IS '最近一次决策打分置信度（整型万分比 0..10000）';
COMMENT ON COLUMN compliance_rewrite_candidates.decision_reason IS '最近一次晋升或驳回裁决说明';
COMMENT ON COLUMN compliance_rewrite_candidates.distinct_tenant_count IS '平台级候选聚合的不同采纳租户数';
COMMENT ON COLUMN compliance_rewrite_candidates.created_at IS '创建时间（UTC）';
COMMENT ON COLUMN compliance_rewrite_candidates.updated_at IS '更新时间（UTC）';

CREATE UNIQUE INDEX IF NOT EXISTS uq_crwc_scope_word_cand
  ON compliance_rewrite_candidates (owner_scope, COALESCE(tenant_id, ''), normalized_word, candidate_replacement);
CREATE UNIQUE INDEX IF NOT EXISTS uq_crwc_active_per_word
  ON compliance_rewrite_candidates (owner_scope, COALESCE(tenant_id, ''), normalized_word)
  WHERE status = 'ACTIVE';
CREATE INDEX IF NOT EXISTS idx_crwc_scope_tenant_status
  ON compliance_rewrite_candidates (owner_scope, tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_crwc_norm_word
  ON compliance_rewrite_candidates (normalized_word);

-- 5. FORCE RLS 读写分离策略（对齐 DR-01 与 0003 规范）
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'compliance_dictionaries',
    'compliance_word_entries',
    'compliance_rewrite_candidates'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);

    EXECUTE format('DROP POLICY IF EXISTS p_%s_select ON %I', tbl, tbl);
    EXECUTE format(
      'CREATE POLICY p_%s_select ON %I FOR SELECT
       USING (
         current_setting(''app.is_platform_admin'', true) = ''true''
         OR owner_scope = ''PLATFORM''
         OR tenant_id = current_setting(''app.current_tenant_id'', true)
       )',
      tbl, tbl
    );

    EXECUTE format('DROP POLICY IF EXISTS p_%s_insert ON %I', tbl, tbl);
    EXECUTE format(
      'CREATE POLICY p_%s_insert ON %I FOR INSERT
       WITH CHECK (
         current_setting(''app.is_platform_admin'', true) = ''true''
         OR (owner_scope = ''TENANT'' AND tenant_id = current_setting(''app.current_tenant_id'', true))
       )',
      tbl, tbl
    );

    EXECUTE format('DROP POLICY IF EXISTS p_%s_update ON %I', tbl, tbl);
    EXECUTE format(
      'CREATE POLICY p_%s_update ON %I FOR UPDATE
       USING (
         current_setting(''app.is_platform_admin'', true) = ''true''
         OR (owner_scope = ''TENANT'' AND tenant_id = current_setting(''app.current_tenant_id'', true))
       )
       WITH CHECK (
         current_setting(''app.is_platform_admin'', true) = ''true''
         OR (owner_scope = ''TENANT'' AND tenant_id = current_setting(''app.current_tenant_id'', true))
       )',
      tbl, tbl
    );

    EXECUTE format('DROP POLICY IF EXISTS p_%s_delete ON %I', tbl, tbl);
    EXECUTE format(
      'CREATE POLICY p_%s_delete ON %I FOR DELETE
       USING (
         current_setting(''app.is_platform_admin'', true) = ''true''
         OR (owner_scope = ''TENANT'' AND tenant_id = current_setting(''app.current_tenant_id'', true))
       )',
      tbl, tbl
    );
  END LOOP;

  -- compliance_tenant_policies 为纯租户表，采用标准双分支模板
  ALTER TABLE compliance_tenant_policies ENABLE ROW LEVEL SECURITY;
  ALTER TABLE compliance_tenant_policies FORCE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS tenant_isolation_policy ON compliance_tenant_policies;
  CREATE POLICY tenant_isolation_policy ON compliance_tenant_policies
    USING (
      current_setting('app.is_platform_admin', true) = 'true'
      OR tenant_id = current_setting('app.current_tenant_id', true)
    )
    WITH CHECK (
      current_setting('app.is_platform_admin', true) = 'true'
      OR tenant_id = current_setting('app.current_tenant_id', true)
    );

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lingshu_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON
      compliance_dictionaries,
      compliance_word_entries,
      compliance_tenant_policies,
      compliance_rewrite_candidates
    TO lingshu_app;
  END IF;
END $$;
