-- Feature 933: 其余内容渠道桌面端自动发布扩展与两级行业体系（零物理外键，全字段中文 COMMENT，严格幂等）

-- 1. tenants 表新增二级细分赛道列与复合索引
ALTER TABLE tenants
  ADD COLUMN IF NOT EXISTS sub_industry TEXT;

COMMENT ON COLUMN tenants.sub_industry IS '二级细分赛道编码，须归属于 industry 大类，NULL 表示使用一级大类通用方案';

CREATE INDEX IF NOT EXISTS idx_tenants_industry_sub
  ON tenants (industry, sub_industry);

-- 2. geo_anchor_pages 表新增二级赛道与 AI 引用计数列
ALTER TABLE geo_anchor_pages
  ADD COLUMN IF NOT EXISTS sub_industry_code TEXT,
  ADD COLUMN IF NOT EXISTS ai_cited_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_cited_at TIMESTAMPTZ;

COMMENT ON COLUMN geo_anchor_pages.sub_industry_code IS '二级细分赛道编码，与 tenants.sub_industry 同步';
COMMENT ON COLUMN geo_anchor_pages.ai_cited_count IS '品牌名片页被 AI 探针直接引用的累计命中次数';
COMMENT ON COLUMN geo_anchor_pages.last_cited_at IS '品牌名片页最近一次被 AI 探针引用的时间';

DROP INDEX IF EXISTS idx_geo_anchor_pages_directory;
CREATE INDEX IF NOT EXISTS idx_geo_anchor_pages_directory
  ON geo_anchor_pages (index_state, city, industry_code, sub_industry_code, updated_at)
  WHERE deleted_at IS NULL;

-- 存量旧 GEO 12 项行业编码幂等归一化（与 packages/shared normalizeLegacyGeoIndustryCode 100% 同源）
UPDATE geo_anchor_pages
SET
  industry_code = CASE industry_code
    WHEN 'catering' THEN 'local_food'
    WHEN 'dental' THEN 'beauty_health'
    WHEN 'medical_beauty' THEN 'beauty_health'
    WHEN 'home_decor' THEN 'home_service'
    WHEN 'auto_service' THEN 'home_service'
    WHEN 'pet_service' THEN 'retail'
    WHEN 'fitness' THEN 'culture_tourism'
    WHEN 'b2b_saas' THEN 'b2b_service'
    WHEN 'legal' THEN 'b2b_service'
    WHEN 'finance' THEN 'b2b_service'
    ELSE industry_code
  END,
  sub_industry_code = CASE industry_code
    WHEN 'catering' THEN NULL
    WHEN 'dental' THEN 'dental'
    WHEN 'medical_beauty' THEN 'medical_beauty'
    WHEN 'home_decor' THEN 'home_decor'
    WHEN 'auto_service' THEN 'home_maintenance'
    WHEN 'pet_service' THEN 'mom_baby_pet'
    WHEN 'fitness' THEN 'sports_fitness'
    WHEN 'b2b_saas' THEN 'b2b_saas'
    WHEN 'legal' THEN 'legal_finance'
    WHEN 'finance' THEN 'legal_finance'
    ELSE sub_industry_code
  END,
  draft_snapshot_json = CASE
    WHEN draft_snapshot_json IS NOT NULL AND jsonb_typeof(draft_snapshot_json -> '_route') = 'object' THEN
      jsonb_set(
        draft_snapshot_json,
        '{_route,industryCode}',
        to_jsonb(
          CASE industry_code
            WHEN 'catering' THEN 'local_food'
            WHEN 'dental' THEN 'beauty_health'
            WHEN 'medical_beauty' THEN 'beauty_health'
            WHEN 'home_decor' THEN 'home_service'
            WHEN 'auto_service' THEN 'home_service'
            WHEN 'pet_service' THEN 'retail'
            WHEN 'fitness' THEN 'culture_tourism'
            WHEN 'b2b_saas' THEN 'b2b_service'
            WHEN 'legal' THEN 'b2b_service'
            WHEN 'finance' THEN 'b2b_service'
            ELSE industry_code
          END
        ),
        true
      )
    ELSE draft_snapshot_json
  END,
  published_snapshot_json = CASE
    WHEN published_snapshot_json IS NOT NULL AND jsonb_typeof(published_snapshot_json -> '_route') = 'object' THEN
      jsonb_set(
        published_snapshot_json,
        '{_route,industryCode}',
        to_jsonb(
          CASE industry_code
            WHEN 'catering' THEN 'local_food'
            WHEN 'dental' THEN 'beauty_health'
            WHEN 'medical_beauty' THEN 'beauty_health'
            WHEN 'home_decor' THEN 'home_service'
            WHEN 'auto_service' THEN 'home_service'
            WHEN 'pet_service' THEN 'retail'
            WHEN 'fitness' THEN 'culture_tourism'
            WHEN 'b2b_saas' THEN 'b2b_service'
            WHEN 'legal' THEN 'b2b_service'
            WHEN 'finance' THEN 'b2b_service'
            ELSE industry_code
          END
        ),
        true
      )
    ELSE published_snapshot_json
  END
WHERE industry_code IN (
  'catering', 'dental', 'medical_beauty', 'home_decor', 'auto_service',
  'pet_service', 'fitness', 'b2b_saas', 'legal', 'finance'
);

-- 3. geo_syndicate_contents 表新增一稿多态、配图、错峰排队与回链追踪列
ALTER TABLE geo_syndicate_contents
  ADD COLUMN IF NOT EXISTS batch_group_id TEXT,
  ADD COLUMN IF NOT EXISTS batch_idempotency_key TEXT,
  ADD COLUMN IF NOT EXISTS batch_fingerprint TEXT,
  ADD COLUMN IF NOT EXISTS tags_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS media_file_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS media_source TEXT NOT NULL DEFAULT 'NONE',
  ADD COLUMN IF NOT EXISTS info_card_slides_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS target_slot_id TEXT,
  ADD COLUMN IF NOT EXISTS dispatched_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS scheduled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS schedule_nonce TEXT,
  ADD COLUMN IF NOT EXISTS canonical_content_key TEXT,
  ADD COLUMN IF NOT EXISTS ai_cited_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cited_engines_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS last_cited_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS consecutive_risk_failures INTEGER NOT NULL DEFAULT 0;

COMMENT ON COLUMN geo_syndicate_contents.batch_group_id IS '一稿多态批次号（gbatch_ 前缀）';
COMMENT ON COLUMN geo_syndicate_contents.batch_idempotency_key IS '批次级幂等键，用于精确索引查询与幂等重放';
COMMENT ON COLUMN geo_syndicate_contents.batch_fingerprint IS '排序归一化后的批次请求参数指纹，用于同键异参返回 409';
COMMENT ON COLUMN geo_syndicate_contents.tags_json IS '平台话题标签数组';
COMMENT ON COLUMN geo_syndicate_contents.media_file_ids_json IS '配图或 3:4 干货信息卡 COS fileId 有序数组（1~9 张）';
COMMENT ON COLUMN geo_syndicate_contents.media_source IS '配图来源（NONE/STORE_PHOTO/UPLOADED/INFOCARD_AUTO/AI_GENERATED）';
COMMENT ON COLUMN geo_syndicate_contents.info_card_slides_json IS '3:4 干货信息卡结构化文案，供临发前二次合规强检与重绘';
COMMENT ON COLUMN geo_syndicate_contents.target_slot_id IS '拟派发或已派发桌面端槽位 ID';
COMMENT ON COLUMN geo_syndicate_contents.dispatched_at IS '实际进入派发或发布的时间（用于东八区今日已发频次统计）';
COMMENT ON COLUMN geo_syndicate_contents.scheduled_at IS '错峰排队计划派发时间（状态为 SCHEDULED 时非空）';
COMMENT ON COLUMN geo_syndicate_contents.schedule_nonce IS '错峰排队防误消费令牌（取消重排后旧延迟任务凭 nonce 幂等跳过）';
COMMENT ON COLUMN geo_syndicate_contents.canonical_content_key IS '平台级等价内容标识（如 xhs:<id>/baijiahao:<id>/wxmp:...）';
COMMENT ON COLUMN geo_syndicate_contents.ai_cited_count IS '被 AI 引擎引用命中次数（幂等重算赋值）';
COMMENT ON COLUMN geo_syndicate_contents.cited_engines_json IS '命中该内容回链的 AI 引擎集合';
COMMENT ON COLUMN geo_syndicate_contents.last_cited_at IS '最近一次被探针确认引用的时间';
COMMENT ON COLUMN geo_syndicate_contents.consecutive_risk_failures IS '连续风控或人工接管超时失败次数（>=2 触发降级图文包引导）';

CREATE INDEX IF NOT EXISTS idx_geo_syndicate_contents_tenant_batch
  ON geo_syndicate_contents (tenant_id, batch_group_id)
  WHERE deleted_at IS NULL AND batch_group_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_geo_syndicate_contents_tenant_batch_idem
  ON geo_syndicate_contents (tenant_id, batch_idempotency_key)
  WHERE deleted_at IS NULL AND batch_idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_geo_syndicate_contents_tenant_slot_dispatched
  ON geo_syndicate_contents (tenant_id, target_slot_id, dispatched_at)
  WHERE deleted_at IS NULL AND publish_status IN ('DISPATCHING', 'PUBLISHED');

CREATE INDEX IF NOT EXISTS idx_geo_syndicate_contents_tenant_slot_scheduled
  ON geo_syndicate_contents (tenant_id, target_slot_id, scheduled_at)
  WHERE deleted_at IS NULL AND publish_status = 'SCHEDULED';

CREATE INDEX IF NOT EXISTS idx_geo_syndicate_contents_scheduled_due
  ON geo_syndicate_contents (scheduled_at)
  WHERE deleted_at IS NULL AND publish_status = 'SCHEDULED';

CREATE INDEX IF NOT EXISTS idx_geo_syndicate_contents_tenant_canonical
  ON geo_syndicate_contents (tenant_id, canonical_content_key)
  WHERE deleted_at IS NULL AND canonical_content_key IS NOT NULL;

-- 4. geo_probe_results 索引增量（加速 30 天历史补标与 90 天游标流式图谱重建）
CREATE INDEX IF NOT EXISTS idx_geo_probe_results_tenant_succeeded_created
  ON geo_probe_results (tenant_id, created_at DESC)
  WHERE status = 'SUCCEEDED';

CREATE INDEX IF NOT EXISTS idx_geo_probe_results_succeeded_created
  ON geo_probe_results (created_at DESC)
  WHERE status = 'SUCCEEDED';

-- 5. geo_source_authority_graph 升级两级复合键并安全聚合合并冲突行（防 23505 唯一约束冲突）
ALTER TABLE geo_source_authority_graph
  ADD COLUMN IF NOT EXISTS sub_industry_code TEXT NOT NULL DEFAULT '';

COMMENT ON COLUMN geo_source_authority_graph.sub_industry_code IS '二级细分赛道编码，空字符串表示一级大类聚合行';

DROP INDEX IF EXISTS uq_geo_source_graph_key;
DROP INDEX IF EXISTS idx_geo_source_graph_rank;

-- 使用临时表 GROUP BY 聚合合并归一化后落入同一 (industry_code, sub_industry_code, ...) 键的行（如 legal + finance）
CREATE TEMP TABLE _geo_graph_merged_933 ON COMMIT DROP AS
SELECT
  MIN(id) AS id,
  CASE industry_code
    WHEN 'catering' THEN 'local_food'
    WHEN 'dental' THEN 'beauty_health'
    WHEN 'medical_beauty' THEN 'beauty_health'
    WHEN 'home_decor' THEN 'home_service'
    WHEN 'auto_service' THEN 'home_service'
    WHEN 'pet_service' THEN 'retail'
    WHEN 'fitness' THEN 'culture_tourism'
    WHEN 'b2b_saas' THEN 'b2b_service'
    WHEN 'legal' THEN 'b2b_service'
    WHEN 'finance' THEN 'b2b_service'
    ELSE industry_code
  END AS norm_industry_code,
  CASE industry_code
    WHEN 'catering' THEN ''
    WHEN 'dental' THEN 'dental'
    WHEN 'medical_beauty' THEN 'medical_beauty'
    WHEN 'home_decor' THEN 'home_decor'
    WHEN 'auto_service' THEN 'home_maintenance'
    WHEN 'pet_service' THEN 'mom_baby_pet'
    WHEN 'fitness' THEN 'sports_fitness'
    WHEN 'b2b_saas' THEN 'b2b_saas'
    WHEN 'legal' THEN 'legal_finance'
    WHEN 'finance' THEN 'legal_finance'
    ELSE COALESCE(sub_industry_code, '')
  END AS norm_sub_industry_code,
  engine,
  cited_domain,
  content_form_tag,
  window_days,
  SUM(citation_count)::INTEGER AS citation_count,
  SUM(weighted_rank_score)::BIGINT AS weighted_rank_score,
  MAX(last_aggregated_at) AS last_aggregated_at,
  MIN(created_at) AS created_at,
  MAX(updated_at) AS updated_at
FROM geo_source_authority_graph
GROUP BY
  norm_industry_code,
  norm_sub_industry_code,
  engine,
  cited_domain,
  content_form_tag,
  window_days;

DELETE FROM geo_source_authority_graph;

INSERT INTO geo_source_authority_graph (
  id,
  industry_code,
  sub_industry_code,
  engine,
  cited_domain,
  content_form_tag,
  window_days,
  citation_count,
  weighted_rank_score,
  last_aggregated_at,
  created_at,
  updated_at
)
SELECT
  id,
  norm_industry_code,
  norm_sub_industry_code,
  engine,
  cited_domain,
  content_form_tag,
  window_days,
  citation_count,
  weighted_rank_score,
  last_aggregated_at,
  created_at,
  updated_at
FROM _geo_graph_merged_933;

CREATE UNIQUE INDEX IF NOT EXISTS uq_geo_source_graph_key
  ON geo_source_authority_graph (industry_code, sub_industry_code, engine, cited_domain, content_form_tag, window_days);

CREATE INDEX IF NOT EXISTS idx_geo_source_graph_rank
  ON geo_source_authority_graph (industry_code, sub_industry_code, engine, window_days, weighted_rank_score);
