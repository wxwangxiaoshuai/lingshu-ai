# 项目 UI 门禁（12）

适用范围：任何 SDD 阶段（PRD / 技术设计 / 方案评审 / 编码 / 代码评审）涉及 `packages/ui`、`apps/web-*` 或 `apps/desktop-agent` 时必读。本规则属于项目层，mai 工具资产保持上游原样，不在 Skill 内嵌入本项目内容。

| 阶段 | 必须执行 |
|---|---|
| PRD | 先读 `.agents/skills/lingshu-ui-ux/SKILL.md` 及对应 `references/`，对齐视觉阶梯、零紫色、去 ERP 化、文案去研发化与 `@lingshu/ui` 复用约束；验收标准纳入 `web-design-guidelines` 离线逐行审计 |
| 技术设计 | 先读 `lingshu-ui-ux`，核对 Token 单一真源（禁止硬编码 Hex）、圆角/高度/投影阶梯、业务层零原生表单控件、源码去外部品牌化与门面空间层级；任务分解须含 `web-design-guidelines` 离线逐行审计 |
| 方案评审 | 对照 `lingshu-ui-ux` 核查视觉红线、容器选型、多视口降级与 `@lingshu/ui` 复用边界，防止退化为 ERP 刻板布局或引入原生 HTML 表单控件 |
| 编码实现 | 编码前读 `lingshu-ui-ux` 对齐视觉与复用规范；提交自检叠加 `web-design-guidelines`（离线直读 `references/command.md` 逐行自检 ARIA、焦点环、键盘导航、表单 `autocomplete`、防布局抖动），并运行 `pnpm check:constraints` |
| 代码评审 | 双 Skill 审查：① 对照 `lingshu-ui-ux` 复核视觉阶梯、零紫色、零原生控件与文案去研发化；② 离线直读 `.agents/skills/web-design-guidelines/references/command.md` 逐行审计 a11y、语义 HTML 与交互细节，以 `file:line` 输出缺陷 |

设计稿真源：`docs/design/lingshu-design-v4.html`。
