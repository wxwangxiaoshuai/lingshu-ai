---
name: lingshu-ui-ux
description: 灵枢 AI（LingShu AI）企业级视觉与 AI-Native 交互体验设计规范。在编写产品需求规格（my-create-prd）、绘制交互原型、开发商家端/管理端/桌面端 UI（web-merchant / web-admin / desktop-agent / packages/ui）或评审 UI 代码时必须触发。锚定飞书 Universe Design + ChatGPT 原生文档流 A2UI 范式，强制零紫色、去 ERP 菜单化与分级 HITL。
---

# 灵枢 AI 视觉与用户体验 Skill（lingshu-ui-ux）

> 视觉基准源：`docs/brand-and-ui.html`。仅在涉及 **PRD 交互、前端/桌面端页面、组件库或 UI 评审** 时加载，写纯后端代码时不读取以节约 Token。

## 1. 核心设计哲学（不可违背）

1. **彻底零紫色（Zero Purple）**：全站禁用紫/靛紫/紫粉渐变与赛博霓虹风；品牌色锁定**飞书蓝 `#3370FF` + 轻盈青 `#00C4CC`**。
2. **锚定飞书 Universe Design**：纯白画布 + `#F5F6F7` 轻分区、4px 基准网格、不打断心流（行内编辑 > 右侧抽屉 > 居中弹窗）、克制字阶与轻量化反馈。
3. **ChatGPT 式原生文档流 A2UI**：AI 回复无外框平铺在居中阅读流中，A2UI 块以 `1px` 极细描边、充足留白和竖向引导轨原生生长在对话流里，零重阴影与彩色顶栏噪音；交互原位收敛，不跳页。
4. **去 ERP 化与可信任闭环**：商家端以「60px 图标轨 + 轻盈任务列 + 居中 AI 对话流」与「飞书文档式经营简报」取代 32 菜单后台；所有高敏操作必须显式展示合规状态、预计积分消耗与 HITL 分级。
5. **界面文案专业、简短、所见即所得**：用用户熟悉的业务用语，直接说明页面用途、点击结果和下一步。

## 2. 按场景按需查阅（节约 Token，只读当前任务所需文件）

| 当前设计 / 开发场景 | 必须读取的参考文件 |
|---|---|
| 配色、4px 间距、5 档字阶、控件高度、圆角与禁用色 | [references/tokens.md](references/tokens.md) |
| 按钮、表单、Drawer/Modal、4 级 Toast/通知/告警、轻表格、空态 | [references/components-feishu.md](references/components-feishu.md) |
| AI 流式对话、ChatGPT 式原生 A2UI 块、竖向步骤轨、HITL 与合规改写 | [references/a2ui-patterns.md](references/a2ui-patterns.md) |
| KYB 认证流、双账本订阅、AI 经营简报、管理端观测台、Electron 桌面端 | [references/scenarios-domain.md](references/scenarios-domain.md) |
| 通用 Web 可访问性、键盘焦点与交互细节底线 | 配合 `web-design-guidelines` Skill |

## 3. 界面文案规范（全端通用）

- **导航和标题写功能**。使用「企业认证」「订阅管理」等用户熟悉的业务用语。同一功能在导航、标题和引导中统一称呼。
- **按钮写实际动作**。优先用简短动词，必要时带对象。打开表单用「填写认证资料」，提交时用「提交认证」。删除、扣费或对外发布前说明影响，确认按钮写明动作。
- **引导和反馈写当前情况与下一步**。引导用「上传营业执照」。空态用「暂无门店」并提供「添加门店」入口。失败时说明已知原因和可执行的恢复动作，如「图片超过 10 MB，请压缩后重新上传」。
- **删掉不帮助用户理解或操作的字**。去掉寒暄、口号、内部术语、重复提示和「点这里」「去看看」等模糊表达。保留操作所需的条件、范围和后果。

## 4. 未知场景必讨论与持续进化铁律（强制执行）

- **查无定规，严禁脑补**：在 PRD 设计、原型绘制或页面开发中，如果遇到本 Skill 及 `references/` **未覆盖的新组件形态、新交互模式或复杂布局取舍**，**严禁 AI 自行臆测或退回通用后台模板实现**。
- **先对齐再实现**：必须先暂停并向用户发起简明设计讨论（提供 1~2 个锚定飞书 / ChatGPT 风格的备选方案及取舍理由）。
- **沉淀进化闭环**：用户拍板后，必须将定稿规范补充写入对应的 `references/*.md`，确保本 Skill 持续向企业级、生产级体验演进。

## 5. PRD 与 UI 代码评审红线

- [ ] 无任何紫色/靛紫色值（含 Tailwind `purple-*` / `violet-*` / `indigo-*`）及魔术像素
- [ ] 未退化为多层侧边栏 + 重阴影 ERP 卡片；A2UI 块原生融入阅读流
- [ ] 弹窗/抽屉/Toast/Notification/Banner 层级使用准确，无 `window.alert`
- [ ] 完整覆盖加载态、空态、错误态、合规违禁词高亮改写态与离线态
- [ ] 通用组件统一复用 `packages/ui`（基于 **Radix UI + shadcn/ui（`cva`/`cn`/`@radix-ui/react-*`）+ `sonner`** 封装），业务层（`apps/web-*`、`apps/desktop-agent`）零原生 `<button>` / `<input>` / `<select>` / `<option>` / `<textarea>` 标签
- [ ] 代码标识符与源码注释零外部产品品牌命名（严禁出现 `Feishu*`、`Lark*`、`ChatGPT*`、`Notion*` 等前缀，统一使用中立语义如 `Button`、`Card`）
- [ ] 单看导航、标题和按钮就能理解页面用途与点击结果。需要用户处理时，引导和状态提示给出可执行的下一步。
