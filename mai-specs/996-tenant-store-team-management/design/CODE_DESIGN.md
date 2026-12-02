# Feature 996 供评审的代码设计附录（CODE_DESIGN）

> 关联主文档：[TECH_DESIGN.md](TECH_DESIGN.md) | 需求来源：[PRD.md](../spec/PRD.md) | 评审依据：[design_review.md](../review/design_review.md) | 状态：**设计示意（修订版，尚未写入生产源码，未编译/未运行测试）**
>
> 本文聚焦 Feature 996 涉及跨模块契约、数据库约束、并发防超发、鉴权拦截、公开窄事务、内存态测试共享存储与审计一致性的核心代码骨架与关键分支，用于实现前 Architecture / Design Review。外围路由参数样板、DTO 字段透传与 UI 样式 JSX 已省略。

---

## 模块 1：数据库迁移、部分唯一索引与 FORCE RLS

- **拟新增文件**：`packages/db/migrations/0004_tenant_freeze_and_team_invites.sql`
- **拟修改文件**：`packages/db/src/schema/tenant.ts`
- **核心不变量**：
  1. 严禁物理外键约束，所有逻辑外键建索引，所有新增表/列附中文 `COMMENT`；
  2. `tenants.is_frozen` 独立于 `tenants.status`，解冻无损保留原业务状态；
  3. `team_join_requests` 通过部分唯一索引 `WHERE status = 'PENDING'` 兜底同租户同手机号单笔待审批，且被拒后允许重提；
  4. 新表 `team_invites` 与 `team_join_requests` 强制开启 `ENABLE + FORCE ROW LEVEL SECURITY` 与 `USING / WITH CHECK`，并幂等授权 `lingshu_app`。

```sql
-- 设计示意：packages/db/migrations/0004_tenant_freeze_and_team_invites.sql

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
```

---

## 模块 2：共享错误契约扩展与 `@lingshu/billing` 配额解析器

- **拟修改文件**：`packages/shared/src/errors.ts`、`packages/shared/src/result.ts`、`packages/shared/src/enums.ts`、`packages/shared/src/ids.ts`、`packages/billing/src/index.ts`
- **拟新增文件**：`packages/billing/src/domain/quota.ts`
- **变更语义**：
  - `AppError` 新增公开元信息 `meta?: Record<string, unknown>`，与内部日志专用 `detail` 严格隔离；`ApiResult.fail` 仅透传 `meta` 不透传 `detail`；
  - `resolveTenantQuota` 与 `PLAN_CATALOG` 同处 `@lingshu/billing`，零 I/O 纯函数，供 `apps/api` 的 `store`、`team`、`admin`、`auth` 模块统一复用。

```ts
// 设计示意：packages/shared/src/errors.ts（局部增量）
export type ErrorCode =
  // ...既有错误码保持不变...
  | 'QUOTA_EXCEEDED'
  | 'LAST_ACTIVE_STORE_PROTECTED'
  | 'STORE_HAS_MEMBERS'
  | 'STORE_FROZEN'
  | 'INVITE_INVALID_OR_EXPIRED'
  | 'JOIN_REQUEST_DUPLICATE';

export type ErrorAction =
  // ...既有动作保持不变...
  | 'UPGRADE_PLAN';

export interface AppErrorOptions {
  code: ErrorCode;
  httpStatus: number;
  message: string;
  retryable?: boolean;
  action?: ErrorAction;
  fieldErrors?: Record<string, string[]>;
  /** 可安全透传给前端的结构化业务上下文（如配额用量），严禁放堆栈或敏感信息 */
  meta?: Record<string, unknown>;
  /** 仅写入内部结构化日志，绝不透传给前端 */
  detail?: unknown;
}

static quotaExceeded(params: {
  resource: 'stores' | 'sub_accounts';
  current: number;
  limit: number;
  planCode: PlanCode;
  message: string;
}): AppError {
  return new AppError({
    code: 'QUOTA_EXCEEDED',
    httpStatus: 403,
    message: params.message,
    action: 'UPGRADE_PLAN',
    meta: {
      resource: params.resource,
      current: params.current,
      limit: params.limit,
      planCode: params.planCode,
    },
  });
}
```

```ts
// 设计示意：packages/billing/src/domain/quota.ts
import { PlanCodeSchema, type PlanCode } from '@lingshu/shared';
import { PLAN_CATALOG } from './plans.js';

export interface ResolvedTenantQuota {
  readonly planCode: PlanCode;
  readonly planName: string;
  readonly maxStores: number;
  readonly maxSubAccounts: number;
  readonly maxDesktopNodes: number;
  readonly maxSocialAccounts: number;
}

export function buildDefaultTrialEntitlementsSnapshot(): Record<string, unknown> {
  const trial = PLAN_CATALOG.KYB_TRIAL;
  return {
    planCode: trial.code,
    maxStores: trial.maxStores,
    maxSubAccounts: trial.maxSubAccounts,
    maxDesktopNodes: trial.maxDesktopNodes,
    maxSocialAccounts: trial.maxSocialAccounts,
  };
}

function readPositiveInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : fallback;
}

export function resolveTenantQuota(snapshot: Record<string, unknown> | null | undefined): ResolvedTenantQuota {
  const raw = snapshot ?? {};
  const parsedPlan = PlanCodeSchema.safeParse(raw.planCode);
  const planCode: PlanCode = parsedPlan.success ? parsedPlan.data : 'KYB_TRIAL';
  const spec = PLAN_CATALOG[planCode];

  return {
    planCode,
    planName: spec.name,
    maxStores: readPositiveInt(raw.maxStores, spec.maxStores),
    maxSubAccounts: readPositiveInt(raw.maxSubAccounts, spec.maxSubAccounts),
    maxDesktopNodes: readPositiveInt(raw.maxDesktopNodes, spec.maxDesktopNodes),
    maxSocialAccounts: readPositiveInt(raw.maxSocialAccounts, spec.maxSocialAccounts),
  };
}
```

---

## 模块 3：鉴权守卫、登录门店冻结拦截、总店回退与安全随机密码

- **拟修改文件**：
  - `packages/db/src/repositories/user.repository.ts`（`findUserWithTenant` 左连 `stores` 返回 `boundStore`）
  - `packages/db/src/repositories/auth.repository.ts`（`findUserByMobile` 左连 `stores` 返回 `boundStore`；`registerMerchantAtomic` 写入 `KYB_TRIAL` 快照）
  - `apps/api/src/plugins/auth-guard.ts`
  - `apps/api/src/modules/auth/auth.service.ts`
  - `apps/api/src/modules/auth/password.ts`
- **核心不变量（含 P0-1 修复）**：
  1. 非 `tenant_owner` 绑定门店为 `FROZEN` 或已软删时，登录（密码/短信）与每次请求均返回 `403 STORE_FROZEN`（COPY-06）；
  2. `tenant_owner` 兜底 `resolvedStoreId` 时必须校验 `user.storeId` 仍在 `activeStores` 列表内，防止默认总店被冻结或软删后返回失效的 `currentStoreId`；
  3. `tenant.isFrozen === true || tenant.status === 'FROZEN_READONLY'` 时，所有 `isWriteAction: true` 均返回 `403 TENANT_FROZEN_READONLY`；
  4. 系统随机密码严格 10 位、剔除 `0/O/o/1/l/I`、必含大写+小写+数字、使用 `crypto.randomInt`。

```ts
// 设计示意：apps/api/src/modules/auth/password.ts（新增函数）
import { randomInt } from 'node:crypto';

const UPPER_NO_AMBIGUOUS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // 去除 O, I
const LOWER_NO_AMBIGUOUS = 'abcdefghijkmnpqrstuvwxyz'; // 去除 o, l
const DIGIT_NO_AMBIGUOUS = '23456789';                 // 去除 0, 1
const ALL_NO_AMBIGUOUS = UPPER_NO_AMBIGUOUS + LOWER_NO_AMBIGUOUS + DIGIT_NO_AMBIGUOUS;

export function generateReadableInitialPassword(length = 10): string {
  const safeLen = Math.max(8, length);
  const chars: string[] = [
    UPPER_NO_AMBIGUOUS[randomInt(0, UPPER_NO_AMBIGUOUS.length)]!,
    LOWER_NO_AMBIGUOUS[randomInt(0, LOWER_NO_AMBIGUOUS.length)]!,
    DIGIT_NO_AMBIGUOUS[randomInt(0, DIGIT_NO_AMBIGUOUS.length)]!,
  ];
  for (let i = chars.length; i < safeLen; i += 1) {
    chars.push(ALL_NO_AMBIGUOUS[randomInt(0, ALL_NO_AMBIGUOUS.length)]!);
  }
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = randomInt(0, i + 1);
    [chars[i], chars[j]] = [chars[j]!, chars[i]!];
  }
  return chars.join('');
}
```

```ts
// 设计示意：apps/api/src/modules/auth/auth.service.ts（assertMerchantActive + buildMerchantPayload 关键增量）
function assertBoundStoreActive(user: AuthUserEntity, boundStore: AuthBoundStoreState | null): void {
  if (user.role === 'tenant_owner') return;
  if (!boundStore || boundStore.deletedAt !== null || boundStore.status === 'FROZEN') {
    throw AppError.of({
      code: 'STORE_FROZEN',
      httpStatus: 403,
      message: '所属门店已冻结，请联系企业主理人处理。',
    });
  }
}

function resolveOwnerActiveStoreId(
  user: AuthUserEntity,
  activeStores: readonly AuthStoreEntity[],
  preferredStoreId?: StoreId,
): StoreId | undefined {
  if (preferredStoreId && activeStores.some((s) => s.id === preferredStoreId)) {
    return preferredStoreId;
  }
  if (user.storeId && activeStores.some((s) => s.id === user.storeId)) {
    return user.storeId;
  }
  return activeStores[0]?.id;
}
```

```ts
// 设计示意：apps/api/src/plugins/auth-guard.ts（requireMerchantAuth 关键增量分支）
const identity = await deps.dataStore.getUserAndTenant(session.tenantId, session.userId);
if (!identity || identity.user.status === 'DISABLED') {
  throw AppError.accountDisabled('当前账号已停用，请联系管理员');
}
if (!identity.tenant || identity.tenant.status === 'ARCHIVED') {
  throw AppError.forbidden('当前企业账号已归档，无法访问');
}

// CHG-02.1：非老板员工绑定门店冻结或软删拦截
if (identity.user.role !== 'tenant_owner') {
  const boundStore = identity.boundStore;
  if (!boundStore || boundStore.deletedAt !== null || boundStore.status === 'FROZEN') {
    throw AppError.of({
      code: 'STORE_FROZEN',
      httpStatus: 403,
      message: '所属门店已冻结，请联系企业主理人处理。',
    });
  }
}

if (opts.permission) {
  assertPermission({ role: identity.user.role }, opts.permission);
}
if (opts.requireKyb && identity.tenant.status === 'UNVERIFIED') {
  throw AppError.tenantUnverified('开通直播与 AI 外呼需完成企业认证');
}
// CHG-02.2：独立风控冻结字段 OR 原 FROZEN_READONLY 均拦截写操作
if (opts.isWriteAction && (identity.tenant.isFrozen || identity.tenant.status === 'FROZEN_READONLY')) {
  throw AppError.of({
    code: 'TENANT_FROZEN_READONLY',
    httpStatus: 403,
    message: '当前企业处于只读冻结状态，无法执行变更操作',
  });
}

// P0-1 修复：tenant_owner 解析 currentStoreId 时校验仍在 activeStores 内，否则回退首家活跃门店
if (identity.user.role === 'tenant_owner') {
  if (requestedStoreId) {
    const matched = activeStores?.find((s) => s.id === requestedStoreId);
    if (!matched) throw AppError.forbidden('目标门店不存在或无权访问');
    resolvedStoreId = matched.id;
  } else {
    resolvedStoreId = activeStores
      ? resolveOwnerActiveStoreId(identity.user, activeStores)
      : identity.user.storeId ?? undefined;
  }
}
```

---

## 模块 4：门店管理服务（`modules/store`）与内存态共享状态（P0-1 / P0-2 修复）

- **拟新增文件**：`apps/api/src/modules/store/store.store.ts`、`apps/api/src/modules/store/store.service.ts`、`apps/api/src/modules/store/store.routes.ts`、`apps/api/src/infra/in-memory-db.ts`
- **核心不变量**：
  1. **共享内存态（P0-2）**：无 `DATABASE_URL` 时，`app.ts` 仅创建 1 份 `createInMemoryDatabaseState()`，分别注入 `createInMemoryAuthDataStore(mem)`、`createInMemoryStoreDataStore(mem)`、`createInMemoryTeamDataStore(mem)`、`createInMemoryAdminTenantDataStore(mem)`，保证全链路端到端无 PG 单测数据 100% 互通；
  2. **默认总店删除保护修正（P0-1）**：删除门店校验「关联成员数」仅统计非老板子账号（`role IN ('store_manager', 'store_operator')`）；若被删门店恰为 `tenant_owner.store_id`，同事务将 `tenant_owner.store_id` 切换为剩余首家 `ACTIVE` 门店（或 `NULL`）；
  3. **最后 1 家活跃门店强保护（BR-02）**：冻结/删除均在 `quota:stores` 锁 + `SELECT tenants FOR UPDATE` 事务内校验 `activeStoreCount > 1`。

```ts
// 设计示意：apps/api/src/modules/store/store.service.ts（冻结 + 删除核心分支）

async function freezeStore(ctx: TenantContext, storeId: StoreId) {
  const result = await deps.lock.withLock(
    { target: { scope: 'tenant', tenantId: ctx.tenantId, resource: 'quota:stores' }, ttlMs: 10_000, traceId: ctx.traceId },
    () => deps.storeStore.freezeStoreAtomic(ctx.tenantId, storeId),
  );
  // freezeStoreAtomic 事务内：
  // 1. SELECT tenants FOR UPDATE
  // 2. 查未软删门店，不存在 -> 404；已 FROZEN -> 幂等返回 { store, affectedUserIds: [] }
  // 3. 统计未软删且 status='ACTIVE' 门店数 <= 1 -> 409 LAST_ACTIVE_STORE_PROTECTED（COPY-03）
  // 4. UPDATE stores SET status='FROZEN', updated_at=NOW() WHERE id=storeId
  // 5. 查绑定该门店的非老板 userId（role IN ('store_manager', 'store_operator')）

  const revokedSessions =
    result.affectedUserIds.length > 0
      ? await deps.sessionStore.revokeUsersSessions('merchant', result.affectedUserIds)
      : 0;

  return { store: result.store, revokedSessions };
}

async function deleteStore(ctx: TenantContext, storeId: StoreId) {
  await deps.lock.withLock(
    { target: { scope: 'tenant', tenantId: ctx.tenantId, resource: 'quota:stores' }, ttlMs: 10_000, traceId: ctx.traceId },
    () => deps.storeStore.softDeleteStoreAtomic(ctx.tenantId, storeId),
  );
  // softDeleteStoreAtomic 事务内：
  // 1. SELECT tenants FOR UPDATE
  // 2. 查未软删门店，不存在 -> 404
  // 3. 若目标门店为 ACTIVE 且当前 ACTIVE 门店数 <= 1 -> 409 LAST_ACTIVE_STORE_PROTECTED（COPY-03）
  // 4. 统计绑定该门店的非老板成员数（role IN ('store_manager','store_operator')，含 ACTIVE/DISABLED）
  //    若 > 0 -> 409 STORE_HAS_MEMBERS（COPY-05）
  // 5. UPDATE stores SET deleted_at=NOW(), updated_at=NOW() WHERE id=storeId
  // 6. 若 tenant_owner.store_id === storeId，将其更新为剩余首家 ACTIVE 门店 id（P0-1）
  return { deleted: true, storeId };
}
```

---

## 模块 5：团队成员与邀请审批服务（`modules/team` + 公开窄事务）

- **拟新增文件**：`packages/db/src/repositories/team-invite.repository.ts`、`apps/api/src/modules/team/team.store.ts`、`apps/api/src/modules/team/team.service.ts`、`apps/api/src/modules/team/invite.service.ts`、`apps/api/src/modules/team/team.routes.ts`
- **核心不变量**：
  1. 直接建号与重置密码使用 `generateReadableInitialPassword(10)`，事务提交后调用 `smsProvider.sendNotification`，失败返回 `smsSent: false` 且绝不泄露密码明文；
  2. 启用停用成员时，若其绑定门店已冻结或已软删，返回 `409 RESOURCE_CONFLICT`（提示先更换至营业中门店，避免与员工自身被拦的 `403 STORE_FROZEN` 混淆，P1-4）；
  3. 公开接口 `/api/v1/public/invites/:token` 仅允许通过私有 `withPublicInviteLookupTransaction` 按精确 `token` 查脱敏信息；
  4. 员工提交申请不占配额且密码立即 `hashPassword` 落库；审批通过瞬间在 `quota:team` 锁 + 行锁事务内校验 `PENDING`、手机号全局唯一、目标门店 `ACTIVE`、`activeSubAccountCount < maxSubAccounts`，超限抛出 `403 QUOTA_EXCEEDED` 且事务回滚保留申请为 `PENDING`。

```ts
// 设计示意：apps/api/src/modules/team/team.service.ts（直接建号核心分支）
async function createMemberDirect(
  ctx: TenantContext,
  input: { mobile: string; displayName: string; role: MerchantSubRole; storeId: StoreId },
) {
  const plainPassword = generateReadableInitialPassword(10);
  const passwordHash = await hashPassword(plainPassword);

  const created = await deps.lock.withLock(
    { target: { scope: 'tenant', tenantId: ctx.tenantId, resource: 'quota:team' }, ttlMs: 10_000, traceId: ctx.traceId },
    () => deps.teamStore.createSubAccountAtomic(ctx.tenantId, { ...input, passwordHash }),
  );
  // 事务内：SELECT tenants FOR UPDATE -> resolveTenantQuota -> 校验目标门店 ACTIVE
  // -> 校验 activeSubAccountCount < maxSubAccounts（超限 403 QUOTA_EXCEEDED）
  // -> INSERT users（23505 捕获 -> 409 RESOURCE_CONFLICT COPY-20）

  let smsSent = true;
  try {
    await deps.smsProvider.sendNotification({
      mobile: input.mobile,
      templateType: 'member_created',
      params: { tenantName: created.tenantName, roleLabel: USER_ROLE_LABELS[input.role], password: plainPassword },
      traceId: ctx.traceId,
    });
  } catch {
    smsSent = false;
    deps.logger.error(
      { traceId: ctx.traceId, tenantId: ctx.tenantId, userId: created.user.id, mobile: maskMobile(input.mobile) },
      '新成员初始密码短信发送失败（已隐藏明文）',
    );
  }

  return { member: toMaskedMemberDto(created.user, created.storeName), smsSent };
}
```

```ts
// 设计示意：apps/api/src/modules/team/invite.service.ts（审批通过核心分支）
async function approveJoinRequest(
  ctx: TenantContext,
  requestId: TeamJoinRequestId,
  override?: { role?: MerchantSubRole; storeId?: StoreId },
) {
  const approved = await deps.lock.withLock(
    { target: { scope: 'tenant', tenantId: ctx.tenantId, resource: 'quota:team' }, ttlMs: 10_000, traceId: ctx.traceId },
    () =>
      deps.teamStore.approveJoinRequestAtomic(ctx.tenantId, {
        requestId,
        reviewerUserId: ctx.userId,
        overrideRole: override?.role,
        overrideStoreId: override?.storeId,
      }),
  );
  // 事务内：
  // 1. SELECT tenants FOR UPDATE -> resolveTenantQuota
  // 2. SELECT team_join_requests FOR UPDATE -> 不存在 404；非 PENDING 409（幂等防重）
  // 3. 校验最终目标门店属于本租户且 ACTIVE；校验 activeSubAccountCount < maxSubAccounts（超限 403 并保留 PENDING）
  // 4. INSERT users(复用 req.passwordHash, status='ACTIVE')，23505 -> 409 RESOURCE_CONFLICT
  // 5. UPDATE team_join_requests SET status='APPROVED', reviewed_by, reviewed_at, created_user_id

  let smsSent = true;
  try {
    await deps.smsProvider.sendNotification({
      mobile: approved.mobile,
      templateType: 'join_request_approved',
      params: { tenantName: approved.tenantName, roleLabel: USER_ROLE_LABELS[approved.role] },
      traceId: ctx.traceId,
    });
  } catch {
    smsSent = false;
  }

  return { member: toMaskedMemberDto(approved.user, approved.storeName), smsSent };
}
```

---

## 模块 6：管理端租户治理服务（`modules/admin`，独立数据端口）

- **拟新增文件**：`apps/api/src/modules/admin/admin-tenant.store.ts`、`apps/api/src/modules/admin/admin-tenant.service.ts`、`apps/api/src/modules/admin/admin-tenant.routes.ts`
- **核心不变量**：
  1. 独立使用 `AdminTenantDataStorePort`（基于 `withPlatformAdminTransaction` + `tenantRepository` + `auditRepository`），零反向依赖商家端模块；
  2. 严禁操作 `tn_platform` 或 `status === 'ARCHIVED'` 租户，严禁修改 `tenants.status`；
  3. 风控冻结/解冻与 `audit_logs` 写入必须在同一数据库事务内原子提交，冻结提交后立即强踢全租户在线会话。

```ts
// 设计示意：apps/api/src/modules/admin/admin-tenant.service.ts
async function freezeTenant(actor: TenantContext, targetTenantId: TenantId, reason: string) {
  if (targetTenantId === 'tn_platform') {
    throw AppError.forbidden('平台管理租户不允许冻结');
  }

  const res = await deps.adminTenantStore.freezeTenantWithAudit({
    tenantId: targetTenantId,
    actorUserId: actor.userId,
    traceId: actor.traceId,
    reason,
  });
  // withPlatformAdminTransaction 事务内：
  // 1. SELECT tenants FOR UPDATE -> 不存在 404；ARCHIVED 或已冻结 -> 409
  // 2. UPDATE tenants SET is_frozen=TRUE, frozen_at=NOW(), frozen_reason=reason（严禁改 status）
  // 3. auditRepository.append(tx, { action: 'tenant.freeze', beforeSnapshot, afterSnapshot, traceId })
  // 4. 查该租户全部 userId 列表返回

  const revokedSessions = await deps.sessionStore.revokeUsersSessions('merchant', res.userIds);
  return {
    tenantId: targetTenantId,
    status: res.tenant.status,
    isFrozen: res.tenant.isFrozen,
    frozenAt: res.tenant.frozenAt?.toISOString() ?? null,
    frozenReason: res.tenant.frozenReason,
    revokedUsers: res.userIds.length,
    revokedSessions,
  };
}
```
