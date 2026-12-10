-- 0018_agent_hitl_presets_skills_memories.sql
-- Feature 971（W2-5b）：分级 HITL 审批、100% 数据驱动数字员工 Preset/版本、三层 Skill、L3 偏好记忆与 4 维观测索引
-- 严格遵守：零物理外键、逻辑外键全建复合索引、全表全列中文 COMMENT、租户表 FORCE RLS 强制隔离

-- 1. 增量扩展 agent_sessions（代际保留 preset_version 与单会话临时雇佣放行清单）
ALTER TABLE agent_sessions
  ADD COLUMN IF NOT EXISTS preset_version INTEGER,
  ADD COLUMN IF NOT EXISTS temp_hired_agents JSONB NOT NULL DEFAULT '[]'::jsonb;

COMMENT ON COLUMN agent_sessions.preset_version IS '会话锁定的数字员工模板版本号（代际保留，历史会话为 NULL）';
COMMENT ON COLUMN agent_sessions.temp_hired_agents IS '本会话已付费放行的 LITE 临时雇佣数字员工清单 JSONB（单会话有效）';

-- 2. 增量扩展 agent_runs（无 JOIN 4 维观测冗余列 preset_version 与 Resume 溯源列）
ALTER TABLE agent_runs
  ADD COLUMN IF NOT EXISTS preset_version INTEGER,
  ADD COLUMN IF NOT EXISTS resumed_from_approval_id TEXT;

COMMENT ON COLUMN agent_runs.preset_version IS '执行本次 Run 的数字员工模板版本号冗余列（4 维观测无 JOIN 聚合）';
COMMENT ON COLUMN agent_runs.resumed_from_approval_id IS '触发本次 Resume Run 的审批单 ID（逻辑外键指向 hitl_approvals.id）';
COMMENT ON COLUMN agent_runs.turn_end_reason IS '终态结束原因（11 枚举：含 HITL_SUSPENDED 与 ADMIN_KILLED）';

CREATE INDEX IF NOT EXISTS idx_agent_runs_obs_created
  ON agent_runs (created_at DESC, tenant_id, agent_code, preset_version);

CREATE INDEX IF NOT EXISTS idx_agent_runs_tenant_obs_created
  ON agent_runs (tenant_id, created_at DESC, agent_code, preset_version);

CREATE INDEX IF NOT EXISTS idx_agent_runs_tenant_resumed_approval
  ON agent_runs (tenant_id, resumed_from_approval_id)
  WHERE resumed_from_approval_id IS NOT NULL;

-- 3. 分级 HITL 人工审批表（含行内改稿 diff、双审计与方案 A+ 去重索引）
CREATE TABLE IF NOT EXISTS hitl_approvals (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT,
  session_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  resume_run_id TEXT,
  agent_code TEXT NOT NULL,
  action_type TEXT NOT NULL,
  tool_name TEXT NOT NULL,
  tool_call_id TEXT NOT NULL,
  level TEXT NOT NULL,
  required_permission TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING',
  original_args JSONB NOT NULL DEFAULT '{}'::jsonb,
  edited_args JSONB,
  edit_diff JSONB,
  edit_distance_bps INTEGER,
  checkpoint_ref JSONB,
  requested_by TEXT NOT NULL,
  decided_by TEXT,
  decided_by_role TEXT,
  decision_reason TEXT,
  decision_idempotency_key TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  decided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE hitl_approvals IS '分级 HITL 人工审批单主表（支持跨无状态实例挂起恢复、行内改稿 diff 与跨角色代批双审计）';
COMMENT ON COLUMN hitl_approvals.id IS '审批单主键（hitl_*）';
COMMENT ON COLUMN hitl_approvals.tenant_id IS '所属租户 ID（FORCE RLS 强制隔离键）';
COMMENT ON COLUMN hitl_approvals.store_id IS '归属门店 ID（门店级代批与渐进授权隔离键）';
COMMENT ON COLUMN hitl_approvals.session_id IS '所属会话 ID（逻辑外键指向 agent_sessions.id）';
COMMENT ON COLUMN hitl_approvals.run_id IS '触发挂起的 Run ID（逻辑外键指向 agent_runs.id）';
COMMENT ON COLUMN hitl_approvals.resume_run_id IS '审批裁决后触发续跑的 Run ID（逻辑外键指向 agent_runs.id）';
COMMENT ON COLUMN hitl_approvals.agent_code IS '触发审批的数字员工编码';
COMMENT ON COLUMN hitl_approvals.action_type IS '高风险动作类型（如 content.publish / agent.temp_hire）';
COMMENT ON COLUMN hitl_approvals.tool_name IS '被拦截的工具名';
COMMENT ON COLUMN hitl_approvals.tool_call_id IS '模型原始 tool_call_id';
COMMENT ON COLUMN hitl_approvals.level IS '审批等级：L2_INLINE_CONFIRM / L3_STRONG_APPROVAL';
COMMENT ON COLUMN hitl_approvals.required_permission IS '审批裁决所需原子权限码（agent.temp_hire 固定为 workspace.chat）';
COMMENT ON COLUMN hitl_approvals.title IS '审批卡片标题';
COMMENT ON COLUMN hitl_approvals.summary IS '审批卡片摘要';
COMMENT ON COLUMN hitl_approvals.status IS '审批状态：PENDING / APPROVED / APPROVED_WITH_EDITS / REJECTED / EXPIRED / CANCELLED';
COMMENT ON COLUMN hitl_approvals.original_args IS '原始工具调用参数 JSONB';
COMMENT ON COLUMN hitl_approvals.edited_args IS '行内改稿后的工具参数 JSONB';
COMMENT ON COLUMN hitl_approvals.edit_diff IS '行内改稿前后结构化字段级 before/after diff JSONB';
COMMENT ON COLUMN hitl_approvals.edit_distance_bps IS '改稿幅度万分比（0..10000 整数）';
COMMENT ON COLUMN hitl_approvals.checkpoint_ref IS '挂起时刻会话归档检查点与渠道上下文引用 JSONB';
COMMENT ON COLUMN hitl_approvals.requested_by IS '发起人用户 ID（双审计发起侧）';
COMMENT ON COLUMN hitl_approvals.decided_by IS '审批人用户 ID（双审计背书侧）';
COMMENT ON COLUMN hitl_approvals.decided_by_role IS '审批人角色快照（tenant_owner / store_manager / store_operator）';
COMMENT ON COLUMN hitl_approvals.decision_reason IS '审批意见或驳回修改原因';
COMMENT ON COLUMN hitl_approvals.decision_idempotency_key IS '裁决请求幂等键（同租户唯一防重放）';
COMMENT ON COLUMN hitl_approvals.expires_at IS '审批有效期截止时间（默认创建后 +24h）';
COMMENT ON COLUMN hitl_approvals.decided_at IS '审批裁决或过期/作废终态时间';
COMMENT ON COLUMN hitl_approvals.created_at IS '创建时间';
COMMENT ON COLUMN hitl_approvals.updated_at IS '更新时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_hitl_approvals_session_action_pending
  ON hitl_approvals (tenant_id, session_id, action_type)
  WHERE status = 'PENDING';

CREATE UNIQUE INDEX IF NOT EXISTS uq_hitl_approvals_decision_idem
  ON hitl_approvals (tenant_id, decision_idempotency_key)
  WHERE decision_idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_hitl_approvals_pending_expires
  ON hitl_approvals (expires_at ASC)
  WHERE status = 'PENDING';

CREATE INDEX IF NOT EXISTS idx_hitl_approvals_tenant_session_created
  ON hitl_approvals (tenant_id, session_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_hitl_approvals_obs_created
  ON hitl_approvals (created_at DESC, tenant_id, agent_code, status);

-- 4. 平台数字员工 Preset 主表（纯底层能力资产，零商业化字段）
CREATE TABLE IF NOT EXISTS agent_presets (
  id TEXT PRIMARY KEY,
  agent_code TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  icon TEXT,
  category TEXT NOT NULL DEFAULT 'GENERAL',
  is_official BOOLEAN NOT NULL DEFAULT FALSE,
  is_protected BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  published_version INTEGER,
  canary_version INTEGER,
  canary_percent INTEGER NOT NULL DEFAULT 0,
  canary_tenant_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE agent_presets IS '平台数字员工 Preset 主表（100% 数据驱动纯能力资产，零商业化套餐字段）';
COMMENT ON COLUMN agent_presets.id IS 'Preset 主键（aprs_*）';
COMMENT ON COLUMN agent_presets.agent_code IS '数字员工唯一编码 slug（如 orchestrator / acquisition）';
COMMENT ON COLUMN agent_presets.name IS '数字员工中文显示名';
COMMENT ON COLUMN agent_presets.description IS '数字员工能力简介';
COMMENT ON COLUMN agent_presets.icon IS '可选员工图标标识（为空时前端按名称首字兜底）';
COMMENT ON COLUMN agent_presets.category IS '业务分类（如 ORCHESTRATION / GROWTH / SERVICE / COMPLIANCE）';
COMMENT ON COLUMN agent_presets.is_official IS '是否 11 位官方初始 Seed 员工';
COMMENT ON COLUMN agent_presets.is_protected IS '是否受保护禁删（仅 orchestrator 为 TRUE）';
COMMENT ON COLUMN agent_presets.status IS '启用状态：ACTIVE / DISABLED';
COMMENT ON COLUMN agent_presets.published_version IS '当前生效正式版本号';
COMMENT ON COLUMN agent_presets.canary_version IS '当前唯一灰度版本号（NULL 表示无灰度）';
COMMENT ON COLUMN agent_presets.canary_percent IS '确定性分桶灰度比例（0..100 整数）';
COMMENT ON COLUMN agent_presets.canary_tenant_ids IS '灰度白名单租户 ID 列表 JSONB';
COMMENT ON COLUMN agent_presets.deleted_at IS '软删除时间';
COMMENT ON COLUMN agent_presets.created_at IS '创建时间';
COMMENT ON COLUMN agent_presets.updated_at IS '更新时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_presets_agent_code
  ON agent_presets (agent_code);

CREATE INDEX IF NOT EXISTS idx_agent_presets_status
  ON agent_presets (status)
  WHERE deleted_at IS NULL;

-- 5. 平台数字员工 Preset 版本快照表（已发布版本内容不可变）
CREATE TABLE IF NOT EXISTS agent_preset_versions (
  id TEXT PRIMARY KEY,
  preset_id TEXT NOT NULL,
  agent_code TEXT NOT NULL,
  version INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'DRAFT',
  system_prompt TEXT NOT NULL,
  model_profile_key TEXT NOT NULL DEFAULT 'chat.default',
  allowed_tools JSONB NOT NULL DEFAULT '[]'::jsonb,
  bound_skill_codes JSONB,
  harness_policy JSONB NOT NULL DEFAULT '{}'::jsonb,
  hitl_action_overrides JSONB NOT NULL DEFAULT '{}'::jsonb,
  change_note TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL,
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE agent_preset_versions IS '数字员工 Preset 不可变版本快照表（支撑草稿/发布/单灰度/回滚与老会话代际保留）';
COMMENT ON COLUMN agent_preset_versions.id IS '版本快照主键（aprsv_*）';
COMMENT ON COLUMN agent_preset_versions.preset_id IS '所属 Preset 主键（逻辑外键指向 agent_presets.id）';
COMMENT ON COLUMN agent_preset_versions.agent_code IS '冗余数字员工编码';
COMMENT ON COLUMN agent_preset_versions.version IS '同员工单调递增版本号（从 1 开始）';
COMMENT ON COLUMN agent_preset_versions.status IS '版本状态：DRAFT / PUBLISHED / CANARY / ARCHIVED';
COMMENT ON COLUMN agent_preset_versions.system_prompt IS '人设系统提示词';
COMMENT ON COLUMN agent_preset_versions.model_profile_key IS '模型路由 Profile Key（默认 chat.default）';
COMMENT ON COLUMN agent_preset_versions.allowed_tools IS '允许调用的工具白名单 JSONB（官方默认含 read_attachment 与 skill_load）';
COMMENT ON COLUMN agent_preset_versions.bound_skill_codes IS '绑定加载的平台/行业 Skill 编码列表 JSONB（NULL 不限制，空数组 [] 不加载平台/行业 Skill）';
COMMENT ON COLUMN agent_preset_versions.harness_policy IS '经系统硬天花板钳制后的 Harness 运行策略 JSONB';
COMMENT ON COLUMN agent_preset_versions.hitl_action_overrides IS '动作级 HITL 等级覆写映射 JSONB';
COMMENT ON COLUMN agent_preset_versions.change_note IS '版本变更说明';
COMMENT ON COLUMN agent_preset_versions.created_by IS '版本创建人用户 ID';
COMMENT ON COLUMN agent_preset_versions.published_at IS '正式发布时间';
COMMENT ON COLUMN agent_preset_versions.created_at IS '创建时间';
COMMENT ON COLUMN agent_preset_versions.updated_at IS '更新时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_preset_versions_code_ver
  ON agent_preset_versions (agent_code, version);

CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_preset_versions_published
  ON agent_preset_versions (agent_code)
  WHERE status = 'PUBLISHED';

CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_preset_versions_canary
  ON agent_preset_versions (agent_code)
  WHERE status = 'CANARY';

CREATE INDEX IF NOT EXISTS idx_agent_preset_versions_preset_id
  ON agent_preset_versions (preset_id, version DESC);

-- 6. 三层 Skill Plane 主表（PLATFORM / INDUSTRY 统一归属 PLATFORM_TENANT_ID + FORCE RLS）
CREATE TABLE IF NOT EXISTS agent_skills (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  skill_code TEXT NOT NULL,
  scope TEXT NOT NULL,
  industry_code TEXT,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  content TEXT NOT NULL,
  locked BOOLEAN NOT NULL DEFAULT FALSE,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_by TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE agent_skills IS '三层数字员工技能表（平台/行业/租户分层覆盖，PLATFORM/INDUSTRY 统一归属 PLATFORM_TENANT_ID + FORCE RLS）';
COMMENT ON COLUMN agent_skills.id IS '技能主键（askl_*）';
COMMENT ON COLUMN agent_skills.tenant_id IS '所属租户 ID（平台与行业技能固定为 tn_platform，FORCE RLS 强制隔离）';
COMMENT ON COLUMN agent_skills.skill_code IS '技能编码 slug（同码按 TENANT > INDUSTRY > PLATFORM 合并）';
COMMENT ON COLUMN agent_skills.scope IS '技能作用域：PLATFORM / INDUSTRY / TENANT';
COMMENT ON COLUMN agent_skills.industry_code IS '行业编码（scope=INDUSTRY 时必填）';
COMMENT ON COLUMN agent_skills.title IS '技能标题';
COMMENT ON COLUMN agent_skills.summary IS '层 2 目录摘要（<=300 字，供按需披露）';
COMMENT ON COLUMN agent_skills.content IS '完整方法论正文（租户私有 <=8000 字，经 skill_load 按需加载）';
COMMENT ON COLUMN agent_skills.locked IS '是否平台锁定防下层覆写（仅 PLATFORM 生效）';
COMMENT ON COLUMN agent_skills.enabled IS '是否启用';
COMMENT ON COLUMN agent_skills.created_by IS '创建人用户 ID';
COMMENT ON COLUMN agent_skills.updated_by IS '最后修改人用户 ID';
COMMENT ON COLUMN agent_skills.deleted_at IS '软删除时间';
COMMENT ON COLUMN agent_skills.created_at IS '创建时间';
COMMENT ON COLUMN agent_skills.updated_at IS '更新时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_skills_scope_code
  ON agent_skills (tenant_id, scope, COALESCE(industry_code, ''), skill_code)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_agent_skills_tenant_enabled
  ON agent_skills (tenant_id, scope, enabled)
  WHERE deleted_at IS NULL;

-- 7. L3 租户偏好记忆与渐进授权状态表（TENANT / STORE 双作用域）
CREATE TABLE IF NOT EXISTS tenant_agent_memories (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT,
  scope TEXT NOT NULL,
  category TEXT NOT NULL,
  agent_code TEXT,
  memory_key TEXT NOT NULL,
  content TEXT NOT NULL,
  weight INTEGER NOT NULL DEFAULT 100,
  trust_state JSONB,
  source_type TEXT NOT NULL DEFAULT 'MANUAL',
  source_ref_id TEXT,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_by TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE tenant_agent_memories IS 'L3 租户偏好记忆与门店级渐进授权状态主表（层 3 静态快照注入保持 Prompt Cache 稳定）';
COMMENT ON COLUMN tenant_agent_memories.id IS '记忆主键（amem_*）';
COMMENT ON COLUMN tenant_agent_memories.tenant_id IS '所属租户 ID（FORCE RLS 强制隔离键）';
COMMENT ON COLUMN tenant_agent_memories.store_id IS '归属门店 ID（TENANT 品牌级为 NULL，STORE 门店级必填）';
COMMENT ON COLUMN tenant_agent_memories.scope IS '作用域：TENANT（品牌级）/ STORE（门店级）';
COMMENT ON COLUMN tenant_agent_memories.category IS '分类：TONE / TABOO / HABIT / PROFILE / PROGRESSIVE_TRUST';
COMMENT ON COLUMN tenant_agent_memories.agent_code IS '限定数字员工编码（NULL 表示全员工共享；PROGRESSIVE_TRUST 必填）';
COMMENT ON COLUMN tenant_agent_memories.memory_key IS '同作用域与分类下的唯一业务键（PROGRESSIVE_TRUST 为 action_type）';
COMMENT ON COLUMN tenant_agent_memories.content IS '静态偏好文本（严禁包含时间戳或动态分值）';
COMMENT ON COLUMN tenant_agent_memories.weight IS '静态优先级权重（0..1000 整数，越大越优先注入）';
COMMENT ON COLUMN tenant_agent_memories.trust_state IS '渐进授权状态 JSONB（consecutiveApprovedCount / upgradedToAuto / upgradedBy / updatedAt）';
COMMENT ON COLUMN tenant_agent_memories.source_type IS '来源类型：MANUAL / HITL_EDIT / PROGRESSIVE_TRUST';
COMMENT ON COLUMN tenant_agent_memories.source_ref_id IS '来源溯源 ID（如 hitl_* 审批单 ID）';
COMMENT ON COLUMN tenant_agent_memories.enabled IS '是否启用';
COMMENT ON COLUMN tenant_agent_memories.created_by IS '创建人用户 ID';
COMMENT ON COLUMN tenant_agent_memories.updated_by IS '最后修改人用户 ID';
COMMENT ON COLUMN tenant_agent_memories.deleted_at IS '软删除时间';
COMMENT ON COLUMN tenant_agent_memories.created_at IS '创建时间';
COMMENT ON COLUMN tenant_agent_memories.updated_at IS '更新时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_tenant_agent_memories_key
  ON tenant_agent_memories (
    tenant_id,
    scope,
    COALESCE(store_id, ''),
    category,
    COALESCE(agent_code, ''),
    memory_key
  )
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_tenant_agent_memories_inject
  ON tenant_agent_memories (tenant_id, enabled, scope, store_id, weight DESC, id ASC)
  WHERE deleted_at IS NULL AND category <> 'PROGRESSIVE_TRUST';

-- 8. 统一启用租户表 FORCE RLS 与全表 lingshu_app 授权
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['hitl_approvals', 'agent_skills', 'tenant_agent_memories']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_policy ON %I', tbl);
    EXECUTE format($p$
      CREATE POLICY tenant_isolation_policy ON %I
        USING (
          current_setting('app.is_platform_admin', true) = 'true'
          OR tenant_id = current_setting('app.current_tenant_id', true)
        )
        WITH CHECK (
          current_setting('app.is_platform_admin', true) = 'true'
          OR tenant_id = current_setting('app.current_tenant_id', true)
        )
    $p$, tbl);

    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lingshu_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO lingshu_app', tbl);
    END IF;
  END LOOP;

  FOREACH tbl IN ARRAY ARRAY['agent_presets', 'agent_preset_versions']
  LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lingshu_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO lingshu_app', tbl);
    END IF;
  END LOOP;
END $$;
