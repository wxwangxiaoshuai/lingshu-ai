# 997 代码设计附录（for review check）

> 返回主技术方案：[TECH_DESIGN.md](TECH_DESIGN.md) | 状态：设计示意（尚未写入生产源码，未运行测试）

本附录按模块给出影响正确性、安全性与视觉还原的核心类型签名、状态分支与代表性代码骨架，供架构与代码设计评审使用。外围路由样板、Zod 常规字段声明与样式细节已省略。

---

## 1. 密码哈希与 SMS 环境隔离

### 1.1 零原生依赖密码哈希（拟新增 `apps/api/src/modules/auth/password.ts`）

```ts
// 设计示意：基于 Node 24 内置 crypto.scrypt，避免原生 C++ 编译依赖
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt);
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, keyLen: 64 } as const;

export async function hashPassword(plain: string): Promise<string> {
  const salt = randomBytes(16).toString('hex');
  const derived = (await scryptAsync(plain, salt, SCRYPT_PARAMS.keyLen)) as Buffer;
  return `scrypt$16384$8$1$${salt}$${derived.toString('hex')}`;
}

export async function verifyPassword(plain: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, , , , salt, expectedHex] = parts;
  const expected = Buffer.from(expectedHex!, 'hex');
  const actual = (await scryptAsync(plain, salt!, expected.length)) as Buffer;
  return timingSafeEqual(actual, expected);
}
```

### 1.2 短信 Port/Adapter 与防刷限流核心逻辑（拟新增 `apps/api/src/modules/auth/sms.service.ts`）

**审查重点**：
- `NODE_ENV=production` 绝不允许装配 `DevFixedSmsAdapter`（在 `env.ts` `superRefine` 启动期 Fail-Fast）；
- 单验证码错误次数达到 5 次立即删除 Key；
- 校验通过后立即删除 Key（一次性消费）。

```ts
// 设计示意：SMS 通道抽象与核心校验分支
export interface SmsProviderPort {
  sendCode(input: { mobile: string; scene: SmsScene; code: string; traceId: TraceId }): Promise<void>;
}

export interface SmsService {
  sendVerificationCode(input: { mobile: string; scene: SmsScene; clientIp: string; traceId: TraceId }): Promise<{ cooldownSeconds: 60 }>;
  verifyAndConsumeCode(input: { mobile: string; scene: SmsScene; code: string }): Promise<void>;
}

// 原子限流 Lua 脚本：INCR + EXPIRE key ttl NX（100% 杜绝进程崩溃产生 TTL=-1 永久死 Key）
const ATOMIC_INCR_WITH_TTL_LUA = `
local current = redis.call('INCR', KEYS[1])
redis.call('EXPIRE', KEYS[1], tonumber(ARGV[1]), 'NX')
return current
`;

// 原子验证码核验与一次性消费 Lua 脚本（消除并发 TOCTOU，连续输错 5 次立即 DEL）
const VERIFY_AND_CONSUME_SMS_LUA = `
local expectedHash = redis.call('HGET', KEYS[1], 'codeHash')
if not expectedHash then
  return {0, 'EXPIRED'}
end
if expectedHash == ARGV[1] then
  redis.call('DEL', KEYS[1])
  return {1, 'OK'}
end
local attempts = redis.call('HINCRBY', KEYS[1], 'attempts', 1)
if attempts >= tonumber(ARGV[2]) then
  redis.call('DEL', KEYS[1])
  return {0, 'MAX_ATTEMPTS'}
end
return {0, 'MISMATCH'}
`;

// 关键发送逻辑（原子限流 + dev/prod 分流）
async function sendVerificationCodeImpl(deps, input) {
  const cdKey = RedisKeys.smsCooldown(input.scene, input.mobile);
  const ttl = await deps.redis.ttl(cdKey);
  if (ttl > 0) {
    throw AppError.smsRateLimited(`获取验证码过于频繁，请 ${ttl} 秒后重试`, ttl);
  }

  const dayKey = RedisKeys.smsDaily(input.mobile, formatShanghaiDate());
  const dayCount = Number(await deps.redis.eval(ATOMIC_INCR_WITH_TTL_LUA, 1, dayKey, '86400'));
  if (dayCount > 10) {
    throw AppError.smsRateLimited('今日获取次数已达上限，请明日再试');
  }

  const ipKey = RedisKeys.smsIp(input.clientIp, formatShanghaiDateHour());
  const ipCount = Number(await deps.redis.eval(ATOMIC_INCR_WITH_TTL_LUA, 1, ipKey, '3600'));
  if (ipCount > 30) {
    throw AppError.smsRateLimited('当前网络请求过于频繁，请稍后再试');
  }

  const code = deps.env.SMS_PROVIDER === 'dev' ? deps.env.SMS_DEV_FIXED_CODE : generateSixDigitCode();
  await deps.provider.sendCode({ mobile: input.mobile, scene: input.scene, code, traceId: input.traceId });

  const codeKey = RedisKeys.smsCode(input.scene, input.mobile);
  await deps.redis
    .multi()
    .hset(codeKey, { codeHash: sha256(code), attempts: '0', sentAt: String(Date.now()) })
    .expire(codeKey, 300)
    .set(cdKey, '1', 'EX', 60)
    .exec();

  return { cooldownSeconds: 60 as const };
}

// 关键核验分支（单条原子 Lua 脚本）
async function verifyAndConsumeCodeImpl(deps, input) {
  const codeKey = RedisKeys.smsCode(input.scene, input.mobile);
  const [ok] = (await deps.redis.eval(VERIFY_AND_CONSUME_SMS_LUA, 1, codeKey, sha256(input.code), '5')) as [number, string];
  if (ok !== 1) {
    throw AppError.smsInvalid('验证码无效或已过期，请重新获取');
  }
}
```

---

## 2. Redis Session 存储、滑动续期与强踢

### 2.1 双端隔离 SessionStore（拟新增 `apps/api/src/modules/auth/session.store.ts`）

**审查重点**：
- `scope: 'merchant' | 'admin'` 决定 Redis 前缀与 TTL（7 天 vs 24 小时），物理隔离双端；
- `getAndTouch` 滑动续期时同步 `EXPIRE userSetKey ttl`，防止活跃超过 7 天未重登导致强踢漏踢；
- `createSession` 先执行 O(1) 惰性清理（剔除已自然过期的僵尸 `sid`），再按 ZSET `> 5` FIFO 挤出最早会话；
- `revokeSession` 主动登出同步 `DEL` + `ZREM`，空集时立即 `DEL userSetKey`；
- **不维护 `tenant_users` Redis SET**：租户级强踢由 `AuthService` 查 PG `users` 拿到全部 `userId` 后批量调用 `revokeUserSessions`，彻底杜绝死大 Key。

```ts
// 设计示意：SessionStore 契约与防死大 Key 核心实现分支
export type SessionScope = 'merchant' | 'admin';

export interface SessionRecord {
  readonly sid: string;
  readonly scope: SessionScope;
  readonly userId: UserId;
  readonly tenantId: TenantId;
  readonly role: UserRole;
  readonly storeId?: StoreId;
  readonly createdAt: number;
  readonly lastActiveAt: number;
}

const SESSION_TTL_SECONDS: Record<SessionScope, number> = {
  merchant: 7 * 24 * 3600,
  admin: 24 * 3600,
};
const MAX_CONCURRENT_SESSIONS = 5;

export interface SessionStorePort {
  createSession(input: Omit<SessionRecord, 'sid' | 'createdAt' | 'lastActiveAt'>): Promise<SessionRecord>;
  getAndTouch(scope: SessionScope, sid: string): Promise<SessionRecord | null>;
  revokeSession(scope: SessionScope, sid: string): Promise<boolean>;
  revokeUserSessions(scope: SessionScope, userId: UserId): Promise<number>;
  revokeUsersSessions(scope: SessionScope, userIds: readonly UserId[]): Promise<number>;
}

// 1) 创建会话：先 O(1) 惰性清理僵尸 sid，再 FIFO 裁剪至 ≤ 5
async function createSessionImpl(redis, input): Promise<SessionRecord> {
  const sid = randomBytes(32).toString('base64url');
  const now = Date.now();
  const ttl = SESSION_TTL_SECONDS[input.scope];
  const record: SessionRecord = { ...input, sid, createdAt: now, lastActiveAt: now };

  const sessionKey = RedisKeys.scopedSession(input.scope, sid);
  const userSetKey = RedisKeys.userSessions(input.scope, input.userId);

  // 惰性清理已自然过期的僵尸 sid（集合大小 ≤ 5，MGET 开销极低）
  const existingSids = await redis.zrange(userSetKey, 0, -1);
  if (existingSids.length > 0) {
    const keys = existingSids.map((s) => RedisKeys.scopedSession(input.scope, s));
    const values = await redis.mget(...keys);
    const deadSids = existingSids.filter((_, idx) => values[idx] === null);
    if (deadSids.length > 0) {
      await redis.zrem(userSetKey, ...deadSids);
    }
  }

  await redis
    .multi()
    .set(sessionKey, JSON.stringify(record), 'EX', ttl)
    .zadd(userSetKey, now, sid)
    .expire(userSetKey, ttl)
    .exec();

  const total = await redis.zcard(userSetKey);
  if (total > MAX_CONCURRENT_SESSIONS) {
    const overflow = total - MAX_CONCURRENT_SESSIONS;
    const evictedSids = await redis.zrange(userSetKey, 0, overflow - 1);
    if (evictedSids.length > 0) {
      const cleanup = redis.multi().zrem(userSetKey, ...evictedSids);
      for (const oldSid of evictedSids) {
        cleanup.del(RedisKeys.scopedSession(input.scope, oldSid));
      }
      await cleanup.exec();
    }
  }
  return record;
}

// 2) 滑动续期：同步刷新 sessionKey 与 userSetKey TTL，防止强踢索引提前过期
async function getAndTouchImpl(redis, scope: SessionScope, sid: string): Promise<SessionRecord | null> {
  const sessionKey = RedisKeys.scopedSession(scope, sid);
  const raw = await redis.get(sessionKey);
  if (!raw) return null;
  const parsed = JSON.parse(raw) as SessionRecord;
  const ttl = SESSION_TTL_SECONDS[scope];
  const updated: SessionRecord = { ...parsed, lastActiveAt: Date.now() };
  const userSetKey = RedisKeys.userSessions(scope, parsed.userId);
  await redis
    .multi()
    .set(sessionKey, JSON.stringify(updated), 'EX', ttl)
    .expire(userSetKey, ttl)
    .exec();
  return updated;
}

// 3) 主动登出：DEL + ZREM，空集立即 DEL 释放内存
async function revokeSessionImpl(redis, scope: SessionScope, sid: string): Promise<boolean> {
  const sessionKey = RedisKeys.scopedSession(scope, sid);
  const raw = await redis.get(sessionKey);
  if (!raw) return false;
  const parsed = JSON.parse(raw) as SessionRecord;
  const userSetKey = RedisKeys.userSessions(scope, parsed.userId);
  await redis.multi().del(sessionKey).zrem(userSetKey, sid).exec();
  if ((await redis.zcard(userSetKey)) === 0) {
    await redis.del(userSetKey);
  }
  return true;
}
```

---

## 3. PG16 RLS 强化与 Repository 事务边界

### 3.1 RLS 强化迁移（拟新增 `packages/db/migrations/0003_rls_app_role_and_hardening.sql`）

```sql
-- 设计示意：补齐 FORCE RLS、显式 WITH CHECK 与 lingshu_app 最小表权限
DO $$
DECLARE
  tbl TEXT;
BEGIN
  ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
  ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS tenant_isolation_policy ON tenants;
  CREATE POLICY tenant_isolation_policy ON tenants
    USING (
      current_setting('app.is_platform_admin', true) = 'true'
      OR id = current_setting('app.current_tenant_id', true)
    )
    WITH CHECK (
      current_setting('app.is_platform_admin', true) = 'true'
      OR id = current_setting('app.current_tenant_id', true)
    );

  FOREACH tbl IN ARRAY ARRAY[
    'stores', 'users', 'kyb_verifications', 'subscriptions',
    'subscription_addons', 'credit_buckets', 'credit_ledger',
    'telecom_ledger', 'audit_logs'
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
    GRANT USAGE ON SCHEMA public TO lingshu_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO lingshu_app;
  END IF;
END $$;
```

### 3.2 商家原子自助注册 Repository（拟新增 `packages/db/src/repositories/auth.repository.ts`）

```ts
// 设计示意：单事务原子创建 UNVERIFIED 租户 + 默认总店 + tenant_owner
export async function registerMerchantAtomic(
  db: LingShuDb,
  input: {
    mobile: string;
    passwordHash: string;
    companyName: string;
    displayName: string;
    industry: TenantIndustry;
  },
): Promise<{ tenant: TenantRow; store: StoreRow; user: UserRow }> {
  return withPlatformAdminTransaction(db, async (tx) => {
    const existing = await tx.select({ id: users.id }).from(users).where(eq(users.mobile, input.mobile)).limit(1);
    if (existing.length > 0) {
      throw AppError.conflict('该手机号已注册，请直接登录');
    }

    const tenantId = IdFactory.tenant();
    const storeId = IdFactory.store();
    const userId = IdFactory.user();

    const [tenant] = await tx.insert(tenants).values({
      id: tenantId,
      name: input.companyName,
      industry: input.industry,
      status: 'UNVERIFIED',
    }).returning();

    const [store] = await tx.insert(stores).values({
      id: storeId,
      tenantId,
      name: `${input.companyName}（总店）`,
      status: 'ACTIVE',
    }).returning();

    const [user] = await tx.insert(users).values({
      id: userId,
      tenantId,
      storeId,
      mobile: input.mobile,
      displayName: input.displayName,
      passwordHash: input.passwordHash,
      role: 'tenant_owner',
      status: 'ACTIVE',
    }).returning();

    return { tenant: tenant!, store: store!, user: user! };
  });
}
```

---

## 4. `auth-guard` 鉴权中间件与守卫

### 4.1 商家端鉴权、`X-Store-Id` 与 `UNVERIFIED` 守卫（拟新增 `apps/api/src/plugins/auth-guard.ts`）

```ts
// 设计示意：商家端核心鉴权分支（双端统一使用 Host-Only Cookie `ls_sid`，靠不同二级域名 + Redis scope 前缀隔离）
export const SESSION_COOKIE_NAME = 'ls_sid';

export function createMerchantAuthGuard(deps: AuthGuardDeps) {
  return function requireMerchantAuth(opts: {
    permission?: PermissionCode;
    /** 默认 false；仅 AI 外呼与直播等强监管能力显式置 true，基础经营能力免 KYB 放行 */
    requireKyb?: boolean;
    isWriteAction?: boolean;
    loadStores?: boolean;
  } = {}) {
    return async (req: FastifyRequest): Promise<void> => {
      const sid = req.cookies[SESSION_COOKIE_NAME];
      if (!sid) throw AppError.unauthorized('请先登录后再继续操作');

      const session = await deps.sessionStore.getAndTouch('merchant', sid);
      if (!session) throw AppError.sessionExpired('登录状态已过期，请重新登录');
      if (session.role === 'platform_admin') throw AppError.forbidden('管理端账号不可访问商家端');

      const requestedStoreId = typeof req.headers['x-store-id'] === 'string' ? req.headers['x-store-id'].trim() : undefined;

      // 合并 users JOIN tenants 为 1 条查询；仅在携带 X-Store-Id 或显式 loadStores 时查 stores（P2-1）
      const state = await withTenantTransaction(deps.db, session.tenantId, async (tx) => {
        const identity = await deps.userRepo.findUserWithTenant(tx, session.userId);
        const activeStores = requestedStoreId || opts.loadStores ? await deps.storeRepo.listActiveByTenant(tx) : undefined;
        return { user: identity?.user, tenant: identity?.tenant, activeStores };
      });

      if (!state.user || state.user.status === 'DISABLED') {
        throw AppError.accountDisabled('当前账号已停用，请联系管理员');
      }
      if (!state.tenant || state.tenant.status === 'ARCHIVED') {
        throw AppError.forbidden('当前企业账号已归档，无法访问');
      }
      if (opts.permission) assertPermission({ role: state.user.role }, opts.permission);
      if (opts.requireKyb && state.tenant.status === 'UNVERIFIED') {
        throw AppError.tenantUnverified('开通直播与 AI 外呼需完成企业认证');
      }
      if (opts.isWriteAction && state.tenant.status === 'FROZEN_READONLY') {
        throw AppError.of({ code: 'TENANT_FROZEN_READONLY', httpStatus: 403, message: '当前企业处于只读冻结状态，无法执行变更操作' });
      }

      // X-Store-Id 校验与回落
      const requestedStoreId = typeof req.headers['x-store-id'] === 'string' ? req.headers['x-store-id'].trim() : undefined;
      let resolvedStoreId: StoreId | undefined;
      if (state.user.role === 'tenant_owner') {
        if (requestedStoreId) {
          const matched = state.activeStores.find((s) => s.id === requestedStoreId);
          if (!matched) throw AppError.forbidden('目标门店不存在或无权访问');
          resolvedStoreId = matched.id as StoreId;
        } else {
          resolvedStoreId = (state.user.storeId ?? state.activeStores[0]?.id) as StoreId | undefined;
        }
      } else {
        if (requestedStoreId && requestedStoreId !== state.user.storeId) {
          throw AppError.forbidden('当前角色仅可访问所属门店数据');
        }
        resolvedStoreId = state.user.storeId as StoreId | undefined;
      }

      req.tenantContext = {
        traceId: req.traceId,
        tenantId: session.tenantId,
        storeId: resolvedStoreId,
        userId: session.userId,
        role: state.user.role,
      };
    };
  };
}
```

---

## 5. 科技感 `AuthLayout` 与表单组件升级

### 5.1 科技感双栏认证壳层（拟修改 `packages/ui/src/auth-layout.tsx` + 新增 `auth-visual-showcase.tsx`）

**审查重点**：
- 100% 消费 `packages/ui/src/tokens.css` 语义变量（`var(--color-brand)`、`var(--color-accent)`、`var(--color-surface-selected)`），严禁任何硬编码 Hex 与紫色类；
- 锚定 `docs/ui/灵枢 AI 企业经营平台登录页-5.png` 构图：冰蓝氛围光画布 + 左侧双行渐变主标题/4 亮点/中心等距闪电枢纽与 6 玻璃态能力浮卡 + 右侧居中 Logo 悬浮白卡 + 9.9 元认证权益条 + 底部 4 项信任背书。

```tsx
// 设计示意：AuthLayout 扩展接口（完全向后兼容既有 Props）
export interface AuthLayoutProps {
  title: string;
  subtitle?: string;
  variant?: 'merchant' | 'admin';
  headerRight?: ReactNode;
  highlights?: readonly string[];
  /** 卡片底部可选权益横条（商家端用于展示“9.9 元企业认证立返 50 元算力积分”） */
  promoBanner?: ReactNode;
  /** 卡片正下方信任背书项，默认 4 项企业级保障 */
  trustBadges?: readonly string[];
  footerNote?: string;
  children: ReactNode;
}

// 背景氛围光完全用 CSS 语义变量合成（零硬编码 Hex、零紫色）
const AUTH_CANVAS_STYLE: React.CSSProperties = {
  backgroundImage: [
    'radial-gradient(circle at 12% 18%, color-mix(in srgb, var(--color-brand) 10%, transparent) 0%, transparent 46%)',
    'radial-gradient(circle at 88% 82%, color-mix(in srgb, var(--color-accent) 12%, transparent) 0%, transparent 42%)',
    'linear-gradient(135deg, var(--color-surface) 0%, var(--color-surface-selected) 52%, var(--color-surface) 100%)',
  ].join(', '),
};
```

```tsx
// 设计示意：TextInput / PasswordInput 前缀图标增强（packages/ui/src/form-field.tsx）
export function TextInput({
  className = '',
  prefixIcon,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & { prefixIcon?: ReactNode }) {
  if (!prefixIcon) {
    return (
      <input
        {...props}
        className={`min-w-0 w-full h-control-lg rounded-lg border border-control-outline bg-surface px-3 text-body transition-colors focus:border-brand aria-invalid:border-danger disabled:opacity-60 ${className}`}
      />
    );
  }
  return (
    <div className="relative flex items-center">
      <span className="pointer-events-none absolute left-3 text-content-muted" aria-hidden="true">
        {prefixIcon}
      </span>
      <input
        {...props}
        className={`min-w-0 w-full h-control-lg rounded-lg border border-control-outline bg-surface pl-9 pr-3 text-body transition-colors focus:border-brand aria-invalid:border-danger disabled:opacity-60 ${className}`}
      />
    </div>
  );
}
```
