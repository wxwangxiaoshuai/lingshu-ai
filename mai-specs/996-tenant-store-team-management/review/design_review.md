# Feature 996 技术方案评审报告（Design Review）

> Feature：996（租户治理与门店/团队管理） | 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md)、[CODE_DESIGN.md](../design/CODE_DESIGN.md)、[TECH_DESIGN.html](../design/TECH_DESIGN.html) | 有效需求来源：[PRD.md](../spec/PRD.md) | 代码基线：`main@4903605` | 评审日期：2026-12-02

## 1. 总体结论

**评审结论：需要修改（存在 2 项 P0 阻断项 + 4 项 P1 重要项）**

方案整体紧扣 PRD 闭环，在独立风控冻结解耦、并发配额双保险、无易混淆随机密码与 FORCE RLS 隔离等核心架构方向上正确且克制。但在核对真实代码基线与推演边界场景后，发现以下必须先修正再进入编码的问题：

1. **P0-1（默认总店删除与 `tenant_owner.store_id` 边界冲突）**：注册时 `tenant_owner.store_id` 绑定在默认总店，按当前设计会导致默认总店永远因「存在关联成员」无法删除，且总店被冻结/删除后 `auth-guard.ts` 与 `buildMerchantPayload` 仍会返回失效的 `user.storeId`。
2. **P0-2（无 PG 内存态测试状态割裂）**：方案另起独立的 `createInMemoryOrgDataStore`，未与 997 既有 `createInMemoryAuthDataStore` 共享底层数据，导致无 PG 单测中注册/登录与门店/团队接口互相不可见。
3. **P1-1（`OrgService` / `OrgDataStorePort` 衍生领域概念与职责过胖）**：系统模型只有「租户 / 门店 / 团队成员」，引入 `Org` 会衍生冗余概念，且把商家端、公开端与管理端塞进同一个 `OrgDataStorePort`。
4. **P1-2（HTML 审阅版 Mermaid `sequenceDiagram` 语法错误）**：消息文本含英文分号 `;`（及 JSON 英文冒号）导致流程图渲染失败降级为源码。
5. **P1-3（`GET /api/v1/stores` 同端点双形态返回结构与内联鉴权风险）**。
6. **P1-4（启用停用子账号命中已冻结门店时错误码语义冲突）**。

---

## 2. 关键发现明细（按优先级排序）

### [P0-1] 默认总店冻结/删除与 `tenant_owner.store_id` 绑定产生逻辑死锁

- **证据**：
  - 真实代码 [packages/db/src/repositories/auth.repository.ts](../../../packages/db/src/repositories/auth.repository.ts#L98-L109)：自助注册时将 `tenant_owner` 的 `users.store_id` 写入了默认总店 `storeId`。
  - 真实代码 [apps/api/src/plugins/auth-guard.ts](../../../apps/api/src/plugins/auth-guard.ts#L145) 与 [apps/api/src/modules/auth/auth.service.ts](../../../apps/api/src/modules/auth/auth.service.ts#L85)：当不传 `X-Store-Id` 时，均优先取 `user.storeId ?? activeStores[0]?.id`。
  - PRD [BR-02 / BR-03](../spec/PRD.md#L236-L237)：存在其他活跃门店时，默认总店允许冻结或删除；删除前校验该门店无关联成员。
- **触发条件与影响**：
  1. 老板新建分店 S2 后尝试删除默认总店 S1，若 `countByStore` 未排除 `tenant_owner`，将永久报错 `409 STORE_HAS_MEMBERS`，违反 BR-02；
  2. 老板冻结或删除 S1 后，不带 `X-Store-Id` 调用 `/api/v1/auth/me` 或业务接口，后端仍会将已冻结/已删除的 S1 作为 `currentStoreId` 返回，导致 `StoreSwitcher` 与上下文错乱。
- **可执行修改动作**：
  1. 删除门店的关联成员校验仅统计非老板子账号（`role IN ('store_manager', 'store_operator')`）；
  2. 软删除门店事务内，若 `tenant_owner.store_id = deletedStoreId`，同步将其更新为 `NULL`（或租户剩余首家 `ACTIVE` 门店）；
  3. `auth-guard.ts` 与 `buildMerchantPayload` 解析 `tenant_owner` 的 `resolvedStoreId` 时，仅当 `user.storeId` 存在于 `activeStores` 列表内才使用，否则回退 `activeStores[0]?.id`；并在 `CODE_DESIGN.md` 补齐 `auth.service.ts` 登录时的 `boundStore` 冻结校验代码。

### [P0-2] 内存态 DataStore 拆分导致无 PG 自动化测试断层

- **证据**：
  - 真实代码 [apps/api/src/app.ts](../../../apps/api/src/app.ts#L86-L87)：无 `DATABASE_URL` 时默认使用 `createInMemoryAuthDataStore()`。
  - 方案 [TECH_DESIGN.md §2.3.2](../design/TECH_DESIGN.md#L171)：计划新增独立的 `createInMemoryOrgDataStore()`。
- **触发条件与影响**：在 Vitest 无 PG 集成测试中，通过 `/api/v1/auth/register` 创建的租户/门店/用户在 `inMemoryAuthDataStore` 中，调用 `/api/v1/stores` 或 `/api/v1/team/members` 查独立 `inMemoryOrgDataStore` 将直接返回 404/空数据，阻塞单元测试与 CI 验证。
- **可执行修改动作**：
  - 方案明确内存态测试架构：由单一共享的 `InMemoryDatabaseState`（存 `tenants` / `stores` / `users` / `teamInvites` / `teamJoinRequests` / `auditLogs` 6 张 Map）作为底层，分别向上构造 `AuthDataStorePort` 与新领域 Store；PG 态则共用同一个 `LingShuDb` 连接池。

### [P1-1] `Org` / `OrgService` / `OrgDataStorePort` 衍生新领域概念且职责过宽

- **证据**：[TECH_DESIGN.md §1.2、§2.3.2](../design/TECH_DESIGN.md#L168-L176)、[CODE_DESIGN.md 模块 4](../design/CODE_DESIGN.md#L276)。
- **影响**：
  1. 现有代码库与 PRD 统一使用 **Tenant（租户）→ Store（门店）→ Team/User（团队成员）** 两级模型，无 `Org`（组织/部门树）概念；引入 `OrgService` 会制造领域术语歧义；
  2. `OrgDataStorePort` 同时承担商家端门店、商家端成员、公开邀请窄事务、管理端租户冻结 4 类不同信任边界的数据操作，形成上帝接口。
- **可执行修改动作（待负责人决策）**：
  - **推荐方案 A（按现有领域拆清）**：取消 `org` 命名，拆分为 `modules/store/`（门店 CRUD/冻结恢复删除）+ `modules/team/`（成员管理 + 邀请/审批），`quota.ts` 归入 `@lingshu/billing`（紧邻 `PLAN_CATALOG`）或 `modules/store/` 共享工具，管理端 `modules/admin/` 直接使用独立的平台数据端口（复用 `tenantRepository` + `auditRepository`）。
  - **备选方案 B**：若希望将商家端门店与团队收口在一个目录，命名为 `modules/merchant-settings/` 或 `modules/tenant/`，但管理端仍应与商家端数据端口解耦。

### [P1-2] `TECH_DESIGN.html` 中 Mermaid 时序图语法错误导致流程图无法渲染

- **证据**：[TECH_DESIGN.html 第 347 行](../design/TECH_DESIGN.html#L347)：
  `API-->>Merchant: GET /auth/me 返 isFrozen=true（红条）; 写操作返 403 TENANT_FROZEN_READONLY`
- **触发条件与影响**：Mermaid `sequenceDiagram` 将英文分号 `;` 解析为语句结束符（且第 351 行消息体中含 JSON 英文冒号 `:`），浏览器打开后该图抛出解析异常并降级展开 `<details>查看图源</details>`。
- **可执行修改动作**：修订方案重新生成 `TECH_DESIGN.html` 时，将消息正文中的英文分号替换为中文顿号/逗号、去掉消息正文中的 JSON 冒号语法，并校验全部 5 张 Mermaid 图均可正常渲染。

### [P1-3] `GET /api/v1/stores` 同端点按参数返回异构数据结构

- **证据**：[TECH_DESIGN.md §2.1.3 A](../design/TECH_DESIGN.md#L117)。
- **影响**：不传 `includeFrozen=true` 返回 `StoreSummaryDto[]`，传 `includeFrozen=true` 返回 `{ items, quota }` 且需在 handler 内手写权限校验，容易导致前后端类型错配和权限漏检。
- **可执行修改动作**：直接将唯一的 `GET /api/v1/stores` 升级为新规范（路由级声明 `requireMerchantAuth({ permission: 'store.manage' })`，固定返回 `{ items, quota }`），同步更新 `apps/api/src/api.test.ts` 中 2 处旧断言，不保留兼容旧端点，也不额外新增 `/api/v1/stores/manage`（前端 `StoreSwitcher` 直接消费 `/api/v1/auth/me`，无任何前端调用旧接口）。

### [P1-4] 启用停用子账号命中已冻结门店时错误码与 HTTP 状态码不一致

- **证据**：[TECH_DESIGN.md §2.1.3 B](../design/TECH_DESIGN.md#L132) 将 `POST /api/v1/team/members/:userId/enable` 命中已冻结门店写作 `409 STORE_FROZEN`，而 PRD §8 定义 `STORE_FROZEN` 为 `403`（专用于员工自身门店被冻结时的登录/访问拦截）。
- **影响**：若复用 `STORE_FROZEN`，前端全局错误处理可能误判为主理人自身被拦截。
- **可执行修改动作**：启用停用成员时若其绑定门店已冻结/已软删，返回 `409 RESOURCE_CONFLICT`（明确提示「该成员所属门店已冻结，请先编辑将其调整至营业中门店后再启用」），保持 `403 STORE_FROZEN` 语义纯粹。

---

## 3. 减法与保持现状确认

- **保持现状（认可）**：
  - `tenants.is_frozen` 与 `tenants.status` 解耦（D1）、分布式锁 + `FOR UPDATE` 双保险（D2）、`team_join_requests` 部分唯一索引 + 邀请动态过期（D3）、事务后发短信降级（D4）、`qrcode` 前端生成二维码（D5）、沿用 997 真实路由路径（D6）均符合 MVP 最小必要复杂度。
- **可延后事项（不纳入本次）**：
  - 生产环境若未配置 `ALIYUN_SMS_NOTIFY_TEMPLATE_CODE_*`，仅在启动期输出 `warn` 日志提示即可，不阻断 `dev`/测试启动。
- **业务测试计划缺口**：
  - 方案已识别缺少 `TEST_PLAN.md`，建议在方案修订并通过复评后，由编排者安排 `my-create-test-plan` 补齐 AC-01~AC-14 验收用例。

---

## 4. 评审收尾检查

- [x] 负责人决策 `OrgService` 命名与模块划分：已确认采用方案 A（拆为 `modules/store` + `modules/team` + `modules/admin`，配额函数归入 `@lingshu/billing`，彻底取消 `Org` 概念）
- [x] 修复 P0-1（默认总店删除排除 `tenant_owner`、`tenant_owner.store_id` 迁移与 `resolvedStoreId` 回退、补齐登录 `boundStore` 校验代码）
- [x] 修复 P0-2（统一无 PG 内存态共享存储 `InMemoryDatabaseState`）
- [x] 修复 P1-2 / P1-3 / P1-4（直接将 `GET /api/v1/stores` 统一升级为新规范 `{ items, quota }` 且不留兼容旧接口、修正启用成员命中冻结店错误码为 `409 RESOURCE_CONFLICT`、修复并重渲染 `TECH_DESIGN.html` Mermaid 时序图）

## 5. 修订复核结论（2026-12-02）

**复核结论：通过（全部 P0 与 P1 均已闭环，可进入编码实现）**

- 已核对修订后的 [TECH_DESIGN.md](../design/TECH_DESIGN.md)、[CODE_DESIGN.md](../design/CODE_DESIGN.md) 与 [TECH_DESIGN.html](../design/TECH_DESIGN.html)，无残留 `OrgService` / `OrgDataStorePort` 概念，全部 2 项 P0 与 4 项 P1 均已完整落地。
