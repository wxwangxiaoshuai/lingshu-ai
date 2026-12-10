-- 0019_capability_hub_connectors_oauth.sql
-- 能力层底座（Feature 969）：连接器范式、四级加密凭证、OAuth 2.1 挂起授权、调用审计与 Skill-Tool 联动增量
-- 严格遵守：零物理外键 DDL、全部逻辑外键建索引、全表/全字段中文 COMMENT、FORCE RLS

-- 1. connectors（连接器定义主表）
CREATE TABLE IF NOT EXISTS connectors (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  owner_scope TEXT NOT NULL,
  owner_user_id TEXT,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  icon TEXT,
  category TEXT NOT NULL DEFAULT 'GENERAL',
  transport_type TEXT NOT NULL,
  endpoint_config JSONB NOT NULL DEFAULT '{}'::jsonb,
  auth_scope TEXT NOT NULL DEFAULT 'NONE',
  auth_type TEXT NOT NULL DEFAULT 'NONE',
  auth_config JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  tools_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb,
  tool_count INTEGER NOT NULL DEFAULT 0,
  tools_synced_at TIMESTAMPTZ,
  created_by TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE connectors IS '连接器定义主表：统一纳管原生、标准 MCP 与 HTTP-to-MCP 桥接连接器（PLATFORM 归属 tn_platform）';
COMMENT ON COLUMN connectors.id IS '连接器主键 ID（conn_xxx）';
COMMENT ON COLUMN connectors.tenant_id IS '逻辑外键：归属租户 ID（PLATFORM 连接器固定为 tn_platform）';
COMMENT ON COLUMN connectors.owner_scope IS '归属作用域：PLATFORM-平台官方, TENANT-租户共享, USER-个人私有';
COMMENT ON COLUMN connectors.owner_user_id IS '逻辑外键：个人私有连接器归属用户 ID（仅 owner_scope=USER 时非空）';
COMMENT ON COLUMN connectors.slug IS '短英文标识（2-24 位小写字母/数字/下划线），用于生成跨连接器唯一工具命名空间';
COMMENT ON COLUMN connectors.name IS '连接器展示名称';
COMMENT ON COLUMN connectors.description IS '一句话能力摘要（供 Agent 上下文目录注入）';
COMMENT ON COLUMN connectors.icon IS '连接器图标 URL 或语义标识';
COMMENT ON COLUMN connectors.category IS '连接器业务分类';
COMMENT ON COLUMN connectors.transport_type IS '传输协议：NATIVE, MCP_STREAMABLE_HTTP, MCP_SSE, HTTP_BRIDGE, DESKTOP_BRIDGE（严禁 stdio）';
COMMENT ON COLUMN connectors.endpoint_config IS '非敏感传输配置 JSONB（MCP URL、非密头、HTTP 端点列表、超时等）';
COMMENT ON COLUMN connectors.auth_scope IS '认证归属作用域：NONE, PLATFORM_SHARED, TENANT_SHARED, USER_PERSONAL';
COMMENT ON COLUMN connectors.auth_type IS '认证协议类型：NONE, API_KEY, BEARER, BASIC, OAUTH_2_1';
COMMENT ON COLUMN connectors.auth_config IS '非敏感认证元数据 JSONB（API Key 位置/头名、OAuth 发现地址、resource、defaultScopes 等）';
COMMENT ON COLUMN connectors.status IS '连接器状态：ACTIVE-启用, DISABLED-已停用, SUSPENDED_BY_PLATFORM-平台紧急下线';
COMMENT ON COLUMN connectors.tools_snapshot IS '标准化工具快照 JSONB 数组（含入参 Schema、读/写与 HITL 推断级别、meterKey 等）';
COMMENT ON COLUMN connectors.tool_count IS '当前工具快照数量';
COMMENT ON COLUMN connectors.tools_synced_at IS '最近一次工具发现同步时间';
COMMENT ON COLUMN connectors.created_by IS '创建人用户 ID';
COMMENT ON COLUMN connectors.updated_by IS '最后修改人用户 ID';
COMMENT ON COLUMN connectors.deleted_at IS '软删除时间戳';
COMMENT ON COLUMN connectors.created_at IS '创建时间';
COMMENT ON COLUMN connectors.updated_at IS '更新时间';

CREATE INDEX IF NOT EXISTS idx_connectors_tenant_scope_status
  ON connectors (tenant_id, owner_scope, status)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_connectors_tenant_owner_user
  ON connectors (tenant_id, owner_user_id)
  WHERE owner_user_id IS NOT NULL AND deleted_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_connectors_scope_slug
  ON connectors (tenant_id, owner_scope, COALESCE(owner_user_id, ''), slug)
  WHERE deleted_at IS NULL;

-- 2. connector_installations（租户/个人启停与工具治理覆写表）
CREATE TABLE IF NOT EXISTS connector_installations (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  connector_id TEXT NOT NULL,
  scope_type TEXT NOT NULL,
  user_id TEXT,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  tool_overrides JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE connector_installations IS '租户/个人连接器安装开关与单工具治理覆写表';
COMMENT ON COLUMN connector_installations.id IS '安装记录主键 ID（cinst_xxx）';
COMMENT ON COLUMN connector_installations.tenant_id IS '逻辑外键：租户 ID';
COMMENT ON COLUMN connector_installations.connector_id IS '逻辑外键：关联连接器 ID（connectors.id）';
COMMENT ON COLUMN connector_installations.scope_type IS '覆写作用域：TENANT-全租户生效, USER-仅个人私有连接器本人生效';
COMMENT ON COLUMN connector_installations.user_id IS '逻辑外键：scope_type=USER 时的归属用户 ID';
COMMENT ON COLUMN connector_installations.enabled IS '连接器安装启停开关';
COMMENT ON COLUMN connector_installations.tool_overrides IS '单工具治理覆写 JSONB（仅允许 L1_AUTO/L2_INLINE_CONFIRM 或 enabled，严禁降级 L3）';
COMMENT ON COLUMN connector_installations.updated_by IS '最后修改人用户 ID';
COMMENT ON COLUMN connector_installations.created_at IS '创建时间';
COMMENT ON COLUMN connector_installations.updated_at IS '更新时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_connector_install_target
  ON connector_installations (tenant_id, connector_id, scope_type, COALESCE(user_id, ''));

CREATE INDEX IF NOT EXISTS idx_connector_install_tenant
  ON connector_installations (tenant_id, enabled);

-- 3. connector_credentials（多租户四级加密凭证保险箱表）
CREATE TABLE IF NOT EXISTS connector_credentials (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  connector_id TEXT NOT NULL,
  auth_scope TEXT NOT NULL,
  auth_type TEXT NOT NULL,
  user_id TEXT,
  encrypted_payload TEXT NOT NULL,
  key_version TEXT NOT NULL,
  masked_hint TEXT NOT NULL,
  granted_scopes JSONB NOT NULL DEFAULT '[]'::jsonb,
  oauth_client_id TEXT,
  oauth_token_endpoint TEXT,
  oauth_resource TEXT,
  expires_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  created_by TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE connector_credentials IS '多租户四级加密凭证保险箱表（AES-256-GCM 密钥环信封加密）';
COMMENT ON COLUMN connector_credentials.id IS '凭证主键 ID（ccred_xxx）';
COMMENT ON COLUMN connector_credentials.tenant_id IS '逻辑外键：租户 ID（PLATFORM_SHARED 归属 tn_platform）';
COMMENT ON COLUMN connector_credentials.connector_id IS '逻辑外键：关联连接器 ID';
COMMENT ON COLUMN connector_credentials.auth_scope IS '凭证作用域：PLATFORM_SHARED, TENANT_SHARED, USER_PERSONAL';
COMMENT ON COLUMN connector_credentials.auth_type IS '凭证类型：API_KEY, BEARER, BASIC, OAUTH_2_1';
COMMENT ON COLUMN connector_credentials.user_id IS '逻辑外键：USER_PERSONAL 个人态归属用户 ID（强制跨人隔离）';
COMMENT ON COLUMN connector_credentials.encrypted_payload IS 'AES-256-GCM 加密密文（v1:{keyVersion}:{iv}:{tag}:{ciphertext}）';
COMMENT ON COLUMN connector_credentials.key_version IS '主密钥环版本号（如 k1）';
COMMENT ON COLUMN connector_credentials.masked_hint IS '脱敏展示掩码（永不含明文）';
COMMENT ON COLUMN connector_credentials.granted_scopes IS 'OAuth 2.1 已授权作用域列表 JSONB（Step-Up 合并存储）';
COMMENT ON COLUMN connector_credentials.oauth_client_id IS 'OAuth 2.1 客户端 ID（预注册或 DCR 注册）';
COMMENT ON COLUMN connector_credentials.oauth_token_endpoint IS 'OAuth 2.1 Token 刷新端点 URL';
COMMENT ON COLUMN connector_credentials.oauth_resource IS 'RFC 8707 资源受众标识';
COMMENT ON COLUMN connector_credentials.expires_at IS 'Access Token 过期时间';
COMMENT ON COLUMN connector_credentials.status IS '凭证状态：ACTIVE-生效, REVOKED-已吊销, EXPIRED-已过期';
COMMENT ON COLUMN connector_credentials.created_by IS '创建人用户 ID';
COMMENT ON COLUMN connector_credentials.updated_by IS '最后修改人用户 ID';
COMMENT ON COLUMN connector_credentials.revoked_at IS '吊销时间戳';
COMMENT ON COLUMN connector_credentials.created_at IS '创建时间';
COMMENT ON COLUMN connector_credentials.updated_at IS '更新时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_connector_cred_active
  ON connector_credentials (tenant_id, connector_id, auth_scope, COALESCE(user_id, ''))
  WHERE status = 'ACTIVE';

CREATE INDEX IF NOT EXISTS idx_connector_cred_lookup
  ON connector_credentials (tenant_id, connector_id, user_id);

-- 4. connector_auth_requests（OAuth 2.1 / 缺凭证挂起授权请求表）
CREATE TABLE IF NOT EXISTS connector_auth_requests (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT,
  user_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  resume_run_id TEXT,
  agent_code TEXT NOT NULL,
  connector_id TEXT NOT NULL,
  connector_name TEXT NOT NULL,
  tool_call_id TEXT NOT NULL,
  tool_name TEXT NOT NULL,
  raw_tool_name TEXT NOT NULL,
  tool_args JSONB NOT NULL DEFAULT '{}'::jsonb,
  checkpoint_ref JSONB,
  auth_mode TEXT NOT NULL,
  requested_scopes JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'PENDING',
  is_headless BOOLEAN NOT NULL DEFAULT FALSE,
  notification_title TEXT,
  notification_body TEXT,
  notified_at TIMESTAMPTZ,
  callback_idempotency_key TEXT,
  error_message TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE connector_auth_requests IS 'OAuth 2.1 与缺凭证挂起授权请求表（复用 971 Checkpoint 续跑并承载无头待授权通知）';
COMMENT ON COLUMN connector_auth_requests.id IS '挂起请求主键 ID（cauth_xxx）';
COMMENT ON COLUMN connector_auth_requests.tenant_id IS '逻辑外键：租户 ID';
COMMENT ON COLUMN connector_auth_requests.store_id IS '逻辑外键：门店 ID';
COMMENT ON COLUMN connector_auth_requests.user_id IS '逻辑外键：唯一被挂起/授权用户 ID';
COMMENT ON COLUMN connector_auth_requests.session_id IS '逻辑外键：关联 Agent 会话 ID';
COMMENT ON COLUMN connector_auth_requests.run_id IS '逻辑外键：原挂起 Agent Run ID';
COMMENT ON COLUMN connector_auth_requests.resume_run_id IS '逻辑外键：授权完成后唤醒的 Resume Run ID';
COMMENT ON COLUMN connector_auth_requests.agent_code IS '触发挂起的数字员工编码';
COMMENT ON COLUMN connector_auth_requests.connector_id IS '逻辑外键：关联连接器 ID';
COMMENT ON COLUMN connector_auth_requests.connector_name IS '连接器冗余展示名称';
COMMENT ON COLUMN connector_auth_requests.tool_call_id IS '被挂起的工具调用 ID';
COMMENT ON COLUMN connector_auth_requests.tool_name IS '带命名空间的完整工具名';
COMMENT ON COLUMN connector_auth_requests.raw_tool_name IS '连接器原始工具名';
COMMENT ON COLUMN connector_auth_requests.tool_args IS '待重放工具入参 JSONB（进入终态后清空为 {}）';
COMMENT ON COLUMN connector_auth_requests.checkpoint_ref IS '971 Checkpoint 引用快照 JSONB';
COMMENT ON COLUMN connector_auth_requests.auth_mode IS '授权模式：OAUTH_2_1, STEP_UP_SCOPE, API_KEY_REQUIRED';
COMMENT ON COLUMN connector_auth_requests.requested_scopes IS '本次请求所需 OAuth 作用域列表 JSONB';
COMMENT ON COLUMN connector_auth_requests.status IS '挂起状态：PENDING-待授权, AUTHORIZED-已授权, DENIED-已拒绝, EXPIRED-已过期';
COMMENT ON COLUMN connector_auth_requests.is_headless IS '是否为无头后台任务触发';
COMMENT ON COLUMN connector_auth_requests.notification_title IS '无头任务站内待授权通知标题';
COMMENT ON COLUMN connector_auth_requests.notification_body IS '无头任务站内待授权通知正文';
COMMENT ON COLUMN connector_auth_requests.notified_at IS '站内通知触发时间';
COMMENT ON COLUMN connector_auth_requests.callback_idempotency_key IS '回调幂等键';
COMMENT ON COLUMN connector_auth_requests.error_message IS '拒绝或过期失败原因说明';
COMMENT ON COLUMN connector_auth_requests.expires_at IS '挂起请求过期时间（默认创建后 24 小时）';
COMMENT ON COLUMN connector_auth_requests.resolved_at IS '进入终态时间';
COMMENT ON COLUMN connector_auth_requests.created_at IS '创建时间';
COMMENT ON COLUMN connector_auth_requests.updated_at IS '更新时间';

CREATE INDEX IF NOT EXISTS idx_cauth_tenant_user_status
  ON connector_auth_requests (tenant_id, user_id, status);

CREATE INDEX IF NOT EXISTS idx_cauth_tenant_session
  ON connector_auth_requests (tenant_id, session_id, status);

CREATE INDEX IF NOT EXISTS idx_cauth_pending_expire
  ON connector_auth_requests (status, expires_at)
  WHERE status = 'PENDING';

-- 5. connector_invocation_audits（外部工具调用审计表，含脱敏出入参）
CREATE TABLE IF NOT EXISTS connector_invocation_audits (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  connector_id TEXT NOT NULL,
  session_id TEXT,
  run_id TEXT,
  tool_call_id TEXT,
  trace_id TEXT NOT NULL,
  raw_tool_name TEXT NOT NULL,
  namespaced_tool_name TEXT NOT NULL,
  transport_type TEXT NOT NULL,
  is_sandbox BOOLEAN NOT NULL DEFAULT FALSE,
  dry_run BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  response_bytes INTEGER NOT NULL DEFAULT 0,
  request_payload JSONB,
  response_preview TEXT,
  response_truncated BOOLEAN NOT NULL DEFAULT FALSE,
  meter_key TEXT,
  charged_points INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE connector_invocation_audits IS '外部工具调用审计日志表（含递归脱敏业务入参与 ≤16KB 脱敏响应摘要）';
COMMENT ON COLUMN connector_invocation_audits.id IS '审计记录主键 ID（caud_xxx）';
COMMENT ON COLUMN connector_invocation_audits.tenant_id IS '逻辑外键：租户 ID';
COMMENT ON COLUMN connector_invocation_audits.user_id IS '逻辑外键：触发用户 ID';
COMMENT ON COLUMN connector_invocation_audits.connector_id IS '逻辑外键：关联连接器 ID';
COMMENT ON COLUMN connector_invocation_audits.session_id IS '逻辑外键：关联 Agent 会话 ID';
COMMENT ON COLUMN connector_invocation_audits.run_id IS '逻辑外键：关联 Agent Run ID';
COMMENT ON COLUMN connector_invocation_audits.tool_call_id IS '关联工具调用 ID';
COMMENT ON COLUMN connector_invocation_audits.trace_id IS '全链路追踪 ID';
COMMENT ON COLUMN connector_invocation_audits.raw_tool_name IS '连接器原始工具名';
COMMENT ON COLUMN connector_invocation_audits.namespaced_tool_name IS '跨连接器唯一命名空间工具名';
COMMENT ON COLUMN connector_invocation_audits.transport_type IS '传输协议类型';
COMMENT ON COLUMN connector_invocation_audits.is_sandbox IS '是否为沙箱试跑调用';
COMMENT ON COLUMN connector_invocation_audits.dry_run IS '是否为 Dry-Run 演练';
COMMENT ON COLUMN connector_invocation_audits.status IS '调用状态：SUCCESS, FAILED, TIMEOUT, CIRCUIT_OPEN, AUTH_SUSPENDED, QUOTA_BLOCKED, SSRF_BLOCKED';
COMMENT ON COLUMN connector_invocation_audits.duration_ms IS '调用耗时（毫秒）';
COMMENT ON COLUMN connector_invocation_audits.response_bytes IS '原始响应体字节数';
COMMENT ON COLUMN connector_invocation_audits.request_payload IS '脱敏截断后的业务入参 JSONB（不含认证头/凭证）';
COMMENT ON COLUMN connector_invocation_audits.response_preview IS '脱敏截断至 ≤16KB 的响应文本摘要';
COMMENT ON COLUMN connector_invocation_audits.response_truncated IS '响应摘要是否被截断';
COMMENT ON COLUMN connector_invocation_audits.meter_key IS '985 计量规则编码（仅官方付费工具非空）';
COMMENT ON COLUMN connector_invocation_audits.charged_points IS '本次工具实扣积分点数（整数）';
COMMENT ON COLUMN connector_invocation_audits.error_code IS '失败错误码';
COMMENT ON COLUMN connector_invocation_audits.created_at IS '审计记录创建时间';

CREATE INDEX IF NOT EXISTS idx_caud_tenant_conn_time
  ON connector_invocation_audits (tenant_id, connector_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_caud_tenant_run
  ON connector_invocation_audits (tenant_id, run_id);

-- 6. 既有表最小增量扩展（agent_skills, agent_runs, agent_preset_versions）
ALTER TABLE agent_skills
  ADD COLUMN IF NOT EXISTS required_connectors JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS required_tools JSONB NOT NULL DEFAULT '[]'::jsonb;

COMMENT ON COLUMN agent_skills.required_connectors IS 'Skill 2.0 声明依赖的连接器 ID/slug 列表 JSONB';
COMMENT ON COLUMN agent_skills.required_tools IS 'Skill 2.0 声明按需挂载的工具名白名单 JSONB';

ALTER TABLE agent_runs
  ADD COLUMN IF NOT EXISTS resumed_from_auth_request_id TEXT;

COMMENT ON COLUMN agent_runs.resumed_from_auth_request_id IS '逻辑外键：由 OAuth/凭证挂起授权恢复触发的原挂起请求 ID';

ALTER TABLE agent_preset_versions
  ADD COLUMN IF NOT EXISTS allow_external_connectors BOOLEAN NOT NULL DEFAULT TRUE;

COMMENT ON COLUMN agent_preset_versions.allow_external_connectors IS '是否允许该数字员工挂载外部连接器工具（BR-11）';

-- 7. 统一启用 5 张新表 FORCE RLS 与 lingshu_app 授权
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'connectors',
    'connector_installations',
    'connector_credentials',
    'connector_auth_requests',
    'connector_invocation_audits'
  ]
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
END $$;
