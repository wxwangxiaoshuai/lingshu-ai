# 988 代码评审报告

> Feature：988 | 比较基线：`HEAD = d36032be708bbfccb61c93c0b36ab86b306ee21f`（工作区未暂存修改 33 个文件 + 1 个新增文件 `layout-shell.md`） | 有效需求来源：[PRD.md](../spec/PRD.md) | 技术方案：[TECH_DESIGN.md](../design/TECH_DESIGN.md) | 方案评审：[design_review.md](design_review.md) | 评审日期：2026-12-03

[返回需求简报](../BRIEF.md)

## 1. 总体结论

**评审结论：有条件合并（Conditional Merge）**

- **结论依据**：
  1. **无 P0 阻断缺陷**：核心契约（认证、权限过滤、套餐锁定、租户冻结、公开 Props 向下兼容）零回归；方案评审报告中的 3 项 P1（F-01 `cn()` 高度合并、F-02 告警条分层吸顶、F-03 `shell.test.tsx` 断言同步）与 2 项 P2（F-04 `pink-*` 门禁、F-05 `my-ai-infra` 实体维护边界）均已完整落地。
  2. **自动化门禁全部绿灯**：`pnpm check:constraints`（SQL: 8, TS: 223, UI: 70）、`pnpm typecheck`（13/13）、`pnpm build`、`pnpm test`（13/13，含 `@lingshu/web-merchant` 12/12、`@lingshu/web-admin` 8/8、`@lingshu/ui` 全量）全部退出码 0。
  3. **双 UI Skill 审计通过**：`lingshu-ui-ux` 视觉阶梯、零紫色、零硬编码 Hex、零业务原生控件与去外部品牌化 100% 达标；`web-design-guidelines` 离线逐行审计 P0/P1 清零，仅余非阻断 P2 表单细节项。
- **合并前条件**：
  1. 确认 **CR-01（P1）** 中 `.gitignore` 忽略 `.agents/rules/AGENTS.md` 与 `.agents/skills/my-*` 的协作同步策略（接受仅靠已入库的 `mai-specs/_templates/` + `lingshu-ui-ux` 跨端同步，或显式放开相关忽略规则）；
  2. 完成待验证项中的真实浏览器多视口（1440px / 1280px / 390px）与衍生认证页（注册/找回密码/邀请加入）快速视觉走查（AC-04 / AC-05）。

---

## 2. 范围与验收证据映射

- **比较范围**：`git diff`（33 个已跟踪文件，+617 / -545 行）+ 未跟踪文件 `.agents/skills/lingshu-ui-ux/references/layout-shell.md` + 本地受 `.gitignore` 忽略的 `.agents/rules/AGENTS.md` 与 5 个 `.agents/skills/my-*/SKILL.md`。
- **AC 对应核验**：

| AC 编号 | 实现覆盖与验证证据 | 状态 |
| --- | --- | --- |
| **AC-01** | `packages/ui/src/tokens.css` 与 13 个组件文件全部对齐新视觉阶梯与白底胶囊 Toast；`pnpm check:constraints` 与 `@lingshu/ui:test` 通过 | 已通过（建议补 CR-02 单测） |
| **AC-02** | `.agents/skills/lingshu-ui-ux/{SKILL.md,references/{tokens,components-feishu,layout-shell}.md}` 与 `packages/ui` 实现 100% 一致 | 已通过 |
| **AC-03** | 本机三层均已挂载；但 `.agents/rules/` 与 `.agents/skills/my-*` 被 `.gitignore` 忽略（见 CR-01）；`mai doctor` 对 5 个定制文件报告预期 `conflict` 保护 | 需确认 CR-01 |
| **AC-04** | `auth-layout.tsx`、`auth-visual-showcase.tsx` 与双端登录页重构完成；`shell.test.tsx` 及双端 `App.test.tsx` 通过 | 待浏览器多视口走查 |
| **AC-05** | `app-shell.tsx` 48px 顶栏 + 60px 折叠 + 纯白圆角画布；`MerchantAppShell` 冻结 `TopBanner` 吸顶 + 福利条随滚；`AdminAppShell` 角色汉化 | 待浏览器多视口走查 |
| **AC-06** | `WorkbenchPage.tsx` 清除 `007`/`A2UI`，复用 `@lingshu/ui` `Textarea` + `Button`；`web-merchant` 12/12 单测通过 | 已通过 |
| **AC-07** | `pnpm check:constraints && pnpm typecheck && pnpm build && pnpm test` 退出码 0 | 已通过 |
| **AC-08** | 依据 `.agents/skills/web-design-guidelines/references/command.md` 完成全量改动 UI 文件离线逐行审计（见第 4 节） | 已通过（P0/P1 清零） |

---

## 3. 关键发现

| 编号 | 级别 | 位置与证据 | 触发条件与影响 | 归因 / 是否阻断 | 最小修复与复验方式 |
| --- | --- | --- | --- | --- | --- |
| **CR-01** | **P1** | `.gitignore:26`（`/.agents/rules/`）、`.gitignore:30`（`/.agents/skills/my-create-prd/` 等）与 `AGENTS.md -> .agents/rules/AGENTS.md` | 本次在 `.agents/rules/AGENTS.md` 与 5 个 `.agents/skills/my-*/SKILL.md` 中写入的双 UI Skill 门禁受既有 `.gitignore` 规则忽略，**不会随 `git commit` 入库**。其他协作者拉取代码后仅能获得已跟踪的 `mai-specs/_templates/*` 与 `.agents/skills/lingshu-ui-ux/*`。 | 历史 `.gitignore` 策略放大 / **需负责人拍板（条件合并）** | 二选一：① 接受团队约定（`mai-specs/_templates/` 与 `lingshu-ui-ux` 随仓库同步，本地 `my-*` 由各自按文档维护）；② 若希望 `AGENTS.md` 随仓同步，在 `.gitignore` 中放行 `AGENTS.md`（或取消软链接改为实体）。 |
| **CR-02** | **P2** | `packages/ui/src/radix-components.test.tsx`、`apps/web-admin/src/App.test.tsx`、`apps/web-merchant/src/App.test.tsx` | 本次新增的 3 项关键逻辑缺少直接单元测试断言：① `TextInput` 传 `h-control-auth` 后 `cn()` 正确移除 `h-control-lg`（F-01）；② `StepRail` 四态类名区分；③ `AdminAppShell` 展示 `平台管理员` 而非 `platform_admin`、`WorkbenchPage` 点击示例指令填入 `Textarea`。 | 新增测试缺口 / 非阻断 | 后续或合并前顺手补充 3~4 条轻量 Vitest 断言，`pnpm test` 复验。 |
| **CR-03** | **P2** | `apps/web-merchant/src/pages/MerchantLoginPage.tsx:183,205,232`、`apps/web-admin/src/pages/AdminLoginPage.tsx:77,94` | 按 `web-design-guidelines`（`command.md:39,43`），手机号/密码/验证码输入控件未显式声明 `name` 属性（如 `name="mobile"` / `name="password"` / `name="smsCode"`），手机号与验证码未加 `spellCheck={false}`。 | 历史存量 / 非阻断 | 为登录表单输入项补齐 `name` 与 `spellCheck={false}`，提升密码管理器与浏览器表单自动填充体验。 |

---

## 4. `web-design-guidelines` 离线逐行审计结果（AC-08）

> 规则源：`.agents/skills/web-design-guidelines/references/command.md`（本地离线直读，未联网）

```text
## packages/ui/src/tokens.css
✓ pass (prefers-reduced-motion 归零、语义变量完整、零硬编码紫色)

## packages/ui/src/button.tsx
✓ pass (显式 transition-colors、focus-visible:ring-2、loading 防宽度抖动)

## packages/ui/src/form-field.tsx
✓ pass (cn() 合并高度类、aria-invalid/aria-describedby 关联、SmsCodeInput font-mono tabular-nums、显式 aria-label)

## packages/ui/src/dialog.tsx
✓ pass (Lucide X 图标按钮带 aria-label="关闭"、overscroll-contain、onCloseAutoFocus 焦点回退)

## packages/ui/src/app-shell.tsx
✓ pass (skip link 跳到主内容、aria-current="page"、aria-pressed、窄屏抽屉 ESC 关闭并返还焦点、⌘K 弹层/输入态冲突保护)

## packages/ui/src/auth-layout.tsx & auth-visual-showcase.tsx
✓ pass (语义 header/main/footer、decorative icons 均带 aria-hidden="true")

## packages/ui/src/surfaces.tsx & notification.tsx & index.tsx & overlays.tsx & select.tsx & textarea.tsx & dropdown-menu.tsx & state-views.tsx & error-page.tsx
✓ pass (StepRail aria-current="step"、InlineCallout/TopBanner 语义 role、Notification hover/focus 暂停计时与 Lucide X 关闭按钮)

## apps/web-merchant/src/pages/MerchantLoginPage.tsx
apps/web-merchant/src/pages/MerchantLoginPage.tsx:183 - PhoneInput missing explicit `name="mobile"` and `spellCheck={false}` (P2)
apps/web-merchant/src/pages/MerchantLoginPage.tsx:205 - PasswordInput missing explicit `name="password"` (P2)
apps/web-merchant/src/pages/MerchantLoginPage.tsx:232 - SmsCodeInput missing explicit `name="code"` and `spellCheck={false}` (P2)

## apps/web-admin/src/pages/AdminLoginPage.tsx
apps/web-admin/src/pages/AdminLoginPage.tsx:77 - PhoneInput missing explicit `name="mobile"` and `spellCheck={false}` (P2)
apps/web-admin/src/pages/AdminLoginPage.tsx:94 - PasswordInput missing explicit `name="password"` (P2)

## apps/web-merchant/src/pages/WorkbenchPage.tsx
apps/web-merchant/src/pages/WorkbenchPage.tsx:73 - placeholder text does not end with `…` (P2)
✓ pass on focus states, zero native HTML controls, explicit transition-[border-color,box-shadow], truncate + min-w-0

## apps/web-merchant/src/layout/{MerchantAppShell,StoreSwitcher,PlanLedgerSummaryCard}.tsx & apps/web-admin/src/layout/AdminAppShell.tsx
✓ pass (tabular-nums 余额、aria-label 完整、无裸枚举 platform_admin、TopBanner/NoticeBar 分层合理)
```

---

## 5. 待验证事项与业务测试缺口

1. **真实浏览器多视口走查（未执行，合并前建议确认）**：在 `1440px`、`1280px`、`390px` 视口下启动 `apps/web-merchant` 与 `apps/web-admin`，抽查：
   - 商家端 `/login`、`/register`、`/forgot-password`、`/invite/:token` 与管理端 `/login` 无水平滚动、表单与左栏秩序视窗比例均衡（AC-04）；
   - 双端工作台 `48px` 顶栏 + `60px` 折叠态 + 纯白圆角画布过渡平滑、冻结 `TopBanner` 贴顶且福利条随页面滚动（AC-05）。
2. **业务测试计划缺口回传**：当前尚未建立 `mai-specs/988-ui-design-system-and-shell-redesign/test/TEST_PLAN.md`；如团队需固化浏览器端到端验收记录，可由编排者按需调用 `my-create-test-plan`。
