-- 0051: 无官网 GEO 三明治获客系统数据表、RLS 策略、935 扫码介质列与旧占位 Skill 幂等迁移
-- 严格遵守：零物理外键 DDL、全逻辑外键带索引、全表全列中文 COMMENT、9 张租户表 FORCE RLS

CREATE TABLE IF NOT EXISTS geo_tenant_states (
  tenant_id TEXT PRIMARY KEY,
  trial_diagnosis_used INTEGER NOT NULL DEFAULT 0,
  trial_draft_used INTEGER NOT NULL DEFAULT 0,
  downgrade_grace_deadline_at TIMESTAMPTZ,
  downgrade_source_plan TEXT,
  downgrade_retained_store_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
COMMENT ON TABLE geo_tenant_states IS 'GEO租户级生命周期与一次性体验计数状态表';
COMMENT ON COLUMN geo_tenant_states.tenant_id IS '租户ID（主键，逻辑关联tenants.id）';
COMMENT ON COLUMN geo_tenant_states.trial_diagnosis_used IS 'TRIAL免费首诊已用次数';
COMMENT ON COLUMN geo_tenant_states.trial_draft_used IS 'TRIAL免费试稿已用次数';
COMMENT ON COLUMN geo_tenant_states.downgrade_grace_deadline_at IS 'PRO降级LITE多门店收敛7天宽限期截止时间';
COMMENT ON COLUMN geo_tenant_states.downgrade_source_plan IS '触发降级宽限期的原套餐编码';
COMMENT ON COLUMN geo_tenant_states.downgrade_retained_store_id IS 'PRO降级LITE期间商家指定保留的主力门店ID';
COMMENT ON COLUMN geo_tenant_states.created_at IS '创建时间';
COMMENT ON COLUMN geo_tenant_states.updated_at IS '更新时间';

CREATE TABLE IF NOT EXISTS geo_monthly_quotas (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  period_ym TEXT NOT NULL,
  desktop_probe_reserved INTEGER NOT NULL DEFAULT 0,
  desktop_probe_used INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_geo_monthly_quotas_tenant_period
  ON geo_monthly_quotas (tenant_id, period_ym);
COMMENT ON TABLE geo_monthly_quotas IS 'GEO月度桌面端真探针词次配额账本（与积分中心解耦）';
COMMENT ON COLUMN geo_monthly_quotas.id IS '月度配额记录ID（gmq_前缀）';
COMMENT ON COLUMN geo_monthly_quotas.tenant_id IS '租户ID（逻辑关联tenants.id）';
COMMENT ON COLUMN geo_monthly_quotas.period_ym IS '自然月账期YYYY-MM（东八区）';
COMMENT ON COLUMN geo_monthly_quotas.desktop_probe_reserved IS '在途预扣桌面端真探针词次';
COMMENT ON COLUMN geo_monthly_quotas.desktop_probe_used IS '已结算实耗桌面端真探针词次';
COMMENT ON COLUMN geo_monthly_quotas.created_at IS '创建时间';
COMMENT ON COLUMN geo_monthly_quotas.updated_at IS '更新时间';

CREATE TABLE IF NOT EXISTS geo_intent_keywords (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT,
  keyword TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'GENERAL',
  competitor_names JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  priority_order INTEGER NOT NULL DEFAULT 100,
  vanity_flagged_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_geo_intent_keywords_active
  ON geo_intent_keywords (tenant_id, LOWER(keyword))
  WHERE deleted_at IS NULL AND status = 'ACTIVE';
CREATE INDEX IF NOT EXISTS idx_geo_intent_keywords_tenant_priority
  ON geo_intent_keywords (tenant_id, status, priority_order ASC);
COMMENT ON TABLE geo_intent_keywords IS 'GEO买单意图词库表';
COMMENT ON COLUMN geo_intent_keywords.id IS '意图词ID（gkw_前缀）';
COMMENT ON COLUMN geo_intent_keywords.tenant_id IS '租户ID（逻辑关联tenants.id）';
COMMENT ON COLUMN geo_intent_keywords.store_id IS '关联门店ID（逻辑关联stores.id，可选）';
COMMENT ON COLUMN geo_intent_keywords.keyword IS '买单意图词文本';
COMMENT ON COLUMN geo_intent_keywords.category IS '意图词分类枚举';
COMMENT ON COLUMN geo_intent_keywords.competitor_names IS '对标竞品名称列表';
COMMENT ON COLUMN geo_intent_keywords.status IS '词条状态（ACTIVE|ARCHIVED）';
COMMENT ON COLUMN geo_intent_keywords.priority_order IS '降级活跃窗口优先级排序（升序优先）';
COMMENT ON COLUMN geo_intent_keywords.vanity_flagged_at IS '虚荣词建议淘汰标记时间';
COMMENT ON COLUMN geo_intent_keywords.created_at IS '创建时间';
COMMENT ON COLUMN geo_intent_keywords.updated_at IS '更新时间';
COMMENT ON COLUMN geo_intent_keywords.deleted_at IS '软删除时间';

CREATE TABLE IF NOT EXISTS geo_probe_runs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  probe_mode TEXT NOT NULL,
  trigger_source TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'RUNNING',
  word_credits_reserved INTEGER NOT NULL DEFAULT 0,
  word_credits_charged INTEGER NOT NULL DEFAULT 0,
  word_credits_refunded INTEGER NOT NULL DEFAULT 0,
  idempotency_key TEXT NOT NULL,
  request_fingerprint TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_geo_probe_runs_tenant_idem
  ON geo_probe_runs (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS idx_geo_probe_runs_tenant_status
  ON geo_probe_runs (tenant_id, status, created_at DESC);
COMMENT ON TABLE geo_probe_runs IS 'GEO探针执行批次表';
COMMENT ON COLUMN geo_probe_runs.id IS '探针批次ID（gpr_前缀）';
COMMENT ON COLUMN geo_probe_runs.tenant_id IS '租户ID（逻辑关联tenants.id）';
COMMENT ON COLUMN geo_probe_runs.probe_mode IS '探测模式（CLOUD_LIGHT|DESKTOP_REAL）';
COMMENT ON COLUMN geo_probe_runs.trigger_source IS '触发来源（COLD_START|MANUAL|PROACTIVE_ROUTINE）';
COMMENT ON COLUMN geo_probe_runs.status IS '批次总状态';
COMMENT ON COLUMN geo_probe_runs.word_credits_reserved IS '本批次预扣月度词次';
COMMENT ON COLUMN geo_probe_runs.word_credits_charged IS '本批次实扣月度词次';
COMMENT ON COLUMN geo_probe_runs.word_credits_refunded IS '本批次全败退还词次';
COMMENT ON COLUMN geo_probe_runs.idempotency_key IS '租户级幂等键';
COMMENT ON COLUMN geo_probe_runs.request_fingerprint IS '幂等入参指纹（同键异参返回409）';
COMMENT ON COLUMN geo_probe_runs.created_at IS '创建时间';
COMMENT ON COLUMN geo_probe_runs.updated_at IS '更新时间';

CREATE TABLE IF NOT EXISTS geo_probe_results (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  probe_run_id TEXT NOT NULL,
  keyword_id TEXT NOT NULL,
  engine TEXT NOT NULL,
  desktop_execution_id TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING',
  error_code TEXT,
  word_settled BOOLEAN NOT NULL DEFAULT FALSE,
  brand_mentioned BOOLEAN,
  brand_rank INTEGER,
  answer_summary TEXT,
  cited_domains JSONB NOT NULL DEFAULT '[]'::jsonb,
  cited_urls_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  competitors_mentioned JSONB NOT NULL DEFAULT '[]'::jsonb,
  screenshot_cos_key TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_geo_probe_results_run_settled
  ON geo_probe_results (tenant_id, probe_run_id, word_settled);
CREATE INDEX IF NOT EXISTS idx_geo_probe_results_keyword
  ON geo_probe_results (tenant_id, keyword_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_geo_probe_results_pending_queue
  ON geo_probe_results (tenant_id, status, created_at ASC)
  WHERE status = 'PENDING';
CREATE INDEX IF NOT EXISTS idx_geo_probe_results_desktop_exec
  ON geo_probe_results (desktop_execution_id)
  WHERE desktop_execution_id IS NOT NULL;
COMMENT ON TABLE geo_probe_results IS 'GEO探针单引擎执行与存证结果表';
COMMENT ON COLUMN geo_probe_results.id IS '探针结果ID（gpres_前缀）';
COMMENT ON COLUMN geo_probe_results.tenant_id IS '租户ID（逻辑关联tenants.id）';
COMMENT ON COLUMN geo_probe_results.probe_run_id IS '所属探针批次ID（逻辑关联geo_probe_runs.id）';
COMMENT ON COLUMN geo_probe_results.keyword_id IS '关联意图词ID（逻辑关联geo_intent_keywords.id）';
COMMENT ON COLUMN geo_probe_results.engine IS '目标AI引擎（DOUBAO|DEEPSEEK|YUANBAO|CLOUD_OPEN_WEB）';
COMMENT ON COLUMN geo_probe_results.desktop_execution_id IS '935桌面端执行ID（逻辑关联desktop_executions.id）';
COMMENT ON COLUMN geo_probe_results.status IS '单引擎探测状态（PENDING|DISPATCHING|RUNNING|SUCCEEDED|FAILED|CANCELLED）';
COMMENT ON COLUMN geo_probe_results.error_code IS '失败分类码（NOT_DISPATCHED|EXPIRED|CANCELLED|RECONCILE_REQUIRED等）';
COMMENT ON COLUMN geo_probe_results.word_settled IS '该词是否已完成词次结算（防重复扣退）';
COMMENT ON COLUMN geo_probe_results.brand_mentioned IS 'AI回答是否提及本品牌';
COMMENT ON COLUMN geo_probe_results.brand_rank IS 'AI推荐顺位（1起）';
COMMENT ON COLUMN geo_probe_results.answer_summary IS 'AI真实回答结构化摘要（脱敏存证）';
COMMENT ON COLUMN geo_probe_results.cited_domains IS '引用信源域名数组';
COMMENT ON COLUMN geo_probe_results.cited_urls_json IS '引用来源链接清单';
COMMENT ON COLUMN geo_probe_results.competitors_mentioned IS '同场提及竞品名数组';
COMMENT ON COLUMN geo_probe_results.screenshot_cos_key IS '租户隔离COS截图路径';
COMMENT ON COLUMN geo_probe_results.created_at IS '创建时间';
COMMENT ON COLUMN geo_probe_results.updated_at IS '更新时间';

CREATE TABLE IF NOT EXISTS geo_anchor_pages (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT,
  tenant_slug TEXT NOT NULL,
  store_slug TEXT,
  city TEXT,
  industry_code TEXT,
  template_code TEXT NOT NULL DEFAULT 'GENERAL',
  index_state TEXT NOT NULL DEFAULT 'PREVIEW_NOINDEX',
  compliance_state TEXT NOT NULL DEFAULT 'PENDING',
  facts_complete BOOLEAN NOT NULL DEFAULT FALSE,
  approved_for_publish BOOLEAN NOT NULL DEFAULT FALSE,
  admin_force_offline BOOLEAN NOT NULL DEFAULT FALSE,
  admin_offline_reason TEXT,
  auto_refresh_on_compliance_pass BOOLEAN NOT NULL DEFAULT FALSE,
  snapshot_version INTEGER NOT NULL DEFAULT 1,
  published_snapshot_json JSONB,
  draft_snapshot_json JSONB,
  pending_diff_json JSONB,
  conversion_config_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  crawler_hits_30d INTEGER NOT NULL DEFAULT 0,
  last_crawled_at TIMESTAMPTZ,
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_geo_anchor_pages_public_slug
  ON geo_anchor_pages (LOWER(tenant_slug), COALESCE(LOWER(store_slug), ''))
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_geo_anchor_pages_tenant_store
  ON geo_anchor_pages (tenant_id, store_id)
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_geo_anchor_pages_directory
  ON geo_anchor_pages (index_state, city, industry_code, updated_at DESC)
  WHERE deleted_at IS NULL;
COMMENT ON TABLE geo_anchor_pages IS 'GEO平台托管名片页（SSR+JSON-LD+llms.txt）活页主表';
COMMENT ON COLUMN geo_anchor_pages.id IS '托管名片页ID（gap_前缀）';
COMMENT ON COLUMN geo_anchor_pages.tenant_id IS '租户ID（逻辑关联tenants.id）';
COMMENT ON COLUMN geo_anchor_pages.store_id IS '门店ID（单店或主店可空，逻辑关联stores.id）';
COMMENT ON COLUMN geo_anchor_pages.tenant_slug IS '租户根路径Slug（全局唯一）';
COMMENT ON COLUMN geo_anchor_pages.store_slug IS '分店子路径Slug（可选）';
COMMENT ON COLUMN geo_anchor_pages.city IS '公开展示城市（供/directory索引过滤）';
COMMENT ON COLUMN geo_anchor_pages.industry_code IS '公开行业编码（供/directory索引过滤）';
COMMENT ON COLUMN geo_anchor_pages.template_code IS '行业模板编码（LOCAL_STORE|B2B_SERVICE|GENERAL）';
COMMENT ON COLUMN geo_anchor_pages.index_state IS '防连坐收录状态（PREVIEW_NOINDEX|INDEXABLE|BLOCKED_NOINDEX|DOWNGRADED_NOINDEX）';
COMMENT ON COLUMN geo_anchor_pages.compliance_state IS '980合规检查状态（PENDING|PASS|REJECTED）';
COMMENT ON COLUMN geo_anchor_pages.facts_complete IS '基础事实四要素是否完整';
COMMENT ON COLUMN geo_anchor_pages.approved_for_publish IS '是否已通过L2审批确认上线';
COMMENT ON COLUMN geo_anchor_pages.admin_force_offline IS '管理端紧急强制下线标记';
COMMENT ON COLUMN geo_anchor_pages.admin_offline_reason IS '管理端下线原因（内部字段，绝不公开输出）';
COMMENT ON COLUMN geo_anchor_pages.auto_refresh_on_compliance_pass IS '事实变更合规通过后自动保鲜上线开关（默认false）';
COMMENT ON COLUMN geo_anchor_pages.snapshot_version IS '快照乐观锁版本号（防异步活页覆盖手动编辑）';
COMMENT ON COLUMN geo_anchor_pages.published_snapshot_json IS '已发布脱敏公开展示快照';
COMMENT ON COLUMN geo_anchor_pages.draft_snapshot_json IS '草稿态名片页快照（内部字段）';
COMMENT ON COLUMN geo_anchor_pages.pending_diff_json IS '活页待商家确认的事实差异（内部字段）';
COMMENT ON COLUMN geo_anchor_pages.conversion_config_json IS '公开页转化组件配置（表单/电话/活码）';
COMMENT ON COLUMN geo_anchor_pages.crawler_hits_30d IS '近30天滑动窗口AI与搜索爬虫抓取次数';
COMMENT ON COLUMN geo_anchor_pages.last_crawled_at IS '最近一次爬虫抓取时间';
COMMENT ON COLUMN geo_anchor_pages.published_at IS '首次正式上线时间';
COMMENT ON COLUMN geo_anchor_pages.created_at IS '创建时间';
COMMENT ON COLUMN geo_anchor_pages.updated_at IS '更新时间';
COMMENT ON COLUMN geo_anchor_pages.deleted_at IS '软删除时间';

CREATE TABLE IF NOT EXISTS geo_anchor_slug_redirects (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  anchor_page_id TEXT NOT NULL,
  old_tenant_slug TEXT NOT NULL,
  old_store_slug TEXT,
  new_tenant_slug TEXT NOT NULL,
  new_store_slug TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_geo_slug_redirects_old
  ON geo_anchor_slug_redirects (LOWER(old_tenant_slug), COALESCE(LOWER(old_store_slug), ''));
CREATE INDEX IF NOT EXISTS idx_geo_slug_redirects_tenant_page
  ON geo_anchor_slug_redirects (tenant_id, anchor_page_id);
COMMENT ON TABLE geo_anchor_slug_redirects IS 'GEO托管名片页旧路径301永久重定向表';
COMMENT ON COLUMN geo_anchor_slug_redirects.id IS '重定向记录ID（gsr_前缀）';
COMMENT ON COLUMN geo_anchor_slug_redirects.tenant_id IS '租户ID（逻辑关联tenants.id）';
COMMENT ON COLUMN geo_anchor_slug_redirects.anchor_page_id IS '名片页ID（逻辑关联geo_anchor_pages.id）';
COMMENT ON COLUMN geo_anchor_slug_redirects.old_tenant_slug IS '变更前租户Slug';
COMMENT ON COLUMN geo_anchor_slug_redirects.old_store_slug IS '变更前分店Slug';
COMMENT ON COLUMN geo_anchor_slug_redirects.new_tenant_slug IS '变更后目标租户Slug';
COMMENT ON COLUMN geo_anchor_slug_redirects.new_store_slug IS '变更后目标分店Slug';
COMMENT ON COLUMN geo_anchor_slug_redirects.created_at IS '创建时间';

CREATE TABLE IF NOT EXISTS geo_syndicate_contents (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  keyword_id TEXT NOT NULL,
  channel TEXT NOT NULL,
  publish_mode TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  body_markdown TEXT NOT NULL,
  cover_cos_key TEXT,
  soft_attribution_code TEXT,
  compliance_state TEXT NOT NULL DEFAULT 'PENDING',
  approval_id TEXT,
  desktop_execution_id TEXT,
  publish_status TEXT NOT NULL DEFAULT 'DRAFT',
  published_url TEXT,
  idempotency_key TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_geo_syndicate_contents_tenant_idem
  ON geo_syndicate_contents (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS idx_geo_syndicate_contents_tenant_status
  ON geo_syndicate_contents (tenant_id, publish_status, created_at DESC)
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_geo_syndicate_contents_tenant_keyword
  ON geo_syndicate_contents (tenant_id, keyword_id);
CREATE INDEX IF NOT EXISTS idx_geo_syndicate_contents_tenant_approval
  ON geo_syndicate_contents (tenant_id, approval_id)
  WHERE approval_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_geo_syndicate_contents_desktop_exec
  ON geo_syndicate_contents (desktop_execution_id)
  WHERE desktop_execution_id IS NOT NULL;
COMMENT ON TABLE geo_syndicate_contents IS 'GEO寄生分发合规稿件与系统内发布状态表';
COMMENT ON COLUMN geo_syndicate_contents.id IS '稿件ID（gsc_前缀）';
COMMENT ON COLUMN geo_syndicate_contents.tenant_id IS '租户ID（逻辑关联tenants.id）';
COMMENT ON COLUMN geo_syndicate_contents.keyword_id IS '目标意图词ID（逻辑关联geo_intent_keywords.id）';
COMMENT ON COLUMN geo_syndicate_contents.channel IS '分发渠道（ZHIHU|BAIJIAHAO|WECHAT_MP|MANUAL_PACK）';
COMMENT ON COLUMN geo_syndicate_contents.publish_mode IS '发布模式（AUTO_PUBLISH|WECHAT_MASS_SEND|WECHAT_DRAFT_ONLY|MANUAL_COPY_PACK）';
COMMENT ON COLUMN geo_syndicate_contents.title IS '稿件标题';
COMMENT ON COLUMN geo_syndicate_contents.summary IS '稿件摘要（用于A2UI审批卡预览）';
COMMENT ON COLUMN geo_syndicate_contents.body_markdown IS '稿件Markdown正文内容';
COMMENT ON COLUMN geo_syndicate_contents.cover_cos_key IS '封面图租户隔离COS路径（可选）';
COMMENT ON COLUMN geo_syndicate_contents.soft_attribution_code IS '关联944软归因暗号或活码渠道标识（可选）';
COMMENT ON COLUMN geo_syndicate_contents.compliance_state IS '980合规检查状态（PENDING|PASS|REJECTED）';
COMMENT ON COLUMN geo_syndicate_contents.approval_id IS '关联HITL审批ID（逻辑关联hitl_approvals.id）';
COMMENT ON COLUMN geo_syndicate_contents.desktop_execution_id IS '935桌面执行ID（逻辑关联desktop_executions.id）';
COMMENT ON COLUMN geo_syndicate_contents.publish_status IS '稿件发布状态机';
COMMENT ON COLUMN geo_syndicate_contents.published_url IS '已发布外链URL';
COMMENT ON COLUMN geo_syndicate_contents.idempotency_key IS '租户级幂等键';
COMMENT ON COLUMN geo_syndicate_contents.created_at IS '创建时间';
COMMENT ON COLUMN geo_syndicate_contents.updated_at IS '更新时间';
COMMENT ON COLUMN geo_syndicate_contents.deleted_at IS '软删除时间';

CREATE TABLE IF NOT EXISTS geo_poi_audits (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT NOT NULL,
  platform TEXT NOT NULL,
  audit_status TEXT NOT NULL DEFAULT 'NOT_FOUND',
  diff_items_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  fix_copy_pack TEXT NOT NULL DEFAULT '',
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_geo_poi_audits_tenant_store_platform
  ON geo_poi_audits (tenant_id, store_id, platform);
COMMENT ON TABLE geo_poi_audits IS 'GEO本地4平台POI信息一致性核查表';
COMMENT ON COLUMN geo_poi_audits.id IS 'POI核查ID（gpia_前缀）';
COMMENT ON COLUMN geo_poi_audits.tenant_id IS '租户ID（逻辑关联tenants.id）';
COMMENT ON COLUMN geo_poi_audits.store_id IS '门店ID（逻辑关联stores.id）';
COMMENT ON COLUMN geo_poi_audits.platform IS 'POI平台（AMAP|BAIDU_MAP|DIANPING|DOUYIN_POI）';
COMMENT ON COLUMN geo_poi_audits.audit_status IS '一致性结论（CONSISTENT|MISMATCH|NOT_FOUND）';
COMMENT ON COLUMN geo_poi_audits.diff_items_json IS '差异字段清单';
COMMENT ON COLUMN geo_poi_audits.fix_copy_pack IS '标准化一键修改文案包';
COMMENT ON COLUMN geo_poi_audits.resolved_at IS '商家勾选已修改时间';
COMMENT ON COLUMN geo_poi_audits.created_at IS '创建时间';
COMMENT ON COLUMN geo_poi_audits.updated_at IS '更新时间';

CREATE TABLE IF NOT EXISTS geo_source_authority_graph (
  id TEXT PRIMARY KEY,
  industry_code TEXT NOT NULL,
  engine TEXT NOT NULL,
  cited_domain TEXT NOT NULL,
  content_form_tag TEXT NOT NULL,
  window_days INTEGER NOT NULL,
  citation_count INTEGER NOT NULL DEFAULT 0,
  weighted_rank_score BIGINT NOT NULL DEFAULT 0,
  last_aggregated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_geo_source_graph_key
  ON geo_source_authority_graph (industry_code, engine, cited_domain, content_form_tag, window_days);
CREATE INDEX IF NOT EXISTS idx_geo_source_graph_rank
  ON geo_source_authority_graph (industry_code, engine, window_days, weighted_rank_score DESC);
COMMENT ON TABLE geo_source_authority_graph IS '平台级脱敏信源权重图谱表（物理无tenant_id，严禁落租户私有字段）';
COMMENT ON COLUMN geo_source_authority_graph.id IS '信源图谱行ID（gsag_前缀）';
COMMENT ON COLUMN geo_source_authority_graph.industry_code IS '行业类目编码';
COMMENT ON COLUMN geo_source_authority_graph.engine IS 'AI引擎编码';
COMMENT ON COLUMN geo_source_authority_graph.cited_domain IS '脱敏引用信源域名';
COMMENT ON COLUMN geo_source_authority_graph.content_form_tag IS '内容形态标签';
COMMENT ON COLUMN geo_source_authority_graph.window_days IS '滑动统计窗口天数（30或90）';
COMMENT ON COLUMN geo_source_authority_graph.citation_count IS '窗口内累计引用样本数';
COMMENT ON COLUMN geo_source_authority_graph.weighted_rank_score IS '加权顺位分（x10000整数微权）';
COMMENT ON COLUMN geo_source_authority_graph.last_aggregated_at IS '最近一次重算聚合时间';
COMMENT ON COLUMN geo_source_authority_graph.created_at IS '创建时间';
COMMENT ON COLUMN geo_source_authority_graph.updated_at IS '更新时间';

-- 9 张租户表统一开启 FORCE RLS（geo_source_authority_graph 为平台脱敏表除外）
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'geo_tenant_states',
    'geo_monthly_quotas',
    'geo_intent_keywords',
    'geo_probe_runs',
    'geo_probe_results',
    'geo_anchor_pages',
    'geo_anchor_slug_redirects',
    'geo_syndicate_contents',
    'geo_poi_audits'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies WHERE tablename = tbl AND policyname = 'tenant_isolation'
    ) THEN
      EXECUTE format(
        'CREATE POLICY tenant_isolation ON %I USING (current_setting(''app.is_platform_admin'', true) = ''true'' OR tenant_id = current_setting(''app.current_tenant_id'', true)) WITH CHECK (current_setting(''app.is_platform_admin'', true) = ''true'' OR tenant_id = current_setting(''app.current_tenant_id'', true))',
        tbl
      );
    END IF;
  END LOOP;
END $$;

-- 935 desktop_executions 补齐 NEED_HUMAN 短效验证介质列（仅存租户隔离 cosKey + 过期元信息，绝不存预签名 URL）
ALTER TABLE desktop_executions
  ADD COLUMN IF NOT EXISTS human_verify_media_json JSONB;
COMMENT ON COLUMN desktop_executions.human_verify_media_json IS 'NEED_HUMAN阶段短效验证介质元信息(仅含租户隔离cosKey，不含预签名URL)';

-- 旧 3 个占位 GEO Skill 零残留禁用（保留 deleted_at IS NULL 供历史会话只读）
UPDATE agent_skills
  SET enabled = FALSE, updated_at = NOW()
  WHERE skill_code IN ('geo_keyword_layout', 'geo_local_qa', 'geo_exposure_audit')
    AND enabled = TRUE;

-- 存量 tenant_agent_bindings jsonb 数组幂等替换（pinned_skill_codes 严守 <= 2 席上限）
UPDATE tenant_agent_bindings
SET
  assigned_skill_codes = COALESCE((
    SELECT jsonb_agg(DISTINCT code)
    FROM (
      SELECT elem AS code
      FROM jsonb_array_elements_text(COALESCE(assigned_skill_codes, '[]'::jsonb)) AS elem
      WHERE elem NOT IN ('geo_keyword_layout', 'geo_local_qa', 'geo_exposure_audit')
      UNION
      SELECT unnest(ARRAY[
        'geo_ai_diagnosis',
        'geo_anchor_page_architect',
        'geo_syndicate_content_writer',
        'geo_intent_keyword_strategy',
        'geo_poi_consistency_audit'
      ])
    ) s
  ), '[]'::jsonb),
  pinned_skill_codes = COALESCE((
    SELECT jsonb_agg(code ORDER BY ord)
    FROM (
      SELECT code, ROW_NUMBER() OVER () AS ord
      FROM (
        SELECT elem AS code
        FROM jsonb_array_elements_text(COALESCE(pinned_skill_codes, '[]'::jsonb)) AS elem
        WHERE elem NOT IN ('geo_keyword_layout', 'geo_local_qa', 'geo_exposure_audit')
      ) kept
      LIMIT 2
    ) capped
  ), '[]'::jsonb),
  updated_at = NOW()
WHERE agent_code = 'geo'
  AND (
    assigned_skill_codes ?| ARRAY['geo_keyword_layout', 'geo_local_qa', 'geo_exposure_audit']
    OR pinned_skill_codes ?| ARRAY['geo_keyword_layout', 'geo_local_qa', 'geo_exposure_audit']
  );

-- 存量 agent_preset_versions jsonb 数组幂等替换
UPDATE agent_preset_versions
SET
  bound_skill_codes = COALESCE((
    SELECT jsonb_agg(DISTINCT code)
    FROM (
      SELECT elem AS code
      FROM jsonb_array_elements_text(COALESCE(bound_skill_codes, '[]'::jsonb)) AS elem
      WHERE elem NOT IN ('geo_keyword_layout', 'geo_local_qa', 'geo_exposure_audit')
      UNION
      SELECT unnest(ARRAY[
        'geo_ai_diagnosis',
        'geo_anchor_page_architect',
        'geo_syndicate_content_writer',
        'geo_intent_keyword_strategy',
        'geo_poi_consistency_audit'
      ])
    ) s
  ), '[]'::jsonb),
  featured_skill_codes = COALESCE((
    SELECT jsonb_agg(code ORDER BY ord)
    FROM (
      SELECT code, ROW_NUMBER() OVER () AS ord
      FROM (
        SELECT unnest(ARRAY['geo_ai_diagnosis', 'geo_anchor_page_architect']) AS code
      ) rec
      LIMIT 2
    ) capped
  ), '[]'::jsonb)
WHERE bound_skill_codes ?| ARRAY['geo_keyword_layout', 'geo_local_qa', 'geo_exposure_audit']
   OR featured_skill_codes ?| ARRAY['geo_keyword_layout', 'geo_local_qa', 'geo_exposure_audit'];
