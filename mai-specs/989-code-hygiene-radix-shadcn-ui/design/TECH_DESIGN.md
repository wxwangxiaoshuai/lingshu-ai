# 技术方案：代码目录规范治理与 Radix+shadcn UI 组件体系升级

> Feature：989 | Profile：simple | 状态：ready（已通过架构评审并吸纳 P0-1~P0-2 / P1-1~P1-4 / P2-1~P2-2 修正） | 代码基线：`8ecaeaa`（主分支）
> 需求来源：会话已确认需求与决策（A1 目录隔离 + A2 Radix/shadcn 全量升级清零 + A3 simple 档位，回链 [BRIEF.md](../BRIEF.md)） | 模板来源：`.agents/skills/my-create-design/assets/templates/TECH_DESIGN.simple.tmpl.md`

## 需求依据与验收

- **来源**：用户在当前会话发起 `/my-auto-feature` 代码规范检查，并就 3 项关键范围决策拍板（A1 生产目录隔离内存假库与归整散落文件、A2 `@lingshu/ui` 按 Radix UI + shadcn 范式全量升级并清零双端原生 HTML 交互控件、A3 `simple` 流程）。
- **范围**：
  1. **AI Coding 规范与 L3 静态门禁**：把「`apps/api/src/infra/` 必须按能力分目录、`src/` 根目录禁放散落业务/测试文件、禁止编号命名测试」以及「业务端禁止直接使用原生 `<button>`/`<input>`/`<select>`/`<textarea>`，所有 UI 组件必须基于 Radix UI + shadcn 封装在 `@lingshu/ui`」写入 `.agents/rules/AGENTS.md`、`01-architecture.md`、`04-code-style-comments.md`、`.agents/skills/lingshu-ui-ux/SKILL.md` 及 `references/components-feishu.md`，并在 `scripts/check-constraints.mjs` 中固化自动化门禁。
  2. **`apps/api` 目录规范清理与内存假库隔离**：
     - `apps/api/src/infra/sms.port.ts`、`sms.service.ts` → `apps/api/src/infra/sms/`；
     - `apps/api/src/infra/session.store.ts`、`auth-identity.ts` → `apps/api/src/infra/session/`；
     - `apps/api/src/infra/in-memory-db.ts` 及 8 个 `apps/api/src/modules/*/*.in-memory.store.ts` 迁出 `src/`，统一隔离到 `apps/api/test/fixtures/`，新增 `apps/api/test/fixtures/build-test-app.ts` 为旧测试提供显式 Port 注入；`apps/api/src/app.ts` 移除所有内存 Store 引用，缺失 DB/Redis 且未注入 Port 时启动期 Fail-Fast；
     - `apps/api/src/` 根目录 5 个测试文件归位：`order-center.test.ts` 与 `order-center.integration.test.ts` → `apps/api/src/modules/order/`，`redis-auth.integration.test.ts` → `apps/api/src/infra/session/`，`api.test.ts` → `apps/api/test/api.http.test.ts`，`feature-996.test.ts` 重命名为语义化名称 → `apps/api/test/tenant-store-team.http.test.ts`。
  3. **`@lingshu/ui` 基于 Radix UI + shadcn 范式全量升级**：
     - 引入 `clsx`、`tailwind-merge`、`class-variance-authority`、`@radix-ui/react-slot`、`@radix-ui/react-select`、`@radix-ui/react-dropdown-menu`、`@radix-ui/react-tabs`；
     - 新增 `packages/ui/src/utils/cn.ts`；
     - 升级 `FeishuButton`：基于 `cva` + `@radix-ui/react-slot` 支持 `variant: 'primary' | 'secondary' | 'danger' | 'ghost' | 'link'`、`size: 'sm' | 'md' | 'lg' | 'icon'`、`asChild`；
     - 新增 `Textarea`（与 `TextInput` 一致的飞书描边/焦点环/校验态）；
     - 新增 `DropdownMenu` 系列（基于 `@radix-ui/react-dropdown-menu`，含 `DropdownMenu`、`DropdownMenuTrigger`、`DropdownMenuContent`、`DropdownMenuItem`、`DropdownMenuSeparator`）；
     - 重构 `SelectInput` 为基于 `@radix-ui/react-select` 的飞书风 `Select` / `SelectInput`（支持受控 `value` / `onValueChange` / `options` 或 `SelectOption` 声明式组合，彻底移除原生 `<select>` / `<option>`）；
     - 重构 `UnderlineTabs` 底层基于 `@radix-ui/react-tabs`。
  4. **双端原生 HTML 交互控件全量清零**：
     - 替换 `apps/web-admin`（`TenantsPage.tsx`、`AdminAppShell.tsx`）和 `apps/web-merchant`（`StoreSwitcher.tsx`、`MerchantAppShell.tsx`、`MerchantLoginPage.tsx`、`TeamSettingsPage.tsx`、`StoresSettingsPage.tsx`、`MerchantRegisterPage.tsx`）中全部原生 `<button>`、`<textarea>`、`<select>`/`<option>`，统一改用 `@lingshu/ui` 封装组件。
- **不做范围**：
  - 不重写现有基于内存 Fixture 的 4 个旧测试为 PG+Redis 集成测试（已决策 A1：先彻底隔离出生产 `src/`）。
  - 不改动业务接口契约、数据库表结构与业务状态机逻辑。

### 验收条件（AC）

- **AC-1（规范落盘）**：`.agents/rules/AGENTS.md`、`01-architecture.md`、`04-code-style-comments.md`、`.agents/skills/lingshu-ui-ux/SKILL.md` 与 `references/components-feishu.md` 均明确写入「`infra/` 子目录与测试归位规范」和「UI 组件必须基于 Radix UI + shadcn 封装在 `@lingshu/ui`，业务层严禁使用原生 `<button>`/`<input>`/`<select>`/`<textarea>`」。
- **AC-2（自动化 L3 门禁）**：`scripts/check-constraints.mjs` 新增两类强制检查并通过：
  - `apps/api/src/` 根目录除 `app.ts`/`server.ts` 外禁放散落文件，`apps/api/src/infra/` 根目录禁放散落文件，`apps/api/src/` 下禁出现 `*.in-memory.*` / `in-memory-db.ts`；
  - `apps/web-admin/src/`、`apps/web-merchant/src/`、`apps/desktop-agent/src/`（非 `*.test.tsx`）严禁出现原生 `<button`、`<input`、`<select`、`<option`、`<textarea`。
- **AC-3（API 目录与生产零内存假库）**：`apps/api/src/infra/` 仅含能力子目录（`kyb/`、`payment/`、`security/`、`session/`、`sms/`、`storage/`）；`apps/api/src/` 根目录仅保留 `app.ts`、`server.ts` 与子目录；`apps/api/src/` 零 `in-memory` Store 文件；`apps/api` 构建、类型检查与全部测试通过。
- **AC-4（Radix + shadcn 升级）**：`packages/ui` 使用 `cn` + `cva` + Radix 原语提供 `FeishuButton`（含 `ghost`/`link`/`icon`/`asChild`）、`Textarea`、`Select` / `SelectInput`（Radix Select）、`DropdownMenu`、`UnderlineTabs`（Radix Tabs），且 `packages/ui` 构建、类型检查与单测全部通过。
- **AC-5（双端清零与全仓验证）**：`apps/web-admin` 与 `apps/web-merchant` 零原生 `<button>/<input>/<select>/<option>/<textarea>`；全仓 `node scripts/check-constraints.mjs`、`pnpm typecheck`、`pnpm build`、`pnpm test` 全部通过。

## 最小实现方案

### 1. `apps/api` 目录治理与测试 Fixture 隔离

- **物理迁移映射**：
  - `apps/api/src/infra/sms.port.ts` → `apps/api/src/infra/sms/sms.port.ts`（同步更新 `apps/api/scripts/seed-admin.ts` 引用）
  - `apps/api/src/infra/sms.service.ts` → `apps/api/src/infra/sms/sms.service.ts`
  - `apps/api/src/infra/session.store.ts` → `apps/api/src/infra/session/session.store.ts`
  - `apps/api/src/infra/auth-identity.ts` → `apps/api/src/infra/session/auth-identity.ts`
  - `apps/api/src/infra/in-memory-db.ts` → `apps/api/test/fixtures/in-memory-db.ts`
  - `apps/api/src/modules/*/*.in-memory.store.ts`（共 8 个文件：auth、tenant、store、team、team-member、team-invite、order、credit）→ `apps/api/test/fixtures/stores/*.in-memory.store.ts`
  - 所有依赖内存 Fixture 的测试统一移入 `apps/api/test/`（避免 `src/` 反向依赖 `test/` 导致 TS6059）：
    - `apps/api/src/api.test.ts` → `apps/api/test/api.http.test.ts`
    - `apps/api/src/feature-996.test.ts` → `apps/api/test/tenant-store-team.http.test.ts`
    - `apps/api/src/order-center.test.ts` → `apps/api/test/order-center.http.test.ts`
    - `apps/api/src/modules/credit/credit.integration.test.ts` → `apps/api/test/credit.http.test.ts`
  - 真实中间件集成测试归位到对应模块/设施目录：
    - `apps/api/src/order-center.integration.test.ts` → `apps/api/src/modules/order/order-center.integration.test.ts`
    - `apps/api/src/redis-auth.integration.test.ts` → `apps/api/src/infra/session/redis-auth.integration.test.ts`
- **tsconfig 双配置覆盖（P0-1 修正）**：
  - `apps/api/tsconfig.json` 添加 `"exclude": ["src/**/*.test.ts"]` 专注编译生产源码；
  - 新增 `apps/api/tsconfig.test.json`（`noEmit: true`，包含 `src/**/*.ts`、`test/**/*.ts`、`scripts/**/*.ts`），`apps/api` 的 `typecheck` 脚本改用 `tsc -p tsconfig.test.json --noEmit`，确保生产、测试与脚本 100% 纳入类型检查。
- **生产 `buildApp` 净化（P1-1 修正）**：
  - `apps/api/src/app.ts` 彻底移除 `inMemoryDb`、`createInMemory*Store`、`createInMemoryLock`、`createInMemoryCreditGateAdapter`、`createInMemorySessionStore`、`createInMemorySmsService`、`createInMemoryOrderSyncThrottle` 以及 `!dbHandle && !opts.authDataStore` 内存管理员初始化死分支；
  - 若未提供 `db`（且无 `env.DATABASE_URL`）且未显式注入业务 Store Port，或未提供 `redis`（且无 `env.REDIS_URL`）且未显式注入 Redis Port，启动期直接 Fail-Fast 抛错；
  - `createInMemorySessionStore`、`createInMemorySmsService`、`createInMemoryOrderSyncThrottle` 同步从 `src/` 迁至 `apps/api/test/fixtures/`；
  - 在 `apps/api/test/fixtures/build-test-app.ts` 统一装配全部内存 Port（含 `storeMemberProxy`）并委托 `buildApp(...)`。

### 2. `@lingshu/ui` 基于 Radix UI + shadcn 升级

- **依赖引入**（均属用户明确指定的 Radix UI + shadcn 标准底座）：
  - `clsx`、`tailwind-merge`、`class-variance-authority`
  - `@radix-ui/react-slot`、`@radix-ui/react-select`、`@radix-ui/react-dropdown-menu`、`@radix-ui/react-tabs`
- **组件设计原则（含 P0-2 / P1-2 / P1-3 / P2-2 修正）**：
  - 所有样式遵循飞书 Universe Design 语义 Token（零紫色、零硬编码色值、等宽数字、克制圆角 `rounded-lg`）；
  - `SelectInput` 改用 `@radix-ui/react-select` 实现：
    - 接受 `value`、`onValueChange`、`options: readonly SelectOption[]`、`placeholder`、`aria-label`、`id`、`disabled`、`aria-invalid`、`aria-describedby`，完整透传至 `<Select.Trigger>`；
    - **空值哨兵条件映射（P1-2）**：仅当 `options.some((o) => o.value === '')` 时，将 `'' <-> EMPTY_SENTINEL` 双向映射；否则当 `value === ''` 时透传 `undefined`，确保 `placeholder`（如注册页「请选择所属行业」）正常展示；
  - `FeishuButton` 改用 `ComponentPropsWithRef<'button'>` + `cva` + `@radix-ui/react-slot`（P1-3）：
    - 支持 `primary | secondary | danger | ghost | link` 和 `sm | md | lg | icon`，透传 `ref` 保障 Radix Popover/DropdownMenu 定位；
    - `asChild` 分支直接渲染 `<Slot ...>{children}</Slot>`；普通态不额外嵌套破坏 flex `gap` 的 `<span className="grid">`，仅 `loading` 为 `true` 时叠加 spinner；
  - `DropdownMenu` 基于 `@radix-ui/react-dropdown-menu` 封装，替代各表格行尾手写菜单；`StoreSwitcher.tsx` 保留 `Popover` + 内部 `FeishuButton variant="ghost"`；
  - `Textarea` 基于统一输入框外壳样式封装，支持 `FormField` 的 `id`/`aria-invalid`/`aria-describedby`；
  - **测试适配（P0-2 & P2-2）**：为 `packages/ui`、`web-admin`、`web-merchant` 补齐 Vitest jsdom polyfill（`hasPointerCapture`/`releasePointerCapture`/`scrollIntoView`/`ResizeObserver`），同步更新 `App.test.tsx` 中针对 Radix `DropdownMenu`（`pointerDown` + `role="menuitem"`）与 `Tabs`（`mouseDown`）的交互断言。

### 3. L3 静态约束门禁升级（`scripts/check-constraints.mjs`，含 P1-4 / P2-1 修正）

- 新增检查 5（API 目录与零内存假库）：
  - `apps/api/src/` 顶层仅允许 `app.ts`、`server.ts` 及子目录（跳过 `.` 隐藏文件）；
  - `apps/api/src/infra/` 顶层仅允许子目录（跳过 `.` 隐藏文件）；
  - `apps/api/src/` 非测试 `.ts` 文件禁止文件名含 `.in-memory.`/`in-memory-db`，且内容禁止出现 `/\bcreateInMemory[A-Z]\w*\b/` 或 `in-memory-db` 引用；
  - 全仓测试文件名禁止匹配 `/^feature-\d+/i`（禁止按需求编号命名测试）。
- 新增检查 6（前端零原生交互控件）：
  - `apps/web-admin/src/`、`apps/web-merchant/src/`、`apps/desktop-agent/src/` 中的非测试 `.tsx` 文件，剥离 `//` 与 `/* */` 注释后，严禁出现 `/<(?:button|input|select|option|textarea)(?=[\s/>])/`，违规时明确提示先在 `@lingshu/ui` 基于 Radix UI + shadcn 封装复用。

## 供评审的代码设计（for review check）

> 以下为设计示意骨架，尚未写入源码，用于评审关键接口与边界取舍。

### 1. `packages/ui/src/select.tsx`（Radix Select 空值哨兵透明映射）

```tsx
const EMPTY_SENTINEL = '__LINGSHU_SELECT_EMPTY__';

export interface SelectOption {
  readonly value: string;
  readonly label: string;
  readonly disabled?: boolean;
}

export interface SelectInputProps {
  readonly id?: string;
  readonly value?: string;
  readonly onValueChange?: (value: string) => void;
  readonly options: readonly SelectOption[];
  readonly placeholder?: string;
  readonly disabled?: boolean;
  readonly className?: string;
  readonly 'aria-label'?: string;
  readonly 'aria-describedby'?: string;
  readonly 'aria-invalid'?: boolean;
}
// 内部：radixValue = value === '' ? EMPTY_SENTINEL : value
// onValueChange={(v) => onValueChange?.(v === EMPTY_SENTINEL ? '' : v)}
```

- **审查重点**：现有业务筛选框大量使用 `""` 表示「全部状态 / 全部行业」，而 `@radix-ui/react-select` 在 `<Select.Item value="">` 会直接抛运行时错误。通过 `EMPTY_SENTINEL` 透明映射，既 100% 使用 Radix Select 原语，又避免调用方到处写魔术值 `'all'`。
- **jsdom 测试兼容**：`@radix-ui/react-select` 在 jsdom 中调用 `hasPointerCapture` / `scrollIntoView`，需在测试 setup 或 `packages/ui` 测试中确认兼容。

### 2. `packages/ui/src/button.tsx`（cva + Radix Slot）

```tsx
const buttonVariants = cva(
  'inline-flex items-center justify-center rounded-lg font-medium transition-all focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-brand/20 disabled:cursor-not-allowed disabled:opacity-50',
  {
    variants: {
      variant: {
        primary: 'bg-brand text-on-action hover:bg-brand-action active:bg-brand-strong shadow-xs',
        secondary: 'border border-outline bg-surface text-content hover:bg-surface-subtle',
        danger: 'bg-danger text-on-action hover:opacity-90',
        ghost: 'text-content-muted hover:bg-surface-hover hover:text-content',
        link: 'h-auto rounded-none p-0 text-brand hover:underline',
      },
      size: {
        sm: 'h-control-sm px-3 text-label',
        md: 'h-control-md px-4 text-body',
        lg: 'h-control-lg px-5 text-body',
        icon: 'h-8 w-8 p-0',
      },
    },
    defaultVariants: { variant: 'secondary', size: 'md' },
  },
);
```

### 3. `apps/api/test/fixtures/build-test-app.ts`（测试专用内存装配入口）

```ts
export async function buildTestApp(opts: BuildTestAppOptions = {}): Promise<FastifyInstance> {
  const mem = opts.inMemoryDb ?? createInMemoryDatabaseState();
  // 显式装配所有测试用内存 Port 后委托给生产 buildApp(...)
  return buildApp({
    ...opts,
    tenantStore: opts.tenantStore ?? createInMemoryTenantStore(mem),
    storeDataStore: opts.storeDataStore ?? createInMemoryStoreDataStore(mem, ...),
    // ...
  });
}
```

- **审查重点**：生产 `buildApp` 彻底脱离 `in-memory-db.ts` 与 `*.in-memory.store.ts`；当 `db` 和业务 Store Port 都缺失时直接抛出明确配置错误（Fail-Fast），防止生产环境误用内存假库。

## 实施任务与验证

| 任务 | 变更文件/模块 | 关联 AC | 依赖 | 完成条件与验证 |
|---|---|---|---|---|
| T1 修订 AI Coding 规范与 L3 门禁 | `.agents/rules/AGENTS.md`、`01-architecture.md`、`04-code-style-comments.md`、`.agents/skills/lingshu-ui-ux/SKILL.md`、`references/components-feishu.md`、`scripts/check-constraints.mjs` | AC-1, AC-2 | 无 | 规范条文清晰落盘；门禁脚本可准确检出当前违规点 |
| T2 API 目录归整与内存假库隔离 | `apps/api/src/infra/{sms,session}/`、`apps/api/src/app.ts`、`apps/api/test/fixtures/*`、5 个测试文件归位与重命名 | AC-3 | T1 | `apps/api/src/` 零散落文件与零内存假库；`pnpm --filter @lingshu/api typecheck && build && test` 全绿 |
| T3 `packages/ui` Radix+shadcn 升级 | `packages/ui/package.json`、`src/utils/cn.ts`、`button.tsx`、`select.tsx`、`dropdown-menu.tsx`、`textarea.tsx`、`form-field.tsx`、`index.tsx`、单测 | AC-4 | T1 | 新依赖安装完成；`packages/ui` typecheck/build/test 全绿 |
| T4 双端原生 HTML 控件全量替换 | `apps/web-admin/src/**`、`apps/web-merchant/src/**` 及对应测试 | AC-5 | T3 | 双端零原生 `<button>/<input>/<select>/<option>/<textarea>`；双端单测与构建全绿 |
| T5 全仓门禁、代码评审与验收 | 全仓回归验证 | AC-1~AC-5 | T2, T4 | `node scripts/check-constraints.mjs`、`pnpm typecheck`、`pnpm build`、`pnpm test` 全部通过 |

## 关键决定与未决问题

- **已确认决策 1（A1）**：内存假库本次不重写 4 个旧测试，而是整体迁出 `apps/api/src/` 隔离到 `apps/api/test/fixtures/`，保证生产源码 100% 干净；退出条件为后续专项测试重构时删除 `apps/api/test/fixtures/in-memory-db.ts`。
- **已确认决策 2（A2）**：`packages/ui` 全面对齐 Radix UI + shadcn/ui 架构，一次性清零 `web-admin` 与 `web-merchant` 全部原生交互/表单标签并加上 L3 自动化门禁防回归。
