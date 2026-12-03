# 988 技术方案评审报告

> Feature：988 | 被审方案：[TECH_DESIGN.md](../design/TECH_DESIGN.md)（[HTML 审阅版](../design/TECH_DESIGN.html)） | 有效需求来源：[PRD.md](../spec/PRD.md) | 代码基线：`main @ d36032b` | 评审日期：2026-12-03

[返回需求简报](../BRIEF.md)

## 1. 总体结论

**评审结论：有条件通过（Conditional Pass）**

- **结论依据**：
  1. 方案整体符合 MVP 原则与零破坏性演进思路：不涉及后端/数据库冗余改动，严格遵循 `scripts/check-constraints.mjs` 的零硬编码 Hex、零紫色、零业务原生控件与代码去外部品牌化硬约束，对 `@lingshu/ui` 公开 Props 保持 100% 向下兼容。
  2. 用户已明确拍板两项待决取舍：**① 登录页采用「极简非对称双栏」**（确认 D3 / PRD Q2）；**② 按 `my-ai-infra` 规范直接修改受 `mai` 管理的项目 `.agents/skills/my-*` 实体**（确认 D6 / PRD Q3）。
  3. 对照真实代码核验，未发现 P0 阻断级架构缺陷，但识别出 **3 项 P1 重要实现陷阱** 与 **2 项 P2 建议改进**。无需重开方案大改，在编码实施阶段落实下方 3 项 P1 修正条件即可顺利交付。

---

## 2. 关键发现（按优先级排序）

| 编号 | 级别 | 问题与真实代码证据 | 触发条件与影响 | 必须修正条件 / 建议动作 |
| --- | --- | --- | --- | --- |
| **F-01** | **P1** | **`TextInput` / `PhoneInput` 未用 `cn()` 合并 `className`，传入 `h-control-auth` 会与内置 `h-control-lg` 冲突**<br/>证据：`packages/ui/src/form-field.tsx` L66 写死 `h-control-lg`，L89 与 L129 采用模板字符串拼接 `${INPUT_SHELL_BASE} ... ${className}`，未使用 `tailwind-merge`（`cn`）。 | 方案 2.3.2 计划在登录页为输入框传入 `className="h-control-auth"`（40px）；字符串拼接会使 DOM 同时存在 `h-control-lg` 与 `h-control-auth`，最终高度取决于 CSS 规则顺序，可能导致登录输入框停留在 36px，与 40px 提交按钮错位。 | **实施 T1 必改**：将 `TextInput` / `PhoneInput` 外壳改为 `cn()` 合并（或增加可选 `size?: 'md' | 'lg' | 'auth'` 变体），确保 `h-control-auth` 确定性覆盖默认高度。 |
| **F-02** | **P1** | **`DismissibleNoticeBar` 迁入 `AppShell.topBanner` 会导致福利引导条常驻吸顶挤压内容视口**<br/>证据：`packages/ui/src/app-shell.tsx` L366 的 `topBanner` 位于 `<main className="overflow-y-auto">` 外部（`shrink-0` 吸顶）；`packages/ui/src/index.tsx` L121 的 `DismissibleNoticeBar` 外层含 `px-6 pt-3.5` 与内嵌卡片高度（约 56px）；`MerchantAppShell.tsx` L218-229 当前二者均在 `children` 内。 | 方案 2.3.3 要求将冻结告警与福利引导条一并改走 `topBanner`。L3 冻结风控告警（`TopBanner`）吸顶合理；但可关闭的福利引导条在 768px/800px 常见笔记本视口下长期吸顶会持续压缩工作台与列表有效高度。 | **实施 T3 必改**：仅将 `isTenantFrozen` 对应的 L3 `TopBanner` 传入 `AppShell.topBanner` 贴合画布顶缘吸顶；`showUnverifiedWelfareBanner` 的 `DismissibleNoticeBar` 保留在 `<main>` 内容流顶部随页面滚动。 |
| **F-03** | **P1** | **`packages/ui/src/shell.test.tsx` 存在 4 处强绑定旧左栏广告卡/胶囊文案的断言未列入方案风险**<br/>证据：`packages/ui/src/shell.test.tsx` L216（`多 Agent 协同`）、L255（`60秒`）、L270（`平台治理控制台`）、L271（`多租户治理`）。方案第 3 节仅识别了双端 `App.test.tsx` 的主标题断言，漏列了 `shell.test.tsx` 这 4 处断言。 | 实施 T2 移除 `AuthVisualShowcase` 旧 2×2 广告卡与 4 个胶囊标签后，`packages/ui` 单测将直接失败。 | **实施 T2/T5 必改**：同步更新 `shell.test.tsx` L208-272 的文案断言以匹配新秩序视窗，保留对 `promoBanner`、`trustBadges`、`variant="admin"` 的行为覆盖。 |
| **F-04** | **P2** | **静态约束脚本漏检 `pink-*`，与 PRD BR-01 存在微小口径差**<br/>证据：`scripts/check-constraints.mjs` L108 的 `purplePattern` 仅包含 `purple|violet|indigo|fuchsia`，未覆盖 PRD BR-01 与 `lingshu-ui-ux/references/tokens.md` L25 声明的 `pink-*`。 | 若后续代码误用 `pink-*` 类名，本地静态门禁不会拦截。 | **建议顺手补齐**：在 `scripts/check-constraints.mjs` L108 补入 `pink`，1 行改动零风险。 |
| **F-05** | **P2** | **明确 `my-ai-infra` 变更受 `mai` 管理项目 Skill 的操作边界**<br/>证据：实测 `.cursor/skills/my-*/SKILL.md` 为指向 `../../../.agents/skills/my-*/SKILL.md` 的相对软链接；当前执行 `mai doctor --project /Users/wangxing/Documents/yzw/dev/lingshu-ai` 返回 `healthy: true, issues: []`。 | 若误用 `mai asset edit` 会污染全局个人库；若误用 `mai sync --conflict replace` 会覆盖项目定制。 | **实施 T4 遵循**：严格按 `my-ai-infra/SKILL.md`「直接维护项目内容」规则，仅编辑项目 `.agents/skills/my-{create-prd,create-design,review-design,implement-code,review-code}/SKILL.md` 实体（Cursor 相对软链接自动共享），不写入全局库、不额外执行 sync，改完复跑 `mai doctor` 验证。 |

---

## 3. 范围与减法核查

- **必须保留**：
  - `packages/ui` 全量组件样式与 Token 收敛（T1），确保不存在新旧圆角/投影混杂。
  - 双端登录门面与工作台一体化壳层重构（T2、T3），双端共享同一套 `AuthLayout` / `AppShell`，同步改造维护成本最低。
  - 双 UI Skill 生命周期集成（T4）及全量回归与离线 `web-design-guidelines` 逐行审计（T5）。
- **已确认不做（防止蔓延）**：
  - 不改后端 API、DB Schema 与认证/权限逻辑；不接入 AI 真实流式对话；不实现暗色模式切换；不改造 `apps/desktop-agent`。
- **可延后事项**：
  - `apps/web-admin/src/pages/OverviewPage.tsx` L65/L89 仍存在业务页面手写的 `rounded-2xl` 卡片链接（不在本次门面壳层范围内），可作为后续页面精修的顺带清理项，不作为 988 阻塞条件。

---

## 4. 业务测试缺口回传

- **缺口说明**：当前 Feature 988 尚未建立独立业务验收测试计划（`test/TEST_PLAN.md`）。现有自动化单测覆盖了组件行为、路由权限、折叠持久化和快捷键防冲突，但缺少对以下业务/体验项的显式验收清单：
  1. 1440px / 1280px / 390px 三档视口下双端登录页及 3 个衍生认证页（`/register`、`/forgot-password`、`/invite/:token`）的无水平滚动与排版走查（AC-04）；
  2. 双端工作台 48px 顶栏 + 60px 折叠态 + 纯白圆角画布在有/无冻结横幅与福利条时的视觉与滚动走查（AC-05）；
  3. 依据 `.agents/skills/web-design-guidelines/references/command.md` 对本次全部变更 UI 文件的离线逐行审计记录（AC-08）。
- **建议动作**：由编排者决定是否在编码完成后调用 `my-create-test-plan` 补齐验收清单，或在 `my-implement-code` / `my-review-code` 阶段直接按 AC-01 ~ AC-08 逐项留证。

---

## 5. 有条件通过的落实清单（实施阶段对照）

- [ ] **P1-1（F-01）**：`TextInput` / `PhoneInput` 改用 `cn()` 或支持 `size` 变体，确保登录页 `40px` 输入框高度确定生效。
- [ ] **P1-2（F-02）**：仅 `TopBanner`（冻结告警）走 `AppShell.topBanner` 吸顶，`DismissibleNoticeBar`（福利条）保留在 `<main>` 内容流顶部随页面滚动。
- [ ] **P1-3（F-03）**：同步更新 `packages/ui/src/shell.test.tsx` L208-272 及双端 `App.test.tsx` 文案断言。
- [ ] **决策落定**：登录页按「极简非对称双栏」实现；项目级 `my-*` Skill 按 `my-ai-infra` 规范直接编辑 `.agents/skills/my-*/SKILL.md` 实体并复跑 `mai doctor` 验证。
