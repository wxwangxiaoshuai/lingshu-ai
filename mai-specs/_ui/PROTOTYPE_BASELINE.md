# 静态原型基线（lingshu-ai）

首次沉淀于 Feature 987。后续 PRD 原型直接复用，无需重扫前端源码；宿主视觉变化时刷新。

## 用法

- 样式：`<link rel="stylesheet" href="../../../_ui/base.css">`（原型位于 `mai-specs/NNN-slug/spec/prototype/`）；单文件外发时把 `base.css` 内联。
- 纯静态 HTML/CSS/原生 JS，`file://` 可开。页面底部放 `.proto-bar` 状态切换栏，并标注“静态演示，未接真实接口”。

## 已核验来源

- Token：`packages/ui/src/tokens.css` 语义层（品牌蓝 `#1a66ff`、青绿点缀、灰阶、圆角 4/6/8/12/16、蓝调阴影）。
- 设计真源：`docs/design/lingshu-design-v4.html`；规范：`.agents/skills/lingshu-ui-ux/SKILL.md`。
- 未核验：真实字体文件未引用（原型用系统字体栈）；壳层 sidebar 仅示意。

## 骨架

- 商家端：`canvas` 灰底 + 白色 16px 圆角画布卡；设置页居中单列卡 `max-width: 560px`。
- 管理端：顶栏 + 232px 左侧文字侧栏 + 主工作区；表格用 `table` + `tr.row`，详情用右侧 `.drawer`。
- 状态切换栏 `.proto-bar` 与业务 UI 视觉隔离（深色条）。

## 核心减法守则

- 零紫色、零 Emoji、无渐变横幅；渐变仅限 AI 入口。
- 标题和字段名已表达含义时不加副标题、不加常驻提示。
- 按钮“动词 + 对象”；错误写原因加恢复动作；金额/次数/倒计时用等宽数字（`.mono`）。
- 文案去研发化：不出现需求编号、裸枚举、“未付费/防刷”等内部措辞。
- 禁止只展示内部 ID：列表/详情中的租户、知识库、门店、用户、订单等对象，主行必须展示可读名称，ID 仅作次行 `.mono` 小字辅助与检索/复制用。
- 业务源码里颜色、字阶、圆角经 `@lingshu/ui` 语义原语表达；原型 CSS 仅为评审还原，不进入源码。
