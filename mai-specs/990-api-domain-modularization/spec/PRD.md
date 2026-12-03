# PRD：API 业务域模块化重构与语义统一

> 状态：已对齐待设计 | 负责人：wangxing

[返回需求简报](../BRIEF.md)

## 1. 背景与目标（Why）

- **背景/痛点**：
  1. `apps/api/src/modules/admin/` 按“管理端（信任域）”而非“业务域”建目录，混装了租户治理（`admin-tenant.*`）、计价倍率内存态配置与驾驶舱概览（`admin-ops.routes.ts`），与后期标杆模块 `order`、`credit` 的「按业务域纵切、域内按端分路由」范式冲突。
  2. `apps/api/src/modules/billing/` 仅保留 `/api/v1/public/billing/plans` 与 `/proration-preview` 两个占位路由，且与 `admin-ops.routes.ts` 中的内存版 `rate-cards` 割裂；后续完整计费订阅将由独立 Feature 统一规划，当前半成品应先清理。
  3. 早期认证与组织域存在职责过载与越界耦合：`tenant` 领域缺位；`tenant.repository.ts` 跨模块直查 `credit_buckets` 表；`auth.routes.ts` 混装双端路由并夹带 `/reach/access-check` 占位接口；管理端强踢接口挂在 `/api/v1/admin/tenants/:id/kick` 与 `/users/:id/kick` 而未归拢到 `/auth/*`；`plugins/auth-guard.ts` 反向导入 `modules/auth/*`；`team` 反向导入 `modules/auth/password.js`；`team.store.ts`（1169 行）等早期文件严重超过单文件 300 行约束。
- **目标**：
  1. 彻底移除 `modules/admin/` 与半成品 `modules/billing/`，建立与 `order`、`credit` 一致的清晰业务域边界（`auth`、`tenant`、`store`、`team`、`kyb`、`platform-overview`）及单向 Port 依赖。
  2. 统一端前缀与业务域语义：所有认证与会话强踢接口统一收口在 `auth` 前缀；`reach/access-check` 语义收敛到 `kyb` 域 `GET /api/v1/merchant/kyb/verification-check`；前后端、测试与校验脚本按「首期研发零历史兼容原则」一步到位对齐。

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 研发与架构维护者 | 新增或维护商家端/管理端能力 | 作为开发者，我希望每个后端业务域高内聚且按端物理分文件组织路由，以便快速定位并遵循单向依赖铁律 | FR-01, FR-02, FR-03 |
| US-02 | 管理端运营人员 | 管理端强踢违规租户/账号与查看概览 | 作为平台管理员，我希望在管理控制台正常登录、查看平台概览、治理租户并对会话执行强制下线，且底层接口语义一致 | FR-04, FR-06 |
| US-03 | 商家端企业主理人/员工 | 登录注册、门店团队管理与实名准入校验 | 作为商家用户，我希望原有认证、门店、团队及企业实名校验流程行为无损，且实名准入接口语义清晰 | FR-05 |

## 3. 总体业务流程

### BF-01：模块边界与依赖方向收敛

**参与者与起止**：HTTP 请求经三域前缀入口进入对应业务域路由，经 `auth-guard` 鉴权后单向调用业务 Service 与跨模块只读 `Port`，不再跨模块直查底层表或反向依赖内部文件。

```mermaid
flowchart LR
    M["/api/v1/merchant/*"] --> G["plugins/auth-guard (仅依赖 SessionStore + AuthIdentityPort)"]
    A["/api/v1/admin/*"] --> G
    P["/api/v1/public/*"] --> R["域内 public-*.routes.ts"]
    G --> MR["域内 merchant-*.routes.ts / admin-*.routes.ts"]
    MR --> S["各域 *.service.ts (auth / tenant / store / team / kyb / platform-overview)"]
    S --> Q["跨模块仅调公开 QueryPort (TenantQueryPort / CreditQueryPort / TeamQueryPort)"]
    S --> I["apps/api/src/infra/* (session / sms / password / lock)"]
```

**流程说明**：`modules/admin/` 与 `modules/billing/` 下线后，原租户治理与平台概览分别归位 `tenant` 与 `platform-overview`；管理端前端 `/billing` 回归 `ComingSoonState` 占位，待后续计费 Feature 整体设计上线（FR-01 ~ FR-07）。

## 4. 功能需求（What）

### 4.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | 重构组织域边界 | 现存 `admin-tenant.*`、`auth.store.ts` 建租户逻辑及配额查询 | 独立设立 `apps/api/src/modules/tenant/`，收口租户注册原子初始化、租户生命周期状态与冻结/解冻治理、配额快照读取，并暴露只读 `TenantQueryPort` | `store` / `team` / `platform-overview` 均通过 `TenantQueryPort` 或显式服务契约交互，不再跨模块直查 `tenants` | BR-01, BR-02 |
| FR-02 | 消除平台概览混装 | 原 `admin-ops.routes.ts` 中的 `/overview` | 独立设立 `apps/api/src/modules/platform-overview/`（`admin-overview.routes.ts`），仅依赖 `TenantQueryPort` 聚合活跃租户数等概览指标 | `GET /api/v1/admin/overview` 响应格式与字段保持完整可用 | BR-01 |
| FR-03 | 下沉安全工具与解耦守卫 | 原 `modules/auth/password.ts` 与 `plugins/auth-guard.ts` | 将密码工具下沉至 `apps/api/src/infra/security/password.ts`；`auth-guard.ts` 改为接收窄契约 `AuthIdentityPort` 与基础设施 helper，不再直接 import `modules/auth/*` | `team` 与 `auth` 单向复用 `infra/security/password`；`plugins -> modules/auth` 反向依赖清零 | BR-02 |

### 4.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-04 | 统一管理端认证前缀 | 原 `POST /api/v1/admin/users/:userId/kick` 与 `/tenants/:tenantId/kick` | 原 `admin` 直挂路径 → 迁至 `auth/admin-auth.routes.ts` 并统一置于 `/api/v1/admin/auth/users/:userId/kick` 与 `/api/v1/admin/auth/tenants/:tenantId/kick`；同步更新 `web-admin` 调用方与测试 | 所有认证与会话强踢端点全部收敛于 `/auth/*` 前缀 | BR-03 |
| FR-05 | 统一商家实名准入语义 | 原 `POST /api/v1/merchant/reach/access-check` | 原 `auth` 中占位接口 → 迁至 `kyb/merchant-kyb.routes.ts` 并改为 `GET /api/v1/merchant/kyb/verification-check`（挂载 `requireMerchantAuth({ requireKyb: true })`）；同步更新 `web-merchant` API Client 与测试 | 未完成 KYB 返回 `403 TENANT_UNVERIFIED`（`action: COMPLETE_KYB`）；已认证返回 `{ verified: true }` | BR-03 |
| FR-06 | 清理半成品 `admin` 与 `billing` 模块 | 原 `modules/admin/`、`modules/billing/` 与 `web-admin` `/billing` 页 | 删除 `apps/api/src/modules/admin/` 与 `apps/api/src/modules/billing/`（保留 `packages/billing/` 共享领域内核）；`apps/web-admin` 的 `/billing` 路由回归 `ComingSoonState` 占位，同步更新 `verify-admin-ui.mjs` 与 `App.test.tsx` | 后端不存在 `modules/admin` 与 `modules/billing`；`web-admin` 访问 `/billing` 展示「订阅与计费即将上线」且无死链报错 | BR-04 |
| FR-07 | 消除跨表直查与单文件超长 | `tenant.repository.ts` 直查 `creditBuckets`、`store`/`team`/`auth` 单文件超 300 行与路由混装 | 1. 清除 `tenant.repository.ts` 对 `creditBuckets` 的直查，改由 `CreditQueryPort` 聚合；<br>2. 将 `auth`/`store`/`team`/`tenant`/`kyb` 均拆分为 `domain/`、`*.store.ts`、`*.in-memory.store.ts`、`merchant-*.routes.ts` / `admin-*.routes.ts` / `public-*.routes.ts`，单文件 ≤ 300 行 | 各模块结构与 `order`/`credit` 一致，单文件行数满足规范 | BR-01, BR-05 |

## 5. UI 视觉与交互（按需）

- **管理端 `/billing` 菜单与概览快捷入口**：在 [routes.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/router/routes.tsx) 移除 `/billing` 的 `implemented: true` 标记并清理 `BillingPage.tsx`，使其通过 `AdminComingSoonPage` 复用 `@lingshu/ui` 的 `ComingSoonState` 标准占位（保留 [OverviewPage.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/OverviewPage.tsx) 卡片跳转不产生 404）。
- **管理端 `/tenants` 强制下线**：保持原有确认弹窗交互不变，底层 `adminAuthApi.kickTenant` 切换为 `POST /api/v1/admin/auth/tenants/:tenantId/kick`。

## 6. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | 严禁按端建业务模块、严禁新建 `common`/`misc` 杂项业务域；`modules/` 下只允许按真实业务域划分（跨领域首页汇总归 `platform-overview`）。 | FR-01, FR-02, FR-07 |
| BR-02 | 模块间仅通过导出 `Service` 或只读 `QueryPort` 通信，严禁跨模块直查对方数据库表（如 `tenant` 不得直接查 `credit_buckets`）或导入对方内部实现文件（如 `team` 不得导入 `modules/auth/password.ts`）。 | FR-01, FR-03, FR-07 |
| BR-03 | 信任域前缀（`merchant` / `admin` / `public`）与领域名（`tenant` / `auth` / `kyb` / `store` / `team`）语义正交：`merchant` 表示商家端工作空间，认证/强踢归 `/auth/*`，实名准入校验归 `/kyb/verification-check`。 | FR-04, FR-05 |
| BR-04 | 零历史兼容原则：旧接口（`/api/v1/public/billing/*`、`/api/v1/admin/pricing/rate-cards*`、`/api/v1/merchant/reach/access-check`、`/api/v1/admin/users/:id/kick`、`/api/v1/admin/tenants/:id/kick`）直接移除，不留别名与过渡转发。 | FR-04, FR-05, FR-06 |
| BR-05 | 单文件 ≤ 300 行、单函数 ≤ 50 行、浅嵌套 ≤ 3 层、严禁 `any`、保留既有数据库 RLS 与幂等/分布式锁并发安全保障。 | FR-07 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | 现有全仓静态类型检查、构建、单元与集成测试 100% 回归通过，不弱化已有鉴权、RLS、配额与并发隔离断言 | 执行全仓 `typecheck`、`build`、`test` |

## 7. 范围与边界（Scope）

- **包含**：
  - `apps/api/src/` 模块重组（删除 `admin`/`billing`，新建 `tenant`/`platform-overview`，重构 `auth`/`store`/`team`/`kyb`，下沉 `infra/security/password.ts`，解耦 `plugins/auth-guard.ts`）；
  - `modules/credit/credit-query.port.ts` 补齐只读批量余额查询契约，`packages/db/src/repositories/tenant.repository.ts` 移除对 `creditBuckets` 表的跨模块直查；
  - `apps/web-admin`、`apps/web-merchant`、`apps/api/scripts/verify-admin-ui.mjs` 与相关测试同步更新。
- **不包含**：
  - 不修改数据库表结构、不新增迁移 SQL、不实现 `pricing_rate_cards` 与订阅支付落库（留待后续计费 Feature）；
  - 不改动 `order`、`credit` 模块内部逻辑（仅按需在 `credit-query.port.ts` 增加只读余额查询接口）；
  - 不修改 `packages/billing` 公共领域包（保留其供现有模块依赖）。
- **依赖**：依赖现有 `packages/shared`、`packages/db`、`packages/redis`、`packages/billing`、`packages/ui`。

## 9. 验收标准（Acceptance Criteria）

### AC-01：目录结构与模块边界合规
**关联**：FR-01, FR-02, FR-03, FR-06, BR-01, BR-02
- **Given**：重构后的 `apps/api/src` 代码库
- **When**：检查 `apps/api/src/modules/` 目录树与导入关系
- **Then**：不存在 `modules/admin/`、`modules/billing/`、`modules/common/`；存在 `tenant/`、`auth/`、`store/`、`team/`、`kyb/`、`platform-overview/`、`order/`、`credit/`；`plugins/auth-guard.ts` 无对 `modules/auth/*` 的导入；`team` 无对 `modules/auth/*` 的导入；`tenant.repository.ts` 无对 `creditBuckets` 表的查询。
- **验证方式**：静态目录检查、Import grep 检索与代码评审确认。

### AC-02：单文件体量与分层规范达标
**关联**：FR-07, BR-05
- **Given**：重构涉及的所有模块（`auth`、`tenant`、`store`、`team`、`kyb`、`platform-overview`）
- **When**：统计各新增与重构文件行数及分层目录
- **Then**：PG Store 与 InMemory Store 物理拆分为独立文件，路由按端拆分为 `merchant-*.routes.ts` / `admin-*.routes.ts` / `public-*.routes.ts`，纯领域规则收敛于 `domain/`，重构涉及的文件均满足单文件 ≤ 300 行（测试文件除外）且无 `any`。
- **验证方式**：`wc -l` 行数检查与 `pnpm typecheck`。

### AC-03：管理端认证与强踢统一归属 `/api/v1/admin/auth/*`
**关联**：FR-04, BR-03, BR-04
- **Given**：平台管理员已登录且存在活跃商家/管理员会话
- **When**：调用 `POST /api/v1/admin/auth/tenants/:tenantId/kick` 与 `POST /api/v1/admin/auth/users/:userId/kick`；并调用旧路径 `/api/v1/admin/tenants/:tenantId/kick` 与 `/api/v1/admin/users/:userId/kick`
- **Then**：新路径正常强踢全部对应会话并写入 `audit_logs`；旧路径返回 `404`。`web-admin` 管理端强踢按钮调用新路径并通过测试。
- **验证方式**：`apps/api` 集成测试与 `apps/web-admin` 单测。

### AC-04：商家端实名准入校验收敛至 `GET /api/v1/merchant/kyb/verification-check`
**关联**：FR-05, BR-03, BR-04
- **Given**：未完成企业认证（`UNVERIFIED`）及已完成认证的商家租户会话
- **When**：调用 `GET /api/v1/merchant/kyb/verification-check` 与旧路径 `POST /api/v1/merchant/reach/access-check`
- **Then**：未认证租户请求新路径返回 `403 TENANT_UNVERIFIED`（`action: COMPLETE_KYB`），已认证租户返回 `200 { verified: true }`；旧路径返回 `404`。`apps/web-merchant/src/api-client.ts` 已同步更新。
- **验证方式**：`apps/api` 集成测试与 `web-merchant` 类型检查/测试。

### AC-05：Billing 半成品清理与管理端 `/billing` 回归占位
**关联**：FR-06, BR-04
- **Given**：重构后的前后端应用
- **When**：请求原 `/api/v1/public/billing/plans`、`/api/v1/public/billing/proration-preview`、`/api/v1/admin/pricing/rate-cards`；并在 `web-admin` 访问 `/billing`
- **Then**：上述旧接口均返回 `404`；`web-admin` 访问 `/billing` 渲染 `ComingSoonState`（「订阅与计费即将上线」），且 `/overview` 首页快捷入口及管理端测试全部通过。
- **验证方式**：`apps/api` 测试、`apps/web-admin` Vitest 测试与静态检查。

### AC-06：租户治理、门店、团队与平台概览原有业务能力无损
**关联**：FR-01, FR-02, NFR-01
- **Given**：重构后的 `tenant`、`store`、`team`、`auth`、`platform-overview` 模块
- **When**：运行原 997（认证/短信/会话/RLS）、996（门店配额/冻结保护/团队建号与邀请审批/管理端租户筛选详情与冻结解冻）、994（订单中心）及全仓测试套件
- **Then**：`GET /api/v1/admin/overview`、`GET/POST /api/v1/admin/tenants*`、门店与团队全链路行为与重构前完全一致，租户详情与列表积分余额通过 `CreditQueryPort` 正确汇总返回。
- **验证方式**：全仓 `pnpm typecheck`、`pnpm build`、`pnpm test`。

## 待确认事项

无（所有关键边界与路径取舍已在需求讨论阶段确认）。
