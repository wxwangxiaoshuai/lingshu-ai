# 前端设计 Token 与共享组件技术方案

[返回需求简述](../BRIEF.md)

| 项 | 状态 |
|---|---|
| 阶段 | 按首轮评审修订 |
| 规格 | standard · [技术设计模板](../../_templates/TECH_DESIGN.tmpl.md) |
| 已确认 | 003 先于 001 交付，本次交付设计，注册规则留到下一任务 |
| 交付边界 | Feature 999 验收管理端与独立消费预览。产品规划项 001、010 分别验收商家端和桌面端真实接入 |
| 基线 | Git HEAD `088c38c`。管理端已有 Vite/Tailwind、租户表和计价页，商家端和桌面端应用目录尚未建立 |

## 需求依据与验收

有效来源为 [Phase 1 路线图](../../../docs/planning/phase1-sdd-roadmap.md)、[Feature 上下文](../context/_INDEX.md)和本节。Token 是带业务语义的样式变量，例如画布背景、字段边框或焦点环。001 可用同一套表单组件呈现两端各自的认证流程。

| ID | 实施验收 |
|---|---|
| AC-01 | 从 `@lingshu/ui/tokens.css` 导入后，管理端与独立 Vite 消费预览的生产构建均生成共享组件所需样式。验证实际计算样式、语义类、字号、三档控件高度、焦点环与减少动效。记录 001 和 010 接入命令、入口与检查项，实际宿主分别由对应 Feature 验收。 |
| AC-02 | 现有管理端所有页面使用语义样式，租户列表、计价切换、修改计价及刷新反馈保持原行为。从干净检出恢复 API 客户端并通过类型检查与生产构建。通过隔离的真实 API 测试实例验证加载、空态、失败重试、计价更新和回读。窄屏时横向滚动限制在表格容器。 |
| AC-03 | 双端表单预览使用相同的 `FormField`、`PasswordInput` 和 `FeishuButton`。键盘可完成输入、切换密码可见性和提交。字段反馈与输入关联。错误提交定位首个无效字段。等待期间只触发一次示例提交，失败后可重试。禁止在预览使用真实凭证。 |
| AC-04 | `Drawer`、`Modal`、`LightTable`、四级通知、`A2UISurface`、`StepRail` 都有最小可操作示例。验证键盘焦点进出、Escape、读屏名称、状态文字和稳定布局。覆盖 Drawer 浏览与表单模式的遮罩差异，Toast 与 Notification 并发时的位置、独立计时、关闭和操作。已导出组件保留调用兼容。 |
| AC-05 | 门禁定位源码中的 CSS Hex 色值和 JSX 色值写法，放行合法锚点、ID 和 Token 定义文件。保留零紫色、原生弹窗及直接导入 sonner 的现有检查。 |
| AC-06 | 执行 `pnpm build`、`pnpm typecheck`、`pnpm test`、`pnpm check:constraints`，另外执行 `pnpm --filter @lingshu/web-admin build:ui-preview`，并记录两个构建产物的浏览器验收结果。 |

003 涵盖视觉和 UI 行为。认证 API、守卫、会话、角色、租户及门店流程由 001 定义。商家工作台、A2UI 协议渲染和桌面运行时分别留给对应 Feature。设计系统可用性与租户、门店数、套餐和设备状态无关，错误与离线提示由应用传入。

## 1. 方案概述

前端采用 shadcn/ui 源码组件模式和 Tailwind CSS v4 工具类。共享组件在 `packages/ui` 内维护，样式取自语义 Token。Modal 和 Drawer 使用已评审的 Dialog 原语，依赖安装按项目规则确认。

```mermaid
flowchart LR
  Tokens["packages/ui · CSS 语义 Token"] --> Components["packages/ui · React 共享组件"]
  Tokens --> Admin["管理端 · 现有页面"]
  Components --> Admin
  Tokens --> Preview["独立 Vite 消费预览"]
  Components --> Preview
  Components -.-> Merchant["商家端 · 001 接入"]
  Components -.-> Desktop["桌面渲染进程 · 010 接入"]
```

| 决策 | 取舍 |
|---|---|
| 单一 CSS 入口 | Tailwind v4 `@theme` 按语义名生成工具类，同时保留标准 CSS 变量用于原生 CSS。应用只维护布局和业务状态，避免每端复制颜色表。 |
| 真实管理端加独立消费预览 | 现有管理端验证迁移，独立 Vite 入口验证消费方可脱离管理端构建。预览放在管理端 workspace 内，使用独立入口、CSS 和构建配置。直接提前建立商家与 Electron 生产壳会引入未定路由和运行时。独立预览沿用管理端已有 Vite、React、Tailwind 依赖和公共包导出。 |
| 优先复用现有组件 | 保留按钮、卡片、徽章、指标、通栏、`AppToaster` 和 `toast` 导出。Modal/Drawer 复用同一个 Dialog 原语。按路线图拟引入 `@radix-ui/react-dialog` 处理焦点圈定与恢复，新增依赖须按项目规则确认。 |

## 2. 详细设计方案

### 2.0 管理端基线恢复

现有 `App.tsx` 引用缺失的 `./lib/api-client`，且仓库的 `lib/` 忽略规则覆盖该路径。先把最小客户端放入可跟踪的 `apps/web-admin/src/api-client.ts`，同步调用入口。沿用相对 `/api` 请求、既有查询键、参数与计价 PATCH 请求，沿用 `packages/shared` 的 `ApiResult<T>` 契约。客户端发送 JSON 请求体时设置对应 Content-Type，校验响应包络，成功返回 `data`，失败提供安全的错误消息。HTTP 失败、非 JSON 响应及断网都进入查询或变更错误态。真实会话及角色归 001。

管理端成功路径使用一次性测试进程。复用 Fastify `buildApp` 的 test 实例和现有管理员测试 fixture。浏览器验收由测试服务在回环地址提供管理端构建产物，仅向当前进程中的 Fastify 测试实例转发管理端 GET/PATCH。测试服务控制身份和响应场景，角色 fixture 不进入浏览器代码、生产代理配置或构建产物。正例读取列表、更新计价并回读，负例以普通商家身份验证拒绝并检查前端反馈。加载、空态和重试可以使用确定性响应夹具。

第一批先用 `git check-ignore` 确认客户端路径可被跟踪，在干净检出构建依赖后运行管理端类型检查和生产构建。客户端和测试服务可独立于设计 Token 迁移验证。复评执行 Turbo API 测试时还发现 `packages/db/src/db.test.ts:42` 的 TS18048 会阻断依赖构建。基线任务补上捕获组存在性断言并保留原有 SQL 校验，然后重跑 Turbo API 测试。当前基线的失败记录见 [首轮评审](../review/design_review.md)。

### 2.1 Token、构建与可访问性

Token 以[项目色板](../../../.agents/skills/lingshu-ui-ux/references/tokens.md)为基线，覆盖品牌、表面、正文、边线、成功/预警/危险、4px 间距、12–24px 五档字阶、28/32/36px 控件、圆角、浮层阴影和 150–200ms 过渡。保留品牌蓝和轻青点缀，为小字号链接、状态文案和危险操作独立定义满足对比度的前景色。普通大小文本按 4.5:1、可感知控件边界和焦点按 3:1 校验实际组合。状态同时显示文字。减少动效时关闭非必要过渡。

`packages/ui/package.json` 增加 CSS subpath 导出并指向源码 CSS。Vite 入口按顺序导入 Tailwind 和该 subpath。共享静态类由 Token 样式中相对该文件声明的 `@source` 扫描组件源码。用独立构建验证 workspace 链接、CSS subpath 和扫描路径，对外 TS 导出继续经现有构建。三端的正式样式入口都采用同一导入契约。

| 交付方 | 验收责任 |
|---|---|
| Feature 999 | 管理端真实页面的生产构建、浏览器样式及操作。独立消费预览验证包导出、样式扫描和通用交互。 |
| 产品规划项 001 | 在商家端真实入口导入样式和共享表单，验收生产构建、登录和会话路径。 |
| 产品规划项 010 | 在桌面端真实渲染入口导入样式，验收打包构建及 Electron 内计算样式。 |

在 `apps/web-admin/ui-preview/` 放置独立的 `index.html`、CSS、React 入口和 Vite 配置。管理端 workspace 新增 `build:ui-preview`，使用既有 Vite 插件，以该目录为 Vite root，产物写入 `apps/web-admin/dist-ui-preview/` 并加入忽略规则。预览脚本包含独立类型检查及 Vite 构建，先由根构建生成 UI 包导出。预览通过 `@lingshu/ui` 和 CSS subpath 消费，不依赖管理端 App、样式入口、源码别名或 API。管理端常规构建继续输出 `dist/`。

### 2.2 共享组件与管理端迁移

| 组件 | 共享行为 |
|---|---|
| `FormField` / `PasswordInput` | 消费方提供字段名、标签和错误。字段通过 `htmlFor`、`aria-describedby`、`aria-invalid` 建立关联。密码可见性切换保持同一个 input、值和焦点路径。示例传入 `username` / `current-password` 自动完成语义。 |
| `FeishuButton` | 兼容现有尺寸和语义变体，加独立表单 36px 尺寸及加载反馈。应用持有提交状态及防重入逻辑。 |
| `Modal` / `Drawer` | 共享 Dialog 的名称、触发器、键盘和焦点恢复语义。Drawer 复用右侧容器，长内容在容器内滚动。浏览模式无暗色遮罩，背景可交互。表单模式使用轻遮罩并圈定焦点。两种模式均可 Escape 关闭，关闭时恢复触发器焦点。 |
| `LightTable` | 保留原生表格、表头和行语义，通过组合承接业务单元格。客户端请求、分页与计价动作仍由管理端持有。 |
| 四级通知 | Toast 表示短时结果，Notification 用于可操作异步反馈，TopBanner 用于持续问题，InlineCallout 紧贴问题位置。沿用 sonner 与既有入口，字段错误由字段直接表达。Toast 顶部居中、2.5 秒、同屏最多 3 条。Notification 右上角、6 秒、可手动关闭，悬停及键盘操作时保持可用，最多一个直达动作。通栏持续展示至问题解除，InlineCallout 贴着触发位置。 |
| `A2UISurface` / `StepRail` | Surface 接收 React 内容并在阅读流中按内容自然展开。步骤轨接收展示状态，当前项用 `aria-current="step"`。跨端 A2UI 协议继续由 `packages/shared` 统一管理。 |

预览采用单列布局，上方是可切换的管理端与商家端示例标题，下方依次放手机号、密码、主按钮。提交校验就地反馈。离线或模拟失败显示提示并允许重试，等待时保留按钮尺寸。预览用本地固定数据，页面提交不访问认证 API。

### 2.3 供评审的代码设计

以下是拟议接口片段。构建、DOM 行为与样式结果由实施验证。

```css
/* packages/ui/src/tokens.css */
@source "./";
@theme {
  --color-brand: #3370ff;
  --color-brand-action: #1456f0;
  --color-on-action: #ffffff;
  --color-surface-subtle: #f5f6f7;
  --color-hairline: #ebedf0;
  --color-focus: #3370ff;
  --spacing-control-lg: 36px;
}
```

```css
/* 各 Vite 应用的样式入口 */
@import "tailwindcss";
@import "@lingshu/ui/tokens.css";
```

```tsx
type FormFieldControlProps = {
  id: string
  'aria-describedby'?: string
  'aria-invalid'?: true
}

type FormFieldProps = {
  id?: string
  label: ReactNode
  description?: ReactNode
  error?: ReactNode
  children: (control: FormFieldControlProps) => ReactNode
}
```

`FormField` 使用传入 ID 或 React `useId`，根据实际渲染的描述与错误节点生成 `aria-describedby`，有错误时设置 `aria-invalid`。消费方将属性传给真实 input。提交失败后的焦点、重试和请求期间的防重入归消费方。仅改字段层样式时复用现有原生表单行为。

拟议的浮层与消息路由骨架如下。Drawer 模式由调用方选择，禁止由内容组件推断。未带 ID 的原有 `toast` 保持默认路由。通过预览验证 Sonner 的自动关闭、关闭按钮、动作以及焦点期间的计时行为。

```tsx
type DrawerMode = 'browse' | 'form'

// 浏览状态不渲染遮罩。表单状态由 Dialog 圈定焦点。
<Dialog.Root modal={mode === 'form'}>
  {/* 两种模式均通过 Dialog.Trigger、Content 和 Title 提供焦点与名称 */}
</Dialog.Root>

// AppToaster 保留现有默认实例，并追加仅供 Notification 使用的实例。
<Toaster position="top-center" duration={2500} visibleToasts={3} />
<Toaster id="notification" position="top-right" duration={6000} closeButton />

toast(title, { toasterId: 'notification', description, action })
```

### 2.4 静态检查

扩展 `scripts/check-constraints.mjs` 已有 UI 文件集合。CSS 检查声明值中的独立 Hex 颜色，避开选择器、注释和 URL 片段。TS/TSX 将静态检查限于明确的样式语境，包括 Tailwind 任意值与 JSX/内联样式中的颜色值，覆盖 3/4/6/8 位写法。应命中 `bg-[#abc]` 和 `style={{ color: "#abc" }}`，放行 `href="#abc"`、CSS ID 选择器、纯文本和标识符。仅具体 Token 定义路径豁免 Hex 检查，既有门禁照常执行。对门禁用小型正负例验证语境边界。动态或间接生成的颜色由代码评审检查。

## 3. 风险评估与兼容性

| 风险 | 验证方式 |
|---|---|
| 开发环境样式正常，生产构建遗漏共享类 | 分别构建管理端和独立消费入口，打开构建结果核对按钮、字段和状态的计算样式。 |
| 低对比度和键盘焦点回归 | 在真实背景测对比度，走完表单与浮层键盘路径，检查屏幕阅读器标签、窄屏和减少动效。 |
| 管理端布局迁移影响操作 | 保持查询键、请求参数、表格语义与计价动作，验证成功和失败分支。 |
| 预览的结果被误用为宿主验证 | 003 记录预览与管理端结果，001、010 各自在真实应用生产构建和运行时验证导入。 |

## 4. 任务分解

| 顺序 | 文件和交付 | 验收 |
|---|---|---|
| 0 | 恢复 `apps/web-admin/src/api-client.ts` 及 App 导入，修正 DB 测试中的类型检查阻断，建立隔离的管理端验收入口并重跑基线检查 | AC-02、AC-06 |
| 1 | 新增 `packages/ui/src/tokens.css`，更新 `packages/ui/package.json` 与 `apps/web-admin/src/index.css` | AC-01 |
| 2 | 在 `packages/ui/src/` 按职责新增表单、浮层、表格、通知和 A2UI 展示组件，从 `index.tsx` 导出并迁移已有组件样式 | AC-03、AC-04 |
| 3 | 更新 `apps/web-admin/src/App.tsx` 及必要的页面拆分，使用共享样式和组件，保留请求与更新路径 | AC-02 |
| 4 | 在 `apps/web-admin/ui-preview/` 提供独立 Vite 入口及双端表单示例，登记构建脚本、产物忽略规则与 001、010 的接入契约 | AC-01、AC-03、AC-04 |
| 5 | 更新 `scripts/check-constraints.mjs`，执行门禁、项目检查和浏览器验收 | AC-05、AC-06 |

实施证据应包含出自构建产物的真实样式、表单和浮层交互及管理端操作结果。认证与租户隔离由对应 Feature 编排验证。
