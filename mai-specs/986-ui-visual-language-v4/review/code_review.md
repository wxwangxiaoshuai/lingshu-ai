# 986 代码评审报告

> 评审日期：2026-12-04 | 需求来源：[PRD](../spec/PRD.md)（AC-01~AC-14，商家端已按侧栏 + 现有工作台修订）| 设计：[TECH_DESIGN](../design/TECH_DESIGN.md) | 比较基线：`b49ec50..3b54e47`（`feaf2e3` 实现 + `3b54e47` 结项），并在当前 `HEAD` `5da511a` 上复核 986 表面是否仍成立。工作区未提交改动属于 987 与技能模板，不纳入本次评审。

## 1. 总体结论：**有条件通过**

Token、门禁、分组导航、登录主路径、L1 画廊与减少动态效果的样式机制已经落地，本轮抽测通过。登录页品牌主视觉在验收要求的 1280 宽会被裁切，交付的 1440 截图也只看得出四张说明标签里的两张。这一条挡住 AC-05 / AC-11 的登录页视觉验收，不推翻导航、登录提交和组件契约。

Feature 已在 `3b54e47` 标为 done 并合入 `main`。本评审不改 Phase、不改源码。

## 2. 范围与证据

| 检查 | 命令（工作目录 `lingshu-ai`） | 结果 |
|---|---|---|
| 工程门禁 | `node scripts/check-constraints.mjs` | 退出码 0。SQL 8 / TS 310 / UI 154 通过。U6 仅提示 18 个文件超 300 行，其中多数来自 991/992 |
| UI 契约测试 | `pnpm --filter @lingshu/ui exec vitest run src/l1-components.test.tsx src/brand-logo.test.tsx src/tokens.contrast.test.ts src/shell.test.tsx src/primitives.test.tsx` | 5 文件、56 测试通过 |
| 商家端导航矩阵 | `pnpm --filter @lingshu/web-merchant exec vitest run src/layout/merchant-nav.test.ts` | 4 测试通过 |
| 管理端应用测试 | `pnpm --filter @lingshu/web-admin exec vitest run src/App.test.tsx` | 8 测试通过 |
| 原生控件 | 检索 `apps/*/src` 的 `<button\|input\|select\|textarea\|option>` | 0 命中 |
| 登录 1440 截图 | `review/screenshots/merchant-login-1440.png` | 右侧登录卡、C-01 标语、信任项可见；主视觉只呈现「内容」「获客」 |

未在本轮重跑全仓 `pnpm test` / `pnpm typecheck`，也未开浏览器量 1280 / 1920 / 1000。登录页只有 1440 截图；商家工作台与管理端概览四档宽度截图仍在。

### AC 对照

| AC | 状态 | 依据 |
|---|---|---|
| AC-01 / AC-02 | 已验证 | 门禁退出码 0；`scripts/constraints/ui-rules.test.mjs` 仍在门禁链路内 |
| AC-03 | 规格字面未收口 | 品牌色 `#1A66FF` / 悬停 `#2A6DEB` 在 `tokens.css`。`ai-border` 还用在总管家入口和即将上线图标，见 P2-1 |
| AC-04 | 部分 | `brand-logo.test.tsx` 通过；1440 登录截图可见枢纽三叶。16px 与深底版未在本轮逐屏看 |
| AC-05 | 主路径通过，主视觉未通过 | 文案默认值、7 天会话、扫码降级、管理端无注册/权益/扫码均有测试或源码。四张标签见 P1-1 |
| AC-06 | 代码具备，异常态未本轮重跑 | 校验文案 C-06、`Button` 在 `loading` 时 `disabled`。商家端登录失败用例未单独重跑 |
| AC-07 | 导航矩阵通过 | `merchant-nav.test.ts` 覆盖角色、锁标、徽标、设置沉底。单店主理人仍渲染门店切换，见 P2-3 |
| AC-08 | 实现具备，缺交互测试 | `WorkbenchPage` 有 Enter / Shift+Enter / `isComposing` 与「AI 对话引擎接入中」提示。仓库内无对应用例 |
| AC-09 | 基本满足 | 画廊分区与 `registry.ts` 覆盖 L1；`l1-components.test.tsx` 覆盖主要交互。Drawer / Tooltip 等以画廊展示为主 |
| AC-10 | 未完整验证 | 对比度测试通过；`tokens.css` 把 `prefers-reduced-motion` 的时长置 0。键盘走查本轮未做 |
| AC-11 | 登录页未通过 | 见 P1-1。壳层断点是 `lg`（1024px），与登录页 `min-[1000px]` 不一致 |
| AC-12 | 设计清单已签字 | `design_signoff.md` 写通过。登录页缺 1280/1920/1000 对照图，不能据此关闭 AC-11 |
| AC-13 | 沿用结项证据 | 本轮门禁通过；未逐条打开规范链接 |
| AC-14 | 抽测通过 | 上表 UI / 商家导航 / 管理端应用测试通过。全仓测试未重跑 |

## 3. 关键发现

### P1-1 登录主视觉在必测宽度被裁切，四张标签到不齐

- 文件：`packages/ui/src/auth/auth-hero.tsx` 第 25–26、85 行；`packages/ui/src/auth/auth-layout.tsx` 第 51–68 行
- 触发：视口 ≥ 1000px 时左侧舞台显示。1280 宽时左栏约 640px，扣掉 `px-14`（112px）和 `pl-12`（48px）后，舞台只剩约 480px；舞台本身写死 560×410，父级 `overflow-hidden`。
- 机制：「经营」在 `left: -46`，落在舞台外；「内容 / 获客」在 `left: 428/432`，1280 时右侧被切掉；「你」在 `top: 350`，贴着 410px 底边并与 320px 标志重叠。
- 影响：UI-01 / FR-04 要求内容、获客、经营、你四张标签。交付的 `merchant-login-1440.png` 只辨认出「内容」「获客」。AC-11 要求 1280 完整布局。
- 归因：986 新增（`feaf2e3`）。
- 证据：源码坐标 + 1440 截图观察。本轮没有用浏览器在 1280 复测。
- 是否阻断：阻断登录页 AC-05 / AC-11。不阻断登录提交。
- 最小修复：舞台随左栏宽度缩放（或在不足 560px 时缩小并允许标签落在栏内）；四张标签的定位都落在可见区域内。1000 宽继续隐藏左栏。
- 复验：1280 / 1440 / 1920 各截一张登录页，确认四张标签完整；1000 宽只留登录卡。

### 已关闭（相对 2026-12-03 报告）

- 商家端图标轨 / 画布不再作为缺口。PRD、BRIEF、截图说明和设计签字已按侧栏 + 工作台收口。
- `Button` 的 `ghost` 按 TECH_DESIGN D-17 保留给顶栏图标和头像，不再算偏差。
- 「30 天自动登录」按 PRD「天数取 997 会话配置」落地为 7 天（`SESSION_TTL_SECONDS.merchant`），登录页文案与测试一致。
- 登录标语 C-01 / C-02、信任项 C-08 在 `AuthLayout` 默认值中，不依赖页面重复传入。

### P2（不阻断）

- **P2-1** `packages/ui/src/shell/nav-list.tsx:74-77`、`packages/ui/src/state-views.tsx:120` 对总管家入口和即将上线图标使用 `ai-border`。PRD BR-03 只允许「让 AI 处理」、AI 标识和登录标语关键词。已签字的 `layout-shell.md` 把总管家入口写进了用法。建议回写 BR-03，而不是删掉已签字的入口样式。
- **P2-2** `apps/web-admin/src/pages/OverviewPage.tsx:30-51,36` 待处理分类是「待审核认证 / 风控冻结申请 / 队列死信 / 桌面端离线」，计数为「—」。这与 TECH_DESIGN 的占位约定一致，与 PRD UI-03 / C-14 的分类名和「去处理」不一致。同文件第 36 行把全部租户状态渲成 `tone="blue"`，只读冻结和未认证失去语义色。文本仍可读。
- **P2-3** `apps/web-merchant/src/session/merchant-session.tsx:90-95` 在单店且角色有 `store.manage` 时仍渲染门店切换。PRD FR-05 / D-09 写的是「单店不渲染」。现有测试把主理人单店显示锁成了规则，设置里仍有门店管理。建议改 PRD 表述，不改行为。
- **P2-4** 扫码登录是「即将上线」空态（`MerchantLoginPage.tsx:171-172`），测试已锁定。PRD FR-04 仍把扫码写成三种登录方式之一。
- **P2-5** `MerchantAppShell.tsx:148` 给导航链接写了 `aria-label={item.label}`，可读名称不再包含待审批数字和锁标提示。视觉上徽标和锁仍在。
- **P2-6** `tokens.css` 在 986 之后又叠了主题段，继续超过 300 行。门禁只警告。

## 4. 待验证事项

| 事项 | 状态 | 完成条件 |
|---|---|---|
| 登录页 1280 / 1920 / 1000 | 未执行 | 按 P1-1 复验截图 |
| 工作台 Enter、Shift+Enter、输入法组合态 | 未执行（无用例） | 为 `WorkbenchPage` 补一条交互测试：示例回填、Enter 只出「AI 对话引擎接入中」、组合态不发送 |
| 键盘走查 | 未执行 | 登录、侧栏、概览焦点环可见，且减少动态效果时主视觉直接为完成态 |
| 全仓 `pnpm test` 与 `pnpm typecheck` | 未执行 | 结项时曾通过；本轮只抽测了 986 相关表面 |

## 5. 其他建议

概览页在接入真实待办前，先把租户状态改成按 `UNVERIFIED / FROZEN_READONLY / ACTIVE` 取语义色。分类文案与 PRD 对齐可以等接口存在时一起做。

## 6. 下一步

先修登录主视觉裁切，再复评 AC-05 / AC-11。可直接发送：

> `/my-implement-code mai-specs/986-ui-visual-language-v4`：修复 `packages/ui/src/auth/auth-hero.tsx` 与 `auth-layout.tsx`，使 1280 / 1440 / 1920 下「内容 / 获客 / 经营 / 你」四张标签完整可见，1000 宽隐藏左侧主视觉。不要改登录提交逻辑。
