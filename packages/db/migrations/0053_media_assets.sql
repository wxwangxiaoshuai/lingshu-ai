CREATE TABLE media_assets (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  file_id text NOT NULL,
  source text NOT NULL,
  origin_key text,
  uploaded_by text NOT NULL,
  scope text NOT NULL,
  store_id text,
  status text NOT NULL,
  trash_until timestamptz,
  size_bytes bigint NOT NULL,
  fingerprint text NOT NULL,
  media_type text NOT NULL,
  mime_type text NOT NULL,
  cover_file_id text,
  duration_ms integer,
  width integer,
  height integer,
  aspect_ratio text,
  has_audio boolean NOT NULL,
  title text NOT NULL,
  description text NOT NULL,
  tags text[] NOT NULL,
  semantic_tags text[] NOT NULL,
  shot_role text NOT NULL,
  transcript text,
  analysis text NOT NULL,
  media_complete boolean NOT NULL,
  visual_light text NOT NULL,
  text_light text NOT NULL,
  light text NOT NULL,
  rule_version text,
  embedding vector,
  model_version text,
  usage_count bigint NOT NULL,
  leads bigint NOT NULL,
  impressions bigint NOT NULL,
  current_attempt text,
  revision integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((scope='BRAND_SHARED' AND store_id IS NULL) OR (scope='STORE_ONLY' AND store_id IS NOT NULL)),
  CHECK (source='WEB_UPLOAD' OR origin_key IS NOT NULL),
  CHECK (size_bytes>0)
);
COMMENT ON TABLE media_assets IS '商家素材';
COMMENT ON COLUMN media_assets.id IS '主键'; COMMENT ON COLUMN media_assets.tenant_id IS '租户编号';
COMMENT ON COLUMN media_assets.file_id IS '文件编号'; COMMENT ON COLUMN media_assets.source IS '来源';
COMMENT ON COLUMN media_assets.origin_key IS '原产物标识'; COMMENT ON COLUMN media_assets.uploaded_by IS '上传者';
COMMENT ON COLUMN media_assets.scope IS '可见范围'; COMMENT ON COLUMN media_assets.store_id IS '专属门店';
COMMENT ON COLUMN media_assets.status IS '生命周期'; COMMENT ON COLUMN media_assets.trash_until IS '回收到期时间';
COMMENT ON COLUMN media_assets.size_bytes IS '实际字节'; COMMENT ON COLUMN media_assets.fingerprint IS '文件摘要';
COMMENT ON COLUMN media_assets.media_type IS '媒体类别'; COMMENT ON COLUMN media_assets.mime_type IS '实测格式';
COMMENT ON COLUMN media_assets.cover_file_id IS '封面文件'; COMMENT ON COLUMN media_assets.duration_ms IS '时长毫秒';
COMMENT ON COLUMN media_assets.width IS '画面宽度'; COMMENT ON COLUMN media_assets.height IS '画面高度';
COMMENT ON COLUMN media_assets.aspect_ratio IS '画幅'; COMMENT ON COLUMN media_assets.has_audio IS '是否有音轨';
COMMENT ON COLUMN media_assets.title IS '素材标题'; COMMENT ON COLUMN media_assets.description IS '素材描述';
COMMENT ON COLUMN media_assets.tags IS '自定义标签'; COMMENT ON COLUMN media_assets.semantic_tags IS '语义标签';
COMMENT ON COLUMN media_assets.shot_role IS '镜头角色'; COMMENT ON COLUMN media_assets.transcript IS '画面文字与转写';
COMMENT ON COLUMN media_assets.analysis IS '理解状态'; COMMENT ON COLUMN media_assets.media_complete IS '媒体检查完整';
COMMENT ON COLUMN media_assets.visual_light IS '视觉判定'; COMMENT ON COLUMN media_assets.text_light IS '文本判定';
COMMENT ON COLUMN media_assets.light IS '综合合规灯'; COMMENT ON COLUMN media_assets.rule_version IS '合规规则版本';
COMMENT ON COLUMN media_assets.embedding IS '语义向量'; COMMENT ON COLUMN media_assets.model_version IS '向量模型版本';
COMMENT ON COLUMN media_assets.usage_count IS '使用次数'; COMMENT ON COLUMN media_assets.leads IS '线索贡献';
COMMENT ON COLUMN media_assets.impressions IS '曝光量'; COMMENT ON COLUMN media_assets.current_attempt IS '当前理解尝试';
COMMENT ON COLUMN media_assets.revision IS '乐观版本'; COMMENT ON COLUMN media_assets.created_at IS '创建时间';
COMMENT ON COLUMN media_assets.updated_at IS '更新时间';
CREATE INDEX media_assets_idx_0 ON media_assets (tenant_id,file_id);
CREATE INDEX media_assets_idx_1 ON media_assets (tenant_id,uploaded_by);
CREATE INDEX media_assets_idx_2 ON media_assets (tenant_id,cover_file_id);
CREATE INDEX media_assets_idx_3 ON media_assets (tenant_id,current_attempt);
CREATE INDEX media_assets_idx_4 ON media_assets (tenant_id,fingerprint);
CREATE INDEX media_assets_idx_5 ON media_assets (tenant_id,status,trash_until,id);
CREATE INDEX media_assets_idx_6 ON media_assets (tenant_id,status,store_id,created_at,id);
CREATE INDEX media_assets_idx_7 ON media_assets (tenant_id,status,store_id,usage_count,id);
CREATE INDEX media_assets_idx_8 ON media_assets (tenant_id,status,store_id,leads,id);
CREATE UNIQUE INDEX media_assets_idx_9 ON media_assets (tenant_id,source,origin_key) WHERE status <> 'PURGED' AND source <> 'WEB_UPLOAD';
ALTER TABLE media_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE media_assets FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON media_assets
  USING (current_setting('app.is_platform_admin', true) = 'true' OR tenant_id = current_setting('app.current_tenant_id', true))
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true' OR tenant_id = current_setting('app.current_tenant_id', true));

CREATE TABLE asset_attempts (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  asset_id text NOT NULL,
  input_revision integer NOT NULL,
  actor_id text NOT NULL,
  fee_version text NOT NULL,
  hold_id text,
  phase text NOT NULL,
  epoch integer NOT NULL,
  dispatch_generation integer NOT NULL,
  due_at timestamptz NOT NULL,
  steps jsonb NOT NULL,
  snapshot jsonb,
  checksum text,
  breakdown jsonb,
  consumption_id text,
  refund_id text,
  ended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE asset_attempts IS '素材理解尝试';
COMMENT ON COLUMN asset_attempts.id IS '主键'; COMMENT ON COLUMN asset_attempts.tenant_id IS '租户编号';
COMMENT ON COLUMN asset_attempts.asset_id IS '素材编号'; COMMENT ON COLUMN asset_attempts.input_revision IS '输入版本';
COMMENT ON COLUMN asset_attempts.actor_id IS '操作者'; COMMENT ON COLUMN asset_attempts.fee_version IS '费用版本';
COMMENT ON COLUMN asset_attempts.hold_id IS '冻结单'; COMMENT ON COLUMN asset_attempts.phase IS '执行阶段';
COMMENT ON COLUMN asset_attempts.epoch IS '托管代次'; COMMENT ON COLUMN asset_attempts.dispatch_generation IS '投递代次';
COMMENT ON COLUMN asset_attempts.due_at IS '下次执行时间'; COMMENT ON COLUMN asset_attempts.steps IS '分步请求与回执';
COMMENT ON COLUMN asset_attempts.snapshot IS '结果快照'; COMMENT ON COLUMN asset_attempts.checksum IS '快照校验和';
COMMENT ON COLUMN asset_attempts.breakdown IS '费用明细'; COMMENT ON COLUMN asset_attempts.consumption_id IS '原消费单';
COMMENT ON COLUMN asset_attempts.refund_id IS '冲正单'; COMMENT ON COLUMN asset_attempts.ended_at IS '结束时间';
COMMENT ON COLUMN asset_attempts.created_at IS '创建时间'; COMMENT ON COLUMN asset_attempts.updated_at IS '更新时间';
CREATE INDEX asset_attempts_idx_0 ON asset_attempts (tenant_id,asset_id);
CREATE INDEX asset_attempts_idx_1 ON asset_attempts (tenant_id,actor_id);
CREATE UNIQUE INDEX asset_attempts_idx_2 ON asset_attempts (tenant_id,hold_id);
CREATE INDEX asset_attempts_idx_3 ON asset_attempts (tenant_id,consumption_id);
CREATE INDEX asset_attempts_idx_4 ON asset_attempts (tenant_id,refund_id);
CREATE INDEX asset_attempts_idx_5 ON asset_attempts (tenant_id,phase,due_at,id);
CREATE UNIQUE INDEX asset_attempts_idx_6 ON asset_attempts (tenant_id,asset_id) WHERE ended_at IS NULL;
ALTER TABLE asset_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE asset_attempts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON asset_attempts
  USING (current_setting('app.is_platform_admin', true) = 'true' OR tenant_id = current_setting('app.current_tenant_id', true))
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true' OR tenant_id = current_setting('app.current_tenant_id', true));

CREATE TABLE asset_anchors (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  asset_id text NOT NULL,
  scope_key text NOT NULL,
  slot text NOT NULL,
  position integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (position BETWEEN 1 AND 5)
);
COMMENT ON TABLE asset_anchors IS '品牌视觉锚点';
COMMENT ON COLUMN asset_anchors.id IS '主键'; COMMENT ON COLUMN asset_anchors.tenant_id IS '租户编号';
COMMENT ON COLUMN asset_anchors.asset_id IS '素材编号'; COMMENT ON COLUMN asset_anchors.scope_key IS '品牌或门店标识';
COMMENT ON COLUMN asset_anchors.slot IS '锚点槽位'; COMMENT ON COLUMN asset_anchors.position IS '绑定顺序';
COMMENT ON COLUMN asset_anchors.created_at IS '创建时间'; COMMENT ON COLUMN asset_anchors.updated_at IS '更新时间';
CREATE INDEX asset_anchors_idx_0 ON asset_anchors (tenant_id,asset_id);
CREATE UNIQUE INDEX asset_anchors_idx_1 ON asset_anchors (tenant_id,scope_key,slot,asset_id);
CREATE UNIQUE INDEX asset_anchors_idx_2 ON asset_anchors (tenant_id,scope_key,slot,position);
ALTER TABLE asset_anchors ENABLE ROW LEVEL SECURITY;
ALTER TABLE asset_anchors FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON asset_anchors
  USING (current_setting('app.is_platform_admin', true) = 'true' OR tenant_id = current_setting('app.current_tenant_id', true))
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true' OR tenant_id = current_setting('app.current_tenant_id', true));

CREATE TABLE asset_refs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  asset_id text NOT NULL,
  ref_type text NOT NULL,
  ref_id text NOT NULL,
  display_name text NOT NULL,
  active boolean NOT NULL,
  sequence bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE asset_refs IS '素材引用';
COMMENT ON COLUMN asset_refs.id IS '主键'; COMMENT ON COLUMN asset_refs.tenant_id IS '租户编号';
COMMENT ON COLUMN asset_refs.asset_id IS '素材编号'; COMMENT ON COLUMN asset_refs.ref_type IS '引用类别';
COMMENT ON COLUMN asset_refs.ref_id IS '引用对象'; COMMENT ON COLUMN asset_refs.display_name IS '引用名称';
COMMENT ON COLUMN asset_refs.active IS '有效引用'; COMMENT ON COLUMN asset_refs.sequence IS '事件序号';
COMMENT ON COLUMN asset_refs.created_at IS '创建时间'; COMMENT ON COLUMN asset_refs.updated_at IS '更新时间';
CREATE UNIQUE INDEX asset_refs_idx_0 ON asset_refs (tenant_id,asset_id,ref_type,ref_id);
CREATE INDEX asset_refs_idx_1 ON asset_refs (tenant_id,ref_id);
ALTER TABLE asset_refs ENABLE ROW LEVEL SECURITY;
ALTER TABLE asset_refs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON asset_refs
  USING (current_setting('app.is_platform_admin', true) = 'true' OR tenant_id = current_setting('app.current_tenant_id', true))
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true' OR tenant_id = current_setting('app.current_tenant_id', true));

CREATE TABLE asset_usage (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  asset_id text NOT NULL,
  platform text NOT NULL,
  account_id text NOT NULL,
  published_at timestamptz NOT NULL,
  usage_count bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE asset_usage IS '素材账号发布记录';
COMMENT ON COLUMN asset_usage.id IS '主键'; COMMENT ON COLUMN asset_usage.tenant_id IS '租户编号';
COMMENT ON COLUMN asset_usage.asset_id IS '素材编号'; COMMENT ON COLUMN asset_usage.platform IS '平台';
COMMENT ON COLUMN asset_usage.account_id IS '发布账号'; COMMENT ON COLUMN asset_usage.published_at IS '最近发布时间';
COMMENT ON COLUMN asset_usage.usage_count IS '发布次数'; COMMENT ON COLUMN asset_usage.created_at IS '创建时间';
COMMENT ON COLUMN asset_usage.updated_at IS '更新时间';
CREATE UNIQUE INDEX asset_usage_idx_0 ON asset_usage (tenant_id,asset_id,platform,account_id);
CREATE INDEX asset_usage_idx_1 ON asset_usage (tenant_id,account_id);
ALTER TABLE asset_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE asset_usage FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON asset_usage
  USING (current_setting('app.is_platform_admin', true) = 'true' OR tenant_id = current_setting('app.current_tenant_id', true))
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true' OR tenant_id = current_setting('app.current_tenant_id', true));

CREATE TABLE asset_events (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  operation text NOT NULL,
  idempotency_key text NOT NULL,
  actor_id text NOT NULL,
  digest text NOT NULL,
  result jsonb NOT NULL,
  lineage jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE asset_events IS '素材操作事件';
COMMENT ON COLUMN asset_events.id IS '主键'; COMMENT ON COLUMN asset_events.tenant_id IS '租户编号';
COMMENT ON COLUMN asset_events.operation IS '操作'; COMMENT ON COLUMN asset_events.idempotency_key IS '幂等键';
COMMENT ON COLUMN asset_events.actor_id IS '主体'; COMMENT ON COLUMN asset_events.digest IS '载荷摘要';
COMMENT ON COLUMN asset_events.result IS '结果引用'; COMMENT ON COLUMN asset_events.lineage IS '谱系及分摊明细';
COMMENT ON COLUMN asset_events.created_at IS '创建时间'; COMMENT ON COLUMN asset_events.updated_at IS '更新时间';
CREATE UNIQUE INDEX asset_events_idx_0 ON asset_events (tenant_id,operation,idempotency_key);
CREATE INDEX asset_events_idx_1 ON asset_events (tenant_id,actor_id);
ALTER TABLE asset_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE asset_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON asset_events
  USING (current_setting('app.is_platform_admin', true) = 'true' OR tenant_id = current_setting('app.current_tenant_id', true))
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true' OR tenant_id = current_setting('app.current_tenant_id', true));

CREATE TABLE file_confirm_candidates (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  upload_id text NOT NULL,
  generation integer NOT NULL,
  status text NOT NULL,
  source_version text NOT NULL,
  temp_key text NOT NULL,
  object_key text NOT NULL,
  cover_key text,
  write_until timestamptz NOT NULL,
  sweep_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON COLUMN file_confirm_candidates.temp_key IS '上传临时对象键';
COMMENT ON TABLE file_confirm_candidates IS '上传确认候选对象';
COMMENT ON COLUMN file_confirm_candidates.id IS '主键'; COMMENT ON COLUMN file_confirm_candidates.tenant_id IS '租户编号';
COMMENT ON COLUMN file_confirm_candidates.upload_id IS '上传编号'; COMMENT ON COLUMN file_confirm_candidates.generation IS '确认代次';
COMMENT ON COLUMN file_confirm_candidates.status IS '写入状态'; COMMENT ON COLUMN file_confirm_candidates.source_version IS '源版本';
COMMENT ON COLUMN file_confirm_candidates.object_key IS '终键'; COMMENT ON COLUMN file_confirm_candidates.cover_key IS '封面键';
COMMENT ON COLUMN file_confirm_candidates.write_until IS '写入截止时间'; COMMENT ON COLUMN file_confirm_candidates.sweep_at IS '清扫时间';
COMMENT ON COLUMN file_confirm_candidates.created_at IS '创建时间'; COMMENT ON COLUMN file_confirm_candidates.updated_at IS '更新时间';
CREATE UNIQUE INDEX file_confirm_candidates_idx_0 ON file_confirm_candidates (tenant_id,upload_id,generation);
CREATE INDEX file_confirm_candidates_idx_1 ON file_confirm_candidates (tenant_id,status,sweep_at,id);
CREATE UNIQUE INDEX file_confirm_candidates_idx_2 ON file_confirm_candidates (tenant_id,object_key);
ALTER TABLE file_confirm_candidates ENABLE ROW LEVEL SECURITY;
ALTER TABLE file_confirm_candidates FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON file_confirm_candidates
  USING (current_setting('app.is_platform_admin', true) = 'true' OR tenant_id = current_setting('app.current_tenant_id', true))
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true' OR tenant_id = current_setting('app.current_tenant_id', true));

CREATE TABLE file_pins (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  file_id text NOT NULL,
  domain text NOT NULL,
  biz_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE file_pins IS '文件保留引用';
COMMENT ON COLUMN file_pins.id IS '主键'; COMMENT ON COLUMN file_pins.tenant_id IS '租户编号';
COMMENT ON COLUMN file_pins.file_id IS '文件编号'; COMMENT ON COLUMN file_pins.domain IS '业务域';
COMMENT ON COLUMN file_pins.biz_key IS '业务键'; COMMENT ON COLUMN file_pins.created_at IS '创建时间';
COMMENT ON COLUMN file_pins.updated_at IS '更新时间';
CREATE UNIQUE INDEX file_pins_idx_0 ON file_pins (tenant_id,file_id,domain,biz_key);
CREATE INDEX file_pins_idx_1 ON file_pins (tenant_id,domain,biz_key);
ALTER TABLE file_pins ENABLE ROW LEVEL SECURITY;
ALTER TABLE file_pins FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON file_pins
  USING (current_setting('app.is_platform_admin', true) = 'true' OR tenant_id = current_setting('app.current_tenant_id', true))
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true' OR tenant_id = current_setting('app.current_tenant_id', true));

CREATE INDEX asset_candidates_due ON file_confirm_candidates(sweep_at,id) WHERE status IN ('WRITING','CLEANING','ADOPTED');
CREATE INDEX assets_trash_due ON media_assets(trash_until,id) WHERE status='TRASHED';
CREATE INDEX media_assets_tags ON media_assets USING gin(tags);
CREATE INDEX media_assets_semantic_tags ON media_assets USING gin(semantic_tags);
CREATE INDEX media_assets_cos_1024 ON media_assets USING hnsw ((embedding::vector(1024)) vector_cosine_ops) WHERE vector_dims(embedding)=1024;
CREATE INDEX media_assets_cos_1536 ON media_assets USING hnsw ((embedding::vector(1536)) vector_cosine_ops) WHERE vector_dims(embedding)=1536;
