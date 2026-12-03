# API 业务域模块化重构与语义统一 技术方案

> Feature：990 | 有效需求来源：[PRD](../spec/PRD.md) | Profile：standard | 模板：[TECH_DESIGN.tmpl.md](../../_templates/TECH_DESIGN.tmpl.md) | 代码基线：`5655f2f` | 状态：已评审通过

[返回需求简报](../BRIEF.md) | [方案评审报告](../review/design_review.md)

## 需求依据与验收

本方案直接承接 [PRD](../spec/PRD.md) 的全部功能需求（FR-01 ~ FR-07）、业务规则（BR-01 ~ BR-05）、非功能要求（NFR-01）与验收标准（AC-01 ~ AC-06），唯一有效需求维护源为 [PRD](../spec/PRD.md)。

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **按真实业务域纵切，消除端目录与占位模块**：彻底删除 `apps/api/src/modules/admin/` 与 `apps/api/src/modules/billing/`，保留共享领域内核 `packages/billing/`；将原能力精准收口至 `tenant`、`auth`、`store`、`team`、`kyb`、`platform-overview` 六个业务域。
2. **严格单向依赖与禁止跨表直查**：
   - `infra/security/password.ts` 与 `infra/auth-identity.ts` 承接横切工具与鉴权身份契约，`plugins/auth-guard.ts` 与各业务域均只单向依赖 `infra/*`；
   - `tenant` 经 `CreditQueryPort` 聚合租户积分余额，消除 `packages/db/src/repositories/tenant.repository.ts` 对 `creditBuckets` 表的跨模块直查；
   - `store` / `team` / `platform-overview` / `auth` 之间仅通过窄 `Port`（`TenantQueryPort`、`TenantProvisioningPort`、`TeamStoreLinkPort`、`CreditQueryPort`）单向交互。
3. **语义统一与零历史兼容**：
   - 信任域入口（`merchant` / `admin` / `public`）与业务域实体（`tenant` / `auth` / `kyb` / `store` / `team`）正交命名；
   - 所有管理端认证与强踢接口收敛到 `/api/v1/admin/auth/*`；
   - 商家端实名准入检查收敛至 `GET /api/v1/merchant/kyb/verification-check`；
   - 管理端前端 `/billing` 回归 `ComingSoonState` 占位，前后端、测试与联调脚本一步到位替换。
4. **单文件瘦身与可测试性**：PG Store 与 InMemory Store 物理分离，纯领域规则下沉 `domain/`，路由按端拆分为 `merchant-*.routes.ts`、`admin-*.routes.ts`、`public-*.routes.ts`，重构文件单文件 ≤ 300 行。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph Entry["Fastify 三域物理隔离入口 (app.ts)"]
        M["/api/v1/merchant/*"]
        A["/api/v1/admin/*"]
        P["/api/v1/public/*"]
    end

    subgraph Plugins["plugins/"]
        AG["auth-guard.ts (仅依赖 SessionStorePort + AuthIdentityPort)"]
    end

    subgraph Modules["apps/api/src/modules/ (按业务域纵切)"]
        AUTH["auth/ (merchant-auth, admin-auth)"]
        TENANT["tenant/ (admin-tenant + TenantQueryPort + TenantProvisioningPort)"]
        STORE["store/ (merchant-store)"]
        TEAM["team/ (merchant-team, public-invite + TeamStoreLinkPort)"]
        KYB["kyb/ (merchant-kyb)"]
        OV["platform-overview/ (admin-overview)"]
        CREDIT["credit/ (CreditQueryPort 新增批量余额查询)"]
    end

    subgraph Infra["apps/api/src/infra/"]
        PWD["security/password.ts"]
        AID["auth-identity.ts"]
        SESS["session.store.ts"]
    end

    M --> AG
    A --> AG
    P --> TEAM
    AG --> AUTH
    AG --> TENANT
    AG --> STORE
    AG --> TEAM
    AG --> KYB
    AG --> OV

    AG --> SESS
    AG --> AID
    AUTH --> TENANT
    AUTH --> PWD
    AUTH --> SESS
    TENANT --> CREDIT
    TENANT --> SESS
    STORE --> TENANT
    STORE --> TEAM
    STORE --> SESS
    TEAM --> TENANT
    TEAM --> PWD
    TEAM --> SESS
    OV --> TENANT
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 确认状态 | 详情 |
|---|---|---|---|---|
| **不建 `modules/common/`** | 避免出现 `misc/` 式大杂烩模块；横切工具入 `infra/`，首页聚合独立为 `platform-overview/`，KYB 门禁归入 `kyb/` | 多出一个轻量 `platform-overview/` 目录（仅 1 个路由文件） | 已确认 | [2.3.5](#235-platform-overview-与-kyb-模块) |
| **清理 `modules/billing/` 与 `web-admin` `/billing` 页** | 移除占位接口与内存态 `rate-cards`，管理端 `/billing` 回归 `ComingSoonState`，避免后续计费 Feature 背负过渡债；保留 `packages/billing/` 共享内核 | 需同步调整 `web-admin` `routes.tsx`/`App.test.tsx` 与 `verify-admin-ui.mjs` | 已确认 | [2.3.6](#236-billing-清理与管理端前端对齐) |
| **`auth` 与 `tenant` 职责切分** | `auth` 仅管理凭证、短信校验、Session 签发/强踢及 `AuthIdentityPort`；`tenant` 统一管理租户注册创建、配额、状态与风控冻结 | 注册时 `auth.service` 通过 `TenantProvisioningPort` 委托 `tenant` 原子建租户+总店+主理人 | 已确认 | [2.3.1](#231-tenant-模块新建) |
| **`store` / `team` 单向依赖与原子事务** | `team` 单向依赖 `StoreQueryPort`；`store` 仅声明依赖倒置端口 `StoreMemberPort`（由 `app.ts` 注入 `team` 实现），不直接 import `team`。原子写链路通过可透传事务句柄 `tx` 复用同一 PG 事务与行锁，避免跨事务竞态 | `tx` 作为可选透传上下文参数出现在端口方法中 | 已评审采纳 | [2.3.3](#233-store-与-team-模块重构) |
| **`tenant.repository` 移除 `creditBuckets` 直查** | 由 `CreditQueryPort.getBalancesByTenantIds` 批量提供积分余额，`tenant` 仅保留 `tenants` 本体及暂未独立成域的 `telecomLedger` 余额读取 | `credit` 模块新增 1 个只读批量查询方法 | 已评审采纳 | [2.3.4](#234-credit-只读端口增强与-db-仓库清理) |
| **`InMemoryDatabaseState` 种子辅助下沉** | 将原混装在 `auth.store.ts` 内的 `seedTenant`/`seedStore`/`setTenantStatus` 等测试辅助按需保留 `seedUser`/`setUserStatus` 在 `auth.in-memory.store.ts`，租户/门店种子下沉 `infra/in-memory-db.ts` 并同步更新测试 | `api.test.ts` 与 `feature-996.test.ts` 同步改用 `infra/in-memory-db` 种子工具 | 已评审采纳 | [2.3.2](#232-auth-模块与基础设施解耦) |

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构与数据库边界

- **零 DDL 变更**：本次不新增或修改任何数据库表、索引与 RLS 策略。
- **Repository 边界收口（`packages/db`）**：
  - `tenantRepository.getLedgerBalances` 与 `listTenantStats` 移除对 `creditBuckets` 的直接查询与 `schema/credit.js` 导入，仅返回 `ownerMobile`、`storeCount`、`memberCount` 与暂未成域的 `telecomMicros`；`creditPoints` 统一由 `CreditQueryPort` 在应用层聚合。

#### 2.1.2 跨域接口与路径变更矩阵

| 变更类型 | 原路径 / 归属 | 新路径 / 归属 | 说明 |
|---|---|---|---|
| **迁移+改路径** | `POST /api/v1/admin/users/:userId/kick`（`auth.routes.ts`） | `POST /api/v1/admin/auth/users/:userId/kick`（`auth/admin-auth.routes.ts`） | 归拢至管理端 `auth` 前缀 |
| **迁移+改路径** | `POST /api/v1/admin/tenants/:tenantId/kick`（`auth.routes.ts`） | `POST /api/v1/admin/auth/tenants/:tenantId/kick`（`auth/admin-auth.routes.ts`） | 归拢至管理端 `auth` 前缀 |
| **迁移+改路径** | `POST /api/v1/merchant/reach/access-check`（`auth.routes.ts`） | `GET /api/v1/merchant/kyb/verification-check`（`kyb/merchant-kyb.routes.ts`） | 挂载 `requireMerchantAuth({ requireKyb: true })`，返回 `{ verified: true }` |
| **迁移（路径不变）** | `/api/v1/admin/tenants/*`（`admin/admin-tenant.routes.ts`） | `/api/v1/admin/tenants/*`（`tenant/admin-tenant.routes.ts`） | 归位 `tenant` 域 |
| **迁移（路径不变）** | `/api/v1/admin/overview`（`admin/admin-ops.routes.ts`） | `/api/v1/admin/overview`（`platform-overview/admin-overview.routes.ts`） | 独立驾驶舱聚合域 |
| **直接删除** | `GET /api/v1/public/billing/plans`<br/>`POST /api/v1/public/billing/proration-preview` | 删除 | 交由后续计费 Feature 规划 |
| **直接删除** | `GET /api/v1/admin/pricing/rate-cards`<br/>`PATCH /api/v1/admin/pricing/rate-cards/:meterKey` | 删除 | 交由后续计费 Feature 规划 |

### 2.3 分模块详细设计

#### 2.3.1 `tenant` 模块（新建：`apps/api/src/modules/tenant/`）

- `domain/tenant.types.ts`：定义 `TenantEntity`、`AdminTenantSummaryDto`、`AdminTenantDetailDto`、`TenantListFilter`、`TenantFreezeResult`。
- `domain/tenant.rules.ts`：纯函数格式化行业标签（`formatIndustryLabel`）、组装详情与摘要 DTO。
- `tenant-query.port.ts`：定义并导出：
  - `TenantQueryPort`：`getTenantQuota(tenantId)`、`getTenantBasic(tenantId)`、`countActiveTenants()`；
  - `TenantProvisioningPort`：`existsTenantByName(companyName)`、`provisionMerchantTenant(input)`（供 `auth.service.registerMerchant` 调用）。
- `tenant.store.ts` & `tenant.in-memory.store.ts`：实现租户列表筛选、详情基础数据（门店/成员/配额/通讯余额）、冻结/解冻写审计、活跃租户计数及商家注册原子初始化。
- `tenant.service.ts`：注入 `tenantStore`、`creditQueryPort`、`sessionStore`、`logger`。在 `listTenants` 与 `getTenantDetail` 中通过 `creditQueryPort` 聚合算力积分余额；在 `freezeTenant` 中强踢受影响租户全员会话。
- `admin-tenant.routes.ts`：注册 `/tenants`、`/tenants/:tenantId`、`/tenants/:tenantId/freeze`、`/tenants/:tenantId/unfreeze`。

#### 2.3.2 `auth` 模块与基础设施解耦

- `infra/security/password.ts`：承接原 `modules/auth/password.ts` 的 `hashPassword`、`verifyPassword`、`isStrongPassword`、`generateReadableInitialPassword`。
- `infra/auth-identity.ts`：定义 `AuthIdentityUser`、`AuthIdentityTenant`、`AuthIdentityStore`、`AuthIdentityPort` 与纯函数 `resolveOwnerActiveStoreId`，使 `plugins/auth-guard.ts` 与 `modules/auth/` 均仅单向依赖 `infra/`。
- `modules/auth/` 拆分：
  - `domain/auth.types.ts` & `domain/auth.rules.ts`：会话载荷构造（`buildMerchantPayload`、`buildAdminPayload`）、门店访问过滤与冻结校验；
  - `auth.store.ts`（PG）& `auth.in-memory.store.ts`（InMemory）：仅操作账号凭证、密码更新、平台级管理员查询与会话强踢审计；
  - `auth.service.ts`：聚焦双端登录/登出、短信验证码发送与校验、自助注册编排（通过 `TenantProvisioningPort` 建租户）、找回密码、管理员强踢会话；
  - `merchant-auth.routes.ts`：仅包含 `/auth/sms/send`、`/auth/register`、`/auth/login/password`、`/auth/login/sms`、`/auth/password/reset`、`/auth/me`、`/auth/logout`；
  - `admin-auth.routes.ts`：包含 `/auth/login`、`/auth/me`、`/auth/logout`、`/auth/users/:userId/kick`、`/auth/tenants/:tenantId/kick`。

#### 2.3.3 `store` 与 `team` 模块重构（严格 DAG 单向依赖 + 原子事务保真）

- **`modules/store/`**：
  - 拆分为 `domain/store.types.ts`、`store-query.port.ts`（导出 `StoreQueryPort` 与 `StoreMemberPort` 依赖倒置契约）、`store.store.ts`、`store.in-memory.store.ts`、`store.service.ts`、`merchant-store.routes.ts`；
  - `store` 不导入 `modules/team/` 任何文件；通过 `TenantQueryPort` 读取配额快照（支持透传 `TenantTx` 在同一事务中加行锁），通过 `StoreMemberPort`（在 `app.ts` 注入 `teamQueryPort` 实现，同样支持透传 `TenantTx`）校验删除门店无绑定成员、冻结门店获取待踢员工 ID、删店回退主理人默认门店。
- **`modules/team/`**：
  - 拆分为 `domain/team.types.ts`、`domain/team.rules.ts`、`team-member.store.ts`、`team-invite.store.ts`、`team-member.in-memory.store.ts`、`team-invite.in-memory.store.ts`、`team-query.port.ts`（实现 `StoreMemberPort`）、`team.service.ts`、`invite.service.ts`、`merchant-team.routes.ts`、`public-invite.routes.ts`；
  - `team` 仅单向依赖 `StoreQueryPort` 与 `TenantQueryPort`，密码生成与哈希从 `../../infra/security/password.js` 导入，彻底切断 `team -> auth` 依赖。

#### 2.3.4 `credit` 只读端口增强与 DB 仓库清理

- [credit-query.port.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/credit/credit-query.port.ts) 新增 `getBalancesByTenantIds(tenantIds: readonly TenantId[]): Promise<Map<TenantId, number>>`；
- `credit.store.ts` 与 `credit.in-memory.store.ts` 分别实现按 `tenantIds` 批量汇总未过期活跃桶 `remainingPoints`；
- [tenant.repository.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/repositories/tenant.repository.ts) 移除 `creditBuckets` 导入与积分查询，不再触碰积分领域表。

#### 2.3.5 `platform-overview` 与 `kyb` 模块

- `modules/platform-overview/admin-overview.routes.ts`：注册 `GET /overview`（挂入 `/api/v1/admin`），仅注入 `tenantQueryPort: TenantQueryPort` 与 `guards: AuthGuards`。
- `modules/kyb/merchant-kyb.routes.ts`：替换原 `kyb.routes.ts`，在 `/kyb/submit`、`/kyb/status` 之外新增 `GET /kyb/verification-check`（`requireMerchantAuth({ requireKyb: true })`）。

#### 2.3.6 `billing` 清理与管理端前端对齐

- 删除 `apps/api/src/modules/billing/` 与 `apps/api/src/modules/admin/`；
- `apps/web-admin`：删除 [BillingPage.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/BillingPage.tsx)，移除 [App.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/App.tsx) 中 `/billing` 专属路由并在 [routes.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/router/routes.tsx) 移除 `implemented: true`（自动走 `AdminComingSoonPage`）；更新 [api-client.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/api-client.ts) 的 `kickTenant` 路径至 `/api/v1/admin/auth/tenants/${tenantId}/kick`；更新 [App.test.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/App.test.tsx) 与 [verify-admin-ui.mjs](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/scripts/verify-admin-ui.mjs)；
- `apps/web-merchant`：将 [api-client.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/api-client.ts) 中的 `checkReachAccess` 更新为 `checkKybVerification()`（调用 `GET /api/v1/merchant/kyb/verification-check`）。

### 2.4 供评审的代码设计（for review check）

#### A. `infra/auth-identity.ts`（拟议代码，解除 `plugins -> modules/auth` 反向依赖）

```ts
// apps/api/src/infra/auth-identity.ts (拟议代码)
import type { StoreId, StoreStatus, TenantId, TenantStatus, UserId, UserRole, UserStatus } from '@lingshu/shared';

export interface AuthIdentityUser {
  readonly id: UserId;
  readonly tenantId: TenantId;
  readonly storeId: StoreId | null;
  readonly mobile: string;
  readonly displayName: string;
  readonly passwordHash: string;
  readonly role: UserRole;
  readonly status: UserStatus;
  readonly createdAt: Date;
}

export interface AuthIdentityTenant {
  readonly id: TenantId;
  readonly name: string;
  readonly industry: string;
  readonly status: TenantStatus;
  readonly isFrozen: boolean;
  readonly frozenAt: Date | null;
  readonly frozenReason: string | null;
  readonly entitlementsSnapshot: Record<string, unknown>;
  readonly createdAt: Date;
}

export interface AuthIdentityStore {
  readonly id: StoreId;
  readonly tenantId: TenantId;
  readonly name: string;
  readonly city: string;
  readonly address: string;
  readonly status: StoreStatus;
  readonly deletedAt: Date | null;
  readonly createdAt: Date;
}

export interface AuthIdentityLookup {
  readonly user: AuthIdentityUser;
  readonly tenant: AuthIdentityTenant | null;
  readonly boundStore: AuthIdentityStore | null;
}

export interface AuthIdentityPort {
  getUserAndTenant(tenantId: TenantId, userId: UserId): Promise<AuthIdentityLookup | null>;
  listActiveStores(tenantId: TenantId): Promise<AuthIdentityStore[]>;
  findUserByIdPlatform(userId: UserId): Promise<AuthIdentityUser | null>;
}

/** tenant_owner 解析活跃门店上下文，优先保留仍活跃的首选或绑定门店，否则回退首家营业门店 */
export function resolveOwnerActiveStoreId(
  user: Pick<AuthIdentityUser, 'storeId'>,
  activeStores: readonly { id: StoreId }[],
  preferredStoreId?: StoreId,
): StoreId | undefined {
  if (preferredStoreId && activeStores.some((s) => s.id === preferredStoreId)) return preferredStoreId;
  if (user.storeId && activeStores.some((s) => s.id === user.storeId)) return user.storeId;
  return activeStores[0]?.id;
}
```

#### B. `modules/tenant/tenant-query.port.ts` & `tenant.service.ts` 积分聚合（拟议代码）

```ts
// apps/api/src/modules/tenant/tenant-query.port.ts (拟议代码)
export interface TenantQueryPort {
  getTenantQuota(tenantId: TenantId): Promise<{ tenantName: string; quota: ResolvedTenantQuota }>;
  countActiveTenants(): Promise<number>;
}

export interface TenantProvisioningPort {
  existsTenantByName(companyName: string): Promise<boolean>;
  provisionMerchantTenant(input: {
    mobile: string;
    passwordHash: string;
    companyName: string;
    displayName: string;
    industry: TenantIndustry;
    entitlementsSnapshot?: Record<string, unknown>;
  }): Promise<{
    tenant: AuthIdentityTenant;
    store: AuthIdentityStore;
    user: AuthIdentityUser;
  }>;
}
```

#### C. `modules/store/store-query.port.ts` & `modules/team/team-query.port.ts`（依赖倒置，零循环依赖）

```ts
// apps/api/src/modules/store/store-query.port.ts (拟议代码)
export interface StoreMemberPort {
  countNonOwnerByStore(storeId: StoreId, tx?: unknown): Promise<number>;
  listNonOwnerIdsByStore(storeId: StoreId, tx?: unknown): Promise<UserId[]>;
  reassignOwnerStoreIfMatched(deletedStoreId: StoreId, nextStoreId: StoreId | null, tx?: unknown): Promise<void>;
  countStoreMembersMap(tenantId: TenantId, tx?: unknown): Promise<Map<StoreId, { active: number; total: number }>>;
}

export interface StoreQueryPort {
  findActiveStore(tenantId: TenantId, storeId: StoreId, tx?: unknown): Promise<AuthIdentityStore | null>;
  listStoresByTenant(tenantId: TenantId, tx?: unknown): Promise<AuthIdentityStore[]>;
}
```

*注：以上片段为供评审的架构骨架，聚焦模块边界与接口契约；非本轮待审的持久化 SQL 映射与测试辅助代码略去，不作为已运行证据。*

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| `store` 与 `team` 从直接共享 PG 事务拆为 `Port` 调用后，极高并发下配额校验与建店/删店是否仍安全 | 并发请求可能绕过单店/子账号配额或删掉刚绑定员工的门店 | 所有配额与状态敏感操作继续由 `storeService` / `teamService` 在 `deps.lock.withLock(scope: tenant, resource: quota:stores \| quota:team)` 分布式锁保护下执行；且同一 `InMemoryDatabaseState` 保持内存一致性 | 运行 `feature-996.test.ts` 与 `api.test.ts` 全部配额与并发测试 |
| 接口路径调整遗漏前端或测试/脚本引用 | 路由返回 404 或页面测试报错 | 按 `grep` 清单逐一检查并同步 `web-admin`、`web-merchant`、`verify-admin-ui.mjs`、`api.test.ts` | 全仓 `pnpm typecheck && pnpm build && pnpm test` |
| 单文件拆分时遗漏导出的类型或测试 helper（如 `createInMemoryAuthDataStore`） | 测试文件编译失败 | 保留或明确迁移测试工具导出，并在 `app.ts` 组合根统一装配 | `pnpm --filter @lingshu/api typecheck` |

## 4. 兼容性考量

按项目 `01-architecture.md` 第 5 节「首期研发零历史兼容原则」，本次属于全仓一体化重构，**不保留旧路由别名或过渡适配器**：

| 调用方 | 受影响接口 | 同步措施 |
|---|---|---|
| `apps/web-admin` | `/api/v1/admin/tenants/:id/kick`、`/api/v1/admin/pricing/rate-cards*` | `api-client.ts` 切至 `/api/v1/admin/auth/tenants/:id/kick`；`/billing` 切回 `ComingSoonState` |
| `apps/web-merchant` | `/api/v1/merchant/reach/access-check` | `api-client.ts` 切至 `GET /api/v1/merchant/kyb/verification-check` |
| `apps/api/scripts/verify-admin-ui.mjs` | `/pricing/rate-cards` | 移除无效 `rate-cards` 代理路由，仅保留 `/overview` 与 `/tenants` |

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| T1 | 基础设施与 DB 清理 | 新增 `infra/security/password.ts`、`infra/auth-identity.ts`；修改 `plugins/auth-guard.ts`、`packages/db/src/repositories/tenant.repository.ts`、`modules/credit/credit-query.port.ts`、`credit.store.ts`、`credit.in-memory.store.ts` | 无 | `auth-guard` 零反向依赖；`credit` 支持批量只读余额查询；`tenant.repository` 不再查询 `creditBuckets` |
| T2 | `tenant` & `platform-overview` 新建 | 新增 `modules/tenant/*`、`modules/platform-overview/admin-overview.routes.ts`；删除 `modules/admin/` 与 `modules/billing/` | T1 | `tenant` 与 `platform-overview` 职责清晰、单文件 ≤ 300 行 |
| T3 | `auth` & `kyb` 重构 | 重构 `modules/auth/*`（拆 `domain/`、`auth.store.ts`、`auth.in-memory.store.ts`、`merchant-auth.routes.ts`、`admin-auth.routes.ts`，删除旧 `password.ts`、`auth.routes.ts`）；重构 `modules/kyb/merchant-kyb.routes.ts` | T1, T2 | `/admin/auth/*` 与 `/merchant/kyb/verification-check` 就位，单文件 ≤ 300 行 |
| T4 | `store` & `team` 拆细与解耦 | 重构 `modules/store/*` 与 `modules/team/*`（拆 `domain/`、`*.store.ts`、`*.in-memory.store.ts`、`merchant-*.routes.ts`、`public-invite.routes.ts`、`team-query.port.ts`） | T1, T2 | `store` 与 `team` 单向通过 Port 交互，所有文件 ≤ 300 行 |
| T5 | 组合根、前端、脚本与测试对齐 | 修改 `apps/api/src/app.ts`、`scripts/seed-admin.ts`、`scripts/verify-admin-ui.mjs`、`api.test.ts`、`feature-996.test.ts`、`order-center.test.ts`、`apps/web-admin/*`、`apps/web-merchant/src/api-client.ts` | T2, T3, T4 | 全仓 `typecheck`、`build`、`test` 全绿通过 |
