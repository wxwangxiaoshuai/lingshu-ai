-- 0007: 独立积分中心（Credit Center）五表复式账本（无物理外键 + 全中文注释 + FORCE RLS）
-- 首期零历史兼容：清理旧版双表后一步到位建立五表复式账本

DROP TABLE IF EXISTS credit_ledger_allocations;
DROP TABLE IF EXISTS credit_ledger;
DROP TABLE IF EXISTS credit_holds;
DROP TABLE IF EXISTS credit_buckets;
DROP TABLE IF EXISTS credit_accounts;

-- 1. 租户积分账户主表（credit_accounts）
CREATE TABLE IF NOT EXISTS credit_accounts (
  tenant_id TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  total_remaining_points BIGINT NOT NULL DEFAULT 0,
  held_points BIGINT NOT NULL DEFAULT 0,
  overdraft_points BIGINT NOT NULL DEFAULT 0,
  version BIGINT NOT NULL DEFAULT 0,
  frozen_reason TEXT,
  frozen_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE credit_accounts IS '独立积分中心租户账户主表（行锁锚点、恒等式汇总快照与单调版本源）';
COMMENT ON COLUMN credit_accounts.tenant_id IS '所属租户 ID（自然主键，行锁锚点与 RLS 隔离键）';
COMMENT ON COLUMN credit_accounts.status IS '账户状态：ACTIVE-正常, FROZEN-风控冻结';
COMMENT ON COLUMN credit_accounts.total_remaining_points IS 'ACTIVE 状态积分桶剩余点数汇总快照（BIGINT）';
COMMENT ON COLUMN credit_accounts.held_points IS 'HELD 状态在途预冻结点数汇总快照（BIGINT）';
COMMENT ON COLUMN credit_accounts.overdraft_points IS '当前应急透支负债点数（BIGINT >= 0）';
COMMENT ON COLUMN credit_accounts.version IS '单调递增版本号（每次实质变更自增 1，驱动 Redis 缓存版本守卫）';
COMMENT ON COLUMN credit_accounts.frozen_reason IS '管理端风控冻结原因说明';
COMMENT ON COLUMN credit_accounts.frozen_at IS '风控冻结生效时间（UTC）';
COMMENT ON COLUMN credit_accounts.created_at IS '账户创建时间（UTC）';
COMMENT ON COLUMN credit_accounts.updated_at IS '账户最后更新时间（UTC）';

-- 2. 属性驱动积分桶表（credit_buckets）
CREATE TABLE IF NOT EXISTS credit_buckets (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  bucket_category TEXT NOT NULL,
  priority INTEGER NOT NULL,
  total_points BIGINT NOT NULL,
  remaining_points BIGINT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  expires_at TIMESTAMPTZ,
  refundable BOOLEAN NOT NULL DEFAULT TRUE,
  unit_value_micros BIGINT NOT NULL DEFAULT 0,
  source_domain TEXT NOT NULL,
  source_type TEXT NOT NULL,
  source_ref_id TEXT NOT NULL,
  store_id TEXT,
  actor_id TEXT,
  meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_credit_buckets_deduct
  ON credit_buckets (tenant_id, status, priority, expires_at, created_at);
CREATE INDEX IF NOT EXISTS idx_credit_buckets_source
  ON credit_buckets (tenant_id, source_domain, source_ref_id);
CREATE INDEX IF NOT EXISTS idx_credit_buckets_active_expires
  ON credit_buckets (expires_at)
  WHERE status = 'ACTIVE' AND expires_at IS NOT NULL;

COMMENT ON TABLE credit_buckets IS '属性驱动多优先级算力积分桶表（彻底业务无关，支持 PRIORITY_THEN_FEFO 扣减与单桶单价毛利核算）';
COMMENT ON COLUMN credit_buckets.id IS '积分桶主键 Branded ID（bkt_前缀）';
COMMENT ON COLUMN credit_buckets.tenant_id IS '所属租户 ID（逻辑外键，RLS 隔离键）';
COMMENT ON COLUMN credit_buckets.bucket_category IS '积分桶分类：GIFT-赠分, SUBSCRIPTION-订阅月赠, TOPUP-充值, COMPENSATION-补偿, CUSTOM-自定义';
COMMENT ON COLUMN credit_buckets.priority IS '扣减优先级序号（正整数，数值越小越先扣减）';
COMMENT ON COLUMN credit_buckets.total_points IS '本桶实际入桶总积分点数（BIGINT）';
COMMENT ON COLUMN credit_buckets.remaining_points IS '本桶当前剩余可用积分点数（BIGINT）';
COMMENT ON COLUMN credit_buckets.status IS '积分桶状态：ACTIVE-可用, DEPLETED-已耗尽, EXPIRED-已过期核销, REVOKED-已回收';
COMMENT ON COLUMN credit_buckets.expires_at IS '积分过期时间（UTC，为空表示永不过期）';
COMMENT ON COLUMN credit_buckets.refundable IS '是否允许来源批次逆向回收';
COMMENT ON COLUMN credit_buckets.unit_value_micros IS '单点折算价值（微元 BIGINT >= 0，1 元 = 1,000,000 微元）';
COMMENT ON COLUMN credit_buckets.source_domain IS '来源业务域标识（如 subscription/order/marketing/admin_adjust）';
COMMENT ON COLUMN credit_buckets.source_type IS '来源业务动作类型';
COMMENT ON COLUMN credit_buckets.source_ref_id IS '来源业务单号（供批次回收与用量查询定位）';
COMMENT ON COLUMN credit_buckets.store_id IS '归属门店 ID（可选，逻辑外键）';
COMMENT ON COLUMN credit_buckets.actor_id IS '触发操作人用户 ID（可选，逻辑外键）';
COMMENT ON COLUMN credit_buckets.meta IS '扩展业务元数据（JSONB）';
COMMENT ON COLUMN credit_buckets.created_at IS '积分桶创建时间（UTC）';
COMMENT ON COLUMN credit_buckets.updated_at IS '积分桶更新时间（UTC）';

-- 3. 持久化在途预冻结表（credit_holds）
CREATE TABLE IF NOT EXISTS credit_holds (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_fingerprint TEXT NOT NULL,
  meter_key TEXT NOT NULL,
  estimated_points BIGINT NOT NULL,
  actual_points BIGINT,
  status TEXT NOT NULL DEFAULT 'HELD',
  late_committed BOOLEAN NOT NULL DEFAULT FALSE,
  allow_overdraft BOOLEAN NOT NULL DEFAULT FALSE,
  overdraft_limit_points BIGINT NOT NULL DEFAULT 50,
  expires_at TIMESTAMPTZ NOT NULL,
  ledger_id TEXT,
  store_id TEXT,
  actor_id TEXT,
  biz_ref_id TEXT,
  release_reason TEXT,
  meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  settled_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_credit_holds_tenant_idem
  ON credit_holds (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS idx_credit_holds_tenant_status
  ON credit_holds (tenant_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_credit_holds_held_expires
  ON credit_holds (expires_at)
  WHERE status = 'HELD';

COMMENT ON TABLE credit_holds IS '持久化在途算力预冻结单表（配合超时扫表彻底消灭幽灵冻结）';
COMMENT ON COLUMN credit_holds.id IS '预冻结主键 Branded ID（hld_前缀）';
COMMENT ON COLUMN credit_holds.tenant_id IS '所属租户 ID（逻辑外键，RLS 隔离键）';
COMMENT ON COLUMN credit_holds.idempotency_key IS '预冻结全局幂等键（同租户唯一）';
COMMENT ON COLUMN credit_holds.request_fingerprint IS '请求参数规范化 SHA-256 指纹（用于重放参数冲突校验）';
COMMENT ON COLUMN credit_holds.meter_key IS '计量项标识（如 llm.deepseek-chat / geo.probe）';
COMMENT ON COLUMN credit_holds.estimated_points IS '预冻结估算积分点数（BIGINT > 0）';
COMMENT ON COLUMN credit_holds.actual_points IS '结算实耗积分点数（COMMITTED 后填充）';
COMMENT ON COLUMN credit_holds.status IS '预冻结状态：HELD-冻结中, COMMITTED-已结算, RELEASED-已释放, EXPIRED-已超时回收';
COMMENT ON COLUMN credit_holds.late_committed IS '是否为超时回收后的迟到结算（Late Commit）';
COMMENT ON COLUMN credit_holds.allow_overdraft IS '预冻结策略快照：是否允许应急透支';
COMMENT ON COLUMN credit_holds.overdraft_limit_points IS '预冻结策略快照：应急透支上限点数（默认 50）';
COMMENT ON COLUMN credit_holds.expires_at IS '冻结超时截止时间（UTC）';
COMMENT ON COLUMN credit_holds.ledger_id IS '关联结算生成的 CONSUME 流水 ID（逻辑外键）';
COMMENT ON COLUMN credit_holds.store_id IS '归属门店 ID（可选）';
COMMENT ON COLUMN credit_holds.actor_id IS '触发操作人用户 ID（可选）';
COMMENT ON COLUMN credit_holds.biz_ref_id IS '关联上游业务单号（可选）';
COMMENT ON COLUMN credit_holds.release_reason IS '释放或超时回收原因说明';
COMMENT ON COLUMN credit_holds.meta IS '扩展元数据（JSONB）';
COMMENT ON COLUMN credit_holds.created_at IS '创建时间（UTC）';
COMMENT ON COLUMN credit_holds.updated_at IS '更新时间（UTC）';
COMMENT ON COLUMN credit_holds.settled_at IS '终态落定时间（UTC）';

-- 4. 复式记账流水主表（credit_ledger）
CREATE TABLE IF NOT EXISTS credit_ledger (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_fingerprint TEXT NOT NULL,
  entry_type TEXT NOT NULL,
  meter_key TEXT NOT NULL,
  delta_points BIGINT NOT NULL,
  overdraft_delta BIGINT NOT NULL DEFAULT 0,
  balance_after_points BIGINT NOT NULL,
  overdraft_after_points BIGINT NOT NULL DEFAULT 0,
  cost_cny_micros BIGINT NOT NULL DEFAULT 0,
  revenue_cny_micros BIGINT NOT NULL DEFAULT 0,
  hold_id TEXT,
  related_ledger_id TEXT,
  source_domain TEXT,
  source_type TEXT,
  source_ref_id TEXT,
  store_id TEXT,
  actor_id TEXT,
  meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_credit_ledger_tenant_idem
  ON credit_ledger (tenant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS idx_credit_ledger_tenant_time
  ON credit_ledger (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_credit_ledger_related
  ON credit_ledger (tenant_id, related_ledger_id)
  WHERE related_ledger_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_credit_ledger_source
  ON credit_ledger (tenant_id, source_domain, source_ref_id)
  WHERE source_domain IS NOT NULL AND source_ref_id IS NOT NULL;

COMMENT ON TABLE credit_ledger IS '算力积分复式记账流水主表（严格 append-only，维护恒等式与单笔真实毛利核算）';
COMMENT ON COLUMN credit_ledger.id IS '流水主键 Branded ID（ldg_前缀）';
COMMENT ON COLUMN credit_ledger.tenant_id IS '所属租户 ID（逻辑外键，RLS 隔离键）';
COMMENT ON COLUMN credit_ledger.idempotency_key IS '全局幂等键（同租户唯一，支持 :repay / :grant / :adjust 派生）';
COMMENT ON COLUMN credit_ledger.request_fingerprint IS '请求参数规范化 SHA-256 指纹';
COMMENT ON COLUMN credit_ledger.entry_type IS '流水类型：GRANT-发放, CONSUME-消耗, REFUND-回冲, REVOKE-来源回收, EXPIRE-过期核销, ADJUST-人工调账, OVERDRAFT_REPAY-透支还债';
COMMENT ON COLUMN credit_ledger.meter_key IS '计量项标识';
COMMENT ON COLUMN credit_ledger.delta_points IS '本次变动积分点数（BIGINT，正为入账/回冲/还债，负为扣减/回收/过期）';
COMMENT ON COLUMN credit_ledger.overdraft_delta IS '本次透支负债变化量（BIGINT，正为新增透支，负为还债或回冲减债）';
COMMENT ON COLUMN credit_ledger.balance_after_points IS '记账后账户 total_remaining_points 快照（BIGINT）';
COMMENT ON COLUMN credit_ledger.overdraft_after_points IS '记账后账户 overdraft_points 快照（BIGINT）';
COMMENT ON COLUMN credit_ledger.cost_cny_micros IS '平台底层采购成本（微元 BIGINT）';
COMMENT ON COLUMN credit_ledger.revenue_cny_micros IS '平台折算递延收入（微元 BIGINT，纯整数汇总）';
COMMENT ON COLUMN credit_ledger.hold_id IS '关联预冻结 ID（可选，逻辑外键）';
COMMENT ON COLUMN credit_ledger.related_ledger_id IS '关联原流水 ID（REFUND 指向原 CONSUME 流水，逻辑外键）';
COMMENT ON COLUMN credit_ledger.source_domain IS '来源业务域标识（可选）';
COMMENT ON COLUMN credit_ledger.source_type IS '来源业务动作类型（可选）';
COMMENT ON COLUMN credit_ledger.source_ref_id IS '来源业务单号（可选）';
COMMENT ON COLUMN credit_ledger.store_id IS '归属门店 ID（可选）';
COMMENT ON COLUMN credit_ledger.actor_id IS '操作人用户 ID（可选）';
COMMENT ON COLUMN credit_ledger.meta IS '扩展审计元数据（JSONB）';
COMMENT ON COLUMN credit_ledger.created_at IS '流水入账时间（UTC）';

-- 5. 1:N 跨桶分摊明细表（credit_ledger_allocations）
CREATE TABLE IF NOT EXISTS credit_ledger_allocations (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  ledger_id TEXT NOT NULL,
  bucket_id TEXT NOT NULL,
  delta_points BIGINT NOT NULL,
  unit_value_micros BIGINT NOT NULL DEFAULT 0,
  revenue_cny_micros BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_credit_alloc_tenant_ledger
  ON credit_ledger_allocations (tenant_id, ledger_id, id);

COMMENT ON TABLE credit_ledger_allocations IS '算力积分流水 1:N 跨桶分摊明细表（支撑精准毛利核算与原桶回冲）';
COMMENT ON COLUMN credit_ledger_allocations.id IS '分摊明细主键 Branded ID（alc_前缀）';
COMMENT ON COLUMN credit_ledger_allocations.tenant_id IS '所属租户 ID（逻辑外键，RLS 隔离键）';
COMMENT ON COLUMN credit_ledger_allocations.ledger_id IS '关联复式流水主表 ID（逻辑外键）';
COMMENT ON COLUMN credit_ledger_allocations.bucket_id IS '关联积分桶 ID（逻辑外键）';
COMMENT ON COLUMN credit_ledger_allocations.delta_points IS '该桶变动积分点数（BIGINT，正为入桶/恢复，负为扣减/回收/过期）';
COMMENT ON COLUMN credit_ledger_allocations.unit_value_micros IS '分摊时刻桶单点折算微元快照（BIGINT >= 0）';
COMMENT ON COLUMN credit_ledger_allocations.revenue_cny_micros IS '该分摊行折算收入（微元 BIGINT，等于 abs(delta_points) * unit_value_micros）';
COMMENT ON COLUMN credit_ledger_allocations.created_at IS '分摊记录创建时间（UTC）';

-- 6. 五表统一开启 ENABLE + FORCE ROW LEVEL SECURITY 并授权非超管应用角色 lingshu_app
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'credit_accounts',
    'credit_buckets',
    'credit_holds',
    'credit_ledger',
    'credit_ledger_allocations'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_policy ON %I', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation_policy ON %I
       USING (
         current_setting(''app.is_platform_admin'', true) = ''true''
         OR tenant_id = current_setting(''app.current_tenant_id'', true)
       )
       WITH CHECK (
         current_setting(''app.is_platform_admin'', true) = ''true''
         OR tenant_id = current_setting(''app.current_tenant_id'', true)
       )',
      tbl
    );
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lingshu_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
      credit_accounts,
      credit_buckets,
      credit_holds,
      credit_ledger,
      credit_ledger_allocations
    TO lingshu_app;
  END IF;
END $$;
