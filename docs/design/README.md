# 灵枢 AI（LingShu AI）公用 UI 设计源文件与字体资产（v4）

> **权威真源**：本目录承载全仓共享的离线 UI 设计源文件与自托管字体，所有前端（`apps/web-merchant`、`apps/web-admin`）、桌面端（`apps/desktop-agent`）与组件库（`packages/ui`）的后续 AI Coding 与人工研发**必须严格对照本目录设计稿实现**。

## 目录内容

- [lingshu-design-v4.html](./lingshu-design-v4.html)：离线可交互设计源文件（本文件为指向 `mai-specs/986-ui-visual-language-v4/spec/design/lingshu-design-v4.html` 的符号链接，单一真源，无需双份同步）。支持以下视图参数直接打开浏览器对照：
  - `?v=merchant-login`：商家登录页（桌面构图参考。运行时街景等比裁切，标题、能力和认证表单独立排版）
  - `?v=login`：通用认证版式（三叶光效主视觉 + 表单）
  - `?v=merchant`：商家端工作台（220px 透明融合侧栏 + 48px 三段式顶栏 + AI 中枢强化入口 + 柔和门店胶囊 + 32px 品牌渐变头像与 14px 用户名 + 悬浮圆角画布 + 底部 AI 输入坞）
  - `?v=admin`：管理端控制台（232px 侧栏 + 概览指标与列表）
  - `?v=spec`：完整设计语言规格（品标、颜色令牌、多彩语义、投影层次、圆角间距、字阶、按钮/输入状态矩阵、科技点阵空态与布局规格）
- [fonts/](./fonts/)：HarmonyOS Sans SC 字体子集（`.woff2`）、样式表 [harmonyos-sans-sc.css](./fonts/harmonyos-sans-sc.css) 与许可文件 [LICENSE.txt](./fonts/LICENSE.txt)（符号链接，指向 `packages/ui/src/fonts/harmonyos-sans-sc/`，单一真源）。

## 维护约定

1. **设计稿与实现保持双向一致**：调整壳层、Token、核心组件或新增高频界面范式时，同步更新 `packages/ui/src/tokens.css`及 `mai-specs/986-ui-visual-language-v4/spec/design/lingshu-design-v4.html`（`docs/design/` 为其符号链接）。
2. **严禁绕过设计稿自由发挥**：AI Coding 在开发或改造任何 UI 页面前，必须结合 `.agents/skills/lingshu-ui-ux/SKILL.md` 与本目录 `lingshu-design-v4.html` 核对材质、间距、字阶、控件变体与交互态。
