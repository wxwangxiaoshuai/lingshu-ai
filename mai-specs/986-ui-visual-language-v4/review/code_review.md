# 986 代码评审报告（工作区）

> 评审日期：2026-12-03 | 对象：工作区未提交改动（约 114 项，含 `packages/ui`、`packages/shared`、两个 Web 应用、门禁脚本、规范文档）| 基线：HEAD `b49ec50`，分支 `main`，未暂存/暂存/未跟踪改动均纳入 | 需求来源：[PRD](../spec/PRD.md)（AC-01~AC-14）、[TECH_DESIGN](../design/TECH_DESIGN.md)

## 1. 总体结论：**有条件合并**（2026-12-03 更新）

负责人确认：**当前商家端样式（侧栏壳层 + 现有工作台首页）即为定稿，不再改为图标轨 + 画布**。据此原 P0-1 不再阻断。未发现其他阻断性的代码或逻辑问题；自动化检查全绿。

合并前置条件（均为文档与证据，不涉及改代码）：
1. 回写 PRD / TECH_DESIGN：FR-05、FR-07、CR-01、UI-02、AC-07、AC-08、AC-11/12 中商家端的图标轨、画布首页、⌘K Command 面板标注为「已调整：沿用侧栏与现有工作台」，避免验收时对不上。
2. 删除或重拍 `review/screenshots/` 中商家端相关图（`merchant-workbench-*`、`compare-merchant-1440.png`、`design-merchant-1440.png`），并修正 `screenshots/README.md`，原图展示的是已放弃的形态。
3. 更新 BRIEF 进度记录（目前只写到 T-01/T-02）。

## 2. 范围与证据

| 检查 | 命令（工作目录 `lingshu-ai`） | 结果 |
|---|---|---|
| 工程门禁 + UI 规则正反例 + 规范一致性 | `pnpm check:constraints` | 退出码 0；UI 8/8 通过；仅 U6 体量警告 |
| 类型检查 | `pnpm typecheck` | 13/13 成功 |
| 单测 | 在 `packages/shared`、`packages/ui`、`apps/web-merchant`、`apps/web-admin` 各执行 `pnpm test` | 16 / 70 / 16 / 8 全部通过 |
| 原生控件扫描 | `rg "<(button|input|select|textarea|option)\b" apps/*/src`（排除测试） | 0 命中 |
| 棘轮基线 | `scripts/constraints/ui-baseline.json` | `{}`，apps 内 U4 命中为 0 |

2026-12-04 补验：登录页本地生产构建首次内容绘制 180ms；商家端定稿截图已重拍；设计评审清单已签字（`design_signoff.md`）。键盘走查与减少动态效果仍未人工复验。BRIEF 的进度记录只写到 T-01/T-02，与实际落地范围不一致，建议由编排者更新。

### AC 对照

| AC | 状态 | 依据 |
|---|---|---|
| AC-01/02 | 已验证 | 门禁通过 + `ui-rules.test.mjs` 正反例 |
| AC-03 | 部分偏差 | 见 P2-1（AI 渐变描边出现在 `state-views.tsx`） |
| AC-04 | 部分 | `brand-logo.test.tsx` 存在；画廊/截图证据待补 |
| AC-05/06 | 未完整验证 | 登录页文案 C-06 等存在；C-01/C-02 标语与权益条未在 apps 命中，需核对 `AuthLayout` 接入 |
| AC-07 | 随定稿调整 | 商家端沿用侧栏分组，既有 998 角色/权益测试通过；rail 相关代码已删除 |
| AC-08 | 随定稿调整 | 画布首页不再交付，需回写 PRD |
| AC-09 | 部分 | L1 组件与画廊已建；每组件交互测试覆盖程度未逐项核对 |
| AC-10 | 部分 | 对比度单测 + 静态审计；人工走查未做 |
| AC-11/12 | 证据需更新 | 商家端截图须重拍或删除，见合并前置条件 |
| AC-13 | 已验证 | `check-ui-spec` 通过 |
| AC-14 | 已验证 | 998/997 既有测试与 typecheck 通过 |

## 3. 关键发现

### 原 P0-1 / P1-1 / P1-2 —— 已随定稿关闭，相关代码已清理

- 商家端定稿为侧栏 + 现有工作台后，`rail-shell`、`WorkspaceTabs`、`layout="rail"`、图标轨专用字段（`group.icon`、`attention`）、画布展示组件（`packages/ui/src/canvas/*`）、块契约（`packages/shared/src/canvas.ts` 及其子路径导出）、画廊画布样张均无业务使用，已**全部删除**，原 P1-1（弹层缺锁标）与 P1-2（Esc 回焦）随代码消失。
- 同批清理的其他无用项：`Topbar.bordered`、`MobileDrawer.breakpoint`、`AppShell.headerActions`、`shadow-dock`、`bg-ai-gradient` 工具类及门禁中对它的引用、一次性迁移脚本 `scripts/codemod-ui-primitives.mjs`、`MerchantAppShell` 未使用的解构、`routes.tsx` 未使用的图标导入；`docs/design/` 下重复的 3 MB 字体与设计稿改为符号链接（单一真源）。
- 清理验证：`tsc --noUnusedLocals --noUnusedParameters` 在 4 个包均无告警；`pnpm check:constraints`、`pnpm typecheck` 与四个包的测试全部通过。

### P2（建议，非阻断）

- **P2-1** `packages/ui/src/state-views.tsx:120` 与 `shell/nav-list.tsx:77` 使用 `ai-border`（「即将上线」图标容器、侧栏 AI 总管家入口），TECH_DESIGN §2.5 的 BR-03 白名单需据实更新（`ai-dock` 已删除）。
- **P2-2** `apps/web-admin/src/pages/OverviewPage.tsx:30` 待处理分类为「待审核认证 / 风控冻结申请 / 队列死信 / 桌面端离线」，与 PRD C-14 / UI-03（企业认证待审核、套餐到期提醒、运行异常告警、工单）及「{n} 项事务待处理」文案不一致，且缺「去处理」入口；TECH_DESIGN 允许占位，但分类名应与 PRD 对齐或回写 PRD。`OverviewPage.tsx:37` 所有租户状态都用 `tone="blue"`，冻结/待认证应使用语义色。
- **P2-3** PRD R-01 表格 `brand-hover` 写 `#4085FF`，而 FR-01 / TECH_DESIGN D-01 / `tokens.css:14-15,88` 为 `#2A6DEB`（白字对比度达标）。属 PRD 内部不一致，代码取值正确，应由 PRD 维护者修正文档。
- **P2-4** TECH_DESIGN D-13 / §4 声明删除 `Button` 的 `ghost`，但 `button.tsx:20`、`MerchantAppShell.tsx:92,101`、`UserMenu.tsx:30` 仍使用；`radix-components.test.tsx:21` 还以 ghost 命名用例。需确认是否有意保留为兼容变体并回写方案。
- **P2-5** `tokens.css` 431 行超过 300 行警告线；`TeamSettingsPage.tsx` 1167 行等为存量，归因历史，不阻断本交付。
- **P2-6** `web-design-audit.md` 为方法性静态检索，且审计范围描述的是“新形态”；P0-1 解决后需重做并以 `file:line` 输出。

## 4. UI 门禁双 Skill 审查摘要

- `lingshu-ui-ux`：零原生控件达标；零紫粉、apps 无调色板类达标（门禁通过）；文案去研发化未见「演示 / Mock」字样；AI 渐变范围见 P2-1。
- `web-design-guidelines`：已有静态审计未发现 `transition-all`、`div onClick`、`autoFocus`；`WorkbenchPage.tsx:57` 起 `Textarea` 带 `aria-label`，`rail-shell.tsx` 图标轨触发器有可见标签。发现的键盘问题见 P1-2（`rail-shell.tsx:77-84`）。

## 5. 待验证事项

| 事项 | 动作 | 完成条件 |
|---|---|---|
| 商家端定稿决定入档 | 负责人已确认（2026-12-03） | BRIEF 登记 |
| 截图证据重生成 | 按当前代码重拍 1280/1440/1920/1000 并排图 | 截图与代码时间线一致 |
| AC-05 标语与权益条 | 核对 `packages/ui/src/auth/auth-layout.tsx` 与两个登录页使用 C-01/C-02/C-07/C-08 | 增加断言用例 |
| NFR-03 FCP | 生产构建实测登录页 | ≤ 1.5s 记录入档 |
| 键盘走查 / 减少动态效果 | 人工 | 记录入档 |

## 6. 下一步

不需要改代码。请按「合并前置条件」回写 PRD / TECH_DESIGN、清理或重拍商家端截图并更新 BRIEF，然后即可合并。可直接发送：

> `/my-create-prd 986`：按负责人决定（商家端沿用侧栏与现有工作台为定稿）修订 PRD 中商家端相关需求与验收（FR-05、FR-07、CR-01、UI-02、AC-07、AC-08、AC-11/12），并同步更新 BRIEF 与截图说明。
