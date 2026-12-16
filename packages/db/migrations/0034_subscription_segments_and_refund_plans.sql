-- 952 跨多笔订单服务段重排独立表与预约退款计划表
-- 严格遵守逻辑外键（禁 FOREIGN KEY / REFERENCES）、中文 COMMENT 与多租户 RLS 隔离

CREATE TABLE subscription_segments (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  subscription_id text NOT NULL,
  order_id text NOT NULL,
  period_seq integer NOT NULL DEFAULT 1,
  plan_code text NOT NULL,
  billing_cycle text NOT NULL,
  start_at timestamptz NOT NULL,
  end_at timestamptz NOT NULL,
  anchor_at timestamptz NOT NULL,
  month_count integer NOT NULL,
  state text NOT NULL DEFAULT 'ACTIVE',
  revision integer NOT NULL DEFAULT 1,
  active_refund_plan_id text,
  paused_at timestamptz,
  paid_micros bigint NOT NULL DEFAULT 0,
  purchase_prices jsonb,
  monthly_grant_points integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, order_id, period_seq)
);

COMMENT ON TABLE subscription_segments IS '订阅服务段独立表，用于跨多笔订单的服务期编排、中间撤销重排与退款暂停追踪';
COMMENT ON COLUMN subscription_segments.id IS '服务段主键（seg_ 前缀）';
COMMENT ON COLUMN subscription_segments.tenant_id IS '所属企业租户 ID（逻辑外键，RLS 隔离键）';
COMMENT ON COLUMN subscription_segments.subscription_id IS '所属订阅 ID（逻辑外键）';
COMMENT ON COLUMN subscription_segments.order_id IS '来源订单 ID（逻辑外键）';
COMMENT ON COLUMN subscription_segments.period_seq IS '同订单内的服务段序号（从 1 开始）';
COMMENT ON COLUMN subscription_segments.plan_code IS '套餐编码：TRIAL / LITE / PRO / ENTERPRISE';
COMMENT ON COLUMN subscription_segments.billing_cycle IS '计费周期：MONTHLY / QUARTERLY / YEARLY';
COMMENT ON COLUMN subscription_segments.start_at IS '当前有效服务段开始时间（UTC）';
COMMENT ON COLUMN subscription_segments.end_at IS '当前有效服务段结束时间（UTC）';
COMMENT ON COLUMN subscription_segments.anchor_at IS '初始北京时间服务月锚点，用于跨短月重排时恢复月末日';
COMMENT ON COLUMN subscription_segments.month_count IS '本服务段包含的自然服务月数（1 / 3 / 12）';
COMMENT ON COLUMN subscription_segments.state IS '服务段状态：ACTIVE-生效中, SCHEDULED-待生效, PAUSED-退款暂停, REVOKED-已撤销, COMPLETED-已结束';
COMMENT ON COLUMN subscription_segments.revision IS '乐观锁版本号';
COMMENT ON COLUMN subscription_segments.active_refund_plan_id IS '当前挂靠的预约或受理退款计划 ID（逻辑外键）';
COMMENT ON COLUMN subscription_segments.paused_at IS '进入退款暂停的起点时间（UTC），用于失败后顺延补偿';
COMMENT ON COLUMN subscription_segments.paid_micros IS '本段实付或折算金额（整数微元）';
COMMENT ON COLUMN subscription_segments.purchase_prices IS '购买时刻固化月付/季付定价快照';
COMMENT ON COLUMN subscription_segments.monthly_grant_points IS '本段月度赠分基数';
COMMENT ON COLUMN subscription_segments.created_at IS '创建时间（UTC）';
COMMENT ON COLUMN subscription_segments.updated_at IS '更新时间（UTC）';

CREATE INDEX idx_sub_segments_tenant_start ON subscription_segments (tenant_id, start_at);
CREATE INDEX idx_sub_segments_tenant_state ON subscription_segments (tenant_id, state);
CREATE INDEX idx_sub_segments_tenant_plan ON subscription_segments (tenant_id, active_refund_plan_id) WHERE active_refund_plan_id IS NOT NULL;
CREATE INDEX idx_sub_segments_tenant_sub ON subscription_segments (tenant_id, subscription_id);

CREATE TABLE segment_sources (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  segment_id text NOT NULL,
  payment_id text NOT NULL,
  parent_source_id text,
  source_path text NOT NULL,
  contribution_micros bigint NOT NULL,
  cash_cap_micros bigint NOT NULL,
  credit_batch_ref text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, segment_id, source_path)
);

COMMENT ON TABLE segment_sources IS '服务段资金来源与继承上限表，追溯升级抵扣价值流并防止多次抵扣突破原支付上限';
COMMENT ON COLUMN segment_sources.id IS '来源记录主键（segs_ 前缀）';
COMMENT ON COLUMN segment_sources.tenant_id IS '所属企业租户 ID（逻辑外键，RLS 隔离键）';
COMMENT ON COLUMN segment_sources.segment_id IS '所属服务段 ID（逻辑外键）';
COMMENT ON COLUMN segment_sources.payment_id IS '原始支付/订单 ID（逻辑外键）';
COMMENT ON COLUMN segment_sources.parent_source_id IS '父来源记录 ID（升级转入时指向原段来源）';
COMMENT ON COLUMN segment_sources.source_path IS '从原始支付到本段的来源路径，用于去重与分叉校验';
COMMENT ON COLUMN segment_sources.contribution_micros IS '本来源向当前服务段贡献的账面价值（整数微元）';
COMMENT ON COLUMN segment_sources.cash_cap_micros IS '本来源允许退出的继承现金硬上限（整数微元）';
COMMENT ON COLUMN segment_sources.credit_batch_ref IS '关联的基础或增量积分批次引用';
COMMENT ON COLUMN segment_sources.created_at IS '创建时间（UTC）';
COMMENT ON COLUMN segment_sources.updated_at IS '更新时间（UTC）';

CREATE INDEX idx_segment_sources_tenant_seg ON segment_sources (tenant_id, segment_id);
CREATE INDEX idx_segment_sources_tenant_pay ON segment_sources (tenant_id, payment_id);
CREATE INDEX idx_segment_sources_tenant_parent ON segment_sources (tenant_id, parent_source_id) WHERE parent_source_id IS NOT NULL;

CREATE TABLE refund_plans (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  order_id text NOT NULL,
  quote_id text,
  mode text NOT NULL,
  scope_segment_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  cutoff_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  floor_micros bigint NOT NULL DEFAULT 0,
  expected_amount_micros bigint NOT NULL,
  actual_amount_micros bigint,
  facts_hash text NOT NULL,
  allocations jsonb NOT NULL DEFAULT '[]'::jsonb,
  snapshot_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'SCHEDULED',
  revision integer NOT NULL DEFAULT 1,
  operator_user_id text NOT NULL,
  reason text NOT NULL,
  idempotency_key text NOT NULL,
  last_replayed_at timestamptz,
  replay_outcome jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key)
);

COMMENT ON TABLE refund_plans IS '跨订单退款计划与预约退款主表，统一承载立即退、预约退及多笔支付分摊快照';
COMMENT ON COLUMN refund_plans.id IS '退款计划主键（rpl_ 前缀）';
COMMENT ON COLUMN refund_plans.tenant_id IS '所属企业租户 ID（逻辑外键，RLS 隔离键）';
COMMENT ON COLUMN refund_plans.order_id IS '主订单 ID（逻辑外键）';
COMMENT ON COLUMN refund_plans.quote_id IS '关联的退款报价 ID（逻辑外键）';
COMMENT ON COLUMN refund_plans.mode IS '计划模式：IMMEDIATE-立即退, SCHEDULED-预约到期退, GOODWILL_ALLOWANCE-客诉折让';
COMMENT ON COLUMN refund_plans.scope_segment_ids IS '本计划覆盖的服务段 ID 列表（JSON 数组）';
COMMENT ON COLUMN refund_plans.cutoff_at IS '计价截止时间（UTC）；预约退为目标未来服务月右边界';
COMMENT ON COLUMN refund_plans.expires_at IS '确认有效期截止时间（UTC）';
COMMENT ON COLUMN refund_plans.floor_micros IS '预约退款最低可接受金额底线（整数微元）';
COMMENT ON COLUMN refund_plans.expected_amount_micros IS '确认或预测的退款总额（整数微元）';
COMMENT ON COLUMN refund_plans.actual_amount_micros IS '实际受理或到期回放核算金额（整数微元）';
COMMENT ON COLUMN refund_plans.facts_hash IS '锁内事实摘要哈希，用于防并发变化与幂等核对';
COMMENT ON COLUMN refund_plans.allocations IS '逐笔原支付退款分配明细（JSON 数组）';
COMMENT ON COLUMN refund_plans.snapshot_payload IS '预约或受理时的不可变业务快照（含基准事件序号、锚点及依赖闭包）';
COMMENT ON COLUMN refund_plans.status IS '计划状态：SCHEDULED-已预约, ACCEPTED-已受理, SETTLED-已完成, CANCELLED-已取消, MANUAL_REVIEW-待人工复核, REJECTED_BELOW_FLOOR-低于底线未退';
COMMENT ON COLUMN refund_plans.revision IS '乐观锁版本号';
COMMENT ON COLUMN refund_plans.operator_user_id IS '发起或确认计划的操作人 ID';
COMMENT ON COLUMN refund_plans.reason IS '退款原因说明';
COMMENT ON COLUMN refund_plans.idempotency_key IS '租户内唯一幂等键';
COMMENT ON COLUMN refund_plans.last_replayed_at IS '最近一次到期回放执行时间（UTC）';
COMMENT ON COLUMN refund_plans.replay_outcome IS '到期回放判定结论与平台承担差额审计信息';
COMMENT ON COLUMN refund_plans.created_at IS '创建时间（UTC）';
COMMENT ON COLUMN refund_plans.updated_at IS '更新时间（UTC）';

CREATE INDEX idx_refund_plans_due_scan ON refund_plans (status, cutoff_at) WHERE status = 'SCHEDULED';
CREATE INDEX idx_refund_plans_tenant_order ON refund_plans (tenant_id, order_id);
CREATE INDEX idx_refund_plans_tenant_status ON refund_plans (tenant_id, status);

CREATE TABLE segment_events (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  segment_id text NOT NULL,
  event_seq bigint NOT NULL,
  event_type text NOT NULL,
  prev_revision integer NOT NULL DEFAULT 0,
  next_revision integer NOT NULL DEFAULT 1,
  source_key text NOT NULL,
  effective_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE (tenant_id, segment_id, event_type, source_key)
);

COMMENT ON TABLE segment_events IS '服务段不可变事件日志表，记录段变更、消费、冲正、暂停与预约状态，支撑预约退款离线精确回放';
COMMENT ON COLUMN segment_events.id IS '事件主键（sege_ 前缀）';
COMMENT ON COLUMN segment_events.tenant_id IS '所属企业租户 ID（逻辑外键，RLS 隔离键）';
COMMENT ON COLUMN segment_events.segment_id IS '所属服务段 ID（逻辑外键）';
COMMENT ON COLUMN segment_events.event_seq IS '租户内单调递增事件序号，用于精确切分截止前后事实';
COMMENT ON COLUMN segment_events.event_type IS '事件类型：CREATED / RESCHEDULED / PAUSED / RESUMED / REVOKED / USAGE_RECORDED / USAGE_REVERSED / REFUND_SCHEDULED / REFUND_CANCELLED / REFUND_REPLAYED / DOWNGRADE_SCHEDULED';
COMMENT ON COLUMN segment_events.prev_revision IS '变更前服务段版本号';
COMMENT ON COLUMN segment_events.next_revision IS '变更后服务段版本号';
COMMENT ON COLUMN segment_events.source_key IS '幂等来源键，与租户、服务段、事件类型联合唯一';
COMMENT ON COLUMN segment_events.effective_at IS '业务生效时间（UTC）';
COMMENT ON COLUMN segment_events.recorded_at IS '数据库登记时间（UTC）';
COMMENT ON COLUMN segment_events.payload IS '事件扩展上下文（消费点数、前后周期、退款计划 ID 等）';

CREATE INDEX idx_segment_events_tenant_seg_eff ON segment_events (tenant_id, segment_id, effective_at);
CREATE INDEX idx_segment_events_tenant_seq ON segment_events (tenant_id, event_seq);

ALTER TABLE subscription_segments ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscription_segments FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_policy ON subscription_segments USING (
  tenant_id = current_setting('app.current_tenant_id', true)
  OR current_setting('app.is_platform_admin', true) = 'true'
);
GRANT SELECT, INSERT, UPDATE, DELETE ON subscription_segments TO lingshu_app;

ALTER TABLE segment_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE segment_sources FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_policy ON segment_sources USING (
  tenant_id = current_setting('app.current_tenant_id', true)
  OR current_setting('app.is_platform_admin', true) = 'true'
);
GRANT SELECT, INSERT, UPDATE, DELETE ON segment_sources TO lingshu_app;

ALTER TABLE refund_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE refund_plans FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_policy ON refund_plans USING (
  tenant_id = current_setting('app.current_tenant_id', true)
  OR current_setting('app.is_platform_admin', true) = 'true'
);
GRANT SELECT, INSERT, UPDATE, DELETE ON refund_plans TO lingshu_app;

ALTER TABLE segment_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE segment_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_policy ON segment_events USING (
  tenant_id = current_setting('app.current_tenant_id', true)
  OR current_setting('app.is_platform_admin', true) = 'true'
);
GRANT SELECT, INSERT, UPDATE, DELETE ON segment_events TO lingshu_app;
