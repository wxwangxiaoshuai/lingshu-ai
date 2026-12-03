---
name: lingshu-ui-ux
description: 灵枢 AI（LingShu AI）企业级视觉与 AI-Native 交互体验设计规范。在编写产品需求规格（my-create-prd）、技术设计（my-create-design）、方案评审（my-review-design）、开发商家端/管理端/桌面端 UI（web-merchant / web-admin / desktop-agent / packages/ui）或评审 UI 代码（my-review-code）时必须触发。锚定飞书 Universe Design 审美基准 + 原生文档流 A2UI 范式，强制零紫色、去 ERP 菜单化与分级 HITL。
---

# 灵枢 AI 视觉与用户体验 Skill（lingshu-ui-ux）

> 视觉基准源：飞书视觉体系（`feishu.cn` / Universe Design）与 `packages/ui/src/tokens.css`。仅在涉及 **PRD 交互、前端/桌面端页面、组件库或 UI 评审** 时加载，写纯后端代码时不读取以节约 Token。

## 1. 核心设计哲学（不可违背）

1. **彻底零紫色（Zero Purple）**：全站禁用紫/靛紫/紫粉/粉红系色值（`purple-*` / `violet-*` / `indigo-*` / `fuchsia-*` / `pink-*`）；品牌色锁定**品牌蓝 `#3370FF`（Hover `#245BDB` / Active `#1456F0`）+ 轻盈青 `#00C4CC`**。
2. **克制精密的视觉阶梯**：底板灰 `#F2F3F5` 托起纯白 `#FFFFFF` 圆角主画布；文字三阶（`#1F2329` / `#646A73` / `#8F959E`）；面积越大圆角越大（`4 / 6 / 8 / 10 / 12px`）；双层轻弥散投影；不打断心流（行内编辑 > 右侧抽屉 > 居中弹窗）。
3. **原生文档流 A2UI 与去 ERP 化**：AI 回复无外框平铺在居中阅读流中，A2UI 块以 `1px` 极细描边、充足留白和四态竖向步骤轨原生生长；严禁退化为十字硬分割多级菜单后台。
4. **界面文案专业、简短、去研发化**：使用用户熟悉的业务用语，严禁在界面暴露内部需求编号（如 `007`）、后端裸枚举（如 `platform_admin`）或研发占位词。
5. **双 UI Skill 分工协同**：本 Skill 负责**前瞻品牌视觉审美与业务体验规范**（PRD / 设计 / 方案评审 / 编码 / 评审全程）；**`web-design-guidelines`** 负责**后置 Web 工程体验与可访问性逐行审计**（编码自检与代码评审阶段离线直读 `.agents/skills/web-design-guidelines/references/command.md`，输出 `file:line` 结论）。

## 2. 按场景按需查阅（节约 Token，只读当前任务所需文件）

| 当前设计 / 开发场景 | 必须读取的参考文件 |
|---|---|
| 配色三阶、底板灰、4px 间距、圆角阶梯、控件高度与弥散投影 | [references/tokens.md](references/tokens.md) |
| 按钮、表单、Drawer/Modal、白底胶囊 Toast、4 级反馈、StepRail 四态、轻表格 | [references/components-feishu.md](references/components-feishu.md) |
| 登录门面、工作台一体化空间层级（AppShell）与反粗糙自检清单 | [references/layout-shell.md](references/layout-shell.md) |
| AI 流式对话、原生 A2UI 块、竖向步骤轨、HITL 与合规改写 | [references/a2ui-patterns.md](references/a2ui-patterns.md) |
| KYB 认证流、双账本订阅、AI 经营简报、管理端观测台、Electron 桌面端 | [references/scenarios-domain.md](references/scenarios-domain.md) |
| 编码自检与代码评审 Web 可访问性、ARIA、键盘焦点与表单细节逐行审计 | `.agents/skills/web-design-guidelines/references/command.md`（离线直读） |

## 3. 界面文案规范（全端通用）

- **导航和标题写功能**。使用「企业认证」「订阅管理」等用户熟悉的业务用语。同一功能在导航、标题和引导中统一称呼。
- **按钮写实际动作**。优先用简短动词，必要时带对象。删除、扣费或对外发布前说明影响，确认按钮写明动作。
- **引导和反馈写当前情况与下一步**。空态给出清晰说明与 1 个主行动按钮；失败时说明已知原因和可执行的恢复动作。
- **删掉不帮助用户理解或操作的字**。去掉寒暄、口号、内部术语、后端裸枚举与研发排期占位语。

## 4. `mai` SDD 生命周期维护与防覆盖约定

- 本项目的 `my-{create-prd,create-design,review-design,implement-code,review-code}` 已直接挂载双 UI Skill 门禁（实体位于 `.agents/skills/my-*/SKILL.md`，`.cursor/skills/` 通过相对软链接共享）。
- 未来升级 `mai` 资产时，**一律使用合并策略**：`mai sync --project /Users/wangxing/Documents/yzw/dev/lingshu-ai --conflict merge`，严禁使用 `--conflict replace` 静默覆盖项目级 UI 门禁，并在同步后执行 `mai doctor --project /Users/wangxing/Documents/yzw/dev/lingshu-ai` 核验健康度。

## 5. PRD 与 UI 代码评审红线

- [ ] 无任何紫色/粉红系色值（`purple-*` / `violet-*` / `indigo-*` / `fuchsia-*` / `pink-*`），除 `packages/ui/src/tokens.css` 外无硬编码 Hex
- [ ] 圆角阶梯（`4/6/8/10/12px`）、文字三阶、底板灰托起纯白画布与白底胶囊 Toast 严格对齐 `packages/ui` 真源
- [ ] 通用组件统一复用 `@lingshu/ui`（基于 Radix UI + shadcn 范式），业务层（`apps/web-*`、`apps/desktop-agent`）零原生 `<button>` / `<input>` / `<select>` / `<option>` / `<textarea>`
- [ ] 代码标识符与源码注释零外部产品品牌命名（严禁 `Feishu*`、`Lark*`、`ChatGPT*`、`Notion*`、`飞书`）
- [ ] 编码自检与代码评审均已叠加 `web-design-guidelines` 离线逐行审计，P0/P1 可访问性与交互缺陷清零
