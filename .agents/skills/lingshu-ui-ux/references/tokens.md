# 灵枢 AI 设计 Token（v4 · 零紫色）

> 唯一真源：`packages/ui/src/tokens.css`。本文所有色值由 `scripts/check-ui-spec.mjs` 与之逐项比对（AC-13），改色值必须先改 `tokens.css` 与其对比度测试（`tokens.contrast.test.ts`），再回写本文。
> 三层结构：① 原始层 `--ref-*`（只存值）→ ② 语义层 `@theme`（生成工具类，业务只用这一层）→ ③ 组件层 `@utility`（AI 渐变、等宽数字等）。

## 1. 品牌与中性色

| 语义 | 变量 | 色值 | 用途 |
|---|---|---|---|
| 品牌蓝 | `--color-brand` | `#1a66ff` | 主按钮底、激活态、链接、焦点环 |
| 品牌悬停 | `--color-brand-hover` | `#2a6deb` | 主按钮 Hover |
| 品牌按压 / 激活字 | `--color-brand-action` | `#0a4fd6` | 主按钮 Active、浅蓝底上的品牌文字 |
| 品牌深强调 | `--color-brand-strong` | `#0a2a6e` | 深色底、品标深叶 |
| 品牌浅底 | `--color-brand-subtle` / `--color-surface-selected` | `#e8f0ff` | 选中态、高亮卡、轻引导条 |
| 选中悬停 | `--color-surface-selected-hover` | `#dce8ff` | 选中项 Hover |
| 科技点缀 | `--color-accent` | `#00d6b9` | 渐变终点、进度与实时点 |
| 画布底板 | `--color-canvas` / `--color-surface-subtle` | `#f5f6f7` | 壳层底板、表头、次级底 |
| 工作区底 | `--color-workspace` | `#f8fafd` | 画布内工作区淡底 |
| 表面 | `--color-surface` | `#ffffff` | 卡片、弹层、输入、Toast |
| 悬停底 | `--color-surface-hover` | `#eff0f1` | 幽灵按钮、菜单项 Hover |

## 2. 文字与描边

| 语义 | 变量 | 色值 | 对比度要求 |
|---|---|---|---|
| 主文 | `--color-content` | `#1f2329` | 正文 |
| 次级文字 | `--color-content-muted` | `#646a73` | 白底 ≥ 4.5:1 |
| 三级文字 | `--color-content-subtle` | `#6d7178` | 白底 ≥ 4.5:1（占位符、分组标题） |
| 禁用文字 | `--color-content-disabled` | `#bbbfc4` | 仅禁用态，不承载信息 |
| 极轻分割 | `--color-hairline` | `#eff0f1` | 水平分割线 |
| 容器描边 | `--color-outline` | `#dee0e3` | 卡片、容器 |
| 控件描边 | `--color-control-outline` | `#c9cdd4` | 输入、按钮 |
| 焦点环 | `--color-focus` | `#1a66ff` | `:focus-visible` 2px |

## 3. 语义反馈与危险

| 语义 | 变量 | 色值 |
|---|---|---|
| 成功文字 / 浅底 | `--color-success` / `--color-success-subtle` | `#237919` / `#d9f5d6` |
| 预警文字 / 浅底 | `--color-warning` / `--color-warning-subtle` | `#9e5501` / `#feead2` |
| 危险文字 / 浅底 | `--color-danger` / `--color-danger-subtle` | `#bc322b` / `#fde2e2` |
| 危险实心 / 悬停 | `--color-danger-solid` / `--color-danger-solid-hover` | `#d03f3b` / `#b8332f` |
| 危险描边按钮 | `--color-danger-surface` / `--color-danger-border` | `#fff0ef` / `#f7a19d` |

## 4. 多彩色相（Tag / AppIcon / 图表）

每个色相三件套：实色（图标 / 图表）`--color-hue-*`、浅底 `-bg`、加深文字 `-fg`（保证 ≥ 4.5:1）。

| 色相 | 实色 | 浅底 | 文字 |
|---|---|---|---|
| blue | `#1a66ff` | `#e8f0ff` | `#0a4fd6` |
| wathet | `#14c0ff` | `#d9f3fd` | `#037199` |
| turquoise | `#00c1a6` | `#d5f6f2` | `#067768` |
| green | `#34c724` | `#d9f5d6` | `#237919` |
| yellow | `#ffc60a` | `#faf1d1` | `#8b6202` |
| orange | `#ff8800` | `#feead2` | `#9e5501` |
| red | `#f54a45` | `#fde2e2` | `#bc322b` |

## 5. AI 渐变（BR-03：仅 AI 入口使用）

| 档位 | 变量 | 用途 |
|---|---|---|
| 装饰 | `--gradient-ai` | 描边、光环；**不承载文字** |
| 按钮底 | `--gradient-ai-solid` | AI 按钮底，可承载白字（对比度已校验） |
| 渐变文字 | `--gradient-ai-text` | 大字号品牌主张 |

工具类：`bg-ai-solid` / `text-ai-gradient` / `ai-border`。`apps/*` 禁止直接写，只经 `@lingshu/ui` 的 AI 组件使用。

## 6. 字体、字阶、圆角、阴影、控件高度

- **字体**：`--font-sans` = Inter Variable（拉丁与数字）→ HarmonyOS Sans SC（汉字）→ 系统回退。许可文本随构建产物发布于 `fonts/*/LICENSE.txt`，产品内入口为头像菜单「关于灵枢」。
- **字阶**：`label 12` / `body 14` / `section 16` / `heading 20` / `metric 24` / `display-sm 28` / `display-md 32` / `display-lg 40`（px）。数字一律 `Text mono`（`num font-mono`，等宽防抖）。
- **圆角五档**：`xs 4`（Tag、键帽）/ `sm 6`（按钮、输入、导航项）/ `md 8`（菜单、Toast、Callout）/ `lg 12`（卡片、状态页）/ `xl 16`（Modal、对话输入框）；头像与徽点 `full`。
- **阴影**：`--shadow-xs` / `--shadow-card` / `--shadow-overlay`（蓝调三层），品牌专属 `--shadow-brand`（主按钮）。
- **控件高度**：`28 / 32 / 40`（`control-sm / md / lg`），登录表单 `control-auth` 40。

## 7. 禁用与门禁

- 零紫粉：禁止 `purple|pink|violet|indigo|rose|fuchsia-*` 调色板类（U3）。
- 色值、渐变、阴影字面量只允许出现在 `tokens.css`（U1）；任意值类 `rounded-[..]`、`text-[..]` 等禁止（U2）。
- `apps/*` 只写布局类，颜色 / 字阶 / 圆角 / 阴影经 `Text / Heading / Surface / Divider / Icon` 原语表达（U4）。
- `@lingshu/ui` 新增导出必须登记画廊 `registry.ts`（U5）。
