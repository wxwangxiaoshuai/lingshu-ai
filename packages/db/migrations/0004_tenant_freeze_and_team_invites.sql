-- 0004: 租户独立风控冻结字段 + 团队邀请链接与受邀加入审批表（含 FORCE RLS）

-- 1. tenants 扩展独立风控冻结字段（与业务流转状态 tenants.status 彻底解耦）
ALTER TABLE tenants
  ADD COLUMN IF NOT EXISTS is_frozen BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS frozen_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS frozen_reason TEXT;

CREATE INDEX IF NOT EXISTS idx_tenants_is_frozen ON tenants (is_frozen);

COMMENT ON COLUMN tenants.is_frozen IS '平台手动风控冻结标识（独立于 status 业务流转态）';
COMMENT ON COLUMN tenants.frozen_at IS '最近一次平台风控冻结时间（UTC）';
COMMENT ON COLUMN tenants.frozen_reason IS '最近一次平台风控冻结原因说明';

-- 2. 团队邀请链接表（支持有效期内多人复用与随时撤销）
CREATE TABLE IF NOT EXISTS team_invites (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT NOT NULL,
  role TEXT NOT NULL,
  token TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  expires_at TIMESTAMPTZ NOT NULL,
  created_by TEXT NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_team_invites_token ON team_invites (token);
CREATE INDEX IF NOT EXISTS idx_team_invites_tenant_created ON team_invites (tenant_id, created_at);
CREATE INDEX IF NOT EXISTS idx_team_invites_tenant_store ON team_invites (tenant_id, store_id);

COMMENT ON TABLE team_invites IS '商家团队成员邀请链接表（有效期内可多人使用、可随时撤销）';
COMMENT ON COLUMN team_invites.id IS '邀请主键 Branded ID（inv_前缀）';
COMMENT ON COLUMN team_invites.tenant_id IS '所属租户 ID（逻辑外键）';
COMMENT ON COLUMN team_invites.store_id IS '预设所属门店 ID（逻辑外键）';
COMMENT ON COLUMN team_invites.role IS '预设角色：store_manager / store_operator';
COMMENT ON COLUMN team_invites.token IS '256-bit 密码学随机高熵邀请令牌（全局唯一）';
COMMENT ON COLUMN team_invites.status IS '持久化状态：ACTIVE-生效中, REVOKED-已撤销（过期按 expires_at 动态判定）';
COMMENT ON COLUMN team_invites.expires_at IS '邀请链接失效时间（UTC）';
COMMENT ON COLUMN team_invites.created_by IS '创建该邀请的企业主理人用户 ID';
COMMENT ON COLUMN team_invites.revoked_at IS '手动撤销时间（UTC）';
COMMENT ON COLUMN team_invites.created_at IS '创建时间（UTC）';
COMMENT ON COLUMN team_invites.updated_at IS '更新时间（UTC）';

-- 3. 员工受邀加入申请表（提交不占配额，审批通过时落库 users 并占配额）
CREATE TABLE IF NOT EXISTS team_join_requests (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  invite_id TEXT NOT NULL,
  store_id TEXT NOT NULL,
  role TEXT NOT NULL,
  mobile TEXT NOT NULL,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING',
  reject_reason TEXT,
  reviewed_by TEXT,
  reviewed_at TIMESTAMPTZ,
  created_user_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_join_req_tenant_mobile_pending
  ON team_join_requests (tenant_id, mobile)
  WHERE status = 'PENDING';
CREATE INDEX IF NOT EXISTS idx_join_req_tenant_status ON team_join_requests (tenant_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_join_req_invite_id ON team_join_requests (invite_id);

COMMENT ON TABLE team_join_requests IS '受邀员工入职审批申请表（不预占子账号配额，审批通过后正式建号）';
COMMENT ON COLUMN team_join_requests.id IS '加入申请主键 Branded ID（req_前缀）';
COMMENT ON COLUMN team_join_requests.tenant_id IS '所属租户 ID（逻辑外键）';
COMMENT ON COLUMN team_join_requests.invite_id IS '来源邀请链接 ID（逻辑外键）';
COMMENT ON COLUMN team_join_requests.store_id IS '目标所属门店 ID（审批通过时可覆盖）';
COMMENT ON COLUMN team_join_requests.role IS '目标角色（store_manager / store_operator，审批通过时可覆盖）';
COMMENT ON COLUMN team_join_requests.mobile IS '申请人登录手机号';
COMMENT ON COLUMN team_join_requests.display_name IS '申请人姓名';
COMMENT ON COLUMN team_join_requests.password_hash IS '申请人自设密码的 scrypt 加盐哈希（严禁存明文）';
COMMENT ON COLUMN team_join_requests.status IS '审批状态：PENDING-待审批, APPROVED-已通过, REJECTED-已拒绝';
COMMENT ON COLUMN team_join_requests.reject_reason IS '主理人拒绝原因（可选）';
COMMENT ON COLUMN team_join_requests.reviewed_by IS '审批人用户 ID';
COMMENT ON COLUMN team_join_requests.reviewed_at IS '审批处理时间（UTC）';
COMMENT ON COLUMN team_join_requests.created_user_id IS '审批通过后生成的 users.id（逻辑外键）';
COMMENT ON COLUMN team_join_requests.created_at IS '提交申请时间（UTC）';
COMMENT ON COLUMN team_join_requests.updated_at IS '更新时间（UTC）';

-- 4. 新表补齐 FORCE RLS 与 lingshu_app 授权
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['team_invites', 'team_join_requests']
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
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE team_invites, team_join_requests TO lingshu_app;
  END IF;
END $$;
