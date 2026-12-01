# 管理端与商家端页面框架 — 供评审代码设计（CODE_DESIGN）

> 关联主文档：[TECH_DESIGN.md](TECH_DESIGN.md) | 状态：拟议设计（for review check，尚未写入生产源码，未编译/未执行）

本附录聚焦决定架构边界与正确性的核心类型、组件契约与关键分支逻辑；外围样式类名与常规 JSX 模板已适当精简，并在各节末尾列出供 Reviewer 重点核查的问题。

---

## 1. `packages/ui` 共享壳层与状态组件契约

### 1.1 `AppShell` 与 `PageContainer`（拟新增：`packages/ui/src/app-shell.tsx`）

```tsx
// 拟议设计代码（未写入生产源码）
import type { ReactNode } from 'react';

/** 扁平导航项：刻意不提供 children，类型层面杜绝多级树形折叠菜单 */
export interface AppShellNavItem {
  readonly id: string;
  readonly label: string;
  readonly path: string;
  readonly icon: ReactNode;
  readonly badge?: number | string;
  readonly badgeTone?: 'orange' | 'blue' | 'gray';
  readonly locked?: boolean;
  readonly lockHint?: string;
}

/** 单层分组（title 为空表示顶部独立入口或无标题扁平列表） */
export interface AppShellNavGroup {
  readonly id: string;
  readonly title?: string;
  readonly items: readonly AppShellNavItem[];
}

export interface AppShellProps {
  /** 决定桌面展开宽度：merchant=220px，admin=228px */
  sidebarVariant: 'merchant' | 'admin';
  /** 持久化折叠态的 localStorage 键名 */
  storageKey: string;
  navAriaLabel: string;
  /** 顶栏左侧品牌区（Logo + 名称 + 可选端标签） */
  brand: ReactNode;
  /** 顶栏右侧操作区（搜索框、通知、帮助、用户菜单） */
  headerActions: ReactNode;
  /** 经过权限过滤后的导航分组 */
  navGroups: readonly AppShellNavGroup[];
  /** 当前路由 pathname，用于判定激活态与 aria-current="page" */
  activePath: string;
  /** 路由无关链接渲染器：由各端注入 react-router <Link> */
  renderNavLink: (params: {
    item: AppShellNavItem;
    active: boolean;
    collapsed: boolean;
    onSelect: () => void; // 窄屏抽屉内点击后自动收起
    className: string;
    children: ReactNode;
  }) => ReactNode;
  /** 侧边栏顶部插槽（如商家端门店切换器） */
  sidebarHeader?: (ctx: { collapsed: boolean }) => ReactNode;
  /** 侧边栏底部插槽（如商家端套餐与双账本摘要卡） */
  sidebarFooter?: (ctx: { collapsed: boolean }) => ReactNode;
  /** 主工作区顶部单行全局告警槽位（挂载 @lingshu/ui TopBanner） */
  topBanner?: ReactNode;
  /** 主内容画布模式：immersive 用于 AI 总管家满高流，standard 用于常规页 */
  canvasMode?: 'standard' | 'immersive';
  children: ReactNode;
}
```

**关键交互不变量（拟议逻辑）**：
- 桌面折叠态与窄屏抽屉态严格分离：`desktopCollapsed`（受 `localStorage[storageKey]` 持久化）与 `mobileDrawerOpen`（默认 `false`，点击导航项时 `onSelect()` 置 `false`）。
- 视口监听使用 `window.matchMedia('(min-width: 1024px)')`；进入桌面宽度时自动关闭 `mobileDrawerOpen`，不修改 `desktopCollapsed`。
- `activePath` 匹配规则：精确匹配 `activePath === item.path` 或前缀匹配 `activePath.startsWith(item.path + '/')`（保证 `/settings/stores` 时左侧「设置」高亮）。

### 1.2 `ErrorPage` 统一 6 类错误页（拟新增：`packages/ui/src/error-page.tsx`）

```tsx
// 拟议设计代码（未写入生产源码）
import { useEffect, useState } from 'react';
import { FeishuButton } from './index.js';
import { ErrorIllustration } from './error-illustrations.js';

export type ErrorPageVariant = '401' | '403' | '404' | '429' | '500' | 'network';

export interface ErrorPageProps {
  variant: ErrorPageVariant;
  title?: string;
  description?: string;
  /** 403 时可附加展示当前角色中文名；500 时可附加展示错误详情/traceId */
  detail?: string;
  primaryLabel?: string;
  secondaryLabel?: string;
  onPrimaryAction?: () => void;
  onSecondaryAction?: () => void;
  primaryLoading?: boolean;
  /** 429 场景可选倒计时秒数，倒计时归零前禁用主按钮 */
  retryAfterSeconds?: number;
  /** fullPage=true 时占满视口居中（如 401 或顶层 ErrorBoundary）；默认在 AppShell 主内容区居中 */
  fullPage?: boolean;
}

const DEFAULT_COPY: Record<
  ErrorPageVariant,
  { title: string; description: string; primaryLabel: string; secondaryLabel: string }
> = {
  '401': {
    title: '401 未登录',
    description: '您尚未登录或登录已过期，请先登录后再访问该页面。',
    primaryLabel: '立即登录',
    secondaryLabel: '返回首页',
  },
  '403': {
    title: '403 无访问权限',
    description: '抱歉，您没有权限访问该资源。如需访问，请联系管理员申请权限。',
    primaryLabel: '申请权限',
    secondaryLabel: '返回首页',
  },
  '404': {
    title: '404 页面未找到',
    description: '抱歉，您访问的页面不存在或已被移动。请检查链接是否正确。',
    primaryLabel: '返回首页',
    secondaryLabel: '上一步',
  },
  '429': {
    title: '429 请求过于频繁',
    description: '您的操作过于频繁，请稍后再试，或降低请求频率。',
    primaryLabel: '稍后再试',
    secondaryLabel: '查看限流策略',
  },
  '500': {
    title: '500 服务器内部错误',
    description: '服务暂时出现异常，我们已记录该问题，正在紧急处理，请稍后再试。',
    primaryLabel: '重新加载',
    secondaryLabel: '查看状态',
  },
  network: {
    title: '网络连接异常',
    description: '无法连接到服务器，请检查您的网络连接，或稍后重试。',
    primaryLabel: '重新连接',
    secondaryLabel: '检查网络',
  },
};

export function ErrorPage(props: ErrorPageProps) {
  const preset = DEFAULT_COPY[props.variant];
  const [countdown, setCountdown] = useState(props.retryAfterSeconds ?? 0);

  useEffect(() => {
    setCountdown(props.retryAfterSeconds ?? 0);
  }, [props.retryAfterSeconds]);

  useEffect(() => {
    if (countdown <= 0) return;
    const timer = globalThis.setTimeout(() => setCountdown((s) => Math.max(0, s - 1)), 1000);
    return () => globalThis.clearTimeout(timer);
  }, [countdown]);

  const primaryDisabled = countdown > 0;
  const primaryText = countdown > 0 ? `${props.primaryLabel ?? preset.primaryLabel}（${countdown}s）` : (props.primaryLabel ?? preset.primaryLabel);

  return (
    <section
      role={props.variant === '500' || props.variant === 'network' ? 'alert' : 'status'}
      aria-labelledby="error-page-title"
      className={`flex items-center justify-center p-6 ${props.fullPage ? 'min-h-screen bg-surface-subtle' : 'min-h-[420px] flex-1'}`}
    >
      <div className="w-full max-w-[480px] rounded-2xl border border-outline bg-surface p-8 text-center space-y-5">
        <div className="mx-auto flex justify-center">
          <ErrorIllustration variant={props.variant} />
        </div>
        <div className="space-y-2">
          <h1 id="error-page-title" className="text-heading font-semibold text-content">
            {props.title ?? preset.title}
          </h1>
          <p className="text-body text-content-muted">{props.description ?? preset.description}</p>
          {props.detail ? <p className="text-label font-mono text-content-muted">{props.detail}</p> : null}
        </div>
        <div className="flex items-center justify-center gap-3 pt-1">
          {props.onPrimaryAction ? (
            <FeishuButton
              variant="primary"
              loading={props.primaryLoading}
              disabled={primaryDisabled}
              onClick={props.onPrimaryAction}
            >
              {primaryText}
            </FeishuButton>
          ) : null}
          {props.onSecondaryAction ? (
            <FeishuButton variant="secondary" onClick={props.onSecondaryAction}>
              {props.secondaryLabel ?? preset.secondaryLabel}
            </FeishuButton>
          ) : null}
        </div>
      </div>
    </section>
  );
}
```

> **SVG 零硬编码约束说明**（`packages/ui/src/error-illustrations.tsx`）：6 张插画全部采用 `fill="var(--color-surface-selected)"`、`stroke="var(--color-brand-action)"`、`fill="var(--color-brand)"`、`fill="var(--color-warning-subtle)"`、`stroke="var(--color-warning)"` 等语义 CSS 变量，完全规避 `#xxx` 字面量，确保 `pnpm check:constraints` 静态扫描通过。
>
> **次按钮默认提示收口（P2-02）**：`ErrorPage` 内部对未显式传入 `onSecondaryAction` 的 `500`（查看状态）、`429`（查看限流策略）、`network`（检查网络）及未显式传入 `onPrimaryAction` 的 `403`（申请权限）提供统一的内置 `toast.info(...)` 默认反馈，避免双端重复编写文案且杜绝死按钮。

### 1.3 `AppErrorBoundary` 共享渲染异常边界（拟新增：`packages/ui/src/error-boundary.tsx`）

```tsx
// 拟议设计代码（未写入生产源码）
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { ErrorPage } from './error-page.js';

interface Props {
  children: ReactNode;
  onError?: (error: Error, info: ErrorInfo) => void;
}

interface State {
  error: Error | null;
}

export class AppErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    this.props.onError?.(error, info);
  }

  render() {
    if (this.state.error) {
      return (
        <ErrorPage
          variant="500"
          fullPage
          detail={this.state.error.message || undefined}
          onPrimaryAction={() => {
            this.setState({ error: null });
            globalThis.location?.reload();
          }}
        />
      );
    }
    return this.props.children;
  }
}
```

**Review 关注点（§1）**：
- `renderNavLink` 回调是否足以满足两端路由链接渲染而无需将 `react-router` 引入 `@lingshu/ui`？
- `ErrorPage` 的按钮仅在传入对应回调时渲染，是否能避免出现无行为的“死按钮”？

---

## 2. 会话上下文与权限路由守卫

### 2.1 `@lingshu/shared` 权限组合辅助函数与浏览器安全子路径（拟修改：`packages/shared/src/permissions.ts`、`packages/shared/package.json`）

```json
// packages/shared/package.json（拟新增 exports 子路径，供浏览器端安全导入，避免拉入 node:crypto / pino）
"exports": {
  ".": {
    "types": "./dist/index.d.ts",
    "import": "./dist/index.js"
  },
  "./permissions": {
    "types": "./dist/permissions.d.ts",
    "import": "./dist/permissions.js"
  }
}
```

```ts
// 现有函数：hasPermission(role: UserRole, permission: PermissionCode): boolean
// 拟新增函数：
export function hasAnyPermission(
  role: UserRole,
  permissions?: readonly PermissionCode[],
): boolean {
  if (!permissions || permissions.length === 0) return true;
  return permissions.some((permission) => hasPermission(role, permission));
}
```

### 2.2 商家端 `MerchantSessionContext` 与门店切换规则（拟新增：`apps/web-merchant/src/session/merchant-session.tsx`）

```tsx
// 拟议设计代码（未写入生产源码）
import type { PlanCode, StoreId, TenantId, UserId, UserRole } from '@lingshu/shared';
import { hasPermission } from '@lingshu/shared/permissions';

export type MerchantRole = Exclude<UserRole, 'platform_admin'>;

export interface StoreSummary {
  readonly id: StoreId;
  readonly name: string;
  readonly city?: string;
}

export interface MerchantSessionValue {
  readonly status: 'loading' | 'authenticated' | 'unauthenticated';
  readonly user: {
    readonly id: UserId;
    readonly name: string;
    readonly role: MerchantRole;
  } | null;
  readonly tenant: {
    readonly id: TenantId;
    readonly name: string;
    readonly planCode: PlanCode;
    readonly planName: string;
    readonly creditBalance: number;
    readonly telecomBalanceMicros: number;
    readonly entitlementKeys: readonly string[];
  } | null;
  readonly stores: readonly StoreSummary[];
  readonly currentStoreId: StoreId | null;
  readonly pendingApprovalCount: number;
  readonly setCurrentStoreId: (storeId: StoreId) => void;
  readonly logout: () => Promise<void> | void;
}

/**
 * BR-03 门店切换器交互模式判定（纯函数，便于单测）：
 * 仅 1 家门店且角色无 store.manage 权限 → 静态展示，不渲染误导性下拉箭头
 */
export function canSwitchOrManageStore(
  role: MerchantRole,
  stores: readonly StoreSummary[],
): boolean {
  return stores.length > 1 || hasPermission(role, 'store.manage');
}
```

> **997 退出边界**：`MerchantSessionProvider` 与 `AdminSessionProvider` 在 998 阶段内置默认预览数据（且仅在 `import.meta.env.DEV` 下允许通过 `?demoRole=...&demoStores=1` 切换验收场景）；Feature 997 落地后，仅需替换 Provider 内部的 `useQuery('/api/v1/auth/me')` 与真实 `logout()` 实现，外部消费者与 `AppShell` 零修改。

### 2.3 路由权限守卫（拟新增：`apps/web-merchant/src/router/route-guard.tsx`，管理端同构）

```tsx
// 拟议设计代码（未写入生产源码）
import type { ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { hasAnyPermission, type PermissionCode } from '@lingshu/shared/permissions';
import { ErrorPage, PageSkeleton, toast } from '@lingshu/ui';
import { useMerchantSession } from '../session/merchant-session';

const ROLE_LABELS = {
  tenant_owner: '企业主理人',
  store_manager: '店长',
  store_operator: '门店执行专员',
} as const;

export function MerchantRouteGuard(props: {
  requiredPermissions?: readonly PermissionCode[];
  entitlementKey?: string;
  entitlementLabel?: string;
  children: ReactNode;
}) {
  const session = useMerchantSession();
  const navigate = useNavigate();
  const location = useLocation();

  if (session.status === 'loading') {
    return <PageSkeleton variant="detail" />;
  }

  if (session.status === 'unauthenticated' || !session.user) {
    const redirect = encodeURIComponent(`${location.pathname}${location.search}`);
    return (
      <ErrorPage
        variant="401"
        fullPage
        onPrimaryAction={() => void navigate(`/login?redirect=${redirect}`, { replace: true })}
        onSecondaryAction={() => void navigate('/workbench', { replace: true })}
      />
    );
  }

  if (!hasAnyPermission(session.user.role, props.requiredPermissions)) {
    return (
      <ErrorPage
        variant="403"
        detail={`当前角色：${ROLE_LABELS[session.user.role]}`}
        onPrimaryAction={() => toast.info('请联系企业主理人或平台管理员开通权限')}
        onSecondaryAction={() => void navigate('/workbench')}
      />
    );
  }

  // FR-05 可选套餐权益门禁：当前套餐未包含该权益时展示升级引导，而非报错页
  if (
    props.entitlementKey &&
    session.tenant &&
    !session.tenant.entitlementKeys.includes(props.entitlementKey)
  ) {
    return (
      <EmptyState
        title={`${props.entitlementLabel ?? '该功能'}需升级套餐后开通`}
        description={`当前套餐（${session.tenant.planName}）暂未包含此能力，升级套餐后即可立即使用。`}
        actionLabel="查看套餐方案"
        onAction={() => void navigate('/settings/billing')}
      />
    );
  }

  return <>{props.children}</>;
}
```

**Review 关注点（§2）**：
- `store_operator` 访问 `/settings/team` 或 `/knowledge` 时，壳层保留侧边栏，主工作区渲染 `ErrorPage(variant="403")`，是否完全符合 `BR-02` 与 `AC-03`？
- `canSwitchOrManageStore` 对「单店 + `tenant_owner`（有 `store.manage`）」允许点击展开（预留新建门店入口位），对「单店 + `store_operator` / `store_manager`」静态展示，是否符合 `BR-03`？

---

## 3. 双端路由配置与设置子页重定向

### 3.1 商家端设置子路由重定向逻辑（拟新增：`apps/web-merchant/src/pages/SettingsLayout.tsx`）

```tsx
// 拟议设计代码（未写入生产源码）
import { Navigate, NavLink, Outlet } from 'react-router';
import { hasAnyPermission, type PermissionCode } from '@lingshu/shared/permissions';
import { ErrorPage, PageContainer, toast } from '@lingshu/ui';
import { useMerchantSession } from '../session/merchant-session';
import { useNavigate } from 'react-router';

export interface SettingsTabDef {
  readonly path: string;
  readonly label: string;
  readonly permission: PermissionCode;
}

export const SETTINGS_TABS: readonly SettingsTabDef[] = [
  { path: '/settings/stores', label: '门店管理', permission: 'store.manage' },
  { path: '/settings/team', label: '团队成员', permission: 'team.manage' },
  { path: '/settings/kyb', label: '企业认证', permission: 'kyb.submit' },
  { path: '/settings/billing', label: '订阅与账本', permission: 'billing.view' },
  { path: '/settings/desktop', label: '桌面执行端', permission: 'desktop.bind' },
];

/** 访问 /settings 时自动跳至当前角色首个有权子页；全无权则渲染 403 */
export function SettingsIndexRedirect() {
  const { user } = useMerchantSession();
  const navigate = useNavigate();
  if (!user) return null;

  const firstAllowed = SETTINGS_TABS.find((tab) => hasAnyPermission(user.role, [tab.permission]));
  if (!firstAllowed) {
    return (
      <ErrorPage
        variant="403"
        onPrimaryAction={() => toast.info('请联系企业主理人或平台管理员开通权限')}
        onSecondaryAction={() => void navigate('/workbench')}
      />
    );
  }
  return <Navigate to={firstAllowed.path} replace />;
}

export function SettingsLayout() {
  const { user } = useMerchantSession();
  const visibleTabs = user
    ? SETTINGS_TABS.filter((tab) => hasAnyPermission(user.role, [tab.permission]))
    : [];

  return (
    <PageContainer title="设置" description="管理门店、团队成员、企业认证、订阅账本与桌面执行端">
      <nav aria-label="设置子导航" className="flex flex-wrap gap-1 border-b border-hairline pb-3">
        {visibleTabs.map((tab) => (
          <NavLink
            key={tab.path}
            to={tab.path}
            className={({ isActive }) =>
              `rounded-lg px-3 py-1.5 text-label font-medium transition-colors ${
                isActive ? 'bg-surface-selected text-brand-action' : 'text-content-muted hover:bg-surface-hover'
              }`
            }
          >
            {tab.label}
          </NavLink>
        ))}
      </nav>
      <div className="pt-5">
        <Outlet />
      </div>
    </PageContainer>
  );
}
```

### 3.2 管理端 4 领域分组导航配置骨架（拟新增：`apps/web-admin/src/router/routes.tsx`）

```ts
// 拟议设计代码（未写入生产源码）
// 完整映射 PRD §8B 的 1 个顶部独立入口 + 4 领域轻分组（共 17 个入口）：
// - 顶部独立：/overview（系统概览，admin.overview.read）→ OverviewPage
// - 租户与客户：/tenants（TenantsPage）、/stores-users、/kyb、/billing（BillingPage）
// - AI 能力与运行：/llm-gateway、/agent-templates、/connectors、/desktop-nodes、/jobs
// - 运营与风控：/observability、/sessions、/compliance、/audit-logs
// - 系统配置：/system/settings、/system/roles、/system/members、/system/notifications
// - 公开认证：/login → AdminLoginPage（仅登录，无注册入口）
// - 未知路径：* → NotFoundRoute（使用 location.key !== 'default' 判定站内历史栈）
```

### 3.3 `404` 路由「上一步」站内历史栈判定（双端通用，P2-01）

```tsx
// 拟议设计代码（未写入生产源码）
export function NotFoundPage({ homePath }: { homePath: string }) {
  const navigate = useNavigate();
  const location = useLocation();

  return (
    <ErrorPage
      variant="404"
      onPrimaryAction={() => void navigate(homePath, { replace: true })}
      // React Router v7 下，直接新开标签进入 404 时 location.key === 'default'，避免 navigate(-1) 跳出站外
      onSecondaryAction={() => {
        if (location.key !== 'default') {
          void navigate(-1);
        } else {
          void navigate(homePath, { replace: true });
        }
      }}
    />
  );
}
```

---

## 4. 管理端 API 错误归类与既有页面迁移

### 4.1 `adminFetch` 结构化错误增强（拟修改：`apps/web-admin/src/api-client.ts`）

```ts
// 拟议设计代码（在现有 apps/web-admin/src/api-client.ts 基础上增量增强）
import type { ApiResult } from '@lingshu/shared';
import type { ErrorPageVariant } from '@lingshu/ui';

export class ApiHttpError extends Error {
  readonly status: number | 'network';
  readonly code?: string;

  constructor(status: number | 'network', message: string, code?: string) {
    super(message);
    this.name = 'ApiHttpError';
    this.status = status;
    this.code = code;
  }
}

/** 将请求异常准确映射为 ErrorPage 的 6 类标准变体 */
export function mapErrorToVariant(error: unknown): ErrorPageVariant {
  if (error instanceof ApiHttpError) {
    if (error.status === 'network') return 'network';
    if (error.status === 401) return '401';
    if (error.status === 403) return '403';
    if (error.status === 404) return '404';
    if (error.status === 429) return '429';
    return '500';
  }
  return '500';
}

export async function adminFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (typeof init?.body === 'string') headers.set('content-type', 'application/json');

  let response: Response;
  try {
    response = await fetch(path, { ...init, headers, credentials: 'same-origin' });
  } catch {
    throw new ApiHttpError('network', '无法连接到服务器，请检查您的网络连接');
  }

  const payload: unknown = await response.json().catch(() => undefined);
  if (typeof payload === 'object' && payload !== null && 'ok' in payload) {
    if (response.ok && payload.ok === true && 'data' in payload) {
      return (payload as Extract<ApiResult<T>, { ok: true }>).data;
    }
    if (
      payload.ok === false &&
      'error' in payload &&
      typeof payload.error === 'object' &&
      payload.error !== null &&
      'message' in payload.error &&
      typeof payload.error.message === 'string'
    ) {
      const code = 'code' in payload.error && typeof payload.error.code === 'string' ? payload.error.code : undefined;
      throw new ApiHttpError(response.status, payload.error.message, code);
    }
  }
  throw new ApiHttpError(response.status, response.ok ? '服务器响应格式有误' : `请求失败（${response.status}）`);
}
```

### 4.2 管理端开发态本地联调代理（拟修改：`apps/web-admin/vite.config.ts`，P1-01）

```ts
// 拟议设计代码（仅 vite dev 生效，绝不进入生产构建产物；997 切换 Cookie Session 后移除）
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const disableDevHeaders = process.env.VITE_DISABLE_DEV_ADMIN_HEADERS === 'true';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    proxy: {
      '/api': {
        target: 'http://localhost:3000',
        headers: disableDevHeaders
          ? undefined
          : {
              'x-tenant-id': 'tn_platform',
              'x-user-id': 'usr_admin_dev',
              'x-user-role': 'platform_admin',
            },
      },
    },
  },
});
```

### 4.3 管理端既有 3 页面无损迁移边界

- `OverviewPage.tsx`（`/overview`）：原 `App.tsx` 第 52~55 行 `overview` Query 与第 113~123 行 4 格 `MetricCapsule` 完整迁移；加载态替换为 `<PageSkeleton variant="dashboard" />`，失败态按 `mapErrorToVariant(overview.error)` 渲染 `<ErrorPage ... onPrimaryAction={() => void overview.refetch()} />`，下方新增「租户管理」「订阅与计费」快捷跳转卡片。
- `TenantsPage.tsx`（`/tenants`）：原 `App.tsx` 第 57~60 行 `tenants` Query 与第 126~158 行 `LightTable` 完整迁移；空态替换为 `<EmptyState title="暂无商家租户" description="新注册的商家将自动出现在此处。" />`，加载态替换为 `<PageSkeleton variant="table" />`。
- `BillingPage.tsx`（`/billing`）：原 `App.tsx` 第 62~78 行 `rateCards` Query、`updateRateMutation` 与第 160~194 行 `LightTable` 完整迁移，保留「+1 点热调」与 `toast.success` / `toast.error` 反馈；顶部增加轻量 Tab 条（默认激活「计价倍率配置」）。

**Review 关注点（§4）**：
- `adminFetch` 区分 `fetch` 抛出异常（`network`）与 HTTP 状态码（`401`/`403`/`429`/`5xx`），是否覆盖了 `AC-03` 中所有 6 类错误态的真实触发链路？
- 删除 `apps/web-admin/src/lib/api-client.ts` 前需确认全仓零引用，避免影响其他脚本。
