# 灵枢 AI Design Tokens（企业级视觉阶梯 · 零紫色 v3.0）

> 与 `packages/ui/src/tokens.css` 100% 同步的唯一视觉真源。除 `packages/ui/src/tokens.css` 外，所有业务与组件代码严禁硬编码 Hex 色值，必须消费下方语义变量。

## 1. 核心色板与语义变量

| 语义角色 | CSS 变量 | Hex | 使用场景 |
|---|---|---|---|
| **主品牌色** | `--color-brand` | `#3370FF` | 主按钮默认、激活态文字与图标、核心链接、焦点环 |
| **品牌悬停/按压** | `--color-brand-hover` / `--color-brand-action` / `--color-brand-strong` | `#245BDB` / `#1456F0` / `#1648BF` | 主按钮 Hover / Active / 深强调 |
| **科技点缀** | `--color-accent` | `#00C4CC` | Logo 渐变终点、进度条、实时脉动点 |
| **工作台底板灰** | `--color-canvas` | `#F2F3F5` | 工作台外框、48px 顶栏、侧边导航底板 |
| **纯白主画布** | `--color-surface` | `#FFFFFF` | 工作台圆角主画布、卡片、A2UI 块、弹窗/抽屉、Toast |
| **轻分区 / 悬停** | `--color-surface-subtle` / `--color-surface-hover` | `#F5F6F7` / `#EFF0F1` | 表头底色、次级底、幽灵按钮/菜单项 Hover |
| **冰蓝选中态** | `--color-surface-selected` / `--color-surface-selected-hover` | `#EBF2FF` / `#DCE8FF` | 下拉选中项、高亮指标卡、轻量引导条 |
| **文字三阶** | `--color-content` / `--color-content-muted` / `--color-content-subtle` | `#1F2329` / `#646A73` / `#8F959E` | 主文 / 次级说明 / 弱提示、占位符与分组标题 |
| **边框三阶** | `--color-hairline` / `--color-outline` / `--color-control-outline` | `#EBEDF0` / `#DEE0E3` / `#D0D3D6` | 极轻分割线 / 卡片容器描边 / 按钮与输入框描边 |
| **语义反馈** | `--color-success` / `--color-warning` / `--color-danger` | `#00B42A` / `#D97706` / `#F54A45` | 成功（浅底 `#E8FFEA`）/ 预警（`#FFF7E8`）/ 危险（`#FFECE8`） |

## 2. 禁用黑名单（由 `scripts/check-constraints.mjs` 自动拦截）

- 严禁紫色与粉红系工具类：`purple-*`、`violet-*`、`indigo-*`、`fuchsia-*`、`pink-*`。
- 严禁在 `tokens.css` 之外硬编码 Hex（含 `bg-[#xxx]` 等 arbitrary 色值）。
- 严禁在 TS/TSX/CSS 源码与注释中出现外部品牌名称。

## 3. 圆角阶梯、控件高度、字阶与弥散投影

- **圆角阶梯（面积越大圆角越大，告别过度圆润）**：
  - `--radius-xs` (`4px`)：Tag / StatusBadge / 键帽 `kbd`
  - `--radius-sm` (`6px`)：Button / Input / Select / Textarea / 导航项 / 菜单项
  - `--radius-md` (`8px`)：Dropdown / Popover / Tooltip / Toast / InlineCallout / MetricCapsule / DismissibleNoticeBar
  - `--radius-lg` (`10px`)：Card / A2UISurface / Notification / StateViews / ErrorPage
  - `--radius-xl` (`12px`)：Modal / 工作台主画布左上角 / 独立对话输入容器
  - `rounded-full`：头像、状态圆点、胶囊徽章
- **4 档控件高度**：`--spacing-control-sm` (`28px`)、`--spacing-control-md` (`32px`)、`--spacing-control-lg` (`36px`)、`--spacing-control-auth` (`40px`，登录页独立表单与主提交按钮)。
- **5 档字阶**：`12px`（标签/表头/弱提示）、`14px`（正文/表单默认）、`16px`（卡片/弹窗标题）、`20px`（页面主标题）、`24px`（登录主标题/KPI 数值，数字强制 `font-mono tabular-nums`）。
- **三档双层弥散投影**：
  - `--shadow-xs`：`0 1px 2px rgb(31 35 41 / 4%)`（导航激活轻卡、微浮元素）
  - `--shadow-card`：`0 2px 8px rgb(31 35 41 / 4%), 0 0 1px rgb(31 35 41 / 6%)`（独立输入框、微缩视窗）
  - `--shadow-overlay`：`0 8px 24px rgb(31 35 41 / 8%), 0 2px 6px rgb(31 35 41 / 4%)`（Modal/Drawer/Popover/Dropdown/Toast）
- **动效克制**：统一 `150ms ease`，全局尊重 `prefers-reduced-motion: reduce` 自动归零。
