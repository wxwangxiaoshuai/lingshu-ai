---
name: lingshu-ui-ux
description: 灵枢 AI（LingShu AI）企业级视觉与 AI-Native 交互体验设计规范（v4）。在编写产品需求规格（my-create-prd）、技术设计（my-create-design）、方案评审（my-review-design）、开发商家端/管理端/桌面端 UI（web-merchant / web-admin / desktop-agent / packages/ui）或评审 UI 代码（my-review-code）时必须触发。三层 Token、零紫色、画布式 AI 工作台、去 ERP 菜单化与分级 HITL。
---

# 灵枢 AI 视觉与用户体验 Skill（lingshu-ui-ux · v4）

> 唯一视觉代码真源：`packages/ui/src/tokens.css`；**公用权威设计稿真源**：`docs/design/lingshu-design-v4.html`（离线自托管字体位于 `docs/design/fonts/`）；活的对照面：管理端画廊 `/ui-preview`（开发环境或 `VITE_UI_GALLERY=on`）。**后续所有 UI 研发与 AI Coding 必须严格对照 `docs/design/lingshu-design-v4.html` 与本规范实现，保持设计稿与代码双向一致**。仅在涉及 **PRD 交互、前端/桌面端页面、组件库或 UI 评审** 时加载，写纯后端代码时不读取以节约 Token。

## 1. 核心设计哲学（不可违背）

1. **三层 Token，业务只用语义层**：`--ref-*` 原始值 → `@theme` 语义变量与工具类 → `@utility` 组件级样式。色值、渐变、阴影字面量只出现在 `tokens.css`。
2. **彻底零紫色**：禁用 `purple|pink|violet|indigo|rose|fuchsia-*`；品牌蓝 `#1a66ff` + 青绿点缀 `#00d6b9`；AI 渐变只用于 AI 入口。
3. **克制精密的层次**：`canvas` 底板托起白色圆角画布；文字三阶；圆角五档 `4 / 6 / 8 / 12 / 16`；蓝调三层阴影；动效只用于状态变化且 ≤ 300ms。
4. **AI 工作台画布，而非 ERP 菜单**：进门即有内容（今日概况），用户说出目标，AI 编排成可确认的画布块；多步骤用竖向步骤轨；分级 HITL 在块内原位确认。
5. **业务层只写布局**：`apps/*` 不写颜色 / 字阶 / 圆角 / 阴影类，视觉属性经 `Text / Heading / Surface / Divider / Icon` 原语表达（门禁 U4）。
6. **界面文案专业、简短、去研发化，且以人类可读名称为主**：不暴露需求编号、后端裸枚举、算法黑话或研发占位词；**严禁在列表、详情、弹窗、筛选结果中只展示系统内部 ID（如租户 ID、知识库 ID、门店 ID、用户 ID、订单 ID）而不展示可读名称**——必须以可读名称作为主展示，内部 ID 仅作为次行等宽小字辅助、精确检索条件或复制/排障锚点。
7. **双 UI Skill 分工**：本 Skill 管前瞻审美与业务体验；`web-design-guidelines` 管后置 Web 工程与可访问性逐行审计（离线直读 `.agents/skills/web-design-guidelines/references/command.md`，输出 `file:line`）。

## 2. 按场景按需查阅（只读当前任务所需文件）

| 当前场景 | 必须读取 |
|---|---|
| 色板、字阶、圆角、阴影、控件高度、AI 渐变、门禁规则 | [references/tokens.md](references/tokens.md) |
| 品标、品牌主张、字体与许可 | [references/brand.md](references/brand.md) |
| 壳层（sidebar）、认证页、商家首页、管理端概览 | [references/layout-shell.md](references/layout-shell.md) |
| 动效时长、层次与阴影使用 | [references/motion-depth.md](references/motion-depth.md) |
| 图表色板与数据展示规则 | [references/data-viz.md](references/data-viz.md) |
| 按钮、表单、浮层容器选型、四级反馈、表格与状态页 | [references/components.md](references/components.md) |
| 组件目录：L1 已实现 / L2、L3 登记 | [references/component-catalog.md](references/component-catalog.md) |
| 对话流 A2UI 块、竖向步骤轨、HITL 与合规改写 | [references/a2ui-patterns.md](references/a2ui-patterns.md) |
| KYB、订阅账本、经营简报、管理端观测台、桌面端 | [references/scenarios-domain.md](references/scenarios-domain.md) |
| 编码自检与评审的可访问性、焦点、表单逐行审计 | `.agents/skills/web-design-guidelines/references/command.md`（离线直读） |

## 3. 界面文案规范（全端通用）

- **导航和标题写功能**，同一功能在导航、标题和引导中统一称呼（如「企业认证」「模型网关」）。
- **按钮写实际动作**；删除、扣费、对外发布前说明影响，确认按钮写明动作。
- **引导和反馈写当前情况与下一步**；空态给出说明与 1 个主行动；失败说明原因与可执行的恢复动作。
- **删掉不帮助理解或操作的字**：寒暄、口号、内部术语、裸枚举、排期占位语。无数据源的模块显示「数据接入中」。

## 4. `mai` SDD 维护约定

- `my-{create-prd,create-design,review-design,implement-code,review-code}` 已挂载双 UI Skill 门禁（`.agents/skills/my-*/SKILL.md`，`.cursor/skills/` 软链接共享）。
- 升级 `mai` 资产遵循根目录 `AGENTS.md` 的 SDD 技能维护约定；在项目根目录先 `mai plan --project . --conflict merge`，再 `mai sync --project . --conflict merge --yes`，禁止 `--conflict replace`；核对上游候选与项目门禁后执行 `mai doctor --project .`。

## 5. PRD 与 UI 代码评审红线

- [ ] 无紫粉系色值；除 `tokens.css` 外无十六进制 / 任意值类（`pnpm check:constraints` 的 U1–U3 全绿）
- [ ] `apps/*` 零颜色 / 字阶 / 圆角 / 阴影类（U4），零原生 `<button>` / `<input>` / `<select>` / `<option>` / `<textarea>`
- [ ] 新增 `@lingshu/ui` 导出已登记画廊 `registry.ts`（U5），并带状态矩阵与键盘测试
- [ ] 圆角、阴影、字阶与 `tokens.md` 一致；动效 ≤ 300ms 且尊重减少动态效果
- [ ] 代码标识符、文件名、注释零外部产品 / 竞品品牌名
- [ ] 页面/浮层主操作显式 `variant="primary"`（商业支付配 `size="lg"`），无大面积灰白次按钮替代主 CTA；宽表「操作」列已设 `sticky: 'right'` 永久可见；运营版本/审计视图无裸 `JSON.stringify`
- [ ] **禁止只展示内部 ID**：所有列表、详情与筛选结果中的业务对象（租户、知识库、门店、用户、订单等）均以可读名称为主行展示，内部 ID 仅作为次行等宽辅助信息或检索/复制用，无裸 ID 替代业务名称
- [ ] 编码自检与评审均已叠加 `web-design-guidelines` 离线逐行审计，P0/P1 可访问性缺陷清零
