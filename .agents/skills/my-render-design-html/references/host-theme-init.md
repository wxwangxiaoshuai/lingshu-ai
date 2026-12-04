# 宿主设计规范探测与 `mai-specs/_design/` 初始化

仅当目标项目 `mai-specs/_design/` 缺少基座/主题文件，或用户明确要求“刷新/重扫项目设计规范”时读取本指南。

## 1. 冲突与安全前置检查

- 检查目标项目 `mai-specs/_design` 及其下已有文件：遇到任何软链接时立即停止写入并报告冲突。
- 若 `project-theme.json` 已存在但缺少 `"generatedBy": "my-render-design-html"`，视为用户手写配置，保留现场并提示冲突。
- 宿主业务源码、组件与构建配置全程只读。

## 2. 同步公共审阅基座

当目标项目缺少 `mai-specs/_design/review-base.css` 或 `mai-specs/_design/review-runtime.js`（或要求刷新基座）时，将本 Skill 的 [review-base.css](../assets/review-base.css) 与 [review-runtime.js](../assets/review-runtime.js) 原样复制到 `mai-specs/_design/`。

## 3. 白名单受控探测（上限 5 个文件）

按以下优先级在目标项目根目录内检索普通文件（跳过 `node_modules`、`dist`、`build`、`.git`、`.agents`；单文件超过 128KB 时仅读前 200 行变量区）：

1. **显式设计系统**：`design-system/`、`tokens/` 下的规范说明、`*tokens*.css`、`*tokens*.json`。
2. **前端全局主题**：项目根或 `web/`、`src/`、`app/` 顶层的全局 `:root` 变量 CSS、`tailwind.config.*`、`theme.ts|js|json`。
3. **品牌标识**：根 `package.json`（提取项目名）及 `web/assets/`、`public/`、`src/assets/` 下的静态 `logo.svg|png`、`favicon.svg`（仅核对存在性与相对路径，不读取二进制字节）。

## 4. 固化 `project-theme.json` 与 `project-theme.css`

### 4.1 `project-theme.json` 结构（仅供 Agent 生成阶段读取，浏览器不 `fetch`）

```json
{
  "version": 1,
  "generatedBy": "my-render-design-html",
  "mode": "detected",
  "brandName": "项目显示名（无则填 \"\"）",
  "logoPath": "web/assets/logo.png（相对项目根路径，无则填 null）",
  "defaultLayout": "editorial",
  "sources": ["实际读取的相对路径，0~5 项"]
}
```

### 4.2 `project-theme.css` 生成规则

- **检出宿主规范（`"mode": "detected"`）**：
  - **纯变量表优先桥接**：若宿主已有纯 `:root` / `[data-*]` 变量 CSS（不含 `body { overflow: hidden }` 等破坏性全局重置），优先用 `@import url("../../path/to/tokens.css");`（相对 `mai-specs/_design/` 计算）引入，再映射 `--doc-*` 语义变量。
  - **编译态或混合样式提炼**：若宿主使用 Tailwind、TS/JSON 主题或含全局重置的业务 CSS，直接提取色值、圆角与字体写入 `:root, [data-theme="light"]` 与 `[data-theme="dark"]`。
  - **可映射语义变量**：`--doc-brand`、`--doc-brand-strong`、`--doc-brand-soft`、`--doc-bg`、`--doc-surface`、`--doc-surface-muted`、`--doc-text`、`--doc-text-secondary`、`--doc-border`、`--doc-border-strong`、`--doc-success`、`--doc-danger`、`--doc-radius`、`--doc-radius-sm`、`--doc-font-sans`、`--doc-font-mono`（未覆盖项自动回退至 `review-base.css` 默认值，保证浅/深模式对比度清晰可读）。
- **未检出前端规范（`"mode": "fallback"`）**：
  - `project-theme.json` 记录 `"mode": "fallback"`、`"sources": []`。
  - `project-theme.css` 仅写一行注释 `/* Fallback: uses default engineering tokens from review-base.css */`，后续转换直接复用，不再重复扫盘。
