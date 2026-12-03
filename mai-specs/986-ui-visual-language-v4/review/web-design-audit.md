# 986 离线审计：Web Interface Guidelines（`web-design-guidelines/references/command.md`）

> 范围：`packages/ui/src`、`apps/web-merchant/src`、`apps/web-admin/src`（含 `gallery/`）。方法：按规则逐条用 `rg` 全量检索反模式 + 人工复核命中点。

## 已修复

- `packages/ui/src/tabs.tsx:43` - 面板 `focus-visible:outline-none` 去除，保留键盘焦点可见性
- `apps/web-merchant/src/pages/TeamSettingsPage.tsx:866` - `<img>` 补 `width` / `height`，避免 CLS

## 复核后保留（有等效焦点替代，非违规）

- `packages/ui/src/control-styles.ts:33`、`textarea.tsx:26`、`select.tsx:82`、`combobox.tsx:39,56`、`command.tsx:47` - `focus:outline-none` 位于输入内核，外壳经 `focus-within:border-brand + ring-2`（`control-styles.ts:17-18`）提供可见焦点
- `packages/ui/src/select.tsx:108`、`dropdown-menu.tsx:48` - 菜单项 `outline-none`，由 `focus:bg-*` 背景高亮替代
- `packages/ui/src/shell/shell-frame.tsx:23` - `<main tabIndex=-1>` 仅作为跳转目标程序化聚焦，不是可交互控件

## 通过项

- 无 `transition: all` / `transition-all`、`user-scalable=no`、`onPaste preventDefault`、`div/span onClick`、`autoFocus`
- 动效：`tokens.css:320` 的 `prefers-reduced-motion` 全局降级覆盖 `animate-hero-in/label/skeleton/step-check`
- 装饰性图标与图形统一 `aria-hidden`（`Icon` 原语强制）；图标按钮带 `aria-label`（壳层、StoreSwitcher、关闭标签页）
- 跳转主内容：`shell/skip-link.tsx`；标题层级：页面 `h1`（`PageContainer` / `CanvasFrame`），分区 `h2`
- `…` 无三点替代；金额 / 积分使用 `Text mono`（`num font-mono` 等宽数字）
