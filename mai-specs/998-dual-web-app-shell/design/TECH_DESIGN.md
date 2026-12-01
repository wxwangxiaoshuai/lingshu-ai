# 管理端与商家端页面框架 技术方案

> Feature：998 | 有效需求来源：[PRD.md](../spec/PRD.md)（2026-12-01 定稿） | Profile：`standard` | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main@3087cae` | 状态：待评审

[返回需求简报](../BRIEF.md)

## 需求依据与验收

本方案基于 [PRD.md](../spec/PRD.md)（唯一需求与 AC 维护源）编写，完整覆盖以下需求与验收标准：

- **功能需求**：`FR-01`（商家端工程初始化与默认路由）、`FR-02`（商家端顶栏/单层侧边栏/门店切换/双账本摘要卡）、`FR-03`（设置二级子导航、门店上下文与双画布容器）、`FR-04`（管理端 4 领域轻分组壳层与完整路由表）、`FR-05`（导航按角色裁剪与路由权限守卫）、`FR-06`（通用状态组件与 6 类统一 `ErrorPage`）、`FR-07`（双端独立 `AuthLayout`）、`FR-08`（管理端既有总览/租户/计价页面无损迁移）。
- **业务规则与硬约束**：`BR-01`~`BR-06`、`NFR-01`~`NFR-04`（零紫色与禁硬编码 Hex 静态门禁 `pnpm check:constraints`、WAI-ARIA 键盘无障碍、三档视口响应式、全量 Monorepo 构建/类型/单测通过）。
- **验收标准**：`AC-01`~`AC-05`（详见 [PRD.md §9](../spec/PRD.md#9-验收标准acceptance-criteria)）。
- **明确不做范围**：真实登录注册与 Cookie/Redis Session（997）、门店/团队/租户 CRUD（996）、KYB 与双账本明细（002）、AI 总管家流式对话（007）、全局搜索/通知/会话回放/桌面端集成（008/010/011/012）。

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **MVP 最小复杂度闭环**：以“可独立构建运行、URL 可直达刷新、权限双校验、状态全兜底、997/996/002/007 零改造挂载”为目标，不预建动态远程菜单下发、微前端基座或复杂全局状态库。
2. **共享视觉壳层与路由解耦**：将视觉同源的页面壳层（`AppShell`、`AuthLayout`、`PageContainer`）与通用状态组件（`PageSkeleton`、`EmptyState`、`ComingSoonState`、`ErrorPage`）下沉至 `packages/ui`，且 **`packages/ui` 不依赖路由库**，通过 `renderLink` / `onNavigate` 回调与业务应用解耦。
3. **双端严格隔离（`BR-01`）**：`apps/web-merchant`（端口 `5173`）与 `apps/web-admin`（端口 `5174`）各自维护独立的路由注册表、权限守卫与 `SessionContext`，杜绝 `apps/*` 跨端互引（满足 `scripts/check-constraints.mjs`）。
4. **复用既有资产**：直接复用 `@lingshu/ui` 的 `tokens.css`、`FeishuButton`、`LarkCard`、`MetricCapsule`、`LightTable`、`TopBanner`、`InlineCallout`、`StatusBadge`、`AppToaster`、`toast` 与 `@radix-ui/react-dialog`，以及 `@lingshu/shared` 的 `USER_ROLES`、`ROLE_PERMISSIONS`、`hasPermission`、`PlanCode`、`TenantStatus`。
5. **100% 满足硬约束**：所有样式与 `ErrorPage` 的 6 张语义 SVG 插画均仅使用 `@lingshu/ui/tokens.css` 语义 Token / Tailwind 语义类，零硬编码 Hex、零紫色、零 `console.log`、零 `any`、零 `window.alert/confirm`。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph Shared["packages/shared（SSOT 领域真源）"]
        PERM["ROLE_PERMISSIONS / hasPermission<br/>+ hasAnyPermission（新增）"]
        ENUMS["USER_ROLES / PLAN_CODES / TENANT_STATUSES"]
    end

    subgraph UI["packages/ui（路由无关共享壳层与状态库）"]
        TOKENS["tokens.css（零紫色语义 Token）"]
        BASE["既有组件：FeishuButton / TopBanner / LightTable<br/>MetricCapsule / LarkCard / InlineCallout / AppToaster"]
        SHELL["新增壳层：AppShell / PageContainer / AuthLayout"]
        STATES["新增状态：PageSkeleton / EmptyState<br/>ComingSoonState / ErrorPage（6 类 + 语义 SVG）"]
    end

    subgraph Merchant["apps/web-merchant（新建，:5173）"]
        M_SESS["MerchantSessionProvider<br/>（998 预览态 → 997 替换）"]
        M_ROUTER["react-router 路由表 + RouteGuard<br/>（10 一级 + 5 设置子页 + /login /register）"]
        M_LAYOUT["MerchantAppShell<br/>（门店切换器 + 双账本摘要卡 + 审批角标）"]
        M_PAGES["WorkbenchPreview / SettingsLayout / ComingSoon"]
    end

    subgraph Admin["apps/web-admin（升级，:5174）"]
        A_SESS["AdminSessionProvider<br/>（998 预览态 → 997 替换）"]
        A_ROUTER["react-router 路由表 + RouteGuard<br/>（系统概览 + 4 领域 17 入口 + /login）"]
        A_LAYOUT["AdminAppShell<br/>（4 领域轻分组侧边栏）"]
        A_PAGES["OverviewPage / TenantsPage / BillingPage<br/>（无损迁移 M1）+ ComingSoon"]
        A_API["api-client.ts（增强 ApiHttpError 状态码归类）"]
    end

    M_ROUTER --> M_SESS
    M_ROUTER --> M_LAYOUT
    M_LAYOUT --> SHELL
    M_PAGES --> STATES
    M_SESS --> PERM

    A_ROUTER --> A_SESS
    A_ROUTER --> A_LAYOUT
    A_LAYOUT --> SHELL
    A_PAGES --> STATES
    A_PAGES --> BASE
    A_PAGES --> A_API
    A_SESS --> PERM

    SHELL --> TOKENS
    STATES --> TOKENS
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
|---|---|---|---|---|
| D1：客户端路由库选型 | 引入 `react-router`（v7，声明式 `BrowserRouter` + `Routes`）。React 19 兼容成熟、无需额外 Vite 代码生成插件、支持 `MemoryRouter` 低成本单测。 | 备选 `@tanstack/react-router` 类型推断更强，但需引入文件路由编译插件与额外学习成本，超出 MVP 需求。 | 待方案评审确认 | [§2.1.3](#213-接口设计) |
| D2：导航图标与错误插画策略 | 引入 `lucide-react` 作为顶栏与双端侧边栏（27 个入口）线性图标库；`ErrorPage` 的 6 张场景插画采用纯内联语义 Token SVG（`currentColor` / `var(--color-*)`）。 | 备选全手写 SVG 维护成本高；`lucide-react` 按需 Tree-shaking 且天然符合 1.5px 飞书线性风与零硬编码 Hex 门禁。 | 待方案评审确认 | [§2.3.1](#231-packagesui-共享壳层与统一状态组件) |
| D3：`packages/ui` 与路由解耦 | `AppShell`、`ErrorPage`、`ComingSoonState` 不引入 `react-router`，导航渲染通过 `renderLink`（或 `onNavigate`）注入。 | 略增加调用侧 5 行封装代码，但保持 `@lingshu/ui` 纯净（桌面端 `desktop-agent` 与 `ui-preview` 无需背负路由依赖）。 | 待方案评审确认 | [CODE_DESIGN.md §1](CODE_DESIGN.md#1-packagesui-共享壳层与状态组件契约) |
| D4：折叠 Tooltip 与门店/用户 Popover 实现 | 在 `packages/ui` 按需引入 `@radix-ui/react-tooltip` 与 `@radix-ui/react-popover`；窄屏左侧导航抽屉复用已有 `@radix-ui/react-dialog`。 | 备选纯 CSS Tooltip + 手写弹出层，但键盘聚焦、ESC 关闭、焦点返还和视口防溢出容易遗漏，违反 `NFR-02`。 | 待方案评审确认 | [§2.3.1](#231-packagesui-共享壳层与统一状态组件) |
| D5：998 与 997 会话解耦（临时默认态） | 定义 `MerchantSessionContext` / `AdminSessionContext` 契约；998 阶段默认提供内存态开发/预览 Provider（支持查询参数或测试注入角色切换），不阻断独立验收。 | 临时方案退出条件：Feature 997 交付 `/api/v1/auth/me` 与 Cookie Session 后，替换 `SessionProvider` 内部数据源并移除预览回退，壳层零改动。 | 待方案评审确认 | [CODE_DESIGN.md §2](CODE_DESIGN.md#2-会话上下文与权限路由守卫) |
| D6：管理端本地联调开发态头与清理冗余文件 | 现状 `apps/web-admin` 的 `src/api-client.ts` 未带 header，而 `apps/api/src/modules/m1/m1.routes.ts` 要求 `x-tenant-id`/`x-user-id`/`x-user-role`。删除无引用的 `src/lib/api-client.ts`，仅在 `apps/web-admin/vite.config.ts` dev proxy 注入可开关的开发态头（绝不进生产包）。 | 临时方案退出条件：Feature 997 切换为 Cookie/Redis Session 后移除 Vite dev proxy 中的开发态头；支持 `VITE_DISABLE_DEV_ADMIN_HEADERS=true` 随时关闭以验证真实 401。 | 已按评审 P1-01 修订 | [§2.3.3](#233-appsweb-admin-管理端升级与-m1-无损迁移) |
| D7：前端组件与路由测试基建 | 引入 `jsdom`、`@testing-library/react`、`@testing-library/jest-dom`（devDependencies），为 `packages/ui`、`apps/web-merchant`、`apps/web-admin` 配置 `vitest.config.ts`（`environment: 'jsdom'`），移除 `--passWithNoTests`。 | 少量新增测试开发依赖，但确保 `AC-01`~`AC-03` 的角色裁剪、6 类 `ErrorPage` 与键盘无障碍均可自动验证而非空跑。 | 已按评审 P1-02 补齐 | [§2.2](#22-配置变更) |
| D8：`@lingshu/shared` 浏览器安全子路径导出 | `@lingshu/shared` 主入口 `index.ts` 导出了依赖 `node:crypto` 的 `ids.ts` 与依赖 `pino` 的 `logger.ts`。在 `packages/shared/package.json` 增加 `"./permissions"` 子路径导出（仅依赖零外部依赖的 `errors.ts`），前端 runtime 权限导入统一走 `@lingshu/shared/permissions`。 | 仅增 4 行 `exports` 声明，不拆分新包、不破坏服务端主入口，彻底避免 Vite 浏览器构建拉入 Node 模块。 | 已按评审 P0-01 补齐 | [§2.1.3](#213-接口设计) |

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

本次不涉及数据库表结构与后端 Schema 变更，仅定义前端壳层、路由元信息、会话上下文与错误态的 TypeScript 类型契约（复用 `@lingshu/shared` 的 `UserRole`、`PermissionCode`、`PlanCode`、`TenantId`、`StoreId`、`UserId`）。

1. **导航项与分组模型（`packages/ui/src/app-shell.tsx`）**：
   - `NavItem`：`id`、`label`、`path`、`icon: ReactNode`、`badge?: number | string`、`badgeTone?: 'orange' | 'blue' | 'gray'`、`locked?: boolean`（套餐权益锁定标识）、`lockHint?: string`。
   - `NavGroup`：`id`、`title?: string`（无标题时渲染为顶部独立项，如管理端「系统概览」或商家端单层列表）、`items: readonly NavItem[]`。
   - 约束：仅支持至多一层扁平分组（`NavGroup[]` → `NavItem[]`），类型层面禁止递归 `children`，从结构上杜绝多级树形折叠菜单。
2. **路由元信息注册表（各端 `src/router/routes.tsx`）**：
   - `AppRouteMeta`：`path`、`title`、`description`（供 `ComingSoonState` 展示）、`requiredPermissions?: readonly PermissionCode[]`（满足任一即可放行；缺省表示登录后通用或公开）、`entitlementKey?: string`（可选套餐权益键）、`canvasMode?: 'standard' | 'immersive'`（默认 `'standard'`）、`navGroup?: string`、`navId?: string`。
3. **会话上下文模型（双端隔离）**：
   - 商家端 `MerchantSession`：`status: 'loading' | 'authenticated' | 'unauthenticated'`、`user: { id: UserId; name: string; role: Exclude<UserRole, 'platform_admin'>; avatarText?: string } | null`、`tenant: { id: TenantId; name: string; planCode: PlanCode; planName: string; creditBalance: number; telecomBalanceMicros: number; entitlementKeys?: readonly string[] } | null`、`stores: readonly StoreSummary[]`、`currentStoreId: StoreId | null`、`pendingApprovalCount: number`、`setCurrentStoreId(storeId: StoreId): void`、`logout(): Promise<void> | void`。
   - 管理端 `AdminSession`：`status: 'loading' | 'authenticated' | 'unauthenticated'`、`user: { id: UserId; name: string; role: 'platform_admin'; avatarText?: string } | null`、`logout(): Promise<void> | void`。
4. **统一错误页变体（`packages/ui/src/error-page.tsx`）**：
   - `ErrorPageVariant = '401' | '403' | '404' | '429' | '500' | 'network'`。
   - 每种变体内置 PRD `COPY-04 ~ COPY-06`、`COPY-09 ~ COPY-11` 的默认标题、说明与主/次按钮文案，同时允许调用方覆盖说明、注入回调（`onPrimaryAction` / `onSecondaryAction`）与传入 `primaryLoading`、`roleLabel`、`errorMessage`、`retryAfterSeconds`。

#### 2.1.2 数据流设计

```mermaid
flowchart LR
    URL["浏览器 URL 变更"] --> MATCH{"路由匹配"}
    MATCH -->|"/login /register"| AUTH["AuthLayout（独立双栏壳）"]
    MATCH -->|"未知路径 *"| E404["AppShell + ErrorPage(404)"]
    MATCH -->|"已登记业务路由"| SESS{"SessionContext 状态"}
    SESS -->|"loading"| SKEL["AppShell + PageSkeleton"]
    SESS -->|"unauthenticated"| E401["ErrorPage(401) → /login?redirect=..."]
    SESS -->|"authenticated"| PERM{"hasAnyPermission(role, required)"}
    PERM -->|"无权"| E403["AppShell + ErrorPage(403)"]
    PERM -->|"有权"| ENT{"套餐权益校验（可选）"}
    ENT -->|"未开通"| UPGRADE["AppShell + 升级引导空态"]
    ENT -->|"已开通"| PAGE["AppShell + 业务页 / ComingSoonState"]
    PAGE -->|"渲染异常"| E500["AppErrorBoundary → ErrorPage(500)"]
    PAGE -->|"API 请求异常"| APIERR{"ApiHttpError 状态码"}
    APIERR -->|"401 / 403 / 429 / 5xx / network"| ERRVIEW["整页 ErrorPage 或局部 InlineCallout"]
```

- **侧边栏折叠状态流**：桌面端折叠布尔值持久化至 `localStorage`（商家端键 `ls.merchant.sidebar.collapsed`，管理端键 `ls.admin.sidebar.collapsed`），读取失败或 SSR/隐私模式下优雅降级为展开态；视口 `< 1024px` 时通过 `matchMedia('(min-width: 1024px)')` 自动切换为抽屉模式，不覆盖用户的桌面端记忆。
- **门店切换数据流（商家端）**：`MerchantSessionProvider` 维护 `currentStoreId`（默认取 `stores[0].id`，变更时写入 `localStorage` 键 `ls.merchant.currentStoreId` 并更新 React Context）；所有订阅 `useMerchantSession()` 的子组件即时感知新 `storeId`，997 接入 HTTP 客户端后直接读取该 `storeId` 注入 `X-Store-Id` 请求头并触发 `queryClient.invalidateQueries()`。

#### 2.1.3 接口设计

1. **`@lingshu/shared` 新增权限组合函数与浏览器安全子路径（`packages/shared/src/permissions.ts`、`packages/shared/package.json`）**：
   - `hasAnyPermission(role: UserRole, permissions?: readonly PermissionCode[]): boolean`：当 `permissions` 为空或未传时返回 `true`；否则返回 `permissions.some((p) => hasPermission(role, p))`。
   - `packages/shared/package.json` 新增 `"./permissions": { "types": "./dist/permissions.d.ts", "import": "./dist/permissions.js" }`；浏览器端 runtime 统一从 `@lingshu/shared/permissions` 导入权限函数（纯类型导入仍可使用 `import type ... from '@lingshu/shared'`），避免 Vite 打包拉入 `ids.ts`（`node:crypto`）与 `logger.ts`（`pino`）。
2. **`@lingshu/ui` 新增导出（`packages/ui/src/index.tsx`）**：
   - `AppShell`（主框架容器）、`PageContainer`（`standard` / `immersive` 画布容器）、`AuthLayout`（双端独立认证页壳）
   - `PageSkeleton`（`variant?: 'dashboard' | 'table' | 'detail' | 'workbench'`）、`EmptyState`、`ComingSoonState`、`ErrorPage`（含 `ErrorPageVariant`、`ErrorPageProps`）、`AppErrorBoundary`（共享 React 渲染异常边界）
   - `Tooltip`（基于 `@radix-ui/react-tooltip` 轻量封装）、`Popover`（基于 `@radix-ui/react-popover` 轻量封装）
3. **管理端既有 HTTP API 契约（100% 保持兼容，`BR-06`）**：
   - `GET /api/v1/admin/overview` → `OverviewData`（`/overview` 消费）
   - `GET /api/v1/admin/tenants?page=1&pageSize=20` → `PagedResult<TenantRow>`（`/tenants` 消费）
   - `GET /api/v1/admin/pricing/rate-cards` → `RateCard[]`（`/billing` 消费）
   - `PATCH /api/v1/admin/pricing/rate-cards/:meterKey` → `RateCard`（`/billing` 热调操作消费）
   - `adminFetch` 失败时抛出结构化 `ApiHttpError`（包含 `status: number | 'network'`、`code?: string`、`message: string`），用于精确映射 `ErrorPage` 变体。

### 2.2 配置变更

| 配置项 | 当前用途与来源 | 默认值/缺失行为 | 生效时机 |
|---|---|---|---|
| `apps/web-merchant/package.json` | 新增工作区包 `@lingshu/web-merchant`，纳入 `pnpm-workspace.yaml`（已含 `apps/*`）与 `turbo.json` 流水线 | `dev` 监听 `5173`，`build`/`typecheck`/`test` 与 `web-admin` 对齐 | 安装依赖后生效 |
| `apps/web-merchant/vite.config.ts` | Vite 6 + React + Tailwind v4 配置，代理 `/api` 至 `http://localhost:3000` | 与 `apps/web-admin/vite.config.ts` 一致 | 开发启动与构建时 |
| `apps/web-admin/vite.config.ts`（dev proxy） | 在 997 Cookie Session 落地前，仅开发代理层为 `/api/v1/admin` 注入 `X-Tenant-Id`/`X-User-Id`/`X-User-Role` 供 M1 接口本地联调 | 默认开启；设 `VITE_DISABLE_DEV_ADMIN_HEADERS=true` 时关闭以验证真实 401；生产构建不生效 | 仅 `vite dev` 运行时 |
| `vitest.config.ts`（`ui`/`web-merchant`/`web-admin`） | 启用 `environment: 'jsdom'`，配合 `jsdom` + `@testing-library/react` 运行前端组件与路由测试 | 强制运行真实测试，移除 `--passWithNoTests` | `pnpm test` 时 |
| `ls.{merchant\|admin}.sidebar.collapsed` | 浏览器 `localStorage` 记忆桌面端侧边栏折叠状态 | 缺失或读取异常时默认 `false`（展开） | 页面初始化渲染时 |
| `ls.merchant.currentStoreId` | 浏览器 `localStorage` 记忆商家端当前选中门店 | 缺失或不在当前 `stores` 列表中时回退至 `stores[0].id` | 商家端会话初始化时 |

### 2.3 分模块详细设计

#### 2.3.1 `packages/ui` 共享壳层与统一状态组件

- **新增文件**：
  - `packages/ui/src/app-shell.tsx`：`AppShell` + `PageContainer`。
    - 结构：顶部 Skip Link（`<a href="#main-content" className="sr-only focus:not-sr-only ...">跳到主内容</a>`）→ 固定 `56px` `<header>`（品牌区 + 折叠/抽屉触发按钮 + 全局搜索触发框 + 右侧操作槽）→ 下方 Flex 容器（左侧 `<nav aria-label={navAriaLabel}>` + 右侧 `<div className="min-w-0 flex-1 flex flex-col">` 内含可选 `TopBanner` 槽位与 `<main id="main-content">`）。
    - 侧边栏宽度：支持通过 `sidebarWidth?: 'merchant' | 'admin'` 精确切换 `220px`（`w-[220px]`）与 `228px`（`w-[228px]`），折叠态统一 `64px`（`w-16`）。内部超出视口高度时独立 `overflow-y-auto`。
    - 折叠态 Tooltip：仅在桌面折叠态下用 `Tooltip` 包裹导航项，悬浮或键盘聚焦时在右侧展示入口名称；每个导航项设置 `aria-current={active ? 'page' : undefined}` 与 `aria-label={item.label}`。
    - 窄屏抽屉（`< 1024px`）：基于 `@radix-ui/react-dialog` 实现左侧抽屉（`inset-y-0 left-0 w-[260px]`），点击导航项自动关闭，`ESC` 关闭并由 Radix 原生将焦点返回顶栏触发按钮。
    - 全局搜索快捷键（`P2-02`）：`AppShell` 统一监听 `(e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k'`，当焦点位于输入框（`input`/`textarea`/`select`/`[contenteditable]`）或当前存在打开的 `[role="dialog"]` 时自动跳过防冲突；搜索触发框按平台展示 `⌘K`（macOS）或 `Ctrl K`（Windows/Linux）。
    - 禁用硬编码颜色：全部采用 `bg-surface`、`bg-surface-subtle`、`bg-surface-selected`、`text-brand-action`、`border-hairline`、`border-outline`、`text-content`、`text-content-muted` 等语义类。
  - `packages/ui/src/auth-layout.tsx`：`AuthLayout`。
    - 锚定 `docs/ui/灵枢 AI 企业经营平台登录页-5.png`：顶部轻品牌栏（Logo +「灵枢 AI · LingShu AI」+ 标语 + 可选右上角辅助槽）+ 主体左右分栏（桌面端 `lg:grid-cols-2`，左侧 `bg-surface-selected/50` 品牌价值区与能力胶囊，右侧居中 `max-w-[440px]` 白卡 `rounded-2xl border border-outline bg-surface p-8`，窄屏自动隐藏左栏）+ 底部合规信任标语。
  - `packages/ui/src/state-views.tsx`：`PageSkeleton`、`EmptyState`、`ComingSoonState`。
    - `PageSkeleton`：提供 `dashboard`（4 格指标骨架 + 表格行骨架）、`table`（表头 + 5 行骨架）、`detail`、`workbench` 四种结构化骨架，使用 `bg-surface-subtle motion-safe:animate-pulse`，杜绝全屏转圈。
    - `EmptyState`：居中图标、标题、说明及可选操作按钮。
    - `ComingSoonState`：按 `COPY-03` 渲染 `{moduleName}即将上线`、规划用途说明与「返回{homeLabel}」主按钮。
  - `packages/ui/src/error-illustrations.tsx` & `packages/ui/src/error-page.tsx`：`ErrorPage`。
    - 6 张轻量微立体 SVG 插画（401 账号卡片锁、403 盾牌锁、404 浏览器放大镜、429 限流仪表盘、500 服务器与暖橙告警三角、network 断连 Wi-Fi），**全部使用 `var(--color-brand)` / `var(--color-brand-action)` / `var(--color-surface-selected)` / `var(--color-outline)` / `var(--color-warning)` 等 CSS 变量或 Tailwind 语义类**，零硬编码 Hex。
    - 布局锚定 `docs/ui/灵枢AI错误页面控制台_mockup.webp`：居中白卡（`max-w-[480px]`，`rounded-2xl border border-outline bg-surface p-8 text-center`），依次为插画、`text-heading font-semibold` 标题、`text-body text-content-muted` 说明、最多 1 主（`variant="primary"`）1 次（`variant="secondary"`）按钮栏。
    - `429` 支持可选 `retryAfterSeconds` 倒计时禁用主按钮；`401`/`403`/`404`/`500`/`network` 均按 PRD `COPY-04~06/09~11` 内置默认文案与交互契约（其中 `403` 申请权限、`500` 查看状态、`429` 查看限流策略、`network` 检查网络内置默认 Toast 提示，调用方仍可覆写）。
  - `packages/ui/src/error-boundary.tsx`：`AppErrorBoundary`（共享 React 渲染异常边界）。捕获子树渲染异常后展示 `ErrorPage(variant="500", fullPage)`，点击「重新加载」执行边界重置并支持触发页面刷新。
  - `packages/ui/src/overlays.tsx`：基于 `@radix-ui/react-tooltip`、`@radix-ui/react-popover` 的极简语义封装（`TooltipProvider`、`Tooltip`、`Popover`），统一圆角、描边与 `shadow-overlay`。

#### 2.3.2 `apps/web-merchant` 商家端工程与页面框架

- **工程骨架**：
  - 参照 `apps/web-admin` 创建 `package.json`（`@lingshu/web-merchant`）、`vite.config.ts`（`:5173` + `/api` 代理）、`tsconfig.json`、`index.html`、`src/index.css`（`@import "tailwindcss"; @import "@lingshu/ui/tokens.css";`）、`src/main.tsx`（`QueryClientProvider` + `BrowserRouter` + `MerchantSessionProvider` + `App`）。
- **核心模块**：
  - `src/session/merchant-session.tsx`：`MerchantSessionProvider` 与 `useMerchantSession()`。998 默认提供可验证的演示会话（`tenant_owner`，多门店：如「静安旗舰店」「徐汇体验店」，套餐「成长版」，算力积分与通讯余额示例值），同时支持在开发模式通过 `?demoRole=store_operator|store_manager|tenant_owner&demoStores=1` 快速切换角色和单/多店，方便人工与自动化验收（生产构建仅走正式会话逻辑，997 替换内部 fetch 即可）。
  - `src/router/routes.tsx`：声明式路由与导航清单（SSOT），严格对齐 PRD §8A 表：
    - 10 个一级入口：`/workbench`（默认）、`/dashboard`、`/agents`、`/content`、`/growth`、`/reach`、`/crm`、`/approvals`、`/knowledge`、`/settings`。
    - 5 个设置子路由：`/settings/stores`、`/settings/team`、`/settings/kyb`、`/settings/billing`、`/settings/desktop`。访问 `/settings` 时自动重定向至当前角色首个有权子路由（全无权则渲染 403）。
    - 公开认证路由：`/login`、`/register`（渲染 `AuthLayout` + `COPY-08` 占位提示与体验跳转）。
    - 兜底路由：`*` 渲染 `ErrorPage(variant="404")`。
  - `src/router/route-guard.tsx`：`RouteGuard` 组件，封装权限校验（`hasAnyPermission`）、未登录拦截（401）与套餐权益门禁（可选升级引导）。
  - `src/layout/MerchantAppShell.tsx`：组合 `@lingshu/ui` `AppShell` 与商家端专属插槽：
    - 侧边栏顶部：`StoreSwitcher`（仅 1 家门店且无 `store.manage` 权限时纯静态展示；多门店时用 `Popover` 展示门店清单，选中后调用 `setCurrentStoreId`；折叠态收起为门店图标 + Tooltip）。
    - 侧边栏中部：经 `hasAnyPermission` 过滤后的单层入口列表，「审批中心」透传暖橙数字角标（`pendingApprovalCount > 0` 时展示）。
    - 侧边栏底部：`PlanLedgerSummaryCard`（展示套餐名；仅当具备 `billing.view` 权限时展示算力积分与通讯余额，数字使用 `font-mono`；点击跳转 `/settings/billing`；折叠态收起为图标 + Tooltip）。
    - 顶栏右侧：全局搜索框（占位 `COPY-02`，点击或 `⌘K`/`Ctrl+K` 弹 `toast.info('全局搜索功能即将上线')`）、通知图标、帮助图标、用户头像 `Popover`（角色标签 + 退出登录动作）。
  - `src/pages/WorkbenchPage.tsx`：`immersive` 画布下的「AI 经营总管家」骨架预览页（`COPY-01` 文案 + 快捷场景卡片直达其他已落位路由）。
  - `src/pages/SettingsLayout.tsx`：`standard` 画布下的页内二级横向子导航（按角色权限过滤 5 个子 Tab，带 `aria-current="page"`），下方 `<Outlet />` 挂载对应子页（998 挂 `ComingSoonState`，996/002/010 直接替换路由组件）。

#### 2.3.3 `apps/web-admin` 管理端升级与 M1 无损迁移

- **核心模块**：
  - `src/session/admin-session.tsx`：`AdminSessionProvider` 与 `useAdminSession()`（默认 `platform_admin` 预览态，997 接入真实会话后无缝替换）。
  - `src/api-client.ts`：保留现有 `adminFetch<T>` 签名与 `credentials: 'same-origin'`，新增 `ApiHttpError` 类（区分 `401` / `403` / `429` / `500` / `network`），便于页面层将请求失败准确映射为 `ErrorPage` 或 `InlineCallout`。同步删除无引用的历史冗余文件 `src/lib/api-client.ts`。
  - `src/router/routes.tsx`：严格对齐 PRD §8B 表，定义 1 个顶部独立入口（`/overview`）+ 4 个领域轻分组共 17 个入口（租户与客户 4 项、AI 能力与运行 5 项、运营与风控 4 项、系统配置 4 项）+ `/login`（无注册入口，符合 `BR-01`）+ `*`（404）。
  - `src/layout/AdminAppShell.tsx`：组合 `@lingshu/ui` `AppShell`（`sidebarWidth="admin"`），顶栏展示「灵枢 AI」+「管理控制台」标签、搜索框（`COPY-02`）、通知、帮助、管理员菜单；侧边栏渲染 4 领域轻分组（折叠态以细分隔线区隔分组 + Tooltip）。
  - **既有 M1 页面无损迁移（`FR-08`、`BR-06`）**：
    - `src/pages/OverviewPage.tsx`（`/overview`）：迁移原 4 格 `MetricCapsule`（`GET /api/v1/admin/overview`），加载态升级为 `PageSkeleton(variant="dashboard")`，失败态按 `ApiHttpError` 展示可重试错误态；下方增加「常用治理快捷入口」卡片（直达 `/tenants`、`/billing`）。
    - `src/pages/TenantsPage.tsx`（`/tenants`）：迁移原「商家租户与双账本总览」`LightTable`（`GET /api/v1/admin/tenants?page=1&pageSize=20`），保留所有列与格式，加载态用 `PageSkeleton(variant="table")`，空态用 `EmptyState`，预留顶部筛选工具栏扩展位给 996。
    - `src/pages/BillingPage.tsx`（`/billing`）：迁移原「热更新计价倍率配置（`pricing_rate_cards`）」`LightTable` 与 `+1 点热调` `PATCH` Mutation + `toast.success` / `toast.error` 反馈；页内使用轻量 Tab 栏（首期激活「计价倍率配置」，预留「订阅套餐」等子 Tab 扩展位）。
    - 其余 14 个规划中路由统一挂载 `ComingSoonState`（主按钮「返回系统概览」跳 `/overview`）。

#### 2.3.4 规范文档核对

- PRD §7 要求同步 `.agents/skills/lingshu-ui-ux/references/scenarios-domain.md`。经核查，该文件已于 PRD 定稿时更新为最新双端骨架规范；实现阶段仅需复核实际路由路径、宽度（`220px` / `228px` / `64px`）与文案是否完全一致，无偏差则无需重复修改。

### 2.4 供评审的代码设计（for review check）

本次涉及跨包核心壳层抽象（`packages/ui`）、会话与权限路由守卫、双端路由表结构及错误态映射，代码骨架较多，已按模块单独整理至同目录附录 **[CODE_DESIGN.md](CODE_DESIGN.md)**（均标注为拟议设计代码，尚未写入生产源码）。

主文评审重点索引：
1. **`packages/ui` 壳层与错误页契约**（[CODE_DESIGN.md §1](CODE_DESIGN.md#1-packagesui-共享壳层与状态组件契约)）：核查 `AppShell` 是否真正路由无关、是否禁止多级树菜单、6 类 `ErrorPage` 文案与零硬编码 Hex SVG 方案。
2. **会话上下文与权限守卫**（[CODE_DESIGN.md §2](CODE_DESIGN.md#2-会话上下文与权限路由守卫)）：核查 `hasAnyPermission` 语义、401/403 拦截顺序、单/多门店切换规则及 997 替换边界。
3. **双端路由配置与设置子页重定向**（[CODE_DESIGN.md §3](CODE_DESIGN.md#3-双端路由配置与设置子页重定向)）：核查 `/settings` 自动跳转首个有权子页与管理端 4 领域分组映射。
4. **管理端错误归类与 M1 迁移**（[CODE_DESIGN.md §4](CODE_DESIGN.md#4-管理端-api-错误归类与既有页面迁移)）：核查 `ApiHttpError` 到 `ErrorPageVariant` 的映射以及原接口/Toast 行为零退化。

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| `ErrorPage` 内联 SVG 或新组件误用硬编码 Hex / 紫色类 | `pnpm check:constraints` 门禁失败，违反 `NFR-01` | 全部 SVG 使用 `var(--color-*)` 或 Tailwind 语义类（`text-brand-action` / `fill-surface-selected` 等），不在 CSS/TSX 写任何 `#xxx` | 执行 `pnpm check:constraints` 全绿 |
| `apps/web-merchant` 与 `apps/web-admin` 新增 `react-router` / `lucide-react` 与 React 19 peerDependency 冲突或类型报错 | `pnpm install` 警告或 `pnpm typecheck` 失败 | 选用已原生支持 React 19 的 `react-router@^7`、`lucide-react@^0.500` 及 `@radix-ui/react-tooltip` / `@radix-ui/react-popover` 最新稳定版 | 执行 `pnpm build && pnpm typecheck` 全绿 |
| 窄屏抽屉与桌面端折叠态混用导致状态错乱或焦点丢失 | `768px` 下抽屉无法关闭、ESC 后焦点丢失或出现横向滚动条 | 桌面折叠与窄屏抽屉拆分为独立状态；窄屏抽屉直接复用 `@radix-ui/react-dialog` 原生焦点陷阱与返还；主容器加 `min-w-0 overflow-x-hidden` | 自动化组件测试 + 浏览器 `1440px`/`1024px`/`768px` 实测 |
| 998 预览会话在生产构建或 997 接入时残留硬编码角色 | 产生越权展示风险或 997 改造面扩大 | 角色/门店调试查询参数仅在 `import.meta.env.DEV` 下生效；`SessionProvider` 作为唯一可替换边界，在代码中显式标注 997 退出点 | Code Review + 997 接入前核对 |
| 管理端直接刷新子路由（如 `/tenants`）在生产静态托管下返回 404 | 深链刷新失效 | Vite dev/preview 默认支持 SPA fallback；在文档与部署说明中明确生产静态托管需配置 `try_files $uri /index.html` | Vite dev & preview 刷新实测 |

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| `apps/web-admin` ↔ `apps/api`（`/api/v1/admin/*`） | **完全兼容**。不修改任何后端 URL、请求参数、响应 `ApiResult<T>` 结构及 `PATCH` 热调语义（`BR-06`）。 | 无 breaking change；用户访问旧入口 `/` 自动重定向至 `/overview`。 | 无需后端配套发版，前端可独立上线。 |
| `apps/web-admin/ui-preview` ↔ `@lingshu/ui` | **完全兼容**。`packages/ui` 仅增量新增导出，不改动既有组件（`FeishuButton`、`Modal`、`Drawer`、`LightTable` 等）签名。 | 无 breaking change。 | 无顺序依赖，验证 `pnpm --filter @lingshu/web-admin build:ui-preview` 通过即可。 |
| `apps/web-merchant`（新增）↔ 后续 Feature 997/996/002/007 | **前向兼容**。通过稳定路由路径、`SessionContext` 与 `AuthLayout` 插槽解耦。 | 997 接入时只需替换 `SessionProvider` 与 `/login`、`/register` 表单内容。 | 998 作为前置底座先合入，997/996 等基于 998 并行开发。 |

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| T1：扩展 `@lingshu/shared` 权限组合辅助函数与浏览器安全子路径 | `packages/shared` / D5, D8 | 修改 `packages/shared/src/permissions.ts`、`packages/shared/package.json`（新增 `./permissions` 导出）；新增/更新单测 | 无 | `hasAnyPermission` 导出且覆盖 4 角色单测通过；前端可零 Node 依赖导入 `@lingshu/shared/permissions` |
| T2：`packages/ui` 新增共享壳层、认证壳、状态组件、异常边界与 6 类 `ErrorPage`，并补齐前端测试基建 | `packages/ui` / D2, D3, D4, D7 | 修改 `packages/ui/package.json`、`packages/ui/src/index.tsx`；新增 `packages/ui/vitest.config.ts`、`src/overlays.tsx`、`app-shell.tsx`、`auth-layout.tsx`、`state-views.tsx`、`error-illustrations.tsx`、`error-page.tsx`、`error-boundary.tsx` 及组件测试 | 无 | `packages/ui` 构建、类型、单测（`jsdom` 真实执行）与 `check:constraints` 全绿；6 类 `ErrorPage`、异常边界与折叠/抽屉无障碍验收通过（AC-03, AC-05） |
| T3：初始化 `apps/web-merchant` 工程与完整商家端框架 | `apps/web-merchant` / D1, D5, D7 | 新增 `apps/web-merchant/package.json`、`vite.config.ts`、`vitest.config.ts`、`tsconfig.json`、`index.html`、`src/index.css`、`src/main.tsx`、`src/App.tsx`、`src/session/merchant-session.tsx`、`src/router/routes.tsx`、`src/router/route-guard.tsx`、`src/layout/MerchantAppShell.tsx`、`src/layout/StoreSwitcher.tsx`、`src/layout/PlanLedgerSummaryCard.tsx`、`src/pages/WorkbenchPage.tsx`、`src/pages/SettingsLayout.tsx`、`src/pages/AuthPlaceholderPage.tsx` 及路由/权限/权益测试 | T1, T2 | 访问 `/` 跳 `/workbench`，10 个一级入口与 5 个设置子路由直达刷新正常，门店切换、角色权限裁剪（`tenant_owner`/`store_manager`/`store_operator`）与套餐权益引导通过（AC-01, AC-03, AC-04, AC-05） |
| T4：升级 `apps/web-admin` 为 4 领域分组框架并无损迁移 M1 页面 | `apps/web-admin` / D1, D5, D6, D7 | 修改 `apps/web-admin/package.json`、`vite.config.ts`（增加可开关开发态联调头）、`src/main.tsx`、`src/App.tsx`、`src/api-client.ts`；删除 `src/lib/api-client.ts`；新增 `apps/web-admin/vitest.config.ts`、`src/session/admin-session.tsx`、`src/router/routes.tsx`、`src/router/route-guard.tsx`、`src/layout/AdminAppShell.tsx`、`src/pages/OverviewPage.tsx`、`src/pages/TenantsPage.tsx`、`src/pages/BillingPage.tsx`、`src/pages/AdminLoginPage.tsx` 及集成测试 | T1, T2 | `/` 跳 `/overview`，4 领域 17 入口完整落位，本地联调 `/api/v1/admin/*` 正常返回 200，总览 4 指标卡/租户表/计价倍率热调与 Toast 零退化，未上线模块渲染 `ComingSoonState`（AC-02, AC-03, AC-04, AC-05） |
| T5：全仓门禁、构建与多视口端到端验证 | 全仓 / NFR-01~04 | 核对 `.agents/skills/lingshu-ui-ux/references/scenarios-domain.md` 一致性（如无偏差不改动） | T3, T4 | `pnpm build && pnpm typecheck && pnpm test && pnpm check:constraints` 全绿；`1440px`/`1024px`/`768px` 三档视口与键盘导航实测通过 |

> **测试计划缺口说明**：当前 `mai-specs/998-dual-web-app-shell/` 尚无业务测试计划文档。因 998 涉及双端多角色权限裁剪、6 类 `ErrorPage` 交互、三档视口响应式抽屉及管理端 M1 无损迁移回归，建议在方案评审通过后按需调用 `my-create-test-plan` 补齐业务验收用例清单。
