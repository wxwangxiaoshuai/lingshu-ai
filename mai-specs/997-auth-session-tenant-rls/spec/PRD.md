# PRD：认证、自助注册、短信与多租户 RLS 底座

> 状态：待评审 | 负责人：汪小帅 | Profile：`standard` | 模板：`mai-specs/_templates/PRD.tmpl.md`
> 有效需求来源：[BRIEF.md](../BRIEF.md)、[context/_INDEX.md](../context/_INDEX.md) 及 2026-12-01 需求负责人确认结论

[返回需求简报](../BRIEF.md)

## 1. 背景与目标（Why）

- **背景/痛点**：
  - 当前 `apps/api` 仍停留在 M1 内存态与开发态请求头注入（`x-tenant-id` / `x-user-id` / `x-user-role`），缺少真实的用户持久化、密码鉴权、短信验证码、HttpOnly Cookie + Redis Session 会话治理与强踢能力。
  - `apps/web-merchant` 与 `apps/web-admin` 虽已在 Feature 999 / 998 完成飞书极简壳层与认证页占位（`AuthPlaceholderPage` / `AdminLoginPage`），但尚未接入真实登录、自助注册、找回密码、会话鉴权及未实名（`UNVERIFIED`）体验拦截闭环。
  - `packages/db` 虽已定义核心表 Schema 与 `0002_tenants_rls.sql`，但尚未在真实 Docker PostgreSQL 16 + Redis 7 环境下完成迁移运行、Repository 持久化及跨租户 RLS 隔离真库验证。
- **目标**：
  - 交付生产级双端隔离认证与会话底座（商家端自助注册/密码与短信登录/找回密码，管理端纯密码隔离登录），实现 HttpOnly Cookie + Redis Session 滑动续期、多端并发上限控制与单账号/租户级即时强踢。
  - 打通「商家手机号自助注册 → 自动创建 `UNVERIFIED` 租户 + 默认总店 + `tenant_owner` 账号 → 登录后进入受控只读引导体验 → 高敏动作拦截引导 9.9 元 KYB」完整转化链路。
  - 建立严格区分 `dev`（固定验证码）与 `prod`（真实短信）的验证码体系与防刷限流规则。
  - 跑通 Docker PG16 + Redis 7 真库迁移与 `tenants`/`stores`/`users` Repository 持久化，以真库集成测试证明租户 A 绝无法读写租户 B 数据，以及 `X-Store-Id` 门店切换的权限与归属校验。
- **成功指标**：
  - 商家自助注册端到端耗时 ≤ 60 秒（标准 6 字段，单屏完成）。
  - 跨租户 RLS 真库集成测试 100% 通过（0 跨租户数据泄露），单账号及租户级强踢下线在 1 秒内即时失效。
  - `pnpm build && pnpm typecheck && pnpm test && pnpm check:constraints` 全绿。

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 潜在商家（企业主理人） | 首次访问商家端，准备体验灵枢 AI | 作为企业主理人，我希望通过手机号+短信验证码快速自助注册并设置企业信息，系统自动为我建好企业和默认总店，以便立即进入工作台了解产品能力。 | FR-01, FR-02, FR-10 |
| US-02 | 已注册商家账号（主理人/店长/运营） | 日常打开商家工作台 | 作为商家用户，我希望可以使用“手机号+密码”或“手机号+短信验证码”任一方式登录，且在 7 天内活跃使用时无需频繁重登，以便高效开展日常经营。 | FR-01, FR-03, FR-06, FR-10 |
| US-03 | 忘记密码的商家用户 | 登录时遗忘密码 | 作为商家用户，我希望通过手机号接收短信验证码自助重置密码，并自动下线旧设备会话，以便安全恢复账号访问。 | FR-01, FR-04, FR-07, FR-10 |
| US-04 | 未实名商家主理人（`UNVERIFIED`） | 注册登录后开展日常经营，或按需启用直播/AI 外呼 | 作为未完成企业认证的商家，我希望注册后无需强制认证即可直接使用门店、团队、AI 工作台与内容增长等全部基础能力；仅在开通 AI 外呼/直播或主动领取 9.9 元返 50 积分福利时再完成认证，以便零门槛上手。 | FR-09, FR-10 |
| US-05 | 多门店企业主理人（`tenant_owner`） | 管理多家门店的经营数据 | 作为企业主理人，我希望在侧边栏切换当前门店并自动通过 `X-Store-Id` 携带门店上下文，以便准确查看和隔离各门店数据。 | FR-08, FR-10 |
| US-06 | 门店员工（`store_manager` / `store_operator`） | 登录并处理所属门店事务 | 作为单店绑定员工，我希望登录后仅能访问本人所属门店的数据且无法越权切换到其他门店，以便职责清晰、避免误操作。 | FR-03, FR-08 |
| US-07 | 平台运营管理员（`platform_admin`） | 登录管理控制台处理租户治理与风控 | 作为平台管理员，我希望在独立管理端入口通过手机号+密码安全登录（与商家端会话严格隔离），并能对异常账号或违规租户一键强踢下线，以便保障平台安全。 | FR-05, FR-06, FR-07, FR-11 |
| US-08 | 研发与测试人员 | 本地开发、自动化测试与安全回归 | 作为研发人员，我希望在 `dev` 环境通过固定验证码稳定联调登录注册，且能运行 PG16 真库跨租户 RLS 隔离测试，以便在上线前验证多租户数据安全底线。 | FR-01, FR-12 |

## 3. 总体业务流程

### BF-01：商家自助注册与默认资源初始化

**参与者与起止**：未注册商家用户从商家端 `/register` 发起，至成功登录并进入 `/workbench`（`UNVERIFIED` 体验态）结束。

```mermaid
flowchart LR
    A["访问 /register"] --> B["输入手机号并点击获取验证码"]
    B --> C{"手机号已注册或触发限流?"}
    C -->|已注册| D["提示手机号已注册，引导去登录"]
    C -->|触发限流| E["提示频次超限与剩余冷却"]
    C -->|通过| F["下发短信验证码(dev固定/prod真发)"]
    F --> G["填写验证码、密码、企业名、姓名、行业并提交"]
    G --> H{"校验字段与验证码"}
    H -->|失败| I["字段下方内联报错"]
    H -->|通过| J["事务创建: UNVERIFIED租户 + 默认总店 + tenant_owner"]
    J --> K["签发商家端 HttpOnly Session Cookie"]
    K --> L["跳转 /workbench 并展示 TopBanner 认证引导"]
```

**流程说明**：注册全过程在同一数据库事务内创建租户、默认总店（「{企业/品牌名}（总店）」）和 `tenant_owner` 账号；验证码校验成功后立即消费失效；注册成功自动签发商家端会话，免去二次登录（关联 FR-01、FR-02、FR-09、BR-01、BR-04）。

### BF-02：双端隔离登录与 Redis Session 会话治理

**参与者与起止**：商家端用户在 `/login` 发起，管理端管理员在管理端 `/login` 发起，至会话鉴权、滑动续期或会话失效重登结束。

```mermaid
flowchart LR
    A["选择入口: 商家端或管理端"] --> B["提交凭证(商家:密码/短信; 管理:仅密码)"]
    B --> C{"账号状态与角色域匹配?"}
    C -->|不匹配或禁用| D["拒绝登录并提示明确原因"]
    C -->|匹配且凭证正确| E["写入 Redis Session 并检查并发上限(≤5)"]
    E --> F["若超限则挤出该账号最早活跃会话"]
    F --> G["下发端专属 HttpOnly Cookie"]
    G --> H["后续请求经鉴权中间件校验 Redis Session"]
    H --> I{"Session 有效且账号/租户活跃?"}
    I -->|有效| J["滑动续期 TTL(商家7天/管理24h)并注入 TenantContext"]
    I -->|过期或被强踢| K["返回 401 AUTH_SESSION_EXPIRED 引导重登"]
```

**流程说明**：商家端与管理端使用独立登录接口、独立 Cookie 名与独立 Redis Session 命名空间，平台管理员无法登录商家端，商家账号无法登录管理端（关联 FR-03、FR-05、FR-06、BR-02、BR-05、BR-06）。

### BF-03：商家自助找回密码与强踢下线

**参与者与起止**：商家用户在 `/forgot-password` 发起密码重置，或平台管理员触发单账号/租户级强踢，至目标会话全部失效结束。

```mermaid
flowchart LR
    A["商家访问 /forgot-password"] --> B["输入手机号获取找回验证码"]
    B --> C["输入验证码与新密码并提交"]
    C --> D{"验证码与密码规则校验"}
    D -->|失败| E["字段下方内联提示"]
    D -->|通过| F["更新 password_hash 并强制注销该账号全部活跃 Session"]
    F --> G["Toast 提示重置成功并跳转 /login"]
```

**流程说明**：密码重置成功后必须清空该账号在 Redis 中的全部活跃会话，防止原泄露设备继续访问；平台管理员对单账号或整租户执行强踢下线时，同样即时清除目标 Redis Session 并记录审计日志（关联 FR-04、FR-07、BR-06、BR-12）。

### BF-04：按需触发 KYB（仅直播/AI 外呼）与 X-Store-Id 门店切换

**参与者与起止**：已登录商家用户在工作台开展日常经营、切换门店，或进入「直播与外呼」触发按需 KYB 拦截。

```mermaid
flowchart LR
    A["商家进入工作台"] --> B{"租户状态为 UNVERIFIED?"}
    B -->|是| C["顶部展示可关闭福利引导条(9.9元返50积分)，基础经营能力全开放"]
    C --> D["用户触发 AI 外呼或直播开通"]
    D --> E["原位弹出 KYB 引导弹窗 / 后端返回 403 COMPLETE_KYB"]
    E --> F["点击「去完成企业认证」跳转 /settings/kyb"]
    B -->|否| G["正常使用全部已开通能力"]
    C --> H["切换门店更新 X-Store-Id"]
    G --> H
    H --> I{"后端校验门店归属本租户且角色有权访问?"}
    I -->|通过| J["在 RLS 事务中按 tenantId + storeId 返回隔离数据"]
    I -->|越权或不存在| K["返回 403 AUTH_FORBIDDEN"]
```

**流程说明**：`UNVERIFIED` 租户不设全局门槛，可直接开展门店/团队/知识库/内容等日常经营；**仅 AI 外呼与直播能力**强制要求完成企业认证并原位弹窗引导；多门店切换通过 `X-Store-Id` 请求头传递并由后端强制校验归属权（关联 FR-08、FR-09、FR-12、BR-07、BR-08、BR-10）。

## 4. 功能需求（What）

### 4.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | 用户在商家端注册、短信登录或找回密码页点击「获取验证码」 | 11 位中国大陆手机号、`scene`（`register` / `login` / `reset_password`）、请求来源 IP | 校验手机号格式与业务前置条件（见 BR-04）；检查 60 秒冷却、同手机号日限 10 次、同 IP 小时限 30 次；在 `dev` 环境使用固定验证码（由环境变量控制），在 `prod` 环境通过 SMS Port/Adapter 调用真实短信通道发送 6 位数字验证码，存入 Redis（TTL 5 分钟，记录错误尝试次数）。 | 返回发送成功与冷却秒数（60s）；限流或前置不满足时返回对应标准错误码。 | BR-04, NFR-02 |
| FR-02 | 未注册商家在 `/register` 提交注册表单 | 手机号、6 位短信验证码、密码、企业/品牌名、主理人姓名、所属行业（6 个必填项） | 校验所有字段格式与密码强度（BR-03）；核验并一次性消费 `register` 场景验证码；在同一 PG 事务内校验手机号未注册，创建 `tenants`（`status = UNVERIFIED`、`industry`）、默认总店 `stores`（`name = "{企业/品牌名}（总店）"`、`status = ACTIVE`）与 `users`（`role = tenant_owner`、`storeId = 默认总店 ID`、`passwordHash`）；创建商家端 Redis Session 并签发 HttpOnly Cookie。 | 返回 201 及当前用户/租户/默认总店会话信息；响应 Set-Cookie 写入商家端会话凭证；若手机号已被注册返回 `409 RESOURCE_CONFLICT`。 | FR-01, FR-06, FR-09, BR-01, BR-03 |
| FR-03 | 商家用户在 `/login` 提交登录 | 方式一：手机号 + 密码；方式二：手机号 + 6 位短信验证码 | 仅允许 `tenant_owner` / `store_manager` / `store_operator` 角色通过商家端登录；校验账号存在、状态为 `ACTIVE` 且所属租户非 `ARCHIVED`；密码登录核验哈希，验证码登录核验并消费 `login` 场景验证码；写入商家端 Redis Session（遵守并发上限 ≤ 5，BR-05）并签发商家端 HttpOnly Cookie。 | 返回 200 及当前用户/租户/可访问门店列表；平台管理员账号尝试登录商家端时返回 `403 AUTH_FORBIDDEN`。 | FR-01, FR-06, BR-02, BR-05, BR-09 |
| FR-04 | 商家用户在 `/forgot-password` 提交密码重置 | 手机号、6 位短信验证码、新密码 | 仅允许商家角色账号自助找回；核验并消费 `reset_password` 场景验证码；校验新密码强度（BR-03）；更新 `users.password_hash`；立即清除该账号在 Redis 中的全部活跃 Session。 | 返回 200；该账号所有已登录设备下次请求均返回 `401 AUTH_SESSION_EXPIRED`；前端提示重置成功并跳转 `/login`。 | FR-01, FR-07, BR-03, BR-06 |
| FR-05 | 平台管理员在管理端 `/login` 提交登录；运维通过 CLI 脚本初始化或重置管理员账号 | 登录输入：手机号 + 密码；脚本输入：环境变量或命令行参数（手机号、展示名、初始密码） | 管理端登录仅支持手机号+密码，不提供短信登录与自助找回；仅允许 `role = platform_admin` 且 `status = ACTIVE` 的账号通过；签发管理端独立 HttpOnly Cookie 与 Redis Session（滑动 TTL 24 小时，并发上限 ≤ 5）。提供幂等的初始化脚本 `pnpm admin:seed`（或同级脚本）用于创建/重置平台管理员（归属 `tn_platform`）。 | 登录返回 200 及管理员会话信息；非 `platform_admin` 账号尝试登录管理端返回 `403 AUTH_FORBIDDEN`。 | FR-06, BR-02, BR-05 |
| FR-06 | 任意需鉴权的商家端或管理端 API 请求到达 `apps/api` | 端专属 HttpOnly Cookie（商家端/管理端分离）、可选 `X-Store-Id` 请求头 | 解析并校验对应端的 Cookie 签名与 Redis Session；验证目标端与角色域匹配、用户与租户状态有效；刷新 Redis Session 滑动过期时间（商家端 7 天、管理端 24 小时）；向请求上下文注入不可变 `TenantContext`；提供双端各自的会话查询接口（`GET /api/v1/auth/me` 与 `GET /api/v1/admin/auth/me`）返回当前用户、租户状态、权限与门店清单。 | 鉴权通过则继续执行业务路由；缺少凭证返回 `401 AUTH_UNAUTHORIZED`，会话过期或被强踢返回 `401 AUTH_SESSION_EXPIRED`。 | FR-02, FR-03, FR-05, BR-02, BR-05 |
| FR-07 | 用户点击「退出登录」，或平台管理员调用强踢接口（单账号强踢 / 租户级强踢） | 主动登出：当前会话 Cookie；强踢：`userId` 或 `tenantId` 及操作原因 | 主动登出删除当前 Redis Session 并清除对应端 Cookie；单账号强踢删除该账号全部活跃 Redis Session；租户级强踢删除该租户下全部用户的所有活跃 Redis Session；强踢操作必须校验 `admin.tenants.manage` 权限并写入 `audit_logs`。 | 主动登出返回 200 并清除 Cookie；强踢返回 200 及被吊销的会话数量；被强踢会话的后续 API 请求立即返回 `401 AUTH_SESSION_EXPIRED`。 | FR-05, FR-06, BR-06, BR-12 |
| FR-08 | 已登录商家查询可访问门店列表，或在请求头携带 `X-Store-Id` 切换当前门店上下文 | 商家端有效 Session、`X-Store-Id` 请求头（可选） | `tenant_owner` 可查询并切换至本租户下任意 `ACTIVE` 门店；`store_manager` / `store_operator` 仅可访问其绑定的单家门店（若请求头传入其他 `storeId` 则拒绝）；若未传 `X-Store-Id`，默认回落至账号绑定门店或本租户首家活跃门店；若传入的 `storeId` 不存在或不属于当前租户，返回 `403 AUTH_FORBIDDEN`。 | 将校验通过的 `storeId` 写入 `TenantContext.storeId` 供下游业务查询隔离使用；前端切换门店后后续请求自动附带最新 `X-Store-Id`。 | FR-06, FR-10, BR-07 |
| FR-09 | `UNVERIFIED` 状态租户的用户登录商家端，浏览日常功能或触发「直播与外呼」能力 | 商家端会话（`tenant.status === 'UNVERIFIED'`） | **不强制认证即可使用全部基础经营能力**（门店管理、团队成员、知识库、AI 经营总管家、内容生成与发布等）。首次登录时，主工作区顶部展示 1 条**可关闭（Dismissible）**的轻盈福利引导条（提示「9.9 元企业认证立返 50 元算力积分」，用户点击关闭后本地记录不再打扰）。仅当用户触发「AI 外呼」或「直播」相关能力（或后端返回 `403 TENANT_UNVERIFIED`）时，原位弹出 KYB 引导弹窗（`Modal`），提供「去完成企业认证」跳转 `/settings/kyb` 并保留原任务上下文；后端通过声明式实名守卫仅拦截直播与外呼相关接口，返回 `403`（`code: TENANT_UNVERIFIED`、`action: COMPLETE_KYB`）。 | 零门槛体验基础功能，明确区分主理人与非主理人提示文案（BR-08）；`/settings/kyb` 展示 9.9 元认证返 50 元算力积分的权益与前置说明（真实支付与核身由 Feature 002 接入）。 | FR-02, FR-10, BR-08 |
| FR-10 | 商家用户访问 `apps/web-merchant` 认证与工作台页面 | 浏览器路由访问 `/login`、`/register`、`/forgot-password` 及受保护工作台路由 | 替换 `AuthPlaceholderPage` 为完整登录/注册/找回密码页面（复用 `@lingshu/ui` `AuthLayout`、`FormField`、`TextInput`、`PasswordInput`、`FeishuButton`）；替换 `MerchantSessionProvider` 的 Mock 数据源为真实 `/api/v1/auth/me`、登出接口与全局 `401` 重登跳转；接入 `TopBanner` 未实名提示条、KYB 引导弹窗与统一请求客户端（自动携带 `credentials` 与 `X-Store-Id`）。 | 未登录访问受保护路由自动跳转 `/login?redirect=...`；登录后回到原目标页；退出登录清空本地状态并回到 `/login`。 | FR-01~FR-04, FR-06~FR-09, UI-01~UI-04 |
| FR-11 | 平台管理员访问 `apps/web-admin` 登录与控制台页面 | 浏览器路由访问 `/login` 及受保护管理路由 | 替换 `AdminLoginPage` 占位页为真实手机号+密码登录表单（严禁出现注册/找回密码入口）；替换 `AdminSessionProvider` 的 Mock 数据源为真实 `/api/v1/admin/auth/me` 与登出接口；在管理端租户列表页接入真实 PG 租户分页数据，并提供「强制下线」操作入口（二次确认 Modal）。 | 未登录或会话失效自动跳转管理端 `/login`；管理员可正常登录、查看真实租户列表并对租户执行强制下线。 | FR-05, FR-06, FR-07, UI-05 |
| FR-12 | 本地/CI 运行数据库迁移与跨租户隔离集成测试 | Docker PG16 + Redis 7 实例、`DATABASE_URL`、`REDIS_URL` | 提供标准本地开发编排（如 `docker-compose.yml` 启动 PG16 + Redis 7）；跑通 `pnpm db:migrate`（含 `0001_m1_core_tables.sql`、`0002_tenants_rls.sql` 及本需求新增迁移）；实现 `tenants` / `stores` / `users` / `audit_logs` Drizzle Repository（全部基于 `withTenantTransaction` 或 `withPlatformAdminTransaction`）；编写跨租户 RLS 真库集成测试，使用非超级用户应用角色验证租户 A 绝无法查询/修改/删除租户 B 的 `stores`、`users`、`tenants` 数据。 | 迁移幂等通过；真库集成测试 100% 通过，验证业务隔离与 PG RLS 兜底同时生效。 | BR-10, BR-11, NFR-01 |

### 4.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| CHG-01 | 现有 `apps/api` 受保护路由（KYB、管理端总览/租户/计价）收到请求 | HTTP 请求 | 原行为：通过 `extractTenantContext` 读取开发态 Header（`x-tenant-id`/`x-user-id`/`x-user-role`）构造上下文 → 本次行为：全面切换为基于 HttpOnly Cookie + Redis Session 的真实鉴权插件，彻底移除生产路径对开发态 Header 的信任（单测如需注入由测试工厂显式提供）。 | 伪造 Header 不再能绕过鉴权，所有接口统一校验真实 Session 与角色权限。 | FR-06, BR-02 |
| CHG-02 | 管理端 `GET /api/v1/admin/tenants` 与 `GET /api/v1/admin/overview` 收到请求 | 管理端有效 Session 与分页参数 | 原行为：返回 `m1.routes.ts` 中的内存 `demoTenants` 数组 → 本次行为：连接 PG16 真库，经 `withPlatformAdminTransaction` 查询真实 `tenants` 表分页数据与活跃租户计数。 | 新自助注册的商家租户在管理端租户列表实时可见（状态为 `UNVERIFIED`）。 | FR-02, FR-11, FR-12 |
| CHG-03 | 商家端 `MerchantSessionProvider` 与管理端 `AdminSessionProvider` 初始化 | 浏览器加载应用 | 原行为：默认以开发态 Mock 用户进入 `authenticated` 状态，点击退出仅弹 Toast 提示 → 本次行为：启动时调用各自端 `/auth/me` 拉取真实会话，退出调用真实登出 API 并清理 Cookie 与上下文状态。 | 双端前端彻底移除默认 Mock 登录态，进入真实鉴权闭环。 | FR-10, FR-11 |

## 5. UI 视觉与交互（按需）

> 设计基准：遵循 `lingshu-ui-ux` Skill（彻底零紫色，飞书蓝 `#3370FF` + 轻盈青 `#00C4CC` + 飞书灰 `#F5F6F7`，全部复用 `@lingshu/ui` 语义 Token 与组件，严禁硬编码 Hex）。
> 视觉参考：`docs/ui/灵枢 AI 企业经营平台登录页-5.png`（已沉淀为 `packages/ui/src/auth-layout.tsx`）、`docs/ui/images/merchant-workbench.png`、`docs/ui/images/admin-operations-overview.png`。

### UI-01：商家端登录页（`/login`）

**设计依据**：复用现有 `AuthLayout`（桌面端左右双栏，窄屏隐藏左栏，右侧 `max-w-[440px]` 白卡），替换 `apps/web-merchant/src/pages/AuthPlaceholderPage.tsx`。当前为基于已定稿 `AuthLayout` 的拟议表单方案。

| 页面区域/控件 | 新增/变更 | 对照设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| 登录方式切换 Tab | 新增 | 卡片标题下方提供两个轻量 Tab：「密码登录」（默认）与「验证码登录」，使用飞书蓝底线指示器，支持键盘左右方向键/Tab 切换。 | FR-03, FR-10 |
| 密码登录表单 | 新增 | 竖向排布：`FormField` + `TextInput`（手机号，11 位数字，失焦校验）+ `PasswordInput`（密码，支持显隐切换）+ 右侧文字链「忘记密码？」跳转 `/forgot-password` + 通栏主按钮「登录」（`FeishuButton variant="primary" size="lg"`）。 | FR-03, FR-04 |
| 验证码登录表单 | 新增 | 竖向排布：手机号输入框 + 6 位验证码输入框与同行「获取验证码」次级按钮（发送后进入 `60s 后重发` 禁用倒计时）+ 通栏主按钮「登录」。 | FR-01, FR-03 |
| 底部注册引导 | 变更 | 保留「还没有商家账号？免费注册」链接跳转 `/register`；移除原「进入工作台预览」占位按钮与占位提示条。 | FR-02, FR-10 |

**状态与反馈**：
- **加载态**：提交中主按钮显示 `loading` 态并禁用表单输入，防止重复提交；获取验证码请求中按钮进入 loading 态。
- **校验错误**：失焦或提交时在对应字段下方以珊瑚红 `12px` 内联展示（见 §8 最终文案 `COPY-01` ~ `COPY-07`），不弹错误汇总框。
- **鉴权失败**：账号/密码错误或账号禁用时，在表单顶部以 L4 `InlineCallout tone="danger"` 展示明确原因与恢复建议。
- **会话失效跳回**：URL 携带 `reason=expired` 或 `reason=kicked` 时，表单顶部展示 L4 `InlineCallout tone="warn"` 提示重新登录（`COPY-12` / `COPY-13`）。

### UI-02：商家端自助注册页（`/register`）

**设计依据**：复用 `AuthLayout`，右侧白卡采用单屏标准 6 字段竖向表单，保持飞书紧凑留白（字段间距 `16px`，控件高度 `36px`）。

| 页面区域/控件 | 新增/变更 | 对照设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| 手机号与短信验证码 | 新增 | 1. 手机号输入框；2. 6 位短信验证码输入框 + 右侧「获取验证码」按钮（60s 倒计时）。 | FR-01, FR-02 |
| 设置登录密码 | 新增 | `PasswordInput`（8~32 位，必须包含字母和数字），下方常驻一行灰色规则提示「8~32 位，需同时包含字母和数字」。 | FR-02, BR-03 |
| 企业与主理人信息 | 新增 | 4. 企业或品牌名称（`2~50` 字，自动同步生成默认总店名）；5. 主理人姓名（`2~20` 字）；6. 所属行业下拉选择框（必填，选项见 §8 行业枚举）。 | FR-02 |
| 提交与已有账号引导 | 变更 | 通栏主按钮「注册并进入工作台」；底部文字链「已有账号？前往登录」跳转 `/login`。移除原预览占位按钮。 | FR-02, FR-10 |

**状态与反馈**：
- **已注册冲突**：点击获取验证码或提交时若手机号已注册，在手机号字段下方内联提示「该手机号已注册，请直接登录」并提供「去登录」快捷链接（自动带入手机号）。
- **成功态**：注册成功后 L1 Toast 提示「注册成功，已为您创建默认总店」并立即跳转 `/workbench`。

### UI-03：商家端自助找回密码页（`/forgot-password`）

**设计依据**：复用 `AuthLayout`，单屏 4 项紧凑表单，聚焦快速安全重置。

| 页面区域/控件 | 新增/变更 | 对照设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| 找回密码表单 | 新增 | 1. 已注册手机号输入框；2. 6 位短信验证码 +「获取验证码」按钮；3. 新密码 `PasswordInput`（8~32 位含字母与数字）；4. 确认新密码 `PasswordInput`；通栏主按钮「重置密码」。 | FR-01, FR-04 |
| 返回登录入口 | 新增 | 底部文字链「返回登录」跳转 `/login`。 | FR-04 |

**状态与反馈**：
- 重置成功后 L1 Toast 提示「密码已重置，请使用新密码登录」（`COPY-11`），自动跳转 `/login`。

### UI-04：商家端可关闭认证福利引导条与直播/外呼按需 KYB 弹窗

**设计依据**：遵循 `lingshu-ui-ux`「按需触发企业认证」原则与居中 `Modal` 规范，挂载于 `apps/web-merchant/src/layout/MerchantAppShell.tsx` 主工作区顶部槽位。

| 页面区域/控件 | 新增/变更 | 对照设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| 顶部可关闭福利引导条 | 新增 | 仅当 `tenant.status === 'UNVERIFIED'` 且用户未主动关闭过时渲染于主工作区顶部（高 `40px`，冰蓝轻提示风格，带关闭按钮 `×`，关闭后持久化至 `localStorage` 不再打扰）；主理人右侧展示「了解认证福利」文字按钮跳转 `/settings/kyb`；店长/运营不展示该福利引导条。 | FR-09, BR-08 |
| 直播/外呼按需 KYB 引导弹窗（`Modal`） | 新增 | 宽 `440px`，**仅当 `UNVERIFIED` 租户触发 AI 外呼或直播相关操作**（如点击 `/reach` 开通按钮，或后端返回 `403 + action: COMPLETE_KYB`）时原位弹出；说明开通直播/外呼的实名合规要求及「9.9 元企业认证立返 50 元算力积分」权益；操作栏右对齐、左次右主：主理人显示「暂不开通」+「去完成企业认证」（携带来源路径以便认证后返回），非主理人仅显示「我知道了」。 | FR-09, BR-08 |
| 门店切换器联动 | 变更 | 复用现有 `StoreSwitcher`，数据源从 Mock 切换为 `/api/v1/auth/me` 返回的真实门店列表；切换门店后更新本地持久化并使后续所有 API 请求携带新 `X-Store-Id`，同时刷新当前页数据。 | FR-08, FR-10 |

### UI-05：管理端独立登录页（`/login`）与租户强踢操作

**设计依据**：复用 `AuthLayout`（替换 `apps/web-admin/src/pages/AdminLoginPage.tsx` 占位内容），严禁出现任何商家注册或自助找回密码入口；租户强踢入口置于 `TenantsPage` 轻表格操作列。

| 页面区域/控件 | 新增/变更 | 对照设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| 管理员密码登录表单 | 新增 | 仅保留手机号 `TextInput` + 密码 `PasswordInput` + 通栏主按钮「登录管理控制台」；底部辅以灰色说明「平台管理员账号由运维初始化，如需重置密码请联系系统管理员」。 | FR-05, FR-11 |
| 租户强踢下线入口 | 新增 | 管理端 `/tenants` 轻表格每行操作列提供「强制下线」动作；点击弹出高危二次确认 `Modal`（说明“将立即终止该租户下所有账号的活跃会话，成员需重新登录”，确认按钮使用珊瑚红 `variant="danger"` 文案「确认强制下线」）。 | FR-07, FR-11 |

**可访问性基线（全页面适用）**：所有输入框均通过 `FormField` 绑定 `label`/`htmlFor` 与 `aria-describedby` 错误提示；弹窗打开时焦点进入弹窗，`ESC` 可关闭并恢复焦点；所有交互控件具备 `@lingshu/ui/tokens.css` 的 `focus-visible` 焦点环；无任何紫色系样式与 `window.alert`/`window.confirm`。

## 6. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | **单租户单归属模型**：`users.mobile` 全局唯一，1 个手机号仅归属 1 个租户（或平台 `tn_platform`）。商家自助注册时，系统在单事务内原子创建 `UNVERIFIED` 租户、默认总店（「{企业/品牌名}（总店）」）和 `tenant_owner` 账号；管理端不提供代建商家租户功能。 | FR-02 |
| BR-02 | **双端严格隔离**：商家端（`tenant_owner`、`store_manager`、`store_operator`）与管理端（`platform_admin`）部署于不同二级域名，使用独立登录/会话端点、统一的 Host-Only HttpOnly Cookie 名称（`ls_sid`，不设泛域名，通过二级域名天然隔离）及独立的 Redis Session 命名空间（`merchant` / `admin`）。跨端登录或混用会话直接拒绝（`401` / `403 AUTH_FORBIDDEN`）。 | FR-03, FR-05, FR-06 |
| BR-03 | **密码安全规范**：密码长度 `8~32` 位，必须同时包含英文字母和数字（禁止纯数字或纯字母）；后端使用强抗暴力破解哈希算法（如 Argon2id 或 scrypt + 独立随机盐）存储至 `users.password_hash`，严禁明文存储或写入日志。 | FR-02, FR-04, FR-05 |
| BR-04 | **短信验证码防刷与环境隔离**：验证码为 6 位数字，有效期 5 分钟，单次验证通过后立即作废；同一验证码连续输错 5 次立即作废，需重新获取。限流口径：同手机号+场景重发冷却 60 秒；同手机号每日累计上限 10 次；同来源 IP 每小时累计上限 30 次。业务前置：`register` 要求手机号未注册，`login`/`reset_password` 要求手机号已注册且为商家角色。环境隔离：`dev`/`test` 环境由环境变量控制使用固定验证码（绝不调用外部短信通道），`prod` 环境强制走真实短信 Adapter，若 `prod` 误配 mock/固定码则启动期 Fail-Fast 阻断启动。 | FR-01 |
| BR-05 | **Redis Session 生命周期与并发上限**：采用滑动续期策略，商家端默认 TTL 7 天，管理端默认 TTL 24 小时（活跃请求自动续期）。同一账号允许最多 5 个并发活跃会话；超过 5 个时，自动吊销该账号最早创建的活跃会话（FIFO 挤出）。Cookie 属性强制设置 `HttpOnly: true`、`SameSite: 'Lax'`、`Path: '/'`，生产环境强制 `Secure: true`。 | FR-03, FR-05, FR-06 |
| BR-06 | **强踢下线与密码重置联动**：支持按 `userId` 单账号强踢与按 `tenantId` 整租户强踢；商家自助找回密码成功后自动触发本账号全会话强踢。被吊销会话在 Redis 中立即删除，后续任意 API 请求必须立即返回 `401`（`code: AUTH_SESSION_EXPIRED`、`action: REAUTH`）。 | FR-04, FR-07 |
| BR-07 | **`X-Store-Id` 门店上下文校验**：`tenant_owner` 可在 `X-Store-Id` 传入本租户下任意 `ACTIVE` 门店 ID；`store_manager` 与 `store_operator` 仅允许访问自身绑定的 `user.storeId`，若显式传入其他 `storeId` 则返回 `403 AUTH_FORBIDDEN`。传入不存在、已冻结或他租户的 `storeId` 一律返回 `403 AUTH_FORBIDDEN`。 | FR-08 |
| BR-08 | **按需触发 KYB 门禁分级（仅直播与 AI 外呼强制）**：`UNVERIFIED` 租户注册后即可正常使用全部基础经营能力（含新增/管理门店、管理团队成员、维护知识库、AI 经营总管家、内容生成与发布等），**不因未认证拦截基础操作**；仅「AI 外呼（通讯线路/外呼任务）」与「AI 直播助播」两类强监管能力强制要求完成企业认证，未认证调用对应接口时后端统一返回 `403`（`code: TENANT_UNVERIFIED`、`action: COMPLETE_KYB`）。9.9 元企业认证同时面向所有未认证主理人作为自愿福利包（立返 50 元算力积分）提供入口。非主理人触发受限能力时提示“请联系企业主理人完成认证”，不展示认证操作按钮。 | FR-09 |
| BR-09 | **账号与租户生命周期状态拦截**：用户 `status === 'DISABLED'` 时禁止登录且活跃会话鉴权直接拒绝（返回 `403 AUTH_FORBIDDEN`）；租户 `status === 'ARCHIVED'` 时禁止登录；租户 `status === 'FROZEN_READONLY'` 时允许登录查看只读数据，但写操作返回 `403 TENANT_FROZEN_READONLY`。 | FR-03, FR-06 |
| BR-10 | **PG16 多租户 RLS 硬隔离**：所有商家业务查询必须通过 `withTenantTransaction(db, ctx.tenantId, ...)` 执行（事务内 `SET LOCAL app.current_tenant_id` 与 `app.is_platform_admin = 'false'`），管理端跨租户观测必须通过 `withPlatformAdminTransaction`。应用连接数据库必须使用受 RLS 约束的非超级用户角色（`NOBYPASSRLS`），确保即便业务代码漏写 `WHERE tenant_id` 也被 PG 引擎拦截。 | FR-12 |
| BR-11 | **数据库 DDL 规范**：遵循项目 L1/L3 约束——严禁物理外键（`.references()` / `FOREIGN KEY`），所有新增表与字段必须含中文 `COMMENT ON`，全部表间关联显式建索引。 | FR-12 |
| BR-12 | **安全审计落库**：平台管理员执行单账号强踢、租户级强踢操作，必须写入 `audit_logs`（含 `tenantId`、`actorUserId`、`action`、`targetType`、`targetId`、`traceId`、`afterSnapshot`）。 | FR-07, FR-12 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | **跨租户零泄露**：在真实 PG16 环境下，租户 A 会话无法通过任何 API 或 Repository 读取、更新、删除租户 B 的租户、门店或用户数据。 | 真库集成测试覆盖 `SELECT`/`UPDATE`/`DELETE` 及伪造 `X-Store-Id` 场景，100% 通过。 |
| NFR-02 | **防暴力破解与日志脱敏**：短信验证码按手机号与 IP 双维度限流；密码、验证码、Cookie Token 与手机号中间 4 位严禁以明文出现在结构化日志中。 | 单测与日志脱敏检查通过。 |
| NFR-03 | **鉴权响应延迟**：Redis Session 校验与滑动续期 P95 额外开销 ≤ 15ms。 | 本地 Docker Redis 7 基准测试或集成测试验证。 |
| NFR-04 | **生产启动 Fail-Fast**：`NODE_ENV=production` 时缺少 `DATABASE_URL`、`REDIS_URL`、合法 `COOKIE_SECRET`（≥32 位）或短信 `SMS_PROVIDER` 仍为 dev/mock 时，进程必须拒绝启动并输出明确错误。 | 环境变量校验单测覆盖。 |
| NFR-05 | **前端规范门禁**：新增/改动页面零紫色、零硬编码 Hex、复用 `@lingshu/ui` 组件与键盘焦点规范。 | `pnpm check:constraints` 与组件单测全绿。 |

## 7. 范围与边界（Scope）

- **包含**：
  - Docker PG16 + Redis 7 本地开发编排与 `pnpm db:migrate` 真库验证（FR-12）。
  - 区分 `dev`（固定码）/ `prod`（真实短信）的验证码 Port/Adapter 与 Redis 限流防刷（FR-01）。
  - 商家端自助注册（6 字段 + 自动建 `UNVERIFIED` 租户、默认总店、`tenant_owner`）、密码/短信双模式登录、自助找回密码（FR-02、FR-03、FR-04）。
  - 管理端纯密码隔离登录与平台管理员初始化脚本（FR-05）。
  - 双端隔离 HttpOnly Cookie + Redis Session（滑动续期、5 会话上限、登出、单账号/租户级强踢与审计日志）（FR-06、FR-07）。
  - `X-Store-Id` 门店上下文切换校验与 `UNVERIFIED` 体验引导/高敏拦截（FR-08、FR-09）。
  - `apps/web-merchant` 与 `apps/web-admin` 登录/注册/找回页、真实 Session Provider 替换及管理端租户列表真库对接（FR-10、FR-11、CHG-01~03）。
  - `tenants`/`stores`/`users`/`audit_logs` Drizzle Repository 与跨租户 RLS 真库集成测试（FR-12）。
- **不包含**：
  - 9.9 元 KYB 真实支付、阿里云四要素 V2、腾讯慧眼核身与腾讯云 COS 上传（归属 Feature 002 `kyb-billing-pg-persistence`）。
  - 平台管理员管理页面（增删改查管理员账号；首期仅通过初始化脚本维护）。
  - 商家端门店增删改查、团队成员邀请与角色分配完整管理后台（仅保留路由与权限/未实名拦截边界）。
  - 第三方登录（微信扫码、企微 OAuth 等）与人机图形验证码（首期以手机号+IP 限流防刷兜底）。
  - AI 经营总管家流式对话与 A2UI 业务功能（归属 Feature 005 / 007）。
- **依赖**：
  - Feature 999 / 998 已交付的 `@lingshu/ui` 组件库、`AuthLayout`、`MerchantAppShell`、`AdminAppShell` 与语义 Token。
  - `prod` 环境上线前需具备已审核通过签名与模板的第三方短信服务商凭证（`dev`/`test` 环境无外部依赖）。

## 8. 研发资源（按需）

| 资源 ID | 类型 | 实际链接/路径或本文位置 | 用途/关联需求 | 确认与核验状态 |
|---|---|---|---|---|
| RES-01 | 已有组件 | `packages/ui/src/auth-layout.tsx`、`packages/ui/src/form-field.tsx`、`packages/ui/src/dialog.tsx` | 商家端/管理端认证页壳、表单控件、弹窗（UI-01~UI-05） | 已核验存在 |
| RES-02 | 已有骨架 | `apps/web-merchant/src/session/merchant-session.tsx`、`apps/web-admin/src/session/admin-session.tsx` | 双端 Session Provider 替换点（FR-10、FR-11、CHG-03） | 已核验存在 |
| RES-03 | 已有迁移 | `packages/db/migrations/0001_m1_core_tables.sql`、`packages/db/migrations/0002_tenants_rls.sql` | PG16 真库建表与 RLS 策略基础（FR-12） | 已核验存在 |
| RES-04 | 视觉参考 | `docs/ui/灵枢 AI 企业经营平台登录页-5.png`、`docs/ui/images/merchant-workbench.png` | 认证页双栏与工作台顶栏/侧边栏视觉基线 | 已核验（已有 `AuthLayout` 实现） |

### 最终文案（唯一维护源）

| 文案 ID | 位置/触发状态 | 最终文字 | 变量与格式规则 |
|---|---|---|---|
| COPY-01 | 手机号失焦/提交格式错误 | 请输入正确的 11 位手机号 | 固定文案 |
| COPY-02 | 验证码失焦/提交格式错误 | 请输入 6 位数字验证码 | 固定文案 |
| COPY-03 | 密码不符合强度规则 | 密码需为 8~32 位，且同时包含字母和数字 | 固定文案 |
| COPY-04 | 确认密码不一致 | 两次输入的密码不一致，请重新输入 | 固定文案 |
| COPY-05 | 账号或密码错误 | 手机号或密码错误，请核对后重试 | 固定文案（防枚举） |
| COPY-06 | 注册时手机号已存在 | 该手机号已注册，请直接登录 | 字段下方附「去登录」链 |
| COPY-07 | 验证码错误/过期/超限 | 验证码无效或已过期，请重新获取 | 固定文案 |
| COPY-08 | 短信发送触发限流 | 获取验证码过于频繁，请 `{seconds}` 秒后重试 / 今日获取次数已达上限，请明日再试 | `{seconds}` 为正整数；冷却与日上限分场景展示 |
| COPY-09 | 获取验证码按钮冷却态 | `{seconds}s 后重发` | `{seconds}` 从 60 递减至 1 |
| COPY-10 | 商家注册成功 Toast | 注册成功，已为您创建默认总店 | L1 Toast，2.5s |
| COPY-11 | 找回密码成功 Toast | 密码已重置，请使用新密码登录 | L1 Toast，2.5s |
| COPY-12 | 会话过期跳转登录页提示 | 登录状态已过期，请重新登录 | L4 `InlineCallout tone="warn"` |
| COPY-13 | 被强踢下线跳转登录页提示 | 当前账号已在其他位置重置密码或被管理员强制下线，请重新登录 | L4 `InlineCallout tone="warn"` |
| COPY-14 | UNVERIFIED 顶部可关闭福利引导条（仅主理人） | 新用户专享：9.9 元完成企业认证立返 50 元算力积分，并可随时开通 AI 外呼与直播能力。 | 右侧附按钮「了解认证福利」与关闭图标 `×` |
| COPY-15 | 直播/外呼按需拦截 `Modal`（主理人） | 标题：开通直播与 AI 外呼需完成企业认证；正文：依据电信与直播合规要求，启用 AI 外呼或直播助播前需完成 9.9 元企业实名认证（通过即立返 50 元算力积分）。 | 主按钮「去完成企业认证」，次按钮「暂不开通」 |
| COPY-16 | 直播/外呼按需拦截 `Modal`（店长/运营） | 标题：开通此功能需要企业完成认证；正文：AI 外呼与直播助播需企业完成实名认证后方可使用，请联系企业主理人前往「设置 - 企业认证」完成认证。 | 仅 1 个按钮「我知道了」 |
| COPY-17 | （预留空位，已合并至 COPY-15/16） | — | 保留编号不复用 |
| COPY-18 | 管理端租户强踢确认 `Modal` | 标题：确认强制下线该租户？；正文：执行后，租户「`{tenantName}`」下所有账号的活跃会话将立即失效，成员需重新登录。 | `{tenantName}` 超 30 字截断；危险主按钮「确认强制下线」 |

### 业务枚举与预置数据

| 枚举/字段 | 值 | 显示名/含义 | 默认、排序、停用或空值规则 |
|---|---|---|---|
| `SmsScene` | `register` / `login` / `reset_password` | 商家注册 / 验证码登录 / 找回密码 | 必填，无默认值 |
| `TenantIndustry`（注册行业下拉） | `local_food` / `beauty_health` / `retail` / `education` / `home_service` / `culture_tourism` / `b2b_service` / `general` | 本地餐饮 / 美业丽人 / 零售商超 / 教育培训 / 家居生活服务 / 文旅休闲 / 企业服务 / 其他行业 | 注册表单必填（无默认选中，引导用户选择）；数据库底层默认 `general` 兼容旧数据 |
| `ErrorCode`（本次新增至 `@lingshu/shared`） | `AUTH_SMS_RATE_LIMITED` / `AUTH_SMS_INVALID` / `AUTH_INVALID_CREDENTIALS` / `AUTH_ACCOUNT_DISABLED` / `TENANT_UNVERIFIED` | 短信发送限流（429）/ 验证码无效或过期（422）/ 账号或密码错误（401）/ 账号已停用（403）/ 租户未完成实名认证（403，`action: COMPLETE_KYB`） | 与现有 `ErrorCode` 并存，均通过 `AppError` 构造 |
| 平台管理员初始化种子 | 环境变量注入：`ADMIN_SEED_MOBILE`、`ADMIN_SEED_PASSWORD`、`ADMIN_SEED_NAME`（可选，默认“平台管理员”） | 写入 `users`（`tenantId = 'tn_platform'`、`role = 'platform_admin'`、`status = 'ACTIVE'`） | 幂等执行：同手机号已存在时可按参数更新密码与状态，严禁在代码中硬编码生产默认密码 |

## 9. 验收标准（Acceptance Criteria）

### AC-01：短信验证码环境隔离与防刷限流
**关联**：FR-01, BR-04, NFR-02, NFR-04
- **Given**：系统分别运行在 `dev` 环境（配置固定验证码）与 `prod` 环境（配置真实短信 Adapter）。
- **When**：1) `dev` 环境请求发送注册验证码；2) 60 秒内重复请求同一手机号；3) 同一手机号连续输错验证码 5 次；4) 同一手机号当日发送超过 10 次或同 IP 每小时超过 30 次；5) `prod` 环境未配置真实短信 Adapter 启动服务。
- **Then**：1) `dev` 不触发外部网络请求且固定验证码可核验通过；2) 60 秒内重发返回 `429 AUTH_SMS_RATE_LIMITED`；3) 输错 5 次后原验证码立即作废；4) 触发日/小时上限返回 `429 AUTH_SMS_RATE_LIMITED`；5) `prod` 环境拒绝启动（Fail-Fast）。
- **验证方式**：单元测试 + API 集成测试。

### AC-02：商家手机号自助注册与原子初始化
**关联**：FR-02, BR-01, BR-03, UI-02, COPY-10
- **Given**：手机号 `13800138001` 尚未注册，且已获取有效 `register` 验证码。
- **When**：用户在 `/register` 填写完整 6 字段并提交注册。
- **Then**：PG16 真库中原子新增 1 条 `UNVERIFIED` 租户、1 条名为「{企业/品牌名}（总店）」的 `ACTIVE` 门店、1 条 `tenant_owner` 用户（密码已加盐哈希）；响应写入商家端 HttpOnly Cookie；页面提示 `COPY-10` 并跳转 `/workbench`。
- **验证方式**：API 集成测试（查 PG 真库）+ 前端组件/端到端测试。

### AC-03：重复手机号注册拦截
**关联**：FR-02, BR-01, COPY-06
- **Given**：手机号 `13800138001` 已存在用户记录。
- **When**：尝试使用该手机号请求 `register` 验证码或直接提交注册接口。
- **Then**：返回 `409 RESOURCE_CONFLICT`（提示 `COPY-06`），不创建任何脏租户或脏门店记录。
- **验证方式**：API 集成测试。

### AC-04：商家端双模式登录与权限角色加载
**关联**：FR-03, FR-06, UI-01
- **Given**：已存在 `ACTIVE` 状态的商家账号（含 `tenant_owner`、`store_manager`、`store_operator`）。
- **When**：用户分别使用「手机号+密码」与「手机号+短信验证码」登录，随后请求 `GET /api/v1/auth/me`。
- **Then**：两种方式均签发商家端 HttpOnly Cookie，`/api/v1/auth/me` 返回正确的用户角色、租户状态及可访问门店列表；错误密码返回 `401 AUTH_INVALID_CREDENTIALS`（`COPY-05`）。
- **验证方式**：API 集成测试 + 前端测试。

### AC-05：商家自助找回密码并自动踢出旧会话
**关联**：FR-04, FR-07, BR-06, UI-03, COPY-11
- **Given**：商家账号已在浏览器 A 登录并持有有效 Session。
- **When**：用户在 `/forgot-password` 通过有效 `reset_password` 验证码重置为新密码。
- **Then**：数据库密码哈希更新，旧密码无法再登录，新密码可登录；浏览器 A 原有会话再次请求任意受保护接口时立即返回 `401 AUTH_SESSION_EXPIRED`。
- **验证方式**：API 集成测试 + 前端测试。

### AC-06：双端入口与会话严格隔离
**关联**：FR-03, FR-05, FR-06, BR-02, UI-05
- **Given**：存在 `platform_admin` 账号（由初始化脚本创建）和 `tenant_owner` 账号。
- **When**：1) 管理员尝试登录商家端；2) 商家尝试登录管理端；3) 携带商家端 Cookie 请求 `/api/v1/admin/*`；4) 携带管理端 Cookie 请求商家端接口；5) 打开管理端 `/login` 页面检查 UI。
- **Then**：1)~4) 均被拒绝（`401` 或 `403`）；5) 管理端登录页仅显示手机号+密码表单，不存在任何注册或找回密码入口。
- **验证方式**：API 集成测试 + 前端渲染测试。

### AC-07：Redis Session 滑动续期与 5 会话并发上限
**关联**：FR-06, BR-05
- **Given**：商家端 TTL 为 7 天，管理端 TTL 为 24 小时，单账号并发上限 5。
- **When**：1) 已登录会话在一段时间后再次发起合法请求；2) 同一账号连续在 6 个独立会话登录。
- **Then**：1) Redis 中该 Session TTL 被刷新续期；2) 第 6 次登录成功后，第 1 次创建的会话被立即挤出失效（请求返回 `401 AUTH_SESSION_EXPIRED`），第 2~6 个会话保持有效。
- **验证方式**：API + Redis 7 真库集成测试。

### AC-08：主动登出与管理员单账号/租户级强踢下线
**关联**：FR-07, FR-11, BR-06, BR-12, UI-05, COPY-18
- **Given**：租户 T 下有 2 个不同账号各自持有活跃商家端会话。
- **When**：1) 账号 1 主动点击退出登录；2) 平台管理员对账号 2 执行单账号强踢；3) 平台管理员对租户 T 执行租户级强踢。
- **Then**：对应会话立即从 Redis 删除，被踢账号下次请求返回 `401 AUTH_SESSION_EXPIRED` 并跳转登录页展示 `COPY-13`；强踢操作在 `audit_logs` 中留下完整审计记录。
- **验证方式**：API + PG16 + Redis 7 集成测试。

### AC-09：`X-Store-Id` 门店切换与越权拦截
**关联**：FR-08, BR-07, UI-04
- **Given**：租户 A 拥有门店 S1、S2，租户 B 拥有门店 S3；`tenant_owner` 属租户 A，`store_operator` 绑定门店 S1。
- **When**：1) `tenant_owner` 携带 `X-Store-Id: S2` 请求；2) `tenant_owner` 携带 `X-Store-Id: S3`（他租户门店）请求；3) `store_operator` 携带 `X-Store-Id: S2`（非本人绑定门店）请求。
- **Then**：1) 请求通过且上下文 `storeId = S2`；2) 与 3) 均返回 `403 AUTH_FORBIDDEN`。
- **验证方式**：API 集成测试 + 前端门店切换器测试。

### AC-10：按需触发 KYB（仅直播/AI 外呼拦截）与可关闭福利引导条
**关联**：FR-09, BR-08, UI-04, COPY-14~16
- **Given**：新注册租户处于 `UNVERIFIED` 状态。
- **When**：1) 主理人首次登录进入 `/workbench` 并点击关闭顶部福利引导条后刷新页面；2) 主理人调用基础经营写接口（如新增门店 `POST /api/v1/stores`）；3) 主理人与店长分别触发直播/AI 外呼受限入口或直接调用带 `requireKyb` 的接口。
- **Then**：1) 首次顶部展示 `COPY-14`，关闭后刷新不再出现；店长登录不展示顶部福利引导条；2) 基础经营写接口正常放行（不被 KYB 拦截）；3) 直播/外呼入口原位弹出对应角色的 KYB 引导 `Modal`（`COPY-15` / `COPY-16`），点击「去完成企业认证」跳转 `/settings/kyb`；后端受限接口返回 `403`（`code: TENANT_UNVERIFIED`、`action: COMPLETE_KYB`）。
- **验证方式**：API 集成测试 + 前端组件测试。

### AC-11：账号禁用与租户状态拦截
**关联**：FR-03, FR-06, BR-09
- **Given**：账号被置为 `DISABLED`，或租户被置为 `ARCHIVED` / `FROZEN_READONLY`。
- **When**：尝试登录或持已有会话发起读写请求。
- **Then**：`DISABLED` 账号登录与会话请求均返回 `403 AUTH_ACCOUNT_DISABLED`；`ARCHIVED` 租户禁止登录；`FROZEN_READONLY` 租户允许读请求，写请求返回 `403 TENANT_FROZEN_READONLY`。
- **验证方式**：API 集成测试。

### AC-12：PG16 真库迁移与跨租户 RLS 隔离验证
**关联**：FR-12, BR-10, BR-11, NFR-01
- **Given**：本地或 CI 启动 Docker PG16 + Redis 7，执行 `pnpm db:migrate`（使用非超级用户应用角色连接），并写入租户 A 与租户 B 的 `tenants`/`stores`/`users` 数据。
- **When**：在 `withTenantTransaction(db, tenantA)` 中执行不带 `WHERE tenant_id` 的全表 `SELECT`、针对租户 B ID 的 `UPDATE` 与 `DELETE`。
- **Then**：`SELECT` 仅返回租户 A 数据（0 条租户 B 数据）；`UPDATE`/`DELETE` 影响行数为 0，租户 B 数据完好无损。
- **验证方式**：PG16 真库集成测试（`packages/db` 与 `apps/api`）。

### AC-13：移除开发态 Header 注入与管理端真库联通
**关联**：CHG-01, CHG-02, CHG-03
- **Given**：`apps/api` 启动并连接真库。
- **When**：1) 不携带有效 Cookie，仅伪造 `x-tenant-id`/`x-user-id`/`x-user-role: platform_admin` 请求 `/api/v1/admin/tenants`；2) 管理员真实登录后查询 `/api/v1/admin/tenants`。
- **Then**：1) 返回 `401 AUTH_UNAUTHORIZED`；2) 返回 PG16 真库中实际存在的租户分页列表（含新自助注册的 `UNVERIFIED` 租户）。
- **验证方式**：API 集成测试。

### AC-14：工程与 UI 规范门禁全绿
**关联**：NFR-05, BR-11
- **Given**：完成全部 997 前后端与数据库代码实现。
- **When**：执行 `pnpm build && pnpm typecheck && pnpm test && pnpm check:constraints`。
- **Then**：全部退出码为 0，零 TypeScript 错误、零测试失败、零硬编码 Hex、零紫色样式、零物理外键与缺失表注释。
- **验证方式**：自动化 CI/本地命令检查。

## 待确认事项

无（业务规则、注册字段、会话策略、UNVERIFIED 交互与短信限流口径已全部由需求负责人确认）。

> 注：以下纯工程选型留待 `my-create-design` 技术设计阶段定稿，不阻塞 PRD 评审：
> 1. `prod` 环境短信服务商具体 Adapter 选型（如阿里云 SMS 或腾讯云 SMS）及对应环境变量命名；
> 2. PG16 本地 `docker-compose.yml` 中非超级用户应用角色（`NOBYPASSRLS`）的初始化脚本细节。

## 变更记录（维护时）

| 日期 | 变更及依据 | 影响的编号/范围 |
|---|---|---|
| 2026-12-01 | 首版 PRD 创建，依据 `BRIEF.md`、`context/_INDEX.md` 及需求负责人 4 项确认决策 | 全文 |
| 2026-12-01 | 调整为按需触发企业认证：仅 AI 外呼与直播强制 KYB，基础经营能力免认证开放；顶部提示条改为可关闭福利引导条 | US-04, BF-04, FR-09, UI-04, BR-08, COPY-14~17, AC-10 |
