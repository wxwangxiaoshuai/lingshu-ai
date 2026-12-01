# 认证、自助注册、短信与多租户 RLS 底座 技术方案

> Feature：`997-auth-session-tenant-rls` | 有效需求来源：[PRD.md](../spec/PRD.md)（AC-01 ~ AC-14） | Profile：`standard` | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main @ bc37d6c` | 状态：待评审

[返回需求简报](../BRIEF.md) · [查看 PRD](../spec/PRD.md) · [查看代码设计附录](CODE_DESIGN.md)

## 需求依据与验收

本方案以 [PRD.md](../spec/PRD.md) 为唯一需求与验收来源，完整覆盖：
- **核心能力**：短信验证码环境隔离与防刷（`FR-01`）、商家 6 字段自助注册与原子初始化（`FR-02`）、商家双模式登录与找回密码（`FR-03`/`FR-04`）、管理端纯密码隔离登录与运维初始化脚本（`FR-05`）、双端隔离 HttpOnly Cookie + Redis Session 滑动续期与 5 会话并发上限（`FR-06`）、登出与单账号/租户级强踢审计（`FR-07`）、`X-Store-Id` 门店切换校验（`FR-08`）、`UNVERIFIED` 体验引导与高敏拦截（`FR-09`）、商家端/管理端科技感登录注册页与真实会话接入（`FR-10`/`FR-11`）、PG16 真库持久化与跨租户 RLS 隔离验证（`FR-12`），以及存量改造（`CHG-01`~`CHG-03`）。
- **验收映射**：全部交付项对应 PRD `AC-01` ~ `AC-14` 与 `NFR-01` ~ `NFR-05`。

## 1. 方案概述

### 1.1 设计目标和设计原则

- **设计目标**：
  1. 用最小必要复杂度建立生产级双端隔离认证与会话底座，彻底替换 M1 开发态 Header 注入与前端 Mock Session。
  2. 在 Docker PG16 + Redis 7 真库上跑通 `tenants`/`stores`/`users`/`audit_logs` 持久化，并通过 `NOBYPASSRLS` 非超级用户角色验证跨租户硬隔离。
  3. 锚定视觉参考图 [灵枢 AI 企业经营平台登录页-5.png](../../../docs/ui/灵枢%20AI%20企业经营平台登录页-5.png)，升级 `@lingshu/ui` 的 `AuthLayout` 与表单输入组件，打造零紫色、飞书蓝+轻盈青、有科技感与专业大气的商家端登录/注册/找回页与管理端登录页。
- **设计原则（MVP 与硬约束平衡）**：
  1. **零重型新增依赖**：密码哈希采用 Node 24 内置 `node:crypto` `scrypt` + 随机盐；生产短信 Adapter 采用原生 `fetch` + `node:crypto` HMAC-SHA256，不引入原生编译包或重型云 SDK。
  2. **端域物理隔离**：商家端（`/api/v1/auth/*` + Redis `ls:sys:session:merchant:*`）与管理端（`/api/v1/admin/auth/*` + Redis `ls:sys:session:admin:*`）部署在不同二级域名下，统一使用 Host-Only Cookie `ls_sid`（不设置泛域名 `Domain`，通过二级域名天然隔离，绝不串号），并在后端以 Redis `scope` 前缀与角色域校验构成纵深隔离。
  3. **纵深租户隔离**：业务代码通过 `TenantContext` + `withTenantTransaction` 传参，PG16 底层以 `NOBYPASSRLS` 角色 + `ENABLE/FORCE ROW LEVEL SECURITY` + `WITH CHECK` 兜底。
  4. **视觉 100% 走语义 Token**：所有科技感渐变、光晕与悬浮卡片全部基于 `packages/ui/src/tokens.css` 的 CSS Variables（`color-mix` + `@theme`），零硬编码 Hex、零紫色，确保 `pnpm check:constraints` 全绿。
- **不做范围**：不实现 9.9 元 KYB 支付与慧眼核身（Feature 002）、不做平台管理员管理页、不做团队/门店完整管理后台、不做 AI 流式对话（Feature 005/007）、不引入第三方微信扫码登录。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph Clients["前端双端（复用 @lingshu/ui 科技感 AuthLayout）"]
        WM["apps/web-merchant<br/>/login /register /forgot-password<br/>MerchantSessionProvider + TopBanner + KYB Modal"]
        WA["apps/web-admin<br/>/login + TenantsPage 强踢<br/>AdminSessionProvider"]
    end

    subgraph API["apps/api（Fastify 模块化单体）"]
        MW["auth-guard 插件<br/>双端 Cookie 解析 + Redis Session 校验/续期 + X-Store-Id 校验 + UNVERIFIED 守卫"]
        AUTH["modules/auth<br/>AuthService + SmsService + SessionStore + PasswordHasher"]
        ADMIN["modules/admin & m1.routes<br/>真库租户列表 + 单账号/租户级强踢 + 审计落库"]
        SMS_PORT["SmsProviderPort<br/>dev: DevFixedSmsAdapter | prod: AliyunSmsAdapter"]
    end

    subgraph Infra["基础设施（Docker 本地 / 生产托管）"]
        REDIS[("Redis 7<br/>Session / User-Session 索引 / SMS 验证码与限流")]
        PG[("PostgreSQL 16<br/>lingshu_app (NOBYPASSRLS)<br/>tenants / stores / users / audit_logs + RLS")]
    end

    WM -->|"Cookie: ls_sid (商家域名) + X-Store-Id"| MW
    WA -->|"Cookie: ls_sid (管理域名)"| MW
    MW --> AUTH
    MW --> ADMIN
    AUTH --> SMS_PORT
    AUTH --> REDIS
    MW --> REDIS
    AUTH --> PG
    ADMIN --> PG
```

**架构分层说明**：
- **复用**：`@lingshu/shared`（Branded IDs、AppError、RBAC 权限表、RedisKeys）、`@lingshu/db`（`createDbPool`、`withTenantTransaction`、`withPlatformAdminTransaction`、既有 4 张核心表）、`@lingshu/redis`（`createRedisClient`、分布式锁）、`@lingshu/ui`（`AuthLayout`、`FormField`、`Modal`、`TopBanner`、`FeishuButton`）。
- **新增**：`packages/db/src/repositories/`（`tenants`/`stores`/`users`/`audit_logs` Drizzle Repository）、`packages/db/migrations/0003_rls_app_role_and_hardening.sql`、`apps/api/src/modules/auth/`（认证、短信、Session 完整模块）、`apps/api/src/plugins/auth-guard.ts`、`apps/api/scripts/seed-admin.ts`、`docker-compose.yml`、双端 API Client 与真实登录/注册/找回页面。
- **修改**：`packages/shared`（新增 5 个错误码、`SmsScene`、`TenantIndustry`、扩展 `RedisKeys`）、`packages/ui`（升级 `AuthLayout` 为参考图科技感双栏 + 新增 `AuthVisualShowcase` + `TextInput`/`PasswordInput` 支持 `prefixIcon`）、`apps/api`（移除 Header 注入、切换真库查询）、`apps/web-merchant` & `apps/web-admin`（切换真实 Session Provider）。

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
|---|---|---|---|---|
| D1：密码哈希算法 | Node 24 内置 `crypto.scrypt`（N=16384, r=8, p=1, keylen=64, 16B 随机盐）+ `timingSafeEqual` | 无原生 C++ 编译依赖，Windows/Linux 零环境问题；备选 `argon2` 需 node-gyp 编译 | 已定稿 | [CODE_DESIGN.md#1](CODE_DESIGN.md#1-密码哈希与-sms-环境隔离) |
| D2：Redis Session 索引与防死大 Key 清理 | Session 实体存 String（带滑动 TTL）+ 每用户维护 ZSET（`user_sessions`）；滑动续期同步刷新 ZSET TTL，登出即 `ZREM`/空集即 `DEL`，新建前 O(1) 惰性清理僵尸 `sid`；**不建 `tenant_users` Redis SET**，租户级强踢直接查 PG `users` 索引后批量清理 | 彻底消除大 Key 堆积与强踢漏踢风险，登录路径减少 Redis 写入；租户级强踢多 1 次毫秒级 PG 索引查询（极低频） | 已定稿（按 P0-1/P0-2 修订） | [CODE_DESIGN.md#2](CODE_DESIGN.md#2-redis-session-存储滑动续期与强踢) |
| D3：登录前无 `tenantId` 查 `users` | 在 `packages/db` 新增语义明确的 `withAuthLookupTransaction`（内部仅设置 `app.is_platform_admin = 'true'`），仅限 `AuthRepository` 内部按 `mobile` 查询与注册建租户使用 | 保持 `users` 表 RLS 策略不被弱化（无需放开 `SELECT` 公开策略）；需在 Code Review 严控调用范围 | 已定稿 | [CODE_DESIGN.md#3](CODE_DESIGN.md#3-pg16-rls-强化与-repository-事务边界) |
| D4：PG16 RLS 生效与角色分离 | 新增迁移 `0003` 补齐 `WITH CHECK` 与 `FORCE ROW LEVEL SECURITY`，并在 Docker/初始化中建非超级用户 `lingshu_app`（`NOBYPASSRLS`）；迁移用 admin 连接，运行时与测试用 `lingshu_app` | 本地需区分 `DATABASE_MIGRATE_URL` 与 `DATABASE_URL`（本地单连接可降级兼容，RLS 集成测试强制 `lingshu_app`） | 已定稿 | [§2.1.1](#211-数据结构设计) |
| D5：科技感登录/注册页实现 | 升级 `packages/ui/src/auth-layout.tsx` 还原参考图双栏冰蓝氛围光画布 + 纯 SVG/CSS 3D 等距枢纽图与 6 能力浮卡 + 悬浮白卡 + 底部信任背书，100% 消费 `tokens.css` 语义变量 | 增加少量组件代码，但双端复用且零外部图片加载延迟、零硬编码 Hex、天然支持响应式与 `prefers-reduced-motion` | 已定稿 | [§2.3.4](#234-科技感专业登录页与注册页-ui-架构升级) |

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

**1. PostgreSQL 既有表复用与迁移 `0003_rls_app_role_and_hardening.sql`**

本次**无需新增业务表或修改既有表字段**，完全复用 `0001_m1_core_tables.sql` 已建的 4 张核心表：
- `tenants(id, name, industry, status, entitlements_snapshot, created_at, updated_at, deleted_at)`
- `stores(id, tenant_id, name, city, address, status, created_at, updated_at, deleted_at)`
- `users(id, tenant_id, store_id, mobile, display_name, password_hash, role, status, created_at, updated_at)`（`uq_users_mobile` 全局唯一）
- `audit_logs(id, tenant_id, actor_user_id, action, target_type, target_id, trace_id, before_snapshot, after_snapshot, created_at)`

**为什么需要新增 `0003_rls_app_role_and_hardening.sql`？**
核查现有 `0001` 与 `0002` 发现两个真实安全缺口：
1. 现有 Policy 仅写了 `USING (...)` 未显式写 `WITH CHECK (...)`，虽然 PG 默认将 `USING` 用作 `WITH CHECK`，显式声明更清晰且防止后续 `INSERT` 跨租户行；
2. 现有脚本未执行 `FORCE ROW LEVEL SECURITY`，且缺少 `lingshu_app` 非超级用户角色授权脚本。

`0003` 迁移仅做两件事（严格遵守无物理外键与幂等原则）：
- 对 `tenants`、`stores`、`users`、`kyb_verifications`、`subscriptions`、`subscription_addons`、`credit_buckets`、`credit_ledger`、`telecom_ledger`、`audit_logs` 执行 `FORCE ROW LEVEL SECURITY` 并补齐显式 `WITH CHECK`。
- 若角色 `lingshu_app` 存在（由 `docker/postgres/init-roles.sql` 或运维创建），幂等授予 `USAGE ON SCHEMA public` 与业务表 `SELECT, INSERT, UPDATE, DELETE` 权限。

**2. Redis Key 数据结构与防死大 Key 清理机制（统一收敛至 `@lingshu/shared` `RedisKeys`）**

| Key 模板 | Redis 类型 | Value 结构 | TTL 与清理机制 | 用途 |
|---|---|---|---|---|
| `ls:sys:session:{scope}:{sid}` | String (JSON) | `{ sid, scope, userId, tenantId, role, storeId, createdAt, lastActiveAt }` | 商家 7d / 管理 24h；活跃请求滑动续期；登出/强踢立即 `DEL` | 会话实体真源（`scope` 为 `merchant` 或 `admin`） |
| `ls:sys:user_sessions:{scope}:{userId}` | ZSET | member=`sid`, score=`createdAtMs` | 与最近会话同步滑动续期（7d/24h）；登出 `ZREM` 且空集即 `DEL`；`createSession` 先 O(1) 惰性剔除过期僵尸 `sid` 再裁剪 `≤5` | 并发上限 ≤ 5（FIFO 挤出）与单账号强踢 |
| `ls:sys:sms:code:{scene}:{mobile}` | Hash | `{ codeHash, attempts, sentAt }` | `MULTI` 设 300s；单条原子 Lua 脚本校验，通过或输错 5 次立即 `DEL` | 验证码原子存储与防并发暴力破解 |
| `ls:sys:sms:cd:{scene}:{mobile}` | String | `"1"` | 单命令 `SET ... EX 60` | 60 秒重发冷却 |
| `ls:sys:sms:day:{mobile}:{YYYYMMDD}` | String (Int) | 当日发送计数 | 原子 Lua 脚本 `INCR` + `EXPIRE key 86400 NX`（绝不产生 `TTL=-1` 死 Key） | 单手机号每日上限 10 次 |
| `ls:sys:sms:ip:{ip}:{YYYYMMDDHH}` | String (Int) | 当小时发送计数 | 原子 Lua 脚本 `INCR` + `EXPIRE key 3600 NX`（绝不产生 `TTL=-1` 死 Key） | 单 IP 每小时上限 30 次 |

> 注：
> 1. **不维护 `tenant_users` Redis SET**：租户级强踢属低频管理操作，直接通过 PG16 `users`（`idx_users_tenant_id`）查出该租户全部 `userId` 后批量清理 `user_sessions`，彻底杜绝大租户僵尸成员堆积与 TTL 漂移漏踢。
> 2. `YYYYMMDD` 与 `YYYYMMDDHH` 按 `Asia/Shanghai` 计算，符合中国区业务日界口径。

#### 2.1.2 数据流设计

**1. 商家自助注册与自动登录数据流**

```mermaid
sequenceDiagram
    actor M as 商家浏览器
    participant API as apps/api (AuthRoutes)
    participant SMS as SmsService (Redis)
    participant DB as PG16 (AuthRepository)
    participant SES as SessionStore (Redis)

    M->>API: POST /api/v1/auth/sms/send { mobile, scene: 'register' }
    API->>DB: withAuthLookupTransaction 查 users.mobile 是否存在
    alt 手机号已注册
        API-->>M: 409 RESOURCE_CONFLICT (COPY-06)
    else 未注册
        API->>SMS: 校验冷却(60s)/日限(10)/IP限(30) + 发送(dev固定/prod真发)
        API-->>M: 200 { cooldownSeconds: 60 }
    end

    M->>API: POST /api/v1/auth/register { 6 字段 }
    API->>SMS: 核验并一次性消费验证码 (错误≥5次作废)
    API->>DB: 单事务原子创建 tenants(UNVERIFIED) + stores(总店) + users(tenant_owner)
    API->>SES: 创建 merchant Session + 登记 user_sessions (≤5 惰性清理+FIFO)
    API-->>M: 201 Set-Cookie: ls_sid (HttpOnly, Host-Only, SameSite=Lax) + SessionPayload
```

**2. 双端鉴权、门店切换与强踢数据流**

```mermaid
sequenceDiagram
    actor C as 商家端 / 管理端浏览器
    participant G as auth-guard 插件
    participant SES as SessionStore (Redis)
    participant DB as PG16 (RLS 事务)

    C->>G: 请求业务接口 (Cookie: ls_sid, 可选 X-Store-Id)
    G->>SES: 读取 ls:sys:session:{scope}:{sid}
    alt Cookie 缺失
        G-->>C: 401 AUTH_UNAUTHORIZED
    else Session 不存在（过期或被强踢）
        G-->>C: 401 AUTH_SESSION_EXPIRED (action: REAUTH)
    else Session 有效
        G->>DB: 校验用户 ACTIVE、租户非 ARCHIVED 及 X-Store-Id 归属
        alt X-Store-Id 越权或不属于本租户
            G-->>C: 403 AUTH_FORBIDDEN
        else 租户 UNVERIFIED 且命中高敏写路由
            G-->>C: 403 TENANT_UNVERIFIED (action: COMPLETE_KYB)
        else 通过
            G->>SES: 滑动续期 TTL (商家7d / 管理24h)
            G->>DB: withTenantTransaction(tenantId) 执行业务 SQL
            G-->>C: 200 业务响应
        end
    end
```

#### 2.1.3 接口设计

所有接口统一返回 `ApiResult<T>` 封装；错误统一经 `error-handler.ts` 序列化 `AppError`。

**Cookie 契约（读写一致写死）**：双端统一使用 Cookie 名 `ls_sid`（不设泛域名 `Domain`，采用 Host-Only Cookie，通过商家端与管理端不同二级域名天然隔离；本地联调同机多端口时可使用无痕窗口或 `localhost` / `127.0.0.1` 分离）。`sid` 为 256-bit 加密随机值（`randomBytes(32).toString('base64url')`），直接以 `signed: false` 写入，属性强制 `httpOnly: true`、`sameSite: 'lax'`、`path: '/'`（生产环境 `secure: true`）。

**A. 商家端认证与会话接口（独立前缀 `/api/v1/auth/*`，Host-Only Cookie：`ls_sid`）**

| 方法与路径 | 鉴权 | 请求体 / 头 | 成功响应 | 关键错误码 |
|---|---|---|---|---|
| `POST /api/v1/auth/sms/send` | 公开 | `{ mobile, scene: 'register' \| 'login' \| 'reset_password' }` | `200 { cooldownSeconds: 60 }` | `409`（register 已存在）、`404`（login/reset 不存在）、`403`（非商家角色）、`429 AUTH_SMS_RATE_LIMITED` |
| `POST /api/v1/auth/register` | 公开 | `{ mobile, code, password, companyName, displayName, industry }` | `201 MerchantSessionPayload` + `Set-Cookie: ls_sid` | `422 AUTH_SMS_INVALID`、`422 VALIDATION_FAILED`、`409 RESOURCE_CONFLICT` |
| `POST /api/v1/auth/login/password` | 公开 | `{ mobile, password }` | `200 MerchantSessionPayload` + `Set-Cookie: ls_sid` | `401 AUTH_INVALID_CREDENTIALS`、`403 AUTH_FORBIDDEN`（跨端）、`403 AUTH_ACCOUNT_DISABLED` |
| `POST /api/v1/auth/login/sms` | 公开 | `{ mobile, code }` | `200 MerchantSessionPayload` + `Set-Cookie: ls_sid` | `422 AUTH_SMS_INVALID`、`403 AUTH_FORBIDDEN`、`403 AUTH_ACCOUNT_DISABLED` |
| `POST /api/v1/auth/password/reset` | 公开 | `{ mobile, code, newPassword }` | `200 { revokedSessions: number }` | `422 AUTH_SMS_INVALID`、`403 AUTH_FORBIDDEN` |
| `GET /api/v1/auth/me` | 商家 Cookie | 可选 `X-Store-Id` | `200 MerchantSessionPayload`（含 `user`, `tenant`（含 `status`）, `stores`, `currentStoreId`, `permissions`） | `401 AUTH_UNAUTHORIZED`、`401 AUTH_SESSION_EXPIRED` |
| `POST /api/v1/auth/logout` | 商家 Cookie | 无 | `200 { loggedOut: true }` + 清除 `ls_sid` | `401` |
| `GET /api/v1/stores` | 商家 Cookie | 可选 `X-Store-Id` | `200 StoreSummary[]`（RLS + 角色过滤） | `401`、`403` |
| `POST /api/v1/stores` | 商家 Cookie + `store.manage`（免 KYB） | `{ name, city?, address? }` | `201 StoreSummary`（未认证租户亦可正常新增门店） | `401`、`403 AUTH_FORBIDDEN` |
| `POST /api/v1/reach/access-check` | 商家 Cookie + `requireKyb: true` | `{ capability: 'live' \| 'outbound_call' }` | `200 { allowed: true }`（直播与 AI 外呼按需实名守卫基座） | `403 TENANT_UNVERIFIED`（`action: COMPLETE_KYB`） |

**B. 管理端认证与治理接口（独立前缀 `/api/v1/admin/*`，Host-Only Cookie：`ls_sid`）**

| 方法与路径 | 鉴权 | 请求体 / 查询参数 | 成功响应 | 关键错误码 |
|---|---|---|---|---|
| `POST /api/v1/admin/auth/login` | 公开 | `{ mobile, password }`（仅密码模式） | `200 AdminSessionPayload` + `Set-Cookie: ls_sid` | `401 AUTH_INVALID_CREDENTIALS`、`403 AUTH_FORBIDDEN`（非 `platform_admin`）、`403 AUTH_ACCOUNT_DISABLED` |
| `GET /api/v1/admin/auth/me` | 管理 Cookie | 无 | `200 AdminSessionPayload` | `401 AUTH_UNAUTHORIZED`、`401 AUTH_SESSION_EXPIRED` |
| `POST /api/v1/admin/auth/logout` | 管理 Cookie | 无 | `200 { loggedOut: true }` + 清除 `ls_sid` | `401` |
| `POST /api/v1/admin/users/:userId/kick` | 管理 Cookie + `admin.tenants.manage` | `{ reason?: string }` | `200 { userId, revokedSessions: number }`（写 `audit_logs`） | `403`、`404` |
| `POST /api/v1/admin/tenants/:tenantId/kick` | 管理 Cookie + `admin.tenants.manage` | `{ reason?: string }` | `200 { tenantId, revokedUsers: number, revokedSessions: number }`（写 `audit_logs`） | `403`、`404` |
| `GET /api/v1/admin/tenants`（CHG-02） | 管理 Cookie + `admin.tenants.manage` | `?page=1&pageSize=20` | `200 PagedResult<AdminTenantSummary>`（查 PG16 真库） | `401`、`403` |

### 2.2 配置变更

| 配置项 | 当前用途与来源 | 默认值/缺失行为 | 生效时机 |
|---|---|---|---|
| `DATABASE_URL` | `apps/api/src/config/env.ts`，运行时连接 PG16（生产/RLS 集成测试使用 `lingshu_app` 角色） | dev 可选，**prod 必填（Fail-Fast）** | 进程启动 |
| `DATABASE_MIGRATE_URL` | `packages/db/src/migrate.ts` 迁移专用高权限连接（可选，未设时回退 `DATABASE_URL`） | 缺省回退 `DATABASE_URL` | 执行 `pnpm db:migrate` |
| `REDIS_URL` | `apps/api/src/config/env.ts`，Session 与短信限流存储 | dev 可选（单测可注内存实现），**prod 必填（Fail-Fast）** | 进程启动 |
| `SMS_PROVIDER` | 短信通道模式：`dev` \| `aliyun` | dev/test 默认 `dev`；**prod 必须为 `aliyun`（否则 Fail-Fast 阻断启动）** | 进程启动 |
| `SMS_DEV_FIXED_CODE` | `dev`/`test` 环境固定 6 位验证码 | 默认 `'123456'`（`prod` 强制忽略） | 进程启动 |
| `ALIYUN_SMS_ACCESS_KEY_ID` / `SECRET` / `SIGN_NAME` / `TEMPLATE_CODE` | `SMS_PROVIDER=aliyun` 时的真实短信凭证 | `prod` 下任一缺失直接 Fail-Fast | 进程启动 |
| `COOKIE_SECURE` | 会话 Cookie `Secure` 标记（不配置 `Domain`，强制 Host-Only 按二级域名隔离） | `prod` 默认 `true`，`dev` 默认 `false` | 进程启动 |
| `ADMIN_SEED_MOBILE` / `ADMIN_SEED_PASSWORD` / `ADMIN_SEED_NAME` | `apps/api/scripts/seed-admin.ts` 管理员初始化脚本 | 缺 `MOBILE` 或 `PASSWORD` 时脚本报错退出，绝不硬编码默认密码 | 运维手动执行 |

### 2.3 分模块详细设计

#### 2.3.1 共享契约模块（`packages/shared`）
- `packages/shared/src/errors.ts`：新增 5 个 `ErrorCode`（`AUTH_SMS_RATE_LIMITED`、`AUTH_SMS_INVALID`、`AUTH_INVALID_CREDENTIALS`、`AUTH_ACCOUNT_DISABLED`、`TENANT_UNVERIFIED`）及对应 `AppError` 静态构造工厂（如 `AppError.tenantUnverified()` 返回 `403` + `action: 'COMPLETE_KYB'`、`AppError.sessionExpired()` 返回 `401` + `action: 'REAUTH'`、`AppError.smsRateLimited()` 返回 `429`）。
- `packages/shared/src/enums.ts`：新增 `SMS_SCENES`（`register` / `login` / `reset_password`）与 `TENANT_INDUSTRIES`（8 档行业枚举 + 中文显示名映射 `TENANT_INDUSTRY_LABELS`）。
- `packages/shared/src/tenant.ts`：扩展 `RedisKeys` 增加 `scopedSession(scope, sid)`、`userSessions(scope, userId)`、`smsCode/smsCooldown/smsDaily/smsIp`（不新增 `tenantUsers`）。

#### 2.3.2 数据持久化与 PG16 RLS 模块（`packages/db` + `docker-compose.yml`）
- 新增 `docker-compose.yml`（根目录）与 `docker/postgres/init-roles.sql`：一键拉起 PostgreSQL 16（`pgvector/pgvector:pg16`）与 Redis 7（`redis:7-alpine`），并初始化 `lingshu_app` 角色（`NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`）。同时在 `0003` 迁移及 README/脚本说明中支持旧本地数据卷幂等检查与创建 `lingshu_app`（如 `pnpm db:init-role` 或迁移前置检查），避免已有数据卷跳过 `init-roles.sql`。
- 新增 `packages/db/migrations/0003_rls_app_role_and_hardening.sql`：补齐 `FORCE ROW LEVEL SECURITY`、`WITH CHECK` 与 `lingshu_app` 最小表权限。
- 新增 `packages/db/src/repositories/`：
  - `tenant.repository.ts`：`findById(tx, id)`、`listPaged(tx, page, pageSize)`、`countActive(tx)`、`create(tx, input)`；
  - `store.repository.ts`：`listByTenant(tx)`、`findById(tx, storeId)`、`create(tx, input)`；
  - `user.repository.ts`：`findById(tx, id)`、`listByTenant(tx)`、`updatePasswordHash(tx, userId, hash)`；
  - `auth.repository.ts`：仅内部使用 `withAuthLookupTransaction` 封装 `findUserByMobile(db, mobile)`、`registerMerchantAtomic(db, input)`（单事务写入 `tenants` + `stores` + `users`）与 `upsertPlatformAdmin(db, input)`；
  - `audit.repository.ts`：`append(tx, entry)`。
- 新增真库 RLS 集成测试 `packages/db/src/rls.integration.test.ts`：当配置 `TEST_RLS_DATABASE_URL`（使用 `lingshu_app` 连接）时，自动创建租户 A/B 数据，断言在 `withTenantTransaction(db, tenantA)` 下裸查全表仅见 A、针对 B 的 `UPDATE`/`DELETE` 影响行数为 0、跨租户 `INSERT` 被 RLS `WITH CHECK` 拒绝。

#### 2.3.3 后端认证、短信与会话模块（`apps/api`）
- `apps/api/src/modules/auth/password.ts`：`hashPassword` / `verifyPassword`（Node `scrypt` + 16B salt + `timingSafeEqual`）。
- `apps/api/src/modules/auth/sms.port.ts` & `sms.service.ts`：定义 `SmsProviderPort`，实现 `DevFixedSmsAdapter` 与 `AliyunSmsAdapter`；`SmsService` 使用**单条原子 Redis Lua 脚本**封装 60s 冷却、手机号日限 10 次与 IP 小时限 30 次（`INCR` + `EXPIRE key ttl NX` 防无 TTL 死 Key），以及**原子 Lua 验证码核验与消费**（输错 5 次立即 `DEL`，校验通过立即 `DEL`，彻底防并发 TOCTOU）；日志严格脱敏（手机号打码 `138****8001`，绝不打印明文验证码）。
- `apps/api/src/modules/auth/session.store.ts`：提供 `SessionStorePort` 接口，生产使用 `RedisSessionStore`（`createSession` 先惰性清理过期僵尸 `sid` 再执行 ZSET 并发上限 ≤ 5 的 FIFO 挤出；`getAndTouch` 同步刷新 `sessionKey` 与 `userSetKey` TTL；`revokeSession` 同步 `DEL` + `ZREM` 且空集即 `DEL`；`revokeUserSessions` 批量吊销单账号全部会话；租户级强踢由 `AuthService` 查 PG `users` 后批量调用 `revokeUsersSessions`），无 Redis 的纯单元单测提供 `InMemorySessionStore`。
- `apps/api/src/plugins/auth-guard.ts`：提供可复用的 Fastify `preHandler` 工厂：
  - `requireMerchantAuth({ requireKyb?: boolean, permission?: PermissionCode, loadStores?: boolean })`：校验 `ls_sid`（Host-Only，`signed: false`）→ 查 Redis `merchant` Session 并滑动续期（同步刷新 `userSetKey` TTL）→ 合并 `users JOIN tenants` 1 条 SQL 校验用户 `ACTIVE` 与租户非 `ARCHIVED` → 仅当携带 `X-Store-Id` 或显式 `loadStores: true` 时查 `stores` 校验归属（`tenant_owner` 可切换本租户任意 `ACTIVE` 门店；`store_manager`/`store_operator` 仅允许绑定门店，越权返 `403`）→ **仅当路由显式声明 `requireKyb: true`（如 AI 外呼与直播能力）**且租户 `UNVERIFIED` 时返 `403 TENANT_UNVERIFIED (COMPLETE_KYB)`，基础经营写接口（如新增门店）默认免 KYB 放行 → 若写操作且租户 `FROZEN_READONLY` 则返 `403 TENANT_FROZEN_READONLY` → 注入 `req.tenantContext`。
  - `requireAdminAuth({ permission?: PermissionCode })`：校验 `ls_sid`（Host-Only，`signed: false`）→ 查 Redis `admin` Session 校验 `role === 'platform_admin'` 与 `ACTIVE` → 滑动续期并注入 `req.tenantContext`。
- 移除 `m1.routes.ts` 中的 `extractTenantContext` Header 注入逻辑，全部受保护路由切换为 `requireMerchantAuth` / `requireAdminAuth`，并将 `/api/v1/admin/tenants` 与 `/api/v1/admin/overview` 切换至 PG16 真库查询。

#### 2.3.4 科技感、专业、大气的登录页与注册页 UI 架构升级（`packages/ui` + 双端前端）

严格锚定视觉参考图 [灵枢 AI 企业经营平台登录页-5.png](../../../docs/ui/灵枢%20AI%20企业经营平台登录页-5.png) 与 `lingshu-ui-ux` 零紫色规范：

1. **升级 `packages/ui/src/auth-layout.tsx`（全端统一科技感认证壳层）**：
   - **大气冰蓝氛围光画布**：背景以纯白 `bg-surface` 为底，叠加两层纯 CSS 语义变量光晕（左上角柔和冰蓝径向光晕 + 右下角飞书蓝/轻盈青斜切波浪光带，使用 `color-mix(in srgb, var(--color-brand) 10%, transparent)` 与 `var(--color-accent)`，**零硬编码 Hex、零紫色**）。
   - **通栏顶部导航栏（`h-14`）**：透明微磨砂底（`bg-surface/80 backdrop-blur-md border-b border-hairline/70`），左侧展示 `BrandLogo` + 竖线分隔 + 「连接全域流量，驱动数字员工自主经营」，右侧渲染 `headerRight`（商家端提供「帮助中心」，管理端留空）。
   - **左侧科技感 Hero + 等距枢纽视觉区（`AuthVisualShowcase`，桌面端 `lg:flex`，窄屏自动隐藏保持聚焦）**：
     - 双行大气主标题：「灵枢 AI」（`text-[36px] font-bold tracking-tight text-content`）+ 飞书蓝→轻盈青品牌渐变强调「AI 经营总管家」（`bg-gradient-to-r from-brand to-accent bg-clip-text text-transparent`）；
     - 副标语：「面向中小企业的全域获客与经营闭环 AI-Native SaaS」；
     - 4 项带飞书蓝圆圈对勾图标的价值亮点横排（多 Agent 协同 · 全域获客增长 · 私域转化经营 · 数据飞轮进化）；
     - **科技感 3D 等距中心枢纽图（纯 SVG + 浮卡编排）**：居中展示多层磨砂玻璃底座 + 飞书蓝渐变圆角方块「灵枢闪电」核心徽章（带微弱呼吸光环，遵守 `prefers-reduced-motion`），外围由虚线连接 **6 张白底微透玻璃态能力浮卡**（`bg-surface/90 backdrop-blur-sm border border-outline/80 rounded-xl shadow-sm`）：
       - 商家端 6 卡：内容增长（追爆拆解 · AIGC 创作）、GEO 优化（AI 引擎可见性 · 信源布局）、全域获客（多平台 · 评论截流）、客户经营（线索管理 · 私域转化）、实时触达（直播互动 · AI 外呼）、数字员工团队（多角色 Agent · 自动协同）；
       - 管理端（`variant="admin"`）4 卡：多租户治理、算力双账本、Session 全链路回放、合规闸门审计。
   - **右侧高质感悬浮白卡（`max-w-[440px] rounded-2xl bg-surface border border-outline/80 shadow-overlay p-8`）**：
     - 卡片顶部居中展示 `BrandLogo size="md"` + 欢迎语（如「欢迎登录灵枢 AI 企业经营平台」/「注册灵枢 AI 商家账号」）；
     - 表单区（由子页面传入）；
     - 商家端可选 `promoBanner` 槽位：卡片底部内嵌冰蓝圆角条（`bg-surface-selected/70 border border-brand/15 rounded-xl px-4 py-3`），展示「企业认证新用户专享 · 9.9 元完成企业认证，立返 50 元算力积分」；
     - 卡片正下方固定展示 **4 项企业级信任背书底栏**（数据安全合规 | 企业级稳定 | 多租户隔离 | 可信可靠，配细线图标）。
2. **增强 `packages/ui/src/form-field.tsx`**：
   - `TextInput` 与 `PasswordInput` 新增可选 `prefixIcon?: ReactNode` 属性（绝对定位在输入框左侧 `left-3`，输入文字自动 `pl-9`），复刻参考图中手机号/密码锁/验证码前缀图标的精致质感；密码显隐按钮升级为 `Eye` / `EyeOff` 图标按钮（带 `aria-label="显示密码"` / `"隐藏密码"`）。
3. **商家端页面与会话接入（`apps/web-merchant`）**：
   - 新增 `apps/web-merchant/src/api-client.ts`：统一 `merchantFetch`（自动 `credentials: 'include'` + 注入当前 `X-Store-Id`；识别 `401 AUTH_SESSION_EXPIRED` 自动回调跳转 `/login?reason=expired`；识别 `403 TENANT_UNVERIFIED` 抛出带 `action: 'COMPLETE_KYB'` 的结构化错误）。
   - 替换 `AuthPlaceholderPage.tsx` 为 3 个精致页面：
     - `MerchantLoginPage.tsx`（`/login`）：顶部图标+文字 Tab 切换「密码登录」/「验证码登录」（飞书蓝 2px 底线），内置 60s 倒计时与失焦内联校验，支持 `reason=expired|kicked` 顶部提示条，底部展示「还没有企业账号？免费注册」与「9.9 元认证专享」横条；
     - `MerchantRegisterPage.tsx`（`/register`）：标准 6 字段两列紧凑编排（手机号、验证码+获取按钮、登录密码、企业/品牌名、主理人姓名、所属行业下拉），既收全 6 字段又确保 1080p 桌面端一屏完整呈现无滚动压迫感；
     - `MerchantForgotPasswordPage.tsx`（`/forgot-password`）：手机号 + 验证码 + 新密码 + 确认密码。
   - 升级 `MerchantSessionProvider`：启动调用 `GET /api/v1/auth/me`，登出调用 `POST /api/v1/auth/logout`，暴露 `refreshSession` 与 `kybPromptOpen` 状态；在 `MerchantAppShell` 顶部挂入**可关闭（Dismissible）的轻盈福利引导条**（仅 `UNVERIFIED` 主理人首次展示，关闭后持久化不再打扰），并挂载全局 `KybGateModal`（仅在触发直播/AI 外呼或收到 `403 TENANT_UNVERIFIED` 时原位弹出）。
4. **管理端页面与会话接入（`apps/web-admin`）**：
   - 升级 `AdminLoginPage.tsx`：复用 `AuthLayout variant="admin"`，仅保留手机号 + 密码表单与运维初始化说明，严禁出现注册/找回入口；
   - 升级 `AdminSessionProvider`：启动调用 `GET /api/v1/admin/auth/me`，登出调用 `POST /api/v1/admin/auth/logout`；
   - 升级 `TenantsPage.tsx`：对接真实分页 API，每行操作列新增「强制下线」按钮与二次确认危险 `Modal`（调用 `POST /api/v1/admin/tenants/:tenantId/kick`）。

### 2.4 供评审的代码设计（for review check）

因本方案跨 `packages/shared`、`packages/db`、`apps/api`、`packages/ui` 与双端前端 5 个模块，关键接口、状态分支与代表性代码骨架已完整拆至同目录附录 [**CODE_DESIGN.md**](CODE_DESIGN.md)，评审重点如下：
1. **密码哈希与 SMS 限流/环境隔离**（[CODE_DESIGN.md §1](CODE_DESIGN.md#1-密码哈希与-sms-环境隔离)）：核对 `prod` Fail-Fast、60s/日 10/IP 30 限流与 5 次输错作废。
2. **Redis Session 存储、FIFO 5 会话上限与租户强踢**（[CODE_DESIGN.md §2](CODE_DESIGN.md#2-redis-session-存储滑动续期与强踢)）：核对双端隔离 Key、滑动续期与强踢原子清理。
3. **PG16 RLS 强化与 Repository 事务边界**（[CODE_DESIGN.md §3](CODE_DESIGN.md#3-pg16-rls-强化与-repository-事务边界)）：核对 `FORCE RLS` + `WITH CHECK` 与 `withAuthLookupTransaction` 最小授权边界。
4. **`auth-guard` 鉴权中间件与 `X-Store-Id` / `UNVERIFIED` 守卫**（[CODE_DESIGN.md §4](CODE_DESIGN.md#4-auth-guard-鉴权中间件与守卫)）：核对双端 Cookie 隔离、门店越权拦截与 `COMPLETE_KYB` 动作码。
5. **科技感 `AuthLayout` 与 `AuthVisualShowcase` 组件骨架**（[CODE_DESIGN.md §5](CODE_DESIGN.md#5-科技感-authlayout-与表单组件升级)）：核对零硬编码 Hex、零紫色与响应式降级。

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| Docker 默认 `postgres` 超级用户绕过 RLS，导致假阳性测试 | 跨租户隔离实际未生效 | 新增 `docker/postgres/init-roles.sql` 创建 `NOBYPASSRLS` 角色 `lingshu_app`；RLS 集成测试在执行前显式断言 `SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user` 为 `false` | `rls.integration.test.ts` 断言角色非超管 |
| 生产环境误配 `SMS_PROVIDER=dev` 导致固定验证码上线 | 任意账号可被固定验证码接管 | `EnvSchema.superRefine` 在 `NODE_ENV=production` 时强制校验 `SMS_PROVIDER === 'aliyun'` 且凭证非空，否则阻断启动 | `env.test.ts` 覆盖生产 Fail-Fast 场景 |
| `withAuthLookupTransaction` 被其他业务模块误用绕过 RLS | 租户隔离防线被破坏 | 不从 `@lingshu/db` 顶层导出该 helper，仅封装在 `AuthRepository` 内部（只提供 `findUserByMobile` / `registerMerchantAtomic` / `upsertPlatformAdmin` 三个窄接口） | TypeScript 模块边界 + Code Review 检查 |
| 科技感登录页引入硬编码 Hex 或紫色 Tailwind 类触发门禁失败 | `pnpm check:constraints` 报错或违背品牌规范 | 所有渐变与光晕均基于 `tokens.css` 语义变量（`var(--color-brand)` / `var(--color-accent)` / `var(--color-surface-selected)`）+ Tailwind 语义类 | `pnpm check:constraints` 静态扫描 |
| 同账号高并发登录导致 ZSET 并发上限判断竞态 | 瞬时超过 5 个活跃会话 | 在 `createSession` 中对 `userId` 使用既有 `DistributedLockPort`（或 Redis Pipeline 紧接 `ZREMRANGEBYRANK`）保证原子裁剪 | Redis 集成测试并发 6 次登录断言仅 5 个有效 |

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| 既有 M1 `apps/api` 单测与调用方 | **不兼容开发态 Header 注入**（CHG-01 明确要求移除生产路径 Header 信任） | 仅携带 `x-tenant-id`/`x-user-id` 请求将返回 `401 AUTH_UNAUTHORIZED` | 同步更新 `apps/api/src/api.test.ts`、`apps/web-merchant` 与 `apps/web-admin`（均为同仓 Monorepo 联调） |
| 既有 `packages/ui` `AuthLayout` 消费方 | **完全向后兼容** | 新增 `variant`、`promoBanner`、`trustBadges` 均为可选 Props，既有传参不变 | 无需破坏性迁移 |
| 既有 PG16 数据库实例 | **向后兼容** | `0003` 迁移使用 `IF EXISTS` / 幂等 DDL，不改动现有列类型与数据 | 先执行 `pnpm db:migrate`，再启动新版本 `apps/api` |

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| T1：扩展共享错误码、枚举与 RedisKeys | `@lingshu/shared` | 修改：`packages/shared/src/errors.ts`, `enums.ts`, `tenant.ts`, `shared.test.ts` | 无 | 新增 5 错误码、`SmsScene`、`TenantIndustry`、Session/SMS RedisKeys；单测通过 |
| T2：Docker PG16+Redis7 编排、RLS 强化迁移与 Repository | `@lingshu/db` / D3, D4 | 新增：`docker-compose.yml`, `docker/postgres/init-roles.sql`, `packages/db/migrations/0003_rls_app_role_and_hardening.sql`, `packages/db/src/repositories/{tenant,store,user,auth,audit}.repository.ts`, `packages/db/src/rls.integration.test.ts`<br/>修改：`packages/db/src/index.ts`, `packages/db/src/migrate.ts` | T1 | `pnpm db:migrate` 幂等通过；`lingshu_app` 跨租户 RLS 集成测试全绿（AC-12） |
| T3：后端密码、短信（dev/prod）、Redis Session 与鉴权守卫 | `apps/api` / D1, D2 | 新增：`apps/api/src/modules/auth/{password,sms.port,sms.service,session.store,auth.service,auth.routes}.ts`, `apps/api/src/plugins/auth-guard.ts`, `apps/api/scripts/seed-admin.ts`<br/>修改：`apps/api/src/config/env.ts`, `apps/api/src/app.ts`, `apps/api/src/modules/m1/m1.routes.ts`, `apps/api/src/api.test.ts` | T1, T2 | 覆盖 AC-01~AC-09、AC-11、AC-13 全部 API 集成测试与生产 Fail-Fast 单测 |
| T4：升级科技感 `AuthLayout` 与表单前缀图标 | `@lingshu/ui` / D5 | 新增：`packages/ui/src/auth-visual-showcase.tsx`<br/>修改：`packages/ui/src/auth-layout.tsx`, `packages/ui/src/form-field.tsx`, `packages/ui/src/index.tsx`, `packages/ui/src/shell.test.tsx` | 无 | 还原参考图科技感视觉，零硬编码 Hex/零紫色，`pnpm check:constraints` 通过 |
| T5：商家端登录/注册/找回页、真实会话与 UNVERIFIED 拦截 | `apps/web-merchant` | 新增：`apps/web-merchant/src/api-client.ts`, `apps/web-merchant/src/pages/{MerchantLoginPage,MerchantRegisterPage,MerchantForgotPasswordPage}.tsx`, `apps/web-merchant/src/components/KybGateModal.tsx`<br/>修改：`apps/web-merchant/src/session/merchant-session.tsx`, `apps/web-merchant/src/layout/MerchantAppShell.tsx`, `apps/web-merchant/src/pages/WorkbenchPage.tsx`, `apps/web-merchant/src/App.tsx`, `apps/web-merchant/src/App.test.tsx`<br/>删除：`apps/web-merchant/src/pages/AuthPlaceholderPage.tsx` | T3, T4 | 覆盖 UI-01~UI-04、AC-02、AC-04、AC-05、AC-09、AC-10 前端交互与单测 |
| T6：管理端纯密码登录、真实会话与租户强踢 | `apps/web-admin` | 修改：`apps/web-admin/src/pages/AdminLoginPage.tsx`, `apps/web-admin/src/session/admin-session.tsx`, `apps/web-admin/src/pages/TenantsPage.tsx`, `apps/web-admin/src/api-client.ts`, `apps/web-admin/vite.config.ts`（移除开发态 Header 注入）, `apps/web-admin/src/App.test.tsx` | T3, T4 | 覆盖 UI-05、AC-06、AC-08、AC-13，管理端登录页无注册入口、移除代理开发头、强踢带二次确认 Modal |
| T7：全仓验证与门禁回归 | 全仓 | 无代码变更 | T1~T6 | `pnpm build && pnpm typecheck && pnpm test && pnpm check:constraints` 全绿（AC-14） |
