# 租户治理与门店/团队管理 技术方案

> Feature：996 | 有效需求来源：[PRD.md](../spec/PRD.md)（2026-12-02 定稿） | Profile：`standard` | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main@4903605` | 状态：待复评（已按 [design_review.md](../review/design_review.md) 完成 P0/P1 修订）

[返回需求简报](../BRIEF.md)

## 需求依据与验收

本技术方案严格以 [PRD.md](../spec/PRD.md) 为唯一需求与验收真源，完整覆盖：

- **新增功能需求**：FR-01 ~ FR-11（商家端门店管理 CRUD/冻结恢复/删除保护、团队成员直接建号与治理、套餐配额强校验、邀请链接/二维码与员工公开申请及老板审批、管理端租户详情抽屉与风控冻结/解冻）。
- **既有能力变更**：CHG-01（自助注册写入 `KYB_TRIAL` 配额快照）、CHG-02（绑定门店冻结登录/鉴权拦截 + 独立风控冻结只读拦截与全局红条）、CHG-03（管理端 `/tenants` 多条件筛选与轻表格升级）、CHG-04（`invite_join` 短信场景与 `/invite/:token` 公开页）。
- **业务规则与非功能约束**：BR-01 ~ BR-12、NFR-01 ~ NFR-04、COPY-01 ~ COPY-21。
- **验收标准**：AC-01 ~ AC-14（含并发防超发、1 秒内强踢生效、PG16 FORCE RLS 隔离与 `pnpm build && pnpm typecheck && pnpm test && pnpm check:constraints` 全绿）。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

- **核心闭环**：
  1. 商家端 `/settings/stores`：门店列表与配额条、新建/编辑、冻结（强踢绑定员工并拦登录）/恢复（校验配额）/软删除（保护最后 1 家活跃门店与含成员门店），并实时同步左侧 `StoreSwitcher`。
  2. 商家端 `/settings/team` 与公开页 `/invite/:token`：支持「老板直接建号（系统生成 10 位无易混淆字符密码 + 短信下发）」与「邀请链接/二维码 + 员工自助提交 + 老板审批（通过瞬间强校验配额并建号）」双入职路径，以及改角色/换店/停用强踢/启用/重置密码。
  3. 套餐配额强校验底座：在 `@lingshu/billing` 沉淀纯函数配额解析器（紧邻 `PLAN_CATALOG`），以 `tenants.entitlements_snapshot` 为配额快照源（新注册默认写入 `KYB_TRIAL`，历史空快照兜底 `KYB_TRIAL`），通过分布式锁 + DB 行锁彻底杜绝并发超发。
  4. 管理端 `/tenants`：多条件组合筛选、右侧详情抽屉（只读门店/成员/配额/双账本）、独立风控冻结/解冻（不改 `tenants.status`、同事务写 `audit_logs`、冻结即强踢全租户在线会话）。
- **领域边界与 MVP 复用原则**：
  - **严格贴合既有两级领域模型（Tenant → Store → Team/User）**：不引入 `Org` 等衍生概念，后端按业务域纵切为 `modules/auth`、`modules/store`、`modules/team`、`modules/kyb`、`modules/billing`、`modules/admin`，跨模块基础设施（`session.store.ts`、`sms.port.ts`、`sms.service.ts`、`in-memory-db.ts`）统一收口至 `apps/api/src/infra/`，并顺手拆净并删除无业务含义的存量 `modules/m1/` 目录。
  - **三域显式入口与 Path 物理隔离**：`apps/api/src/app.ts` 按 Fastify `prefix` 物理分入口挂载：商家端 `/api/v1/merchant/*`、管理端 `/api/v1/admin/*`、公开免登录 `/api/v1/public/*`，前后端与测试同仓同步切换，不保留过渡兼容旧路径。
  - **100% 复用 997/998 底座**：复用 `withTenantTransaction` / `withPlatformAdminTransaction`、`DistributedLockPort`、`SessionStorePort`、`SmsService`、`AuthLayout`、`SettingsLayout` 及 `@lingshu/ui` 全套飞书轻组件；无 PG 内存态单测统一共享同一份 `InMemoryDatabaseState`。
  - **不做范围**：不含 KYB/套餐支付结算（仅跳转 `/settings/billing`）、不含单手机号跨多租户、不含管理端代建租户/平台管理员 CRUD、不含 `/stores-users` 跨租户检索页。
  - **零新增后台定时任务**：邀请过期由 `expires_at <= NOW()` 动态计算。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph FE["前端双端（React 19 + @lingshu/ui）"]
        WM["web-merchant<br/>/settings/stores · /settings/team · /invite/:token"]
        WA["web-admin<br/>/tenants（筛选 + 详情 Drawer + 冻结/解冻 Modal）"]
    end

    subgraph API["apps/api（Fastify Composition Root）"]
        GUARD["auth-guard.ts<br/>门店冻结拦截 + 独立风控只读拦截"]
        AUTH["modules/auth<br/>注册快照 · 登录拦截 · invite_join 短信 · 随机密码"]
        STORE["modules/store（新增）<br/>门店 CRUD · 冻结强踢 · 最后活跃门店保护"]
        TEAM["modules/team（新增）<br/>成员直接建号/治理 · 邀请链接 · 审批入职"]
        ADM["modules/admin（新增）<br/>租户筛选/详情 · 独立风控冻结/解冻 · 审计"]
    end

    subgraph SHARED["领域共享包"]
        BILL["@lingshu/billing<br/>PLAN_CATALOG + resolveTenantQuota"]
    end

    subgraph INFRA["数据与基础设施"]
        PG["PostgreSQL 16（FORCE RLS）<br/>tenants(+is_frozen) · stores · users<br/>team_invites · team_join_requests · audit_logs"]
        REDIS["Redis 7<br/>SessionStore（强踢）· DistributedLock · Sms限流"]
        SMS["SmsProviderPort<br/>验证码 + 通知短信"]
    end

    WM -->|Cookie / X-Store-Id| GUARD
    WM -->|Public /api/v1/public/invites| TEAM
    WA -->|Admin Cookie| GUARD
    GUARD --> AUTH
    GUARD --> STORE
    GUARD --> TEAM
    GUARD --> ADM
    AUTH --> BILL
    STORE --> BILL
    TEAM --> BILL
    ADM --> BILL
    AUTH --> PG
    STORE --> PG
    TEAM --> PG
    ADM --> PG
    AUTH --> REDIS
    STORE --> REDIS
    TEAM --> REDIS
    ADM --> REDIS
    AUTH --> SMS
    TEAM --> SMS
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
| ---- | ---------- | ---------- | ------------------- | ---- |
| **D1：租户风控冻结与业务状态解耦** | 在 `tenants` 新增 `is_frozen`、`frozen_at`、`frozen_reason`，鉴权写拦截同时判断 `is_frozen \|\| status === 'FROZEN_READONLY'`，解冻只清风控字段、零触碰 `status`。 | 需 1 次向后兼容加列迁移；避免复用 `FROZEN_READONLY` 造成解冻回推错乱或与订阅状态机冲突。 | 已确认（PRD BR-07） | [CODE_DESIGN 模块 1](CODE_DESIGN.md#模块-1数据库迁移部分唯一索引与-force-rls) |
| **D2：按现有领域拆分 `store` / `team` / `admin` 模块** | 彻底取消 `Org` 衍生概念；`modules/store`、`modules/team`、`modules/admin` 各自内聚且数据端口隔离，配额纯函数放回 `@lingshu/billing` 紧邻 `PLAN_CATALOG`；无 PG 单测通过单一 `InMemoryDatabaseState` 共享内存数据。 | 多 2 个轻薄文件目录，但彻底消除领域术语歧义、胖接口耦合与内存单测数据割裂（P0-2 / P1-1）。 | 已确认（负责人选定方案 A） | [CODE_DESIGN 模块 4](CODE_DESIGN.md#模块-4门店管理服务modulesstore与内存态共享状态p0-1--p0-2-修复) |
| **D3：配额并发防超发双保险** | 采用「Redis `DistributedLockPort`（租户级资源锁）+ PG 事务内 `SELECT tenants FOR UPDATE`」串行计数与落库，同时兼容无 Redis 的单测/PG 并发场景。 | 单租户组织变更串行化，无性能瓶颈。 | 评审认可 | [CODE_DESIGN 模块 4/5](CODE_DESIGN.md#模块-5团队成员与邀请审批服务modulesteam--公开窄事务) |
| **D4：默认总店与 `tenant_owner.store_id` 解绑处理** | 删除门店校验「关联成员数」仅计非老板子账号；若被删门店为 `tenant_owner.store_id`，同事务切至剩余首家活跃门店；鉴权与 `/auth/me` 对老板的默认门店做 `activeStores` 合法性校验回退（修复 P0-1）。 | 避免注册绑定的默认总店被永久锁死无法删除，且防止冻结/删除后残留失效 `currentStoreId`。 | 已纳入修订（P0-1） | [CODE_DESIGN 模块 3/4](CODE_DESIGN.md#模块-3鉴权守卫登录门店冻结拦截总店回退与安全随机密码) |
| **D5：邀请申请部分唯一索引 + 过期动态计算** | `team_join_requests` 建 `UNIQUE (tenant_id, mobile) WHERE status = 'PENDING'`；`team_invites` 仅持久化 `ACTIVE/REVOKED`，过期由 `expires_at <= NOW()` 动态计算。 | 零后台定时任务；被拒手机号可立即重新申请。 | 评审认可 | [CODE_DESIGN 模块 1](CODE_DESIGN.md#模块-1数据库迁移部分唯一索引与-force-rls) |
| **D6：通知短信置于事务提交后 + 失败降级** | `SmsProviderPort` 扩展 `sendNotification`，置于 DB 事务提交后调用；失败返回 `smsSent: false`（不回滚账号、不泄露明文），引导主理人点「重置密码」重发。 | 避免外部短信网关超时拖死数据库行锁。 | 评审认可 | [CODE_DESIGN 模块 5](CODE_DESIGN.md#模块-5团队成员与邀请审批服务modulesteam--公开窄事务) |
| **D7：三域显式入口前缀 + 目录治理（零兼容债）** | `app.ts` 按 Fastify `prefix` 物理分入口挂载 `/api/v1/merchant/*`、`/api/v1/admin/*`、`/api/v1/public/*`，前后端同仓直切不留旧路径；跨模块 `session`/`sms`/`in-memory-db` 抽离至 `apps/api/src/infra/`；拆净并删除 `modules/m1/`；`web-merchant` 新增轻量 `qrcode`。 | 网关层一条前缀规则即可物理隔离双端，彻底消除早期过渡路径与 `m1` 杂物袋技术债。 | 已确认（负责人明确拍板） | §2.1.3 / §4 |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

新增迁移脚本 `packages/db/migrations/0004_tenant_freeze_and_team_invites.sql`，同步更新 `packages/db/src/schema/tenant.ts`（零物理外键、所有逻辑外键建索引、全中文 `COMMENT`、新表强制 `FORCE RLS`）：

1. **`tenants` 表增量字段**：
   - `is_frozen BOOLEAN NOT NULL DEFAULT FALSE`（建索引 `idx_tenants_is_frozen`）
   - `frozen_at TIMESTAMPTZ`
   - `frozen_reason TEXT`
2. **新增 `team_invites` 表**：
   - 字段：`id (inv_)`、`tenant_id`、`store_id`、`role`、`token`（256-bit `base64url`，`UNIQUE uq_team_invites_token`）、`status ('ACTIVE'|'REVOKED')`、`expires_at`、`created_by`、`revoked_at`、`created_at`、`updated_at`。
   - 索引：`uq_team_invites_token (token)`、`idx_team_invites_tenant_created (tenant_id, created_at)`、`idx_team_invites_tenant_store (tenant_id, store_id)`。
3. **新增 `team_join_requests` 表**：
   - 字段：`id (req_)`、`tenant_id`、`invite_id`、`store_id`、`role`、`mobile`、`display_name`、`password_hash`、`status ('PENDING'|'APPROVED'|'REJECTED')`、`reject_reason`、`reviewed_by`、`reviewed_at`、`created_user_id`、`created_at`、`updated_at`。
   - 索引：`uq_join_req_tenant_mobile_pending (tenant_id, mobile) WHERE status = 'PENDING'`、`idx_join_req_tenant_status (tenant_id, status, created_at)`、`idx_join_req_invite_id (invite_id)`。
4. **共享枚举与 ID（`@lingshu/shared`）**：
   - `SMS_SCENES` 增加 `'invite_join'`；新增 `TEAM_INVITE_STATUSES`、`TEAM_JOIN_REQUEST_STATUSES`、`MERCHANT_SUB_ROLES`、`USER_ROLE_LABELS`。
   - `ids.ts` 新增 `TeamInviteId`（`inv_`）、`TeamJoinRequestId`（`req_`）及 `IdFactory` / Zod Schema。
   - `errors.ts` 新增 6 个 `ErrorCode`（`QUOTA_EXCEEDED`、`LAST_ACTIVE_STORE_PROTECTED`、`STORE_HAS_MEMBERS`、`STORE_FROZEN`、`INVITE_INVALID_OR_EXPIRED`、`JOIN_REQUEST_DUPLICATE`）、1 个 `ErrorAction`（`UPGRADE_PLAN`）及公开 `meta?: Record<string, unknown>`。

#### 2.1.2 数据流设计

1. **门店冻结与员工拦截链路**：
   - `tenant_owner` 调用 `POST /api/v1/stores/:storeId/freeze` → `quota:stores` 锁 + 行锁校验 `activeStoreCount > 1` → 更新 `stores.status = 'FROZEN'` → 提交后强踢绑定该店的非老板员工 Redis 会话；
   - 绑定该店的员工重登（密码/短信）或带旧 Cookie 请求 → `findUserByMobile` / `findUserWithTenant` 左连 `stores` 发现 `boundStore.status === 'FROZEN'` → 拦截返回 `403 STORE_FROZEN`（COPY-06）。
2. **受邀加入与老板审批链路**：
   - 员工访问 `/invite/:token` → `GET /api/v1/public/invites/:token` 走受控窄事务校验链接未撤销、未过期、租户未冻结/未归档、门店 `ACTIVE`；
   - 发码 `POST /api/v1/auth/sms/send`（`scene: 'invite_join'`）→ 先查 `users.mobile` 不存在（已存在直接 409）→ 走 997 同等限流；
   - 提交 `POST /api/v1/public/invites/:token/join-requests` → 消费验证码 → `hashPassword` → 写入 `team_join_requests(PENDING)`（**不占配额**）；
   - 老板审批 `POST /api/v1/team/join-requests/:requestId/approve` → `quota:team` 锁 + 行锁校验申请仍为 `PENDING`、手机号全局唯一、目标门店 `ACTIVE`、`activeSubAccountCount < maxSubAccounts` → 同事务写 `users(ACTIVE)`（复用 `password_hash`）并更新申请为 `APPROVED` → 提交后发送审核通过短信。
3. **管理端风控冻结与无损解冻链路**：
   - `POST /api/v1/admin/tenants/:tenantId/freeze` → `withPlatformAdminTransaction` 校验非 `tn_platform` 且非 `ARCHIVED` 且未冻结 → 同事务更新 `is_frozen=TRUE, frozen_at=NOW(), frozen_reason=reason`（**不改 `status`**）+ 写入 `audit_logs(action='tenant.freeze')` → 提交后强踢全租户在线会话；
   - 商家成员重登 → `GET /api/v1/auth/me` 返回 `tenant.isFrozen: true, frozenReason` → 前端常驻不可关闭浅红 `TopBanner`，后端所有 `isWriteAction: true` 接口拦截 `403 TENANT_FROZEN_READONLY`。

#### 2.1.3 接口设计

> 所有接口统一使用 `ApiResult.ok()` / `ApiResult.fail()` 封装；`write=true` 表示在 `requireMerchantAuth` 开启 `isWriteAction: true`。`app.ts` 通过 Fastify `prefix` 物理划分为三域入口：`/api/v1/merchant`（商家端）、`/api/v1/admin`（管理端）、`/api/v1/public`（公开免登录）。

##### A. 商家端门店管理接口（`/api/v1/merchant/stores*`）

| 方法与路径 | 鉴权与权限 | 请求体 / 查询参数 | 成功响应（`data`） | 关键错误码 |
| --- | --- | --- | --- | --- |
| `GET /api/v1/merchant/stores` | `store.manage`（路由级声明） | 无 | `{ items: StoreManageItem[], quota: StoreQuotaSummary }`（含 `ACTIVE`/`FROZEN`、每店 `activeMemberCount`/`totalMemberCount`/`isPrimary`） | 401, 403 |
| `POST /api/v1/merchant/stores` | `store.manage`, `write=true` | `{ name(2~40), city?(0~30), address?(0~120) }` | `201` `{ store }` | 403 `QUOTA_EXCEEDED`(`UPGRADE_PLAN`), 403 `TENANT_FROZEN_READONLY`, 422 |
| `PATCH /api/v1/merchant/stores/:storeId` | `store.manage`, `write=true` | `{ name(2~40), city?(0~30), address?(0~120) }` | `200` `{ store }` | 403, 404, 422 |
| `POST /api/v1/merchant/stores/:storeId/freeze` | `store.manage`, `write=true` | 无 | `200` `{ store, revokedSessions }` | 403, 404, 409 `LAST_ACTIVE_STORE_PROTECTED` |
| `POST /api/v1/merchant/stores/:storeId/restore` | `store.manage`, `write=true` | 无 | `200` `{ store }` | 403 `QUOTA_EXCEEDED`(`UPGRADE_PLAN`), 404 |
| `DELETE /api/v1/merchant/stores/:storeId` | `store.manage`, `write=true` | 无 | `200` `{ deleted: true, storeId }` | 403, 404, 409 `LAST_ACTIVE_STORE_PROTECTED` / `STORE_HAS_MEMBERS` |

##### B. 商家端团队成员、邀请与公开申请接口（`/api/v1/merchant/team/*` 与 `/api/v1/public/invites/*`）

| 方法与路径 | 鉴权与权限 | 请求体 / 查询参数 | 成功响应（`data`） | 关键错误码 |
| --- | --- | --- | --- | --- |
| `GET /api/v1/merchant/team/members` | `team.manage` | `?keyword=&role=&status=&storeId=` | `{ items: TeamMemberDto[], quota: SubAccountQuotaSummary, pendingJoinRequestCount }`（手机号脱敏） | 401, 403 |
| `POST /api/v1/merchant/team/members` | `team.manage`, `write=true` | `{ mobile, displayName(2~20), role('store_manager'\|'store_operator'), storeId }` | `201` `{ member, smsSent }`（绝不返回密码） | 403 `QUOTA_EXCEEDED`, 409 `RESOURCE_CONFLICT`, 422 |
| `PATCH /api/v1/merchant/team/members/:userId` | `team.manage`, `write=true` | `{ displayName?, role?, storeId? }` | `200` `{ member, revokedSessions }` | 403 `AUTH_FORBIDDEN`（操作老板）, 404, 422 |
| `POST /api/v1/merchant/team/members/:userId/disable` | `team.manage`, `write=true` | 无 | `200` `{ member, revokedSessions }` | 403 `AUTH_FORBIDDEN`, 404 |
| `POST /api/v1/merchant/team/members/:userId/enable` | `team.manage`, `write=true` | 无 | `200` `{ member }` | 403 `QUOTA_EXCEEDED` / `AUTH_FORBIDDEN`, 409 `RESOURCE_CONFLICT`（原门店已冻结提示先换店，P1-4） |
| `POST /api/v1/merchant/team/members/:userId/reset-password` | `team.manage`, `write=true` | 无 | `200` `{ userId, smsSent, revokedSessions }`（绝不返回密码） | 403 `AUTH_FORBIDDEN`, 404 |
| `GET /api/v1/merchant/team/invites` | `team.manage` | 无 | `{ items: TeamInviteDto[] }`（含动态状态 `ACTIVE`/`REVOKED`/`EXPIRED` 与申请人数） | 401, 403 |
| `POST /api/v1/merchant/team/invites` | `team.manage`, `write=true` | `{ role, storeId, expiresInHours?(24\|168\|720) }` | `201` `{ invite, invitePath: '/invite/:token' }` | 403, 422（门店非 ACTIVE） |
| `POST /api/v1/merchant/team/invites/:inviteId/revoke` | `team.manage`, `write=true` | 无 | `200` `{ invite }` | 403, 404 |
| `GET /api/v1/merchant/team/join-requests` | `team.manage` | `?status=PENDING\|ALL` | `{ items: TeamJoinRequestDto[], pendingCount }`（手机号脱敏） | 401, 403 |
| `POST /api/v1/merchant/team/join-requests/:requestId/approve` | `team.manage`, `write=true` | `{ role?, storeId? }`（可选微调） | `200` `{ member, smsSent }` | 403 `QUOTA_EXCEEDED`, 404, 409 `RESOURCE_CONFLICT` |
| `POST /api/v1/merchant/team/join-requests/:requestId/reject` | `team.manage`, `write=true` | `{ rejectReason?(0~100) }` | `200` `{ request }` | 403, 404, 409 |
| `GET /api/v1/public/invites/:token` | 公开免登录 | 路径参数 `token` | `200` `{ tenantName, storeName, role, roleLabel, expiresAt }` | 410 `INVITE_INVALID_OR_EXPIRED` |
| `POST /api/v1/public/invites/:token/join-requests` | 公开免登录 | `{ mobile, code, displayName(2~20), password(8~32) }` | `201` `{ requestId, status: 'PENDING' }` | 409 `RESOURCE_CONFLICT` / `JOIN_REQUEST_DUPLICATE`, 410 `INVITE_INVALID_OR_EXPIRED`, 422 `AUTH_SMS_INVALID` |

##### C. 管理端租户治理接口（`/api/v1/admin/tenants*`）

| 方法与路径 | 鉴权与权限 | 请求体 / 查询参数 | 成功响应（`data`） | 关键错误码 |
| --- | --- | --- | --- | --- |
| `GET /api/v1/admin/tenants` | `admin.tenants.manage` | `?page=1&pageSize=20&keyword=&status=&isFrozen=all\|true\|false&industry=` | `PagedResult<AdminTenantSummary>`（新增 `ownerMobile` 脱敏、`isFrozen`、`frozenReason`、`storeCount`、`memberCount`） | 401, 403 |
| `GET /api/v1/admin/tenants/:tenantId` | `admin.tenants.manage` | 路径参数 `tenantId` | `AdminTenantDetail`（基础信息、风控字段、套餐配额与实时用量、双账本余额、门店与脱敏成员只读列表） | 401, 403, 404 |
| `POST /api/v1/admin/tenants/:tenantId/freeze` | `admin.tenants.manage` | `{ reason(2~200) }` | `200` `{ tenantId, status, isFrozen: true, frozenAt, frozenReason, revokedUsers, revokedSessions }` | 403（`tn_platform`）, 404, 409（已冻结或 `ARCHIVED`）, 422 |
| `POST /api/v1/admin/tenants/:tenantId/unfreeze` | `admin.tenants.manage` | `{ reason(2~200) }` | `200` `{ tenantId, status, isFrozen: false, frozenAt: null, frozenReason: null }` | 403, 404, 409（未冻结或 `ARCHIVED`）, 422 |

##### D. 既有接口统一迁入三域前缀与增量变更

- 商家端认证与既有业务统一迁入 `/api/v1/merchant/*`：
  - `POST /api/v1/merchant/auth/sms/send`：`scene` 新增 `'invite_join'`，校验 `users.mobile` 未注册（已注册返回 `409 RESOURCE_CONFLICT` COPY-20）。
  - `POST /api/v1/merchant/auth/register`：建租户时默认写入 `KYB_TRIAL` 配额快照（CHG-01）。
  - `GET /api/v1/merchant/auth/me`：`tenant` 扩展返回 `isFrozen`、`frozenAt`、`frozenReason`、`planCode`、`planName`。
  - `POST /api/v1/merchant/auth/login/password`、`login/sms`、`password/reset`、`logout`，以及 `/api/v1/merchant/kyb/*`、`/api/v1/merchant/reach/access-check`。
- 公开套餐查询迁入 `/api/v1/public/billing/plans` 与 `/api/v1/public/billing/proration-preview`（从原 `m1.routes.ts` 归位至 `modules/billing/billing.routes.ts`）。

### 2.2 配置变更

| 配置项 | 当前用途与来源 | 默认值/缺失行为 | 生效时机 |
| --- | --- | --- | --- |
| `ALIYUN_SMS_NOTIFY_TEMPLATE_CODE_MEMBER_CREATED` | 生产环境阿里云短信：直接建号初始密码通知模板编码（`apps/api/src/config/env.ts`） | 选填；`SMS_PROVIDER=aliyun` 且未配置时启动期打印 `warn` 日志，发送时回退返回 `smsSent: false`，不阻断 `dev`/测试启动 | API 启动期加载 |
| `ALIYUN_SMS_NOTIFY_TEMPLATE_CODE_PASSWORD_RESET` | 生产环境阿里云短信：重置密码通知模板编码 | 同上 | API 启动期加载 |
| `ALIYUN_SMS_NOTIFY_TEMPLATE_CODE_JOIN_APPROVED` | 生产环境阿里云短信：加入申请通过通知模板编码 | 同上 | API 启动期加载 |

### 2.3 分模块详细设计

#### 2.3.1 数据库、共享契约与计费配额（`packages/db`、`packages/shared`、`packages/billing`）

- `packages/billing/src/domain/quota.ts`：提供 `resolveTenantQuota` 与 `buildDefaultTrialEntitlementsSnapshot`，统一消费 `PLAN_CATALOG`。
- `packages/db/migrations/0004_tenant_freeze_and_team_invites.sql` 与 `schema/tenant.ts`：新增 `tenants` 风控字段与 2 张新表 + FORCE RLS。
- Repositories：
  - `store.repository.ts`：`update`、`updateStatus`、`softDelete`、`countActive`、`listWithMemberStats`。
  - `user.repository.ts`：`findUserWithTenant` 左连 `stores` 返 `boundStore`；新增 `createSubAccount`、`updateSubAccount`、`updateStatus`、`countActiveSubAccounts`、`countNonOwnerByStore`、`listNonOwnerIdsByStore`、`reassignOwnerStoreIfMatched`。
  - `tenant.repository.ts`：`findByIdForUpdate`、`listPagedFiltered`、`updateFreezeState`、`getLedgerBalances`。
  - `auth.repository.ts`：`registerMerchantAtomic` 写入 `KYB_TRIAL` 快照；`findUserByMobile` 左连 `stores` 返 `boundStore`。
  - `team-invite.repository.ts`（新增）：租户侧邀请/申请 CRUD + 私有公开窄事务 `withPublicInviteLookupTransaction`（严禁顶层导出）。

#### 2.3.2 API 业务模块与基础设施层（`apps/api`）

- **跨模块基础设施层（新增 `apps/api/src/infra/`）**：将 `session.store.ts`、`sms.port.ts`、`sms.service.ts` 从 `modules/auth/` 抽离至 `infra/`，并新增 `infra/in-memory-db.ts`（无 PG 时由 `app.ts` 创建唯一 `InMemoryDatabaseState` 注入 `auth`/`store`/`team`/`admin` 四个内存态 DataStore）。
- **三域入口装配（`apps/api/src/app.ts`）**：通过 Fastify `app.register(..., { prefix: '/api/v1/merchant' | '/api/v1/admin' | '/api/v1/public' })` 物理隔离路由入口。
- **认证与鉴权加固（`modules/auth/` & `plugins/auth-guard.ts`）**：`password.ts` 新增 `generateReadableInitialPassword(10)`；`auth.service.ts` 与 `auth-guard.ts` 落地绑定门店冻结 403 `STORE_FROZEN`、独立风控冻结写拦截 403 `TENANT_FROZEN_READONLY` 及 `tenant_owner` 默认门店回退（P0-1）；路由拆分为商家端认证与管理端认证注册函数分别挂入对应前缀。
- **门店管理模块（新增 `modules/store/`）**：`store.store.ts`、`store.service.ts`、`store.routes.ts`，注册 `/api/v1/merchant/stores*`（统一返回 `{ items, quota }`）。
- **团队成员与邀请模块（新增 `modules/team/`）**：`team.store.ts`、`team.service.ts`、`invite.service.ts`、`team.routes.ts`，注册 `/api/v1/merchant/team/*` 与公开 `/api/v1/public/invites/*`。
- **管理端与存量 `m1` 清理（新增 `modules/admin/`、`modules/billing/`、`modules/kyb/kyb.routes.ts`，删除 `modules/m1/`）**：原 `m1.routes.ts` 按业务域拆归 `modules/kyb`（`/api/v1/merchant/kyb/*`）、`modules/billing`（`/api/v1/public/billing/*`）与 `modules/admin`（`/api/v1/admin/tenants*`、`pricing/*`、`overview`），彻底删除 `modules/m1/` 目录。

#### 2.3.3 商家端前端（`apps/web-merchant`）

- **会话与全局告警条**：`api-client.ts` 扩展租户字段与 `MerchantApiError.meta`，新增 `merchantStoresApi`、`merchantTeamApi`、`publicInviteApi`；`merchant-session.tsx` 同步风控/套餐字段并联动 `StoreSwitcher`；`MerchantAppShell.tsx` 常驻不可关闭浅红 `TopBanner`（COPY-13）。
- **页面实现**：
  - `pages/StoresSettingsPage.tsx`（`/settings/stores`）：调用 `GET /api/v1/stores`，配额条 + `LightTable` + 480px 新建/编辑 `Drawer` + 冻结/删除/配额超限 `Modal`。
  - `pages/TeamSettingsPage.tsx`（`/settings/team`）：配额条 + `UnderlineTabs`（「成员列表」/「加入申请」角标）+ 添加/编辑 `Drawer` + 520px 邀请 `Drawer`（`qrcode` 生成与下载 PNG）+ 停用/重置密码/审批/配额超限 `Modal`。
  - `pages/InviteJoinPage.tsx`（公开路由 `/invite/:token`，复用 `AuthLayout`）：抬头卡 + 4 字段表单 + 失效态/成功态。

#### 2.3.4 管理端前端（`apps/web-admin`）

- 升级 `api-client.ts` 新增 `adminTenantsApi`；升级 `pages/TenantsPage.tsx`：4 项筛选栏 + 升级轻表格（操作列直出「详情」+「冻结/解冻」，「强制下线」进 `···` 菜单）+ 560px 详情 `Drawer`（4 轻区块）+ 460px 冻结/解冻 `Modal`（必填原因 2~200 字）。

### 2.4 供评审的代码设计（for review check）

核心代码骨架已拆分至同目录代码附录：[CODE_DESIGN.md](CODE_DESIGN.md)。

| 评审模块 | 覆盖文件（拟新增/修改） | 核心评审重点 | 附录直达 |
| --- | --- | --- | --- |
| 模块 1：DB 迁移与 FORCE RLS | `0004_tenant_freeze_and_team_invites.sql`, `schema/tenant.ts` | `is_frozen` 独立字段、部分唯一索引 `WHERE status='PENDING'`、新表 FORCE RLS 与 `lingshu_app` 授权 | [查看代码](CODE_DESIGN.md#模块-1数据库迁移部分唯一索引与-force-rls) |
| 模块 2：共享契约与计费配额 | `shared/errors.ts`, `billing/src/domain/quota.ts` | `AppError.meta` 与 `detail` 隔离、`@lingshu/billing` 配额解析与 `KYB_TRIAL` 兜底 | [查看代码](CODE_DESIGN.md#模块-2共享错误契约扩展与-lingshubilling-配额解析器) |
| 模块 3：鉴权守卫与安全密码 | `auth-guard.ts`, `auth.service.ts`, `password.ts` | 绑定门店冻结 403、独立风控拦截、老板 `currentStoreId` 回退（P0-1）、10 位无易混淆密码 | [查看代码](CODE_DESIGN.md#模块-3鉴权守卫登录门店冻结拦截总店回退与安全随机密码) |
| 模块 4：门店服务与共享内存库 | `modules/store/*`, `modules/shared/in-memory-db.ts` | 并发锁 + 行锁防超发、删除总店排除老板并迁移 `owner.storeId`（P0-1）、共享内存态（P0-2） | [查看代码](CODE_DESIGN.md#模块-4门店管理服务modulesstore与内存态共享状态p0-1--p0-2-修复) |
| 模块 5：团队与邀请审批服务 | `team-invite.repository.ts`, `modules/team/*` | 公开窄事务防枚举、提交不占配额、审批最终一致性、事务后发短信降级 | [查看代码](CODE_DESIGN.md#模块-5团队成员与邀请审批服务modulesteam--公开窄事务) |
| 模块 6：管理端租户治理 | `modules/admin/*` | 独立平台数据端口、严禁改 `tenants.status`、同事务写 `audit_logs`、全租户强踢 | [查看代码](CODE_DESIGN.md#模块-6管理端租户治理服务modulesadmin独立数据端口) |

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
| --- | --- | --- | --- |
| **并发超发门店或子账号**：同一租户毫秒级并发提交新建/审批通过请求 | 突破套餐 `maxStores` / `maxSubAccounts` 上限 | Redis 租户级分布式锁 + PG 事务内 `SELECT tenants FOR UPDATE` 双保险串行化 | PG16 并发集成测试：2 路并发仅 1 路成功、另 1 路返回 403 `QUOTA_EXCEEDED`（AC-02, AC-14） |
| **公开邀请页越权或被撞库枚举**：恶意脚本遍历 `/api/v1/public/invites/:token` | 泄露他租户企业名或消耗短信额度 | `token` 采用 256-bit `crypto.randomBytes(32)`；窄事务仅允许精确 `token` 查询；发码复用 997 60s 冷却 + 日限 + IP 小时限 | 集成测试验证无效 token 返回 410、已注册手机号发码被 409 拦截（AC-12, AC-13） |
| **初始密码明文泄露**：日志、审计或 API 响应误打印随机密码 | 员工账号被越权接管，违反 NFR-03 | 明文仅传入 `SmsProviderPort`，响应体仅返回脱敏成员信息，`dev` 适配器与运行日志严禁打印密码 | 后端单测断言响应体与 logger 调用参数不含密码明文（AC-05, AC-06） |
| **默认总店被冻结/删除后上下文错乱**：`tenant_owner.store_id` 指向已冻结/已删除总店 | 老板无法删总店或页面持续 403 | 删除校验排除 `tenant_owner` 并迁移其 `store_id`；`auth-guard` 与 `/auth/me` 对老板默认门店做 `activeStores` 合法性回退；前端 `getMe()` 不带旧 `X-Store-Id` | 集成测试验证 2 店场景删除默认总店成功且 `/auth/me` 自动切回分店（AC-03, AC-04） |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
| --- | --- | --- | --- |
| **三域 API 前缀切换（`/api/v1/merchant/*`、`/api/v1/admin/*`、`/api/v1/public/*`）** | 当前项目处于同仓研发期（尚未对外发版），前后端与测试同步切至新规范前缀，不保留过渡兼容旧路径。 | 商家端接口由原 `/api/v1/*` 统一迁入 `/api/v1/merchant/*`；`GET /api/v1/merchant/stores` 统一返回 `{ items, quota }`；公开计费接口迁入 `/api/v1/public/billing/*`。 | 同仓同步更新 `apps/api`、`apps/web-merchant` 与全部测试 |
| **历史租户空 `entitlements_snapshot = {}`** | 完全兼容。`resolveTenantQuota` 对空对象或缺失字段统一兜底 `KYB_TRIAL`（`maxStores: 1, maxSubAccounts: 1`）。 | 无。 | 先执行 `pnpm db:migrate`（0004 纯加列 + 建新表，零锁表风险），再发布 API 与 Web 双端 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
| --- | --- | --- | --- | --- |
| **T1：共享契约与计费配额解析器** | 模块 2 / D2 | 修改：`packages/shared/src/enums.ts`、`errors.ts`、`ids.ts`、`result.ts`、`packages/billing/src/index.ts`<br/>新增：`packages/billing/src/domain/quota.ts` | 无 | 新增枚举、Branded ID、6 个错误码、`UPGRADE_PLAN`、`AppError.meta` 与 `resolveTenantQuota`；单测通过 |
| **T2：DB 迁移、Schema 与 Repositories** | 模块 1, 5 / D1, D5 | 新增：`packages/db/migrations/0004_tenant_freeze_and_team_invites.sql`、`packages/db/src/repositories/team-invite.repository.ts`<br/>修改：`packages/db/src/schema/tenant.ts`、`store.repository.ts`、`user.repository.ts`、`tenant.repository.ts`、`auth.repository.ts`、`index.ts` | T1 | `pnpm db:migrate` 幂等通过；新表 FORCE RLS 与部分唯一索引生效；注册写入 `KYB_TRIAL` 快照 |
| **T3：基础设施抽离（`infra/`）、鉴权守卫与三域入口重构** | 模块 3, 4 / D2, D4, D6, D7 | 新增：`apps/api/src/infra/in-memory-db.ts`、`apps/api/src/modules/kyb/kyb.routes.ts`、`apps/api/src/modules/billing/billing.routes.ts`<br/>移动：`session.store.ts`、`sms.port.ts`、`sms.service.ts` 至 `apps/api/src/infra/`<br/>删除：`apps/api/src/modules/m1/`<br/>修改：`env.ts`、`auth-guard.ts`、`password.ts`、`auth.store.ts`、`auth.service.ts`、`auth.routes.ts`、`app.ts` | T1, T2 | `app.ts` 按 `/api/v1/merchant`、`/api/v1/admin`、`/api/v1/public` 分入口挂载；`m1` 彻底清除；绑定门店冻结 403、独立风控拦截、老板总店回退与共享内存态全绿 |
| **T4：门店管理 API（`modules/store`）** | 模块 4 / D2, D3, D4, D7 | 新增：`apps/api/src/modules/store/store.store.ts`、`store.service.ts`、`store.routes.ts`<br/>修改：`apps/api/src/app.ts`、`apps/api/src/api.test.ts` | T2, T3 | 交付 `/api/v1/merchant/stores*`（FR-01~FR-03、FR-06）；含并发防超发、最后活跃门店保护、默认总店删除与强踢测试（AC-01~AC-04） |
| **T5：团队成员与邀请审批 API（`modules/team`）** | 模块 5 / D2, D3, D5, D6 | 新增：`apps/api/src/modules/team/team.store.ts`、`team.service.ts`、`invite.service.ts`、`team.routes.ts`<br/>修改：`apps/api/src/app.ts` | T2, T3 | 交付 `/api/v1/merchant/team/*` 与 `/api/v1/public/invites/*`（FR-04~FR-06、FR-09~FR-11、CHG-04）；含零明文泄露、公开邀请、并发审批测试（AC-05~AC-07, AC-12~AC-14） |
| **T6：管理端租户治理 API（`modules/admin`）** | 模块 6 / D1, D2 | 新增：`apps/api/src/modules/admin/admin-tenant.store.ts`、`admin-tenant.service.ts`、`admin-tenant.routes.ts`、`admin-ops.routes.ts`（承接 `overview`/`pricing`）<br/>修改：`apps/api/src/app.ts` | T2, T3 | 交付 `/api/v1/admin/*`（FR-07、FR-08、CHG-03 及原 `overview`/`pricing`）；同事务写 `audit_logs` + 1 秒内全租户强踢 + 无损解冻测试（AC-08~AC-10） |
| **T7：商家端门店、团队与受邀加入前端** | §2.3.3 / D7 | 新增：`apps/web-merchant/src/pages/StoresSettingsPage.tsx`、`TeamSettingsPage.tsx`、`InviteJoinPage.tsx`<br/>修改：`apps/web-merchant/package.json`（加 `qrcode`）、`api-client.ts`（同步切 `/api/v1/merchant/*`）、`session/merchant-session.tsx`、`layout/MerchantAppShell.tsx`、`App.tsx` | T4, T5 | 完成 UI-01、UI-02、UI-04、UI-05；`StoreSwitcher` 联动、风控红条与二维码下载验证通过 |
| **T8：管理端租户管理页与详情抽屉前端** | §2.3.4 | 修改：`apps/web-admin/src/api-client.ts`、`pages/TenantsPage.tsx` | T6 | 完成 UI-03（4 项筛选、详情 560px 抽屉、冻结/解冻弹窗与 `···` 强踢菜单） |
| **T9：全仓门禁与业务验收** | 全模块 | 补充/更新前后端自动化测试 | T7, T8 | `pnpm build && pnpm typecheck && pnpm test && pnpm check:constraints` 全绿（AC-11） |

> **业务测试计划缺口说明**：Feature 996 新增门店冻结强踢、子账号双入职与管理端风控冻结三条核心端到端链路，建议在复评通过后安排 `my-create-test-plan` 补齐 `TEST_PLAN.md` 覆盖 AC-01 ~ AC-14。
