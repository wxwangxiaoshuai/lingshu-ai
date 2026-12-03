# 动效与层次（motion-depth）

> Token 在 `tokens.css` 的 `@theme`；全局降级在 `@layer base` 的 `prefers-reduced-motion`。

## 动效

- 时长三档：`--transition-duration-fast 120ms`（悬停、焦点）/ 默认 `200ms` / `--transition-duration-slow 300ms`（面板、步骤）；缓动 `--ease-standard`。
- 只给**状态变化**加动效，且 ≤ 300ms。唯一例外是登录主视觉入场（约 2.5s，仅播放一次）。
- 只动画 `transform` / `opacity`；禁止 `transition: all`，逐项列出属性。
- 已登记的关键帧：`hero-in`、`hero-label`、`skeleton-pulse`（骨架）、`step-check`（步骤完成勾）。
- 用户开启「减少动态效果」时，所有 transition / animation 归零，入场动画直接落到完成态。

## 层次

- 阴影三档：`xs`（导航激活、微浮）/ `card`（悬浮卡、输入坞外圈）/ `overlay`（Modal、Drawer、Popover、菜单、Toast）。
- 品牌专属阴影：`shadow-brand`（主按钮）。
- 层级自下而上：底板 `canvas` → 白色画布 `surface` → 卡片（`outline` 描边，必要时 `shadow-card`）→ 浮层（`shadow-overlay`）。不用阴影堆叠表达同层关系。
- 氛围背景（登录页与 `bg-canvas-stage` 主画布的极淡微光）低饱和、无循环动画。
