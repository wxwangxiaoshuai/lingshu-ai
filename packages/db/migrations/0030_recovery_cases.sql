CREATE TABLE recovery_cases (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  kind text NOT NULL,
  object_id text NOT NULL,
  status text NOT NULL,
  owner_id text NOT NULL,
  first_seen_at timestamptz NOT NULL,
  last_checked_at timestamptz NOT NULL,
  deadline timestamptz,
  round integer NOT NULL,
  revision integer NOT NULL,
  UNIQUE (tenant_id, kind, object_id),
  CHECK (status IN ('OPEN','ASSIGNED','REVIEW','CLOSED')),
  CHECK (round > 0 AND revision > 0)
);
COMMENT ON TABLE recovery_cases IS '业务异常接管案件';
COMMENT ON COLUMN recovery_cases.id IS '主键';
COMMENT ON COLUMN recovery_cases.tenant_id IS '所属租户';
COMMENT ON COLUMN recovery_cases.kind IS '异常类型';
COMMENT ON COLUMN recovery_cases.object_id IS '业务对象标识';
COMMENT ON COLUMN recovery_cases.status IS '案件处理状态';
COMMENT ON COLUMN recovery_cases.owner_id IS '责任人标识';
COMMENT ON COLUMN recovery_cases.first_seen_at IS '首次发现时间';
COMMENT ON COLUMN recovery_cases.last_checked_at IS '最近核查时间';
COMMENT ON COLUMN recovery_cases.deadline IS '本轮处理截止时间';
COMMENT ON COLUMN recovery_cases.round IS '当前复发轮次';
COMMENT ON COLUMN recovery_cases.revision IS '乐观锁版本';

ALTER TABLE recovery_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE recovery_cases FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_policy ON recovery_cases USING (
  current_setting('app.is_platform_admin', true) = 'true'
  OR tenant_id = current_setting('app.current_tenant_id', true)
);

CREATE TABLE recovery_events (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  case_id uuid NOT NULL,
  round integer NOT NULL,
  revision integer NOT NULL,
  action text NOT NULL,
  idempotency_key text NOT NULL,
  digest text NOT NULL,
  actor_id text,
  evidence_ref text,
  owner_id text NOT NULL,
  status text NOT NULL,
  created_at timestamptz NOT NULL,
  notify_pending boolean NOT NULL,
  UNIQUE (tenant_id, case_id, idempotency_key),
  UNIQUE (tenant_id, case_id, round, revision)
);
COMMENT ON TABLE recovery_events IS '业务异常处理与通知事件';
COMMENT ON COLUMN recovery_events.id IS '主键';
COMMENT ON COLUMN recovery_events.tenant_id IS '所属租户';
COMMENT ON COLUMN recovery_events.case_id IS '关联案件';
COMMENT ON COLUMN recovery_events.round IS '所属轮次';
COMMENT ON COLUMN recovery_events.revision IS '案件内单调事件序号';
COMMENT ON COLUMN recovery_events.action IS '操作类型';
COMMENT ON COLUMN recovery_events.idempotency_key IS '案件内跨轮次幂等键';
COMMENT ON COLUMN recovery_events.digest IS '请求摘要';
COMMENT ON COLUMN recovery_events.actor_id IS '操作人标识';
COMMENT ON COLUMN recovery_events.evidence_ref IS '领域凭据引用';
COMMENT ON COLUMN recovery_events.owner_id IS '操作后负责人';
COMMENT ON COLUMN recovery_events.status IS '操作后案件状态';
COMMENT ON COLUMN recovery_events.created_at IS '事件记录时间';
COMMENT ON COLUMN recovery_events.notify_pending IS '是否等待通知';

ALTER TABLE recovery_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE recovery_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_policy ON recovery_events USING (
  current_setting('app.is_platform_admin', true) = 'true'
  OR tenant_id = current_setting('app.current_tenant_id', true)
);


CREATE INDEX idx_recovery_queue ON recovery_cases (status, deadline, first_seen_at);
CREATE INDEX idx_recovery_owner ON recovery_cases (tenant_id, owner_id);
CREATE INDEX idx_recovery_object ON recovery_cases (tenant_id, object_id);
CREATE INDEX idx_recovery_actor ON recovery_events (tenant_id, actor_id);
CREATE INDEX idx_recovery_event_owner ON recovery_events (tenant_id, owner_id);
CREATE INDEX idx_recovery_pending ON recovery_events (created_at) WHERE notify_pending;
CREATE UNIQUE INDEX idx_recovery_escalation ON recovery_events (tenant_id, case_id, round, evidence_ref)
  WHERE action = 'ESCALATE';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lingshu_app') THEN
    GRANT SELECT, INSERT, UPDATE ON recovery_cases TO lingshu_app;
    GRANT SELECT, INSERT, UPDATE (notify_pending) ON recovery_events TO lingshu_app;
  END IF;
END $$;
