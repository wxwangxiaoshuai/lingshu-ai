---
name: "my-render-design-html"
description: "将技术方案 Markdown 转为外链 mai-specs/_design/ 公共基座与宿主设计规范的图解审阅版 HTML，支持多版式自适应与国内图表库按需加载。"
compatibility: "需要本地 Markdown 技术方案；HTML 通过本地经典外链直接用浏览器 file:// 打开，图表与代码高亮按需加载国内稳定 CDN。"
metadata:
  author: "andy"
  source: "assets/skills/my-render-design-html/SKILL.md"
---

# 技术方案 HTML 审阅版

由 `my-create-design` 默认联动调用，也可独立转换已有方案。

## 1. 定位输入与写入边界

- 以指定 Markdown 为准；仅指定 Feature 时从 `mai-specs/FEATURE_LAYOUT.json` 查找方案路径（缺省 `design/TECH_DESIGN.md`）。读取主文、关联代码附录及方案明确指向的既有模型/DDL。
- 输出同目录同名 `.html`：已有文件含 `data-generated-by="my-render-design-html"` 时可刷新；遇手写文件或软链接保留现场并报告冲突。源 Markdown、附录、宿主源码和 Feature Phase 保持原样。

## 2. 复用或初始化 `mai-specs/_design/`（按需延迟加载）

- **常规快速路径**：若目标项目 `mai-specs/_design/` 下已同时存在 `review-base.css`、`review-runtime.js`、`project-theme.json`、`project-theme.css` 且用户未要求刷新主题，**仅读取 `project-theme.json`** 获取 `brandName`、`logoPath`、`defaultLayout`（保留 `project-theme.css` 人工微调，跳过下方初始化指南与基座源码以节省上下文）。
- **首次或刷新路径**：上述任一文件缺失，或用户明确要求刷新项目设计规范时，读取 [宿主主题探测与基座初始化](references/host-theme-init.md) 完成同步与固化。

## 3. 阅读结构与版式原型

删去规格/任务编号、来源追踪与测试流水账；保留影响设计的权限、事务、幂等、失败恢复与兼容约束。缺关键字段或逻辑时用 `<div class="gap-note">方案待补齐：具体缺项。</div>` 如实标明。

| 阅读顺序 | 内容要求（不涉及的模块直接省略） |
|---|---|
| 首屏与背景 | 标题、一句目标、**定制内联 SVG**（用 `var(--doc-brand)` / `var(--doc-text)` 绘出本方案核心架构关系，禁止照搬固定三框示例）。 |
| 设计原则与整体架构 | 约束实现的原则 + Mermaid `flowchart`（模块职责、依赖与边界）。 |
| 数据结构 | 数据库用 `erDiagram`（写清字段名、类型、中文含义与 PK/FK/UK）；非数据库用紧凑字段表。 |
| 数据流程 | 多方交互用 `sequenceDiagram`，关键分支与失败路径用 `flowchart`。 |
| 模块抽象 | 类/接口用 `classDiagram`；函数式模块列职责与签名。 |
| 定量对比（按需） | **仅当源方案含真实容量、延迟、规模或基准数值时**输出 `data-echarts` 图表与数据折叠表；严禁编造装饰性数值图表。 |
| 变更文件与核心代码 | `language-diff` 代码块按路径列 `+`（新增）、`!`（修改）、`-`（删除）与一句用途；核心代码标明“现有实现 / 拟议代码 / 伪代码”，多片段可用 `data-tabs` 切换。 |
| 方案小结 | 两三句话归纳核心变化与关键取舍。 |

按方案特征在 `<body data-layout="...">` 选定一套版式：`editorial`（默认双栏首屏+单列章节）、`sidebar`（左侧常驻目录+宽画布，适合多表/多接口方案）、`pipeline`（全宽链路首屏+双列阶段卡片，适合数据流/流水线）、`bento`（首屏附 `.hero-bento-metrics` 指标卡片网格，适合治理/重构/选型对比）。

## 4. 精简外链 HTML 输出与检查

参照 [轻量壳层模板](assets/templates/DESIGN_REVIEW.tmpl.html) 直出语义化 HTML，**禁止内联基础排版 CSS、运行时 JS 或第三方 CDN `<script>`**（国内 `npmmirror + BootCDN` 的 Highlight.js、Mermaid、按需 ECharts 以及离线提示条、主题按钮、侧栏目录克隆、图表放大灯箱、代码复制按钮均由 `review-runtime.js` 自动按需挂载）：

- **精确相对路径**：按 `.html` 实际输出目录计算到 `mai-specs/_design` 的 `{{design_rel}}`（默认 `mai-specs/NNN/design/` 下为 `../../_design`）及 `logoPath` 的相对路径；有项目名时顶栏写 `{brandName} · 技术方案审阅`，无则写 `技术方案审阅`。
- **内置章节图标**：标题内按需放 `<span data-icon="architecture|database|flow|module|code|metrics|summary" aria-hidden="true"></span>`（零外部图标字体请求）。
- **组件最小标签**（代码与图源须做 HTML 转义，图表加 `accTitle`）：

```html
<!-- Mermaid 图表 -->
<figure class="diagram-card" data-diagram>
  <div class="diagram-output" tabindex="0" hidden></div>
  <figcaption>图表达的技术关系</figcaption>
  <details><summary>查看图源</summary><pre data-mermaid>flowchart LR ...</pre></details>
</figure>

<!-- ECharts 定量图表（仅含真实数值时输出，属性值为严格单引号包裹的合法 JSON） -->
<figure class="diagram-card" data-echarts='{"xAxis":{"type":"category","data":["旧","新"]},"yAxis":{"type":"value"},"series":[{"type":"bar","data":[180,18]}]}'>
  <figcaption>指标口径说明</figcaption>
  <details><summary>查看图表数据</summary><div class="table-wrap"><table>...</table></div></details>
</figure>
```

交付前核对外链相对路径、未替换占位符与图表语法；可用浏览器打开时检查浅/深切换、窄屏与图源回退。答复给出 HTML 路径（首次创建 `_design/` 时一并列出）及源方案内容缺口。
