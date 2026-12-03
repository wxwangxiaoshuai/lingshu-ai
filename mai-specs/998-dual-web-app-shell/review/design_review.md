# 技术方案评审报告：管理端与商家端页面框架

> Feature：998 | 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md)、[CODE_DESIGN.md](../design/CODE_DESIGN.md)、[TECH_DESIGN.html](../design/TECH_DESIGN.html) | 有效需求来源：[PRD.md](../spec/PRD.md) | 代码基线：`main@3087cae` | 最近复评日期：2026-12-01（第 3 轮）

[返回需求简报](../BRIEF.md)

## 0. 第 4 轮：视觉语言与组件体系专项评审（2026-12-03，新增）

> 触发：负责人反馈三点——① 通用组件「丑、重、无科技感，像传统信息化软件」且未覆盖全系统所需；② 登录页被后续改动「反向优化」；③ 双端整体框架观感未达标。要求形成统一设计语言，避免后续 UI 走偏。
> 评审口径：第 1~3 轮结论（路由 / 权限 / 状态 / M1 迁移的**工程正确性**）不变，仍为通过；本轮只评**视觉与设计语言层**。
> 证据：运行态截图（商家端 `:5173/login`、管理端 `:5174/login`、`:5174/ui-preview/`）与 `docs/ui/` 全部 6 张设计稿对照，加代码核查（`packages/ui/src/*`）。商家端/管理端登录后的壳层因会话鉴权（997 已生效）未能截图，壳层结论来自代码与设计稿对照，标注为「待登录态截图复核」。

### 0.1 本轮结论

**需要修改（视觉与设计语言层）**。无工程阻断，但存在 2 项 P0（设计真源与基线背离、Token 缺科技感维度）和 3 项 P1，不修正则后续 997/996/987/991/992/007 的每个页面都会继承同一审美缺陷，返工成本随页面数线性放大。

### 0.2 根因：不是"某页没做好"，而是真源偏离了用户认可的设计稿

| 编号 | 级别 | 发现与证据 | 影响 | 动作 |
|---|---|---|---|---|
| **V-P0-01** | P0 | **规范真源与 `docs/ui` 设计稿背离，且规范是纯"禁止项"导向。** `.agents/skills/lingshu-ui-ux/references/layout-shell.md` §1 明确"严禁……渐变大字或一排胶囊标签""无多余嵌套卡片框""仅保留 1 块抽象产品秩序微缩视窗"；§3 自检清单 6 条全是「无 X」。而用户认可的稿 `登录页-5.png` 恰恰是：居中悬浮大圆角白卡、等距 3D 品牌主视觉 + 6 个环绕能力气泡、渐变大标题、四项勾选卖点、顶栏「下载桌面端/产品文档/帮助」、账号/扫码双登录、记住登录、企业认证引导条、底部四项带图标信任项。988 D3「极简非对称双栏」由该规范推出，运行态截图（左栏大面积空白 + 小缩略窗、右栏裸表单、Logo 与稿不一致）与稿差距明显。 | 任何人按现规范实现都会"合规但丑"；自检只能挡住违规，无法衡量"像不像稿"。 | **必须**：以 `docs/ui` 六张稿为唯一视觉基线，重写 `layout-shell.md` 与 `tokens.md`，把"禁止项清单"改为"对稿验收清单"（见 0.4）。988 D3 作废。 |
| **V-P0-02** | P0 | **Token 层只有平面灰度，缺少构成"AI-Native 科技感"的维度。** `packages/ui/src/tokens.css` 现有：纯色、3 档灰阴影、圆角 4/6/8/10/12、字阶最大 24px、统一 150ms。缺：品牌渐变 / 光晕 / 玻璃（blur+半透明）Token、背景氛围 Token、数据可视化 6~8 色板、动效曲线与时长阶梯、Display 级字阶（稿标题 28/40）、数字专用字体设置。对比稿：圆角阶梯 `4/8/12/16`（`总览-1` 规范区），当前规范反向写成"告别过度圆润"并封顶 12px；主按钮为蓝色渐变微立体；成功/警告/风险色（稿 `#22C55E/#F59E0B/#EF4444`、边框 `#E5E8F0`）与 tokens（`#00B42A/#D97706/#F54A45/#DEE0E3`）不同，真源已出现两套。实际代码里渐变/磨砂只存在于 `auth-visual-showcase.tsx`（12 处），其余组件为零渐变；`#F2F3F5` 灰底 + 12/14px 密度 + 6px 圆角 + 灰描边，直接构成"传统后台"观感。 | 即使把组件逐个重写，只要 Token 维度缺失，新组件仍只能做出扁平灰白。 | **必须**：先扩 Token（见 0.3 的 T-A），再动组件。色值以稿为准并在 `tokens.md` 标注"稿值 → token"映射，消除两套真源。 |
| **V-P1-03** | P1 | **组件覆盖严重不足，且无法验证质量。** `packages/ui` 现有可用组件约 22 个：Button / Textarea / Select / DropdownMenu / Modal / Drawer / Tooltip / Popover / 表单四件套 / UnderlineTabs / LightTable / InlineCallout / StepRail / StatusBadge / MetricCapsule / Card / TopBanner / NoticeBar / Toast / AppShell / AuthLayout / 状态页。缺失（按设计稿与已规划 Feature 反推）：Checkbox、Radio、Switch、Avatar、Progress、Tag、Pagination、Breadcrumb、Accordion、SegmentedControl、AlertDialog（确认弹窗）、Skeleton 原语、ScrollArea、Kbd、Combobox / 多选、日期（范围）选择、**Command 面板（现 ⌘K 仅弹 toast）**、**DataTable（排序/选择/粘性头/密度/加载/空态）**、**StatCard（趋势、迷你图）**、**图表套件（折线/面积/环形/柱/迷你图——稿中 4 处大量使用）**、Upload（987 必需）、Timeline、JSON/代码块（会话回放）、**对话输入框 Composer、消息气泡、Agent 头像、任务卡、HITL 审批卡、工具调用块（A2UI 套件，007 必需）**。另 `index.tsx` 内联了 Card/StatusBadge/MetricCapsule/TopBanner/NoticeBar 等 6 个实现，入口文件混放实现。`/ui-preview` 仅 1 个表单示例，无全组件全状态画廊。 | 后续每个业务页被迫自造或退回原生控件；没有画廊就没有"评审审美"的载体。 | **必须**：建立组件目录与分级（见 0.3 的 T-C）；以画廊作为验收载体。 |
| **V-P1-04** | P1 | **壳层观感与稿不一致（代码级判断，待登录态截图复核）。** `app-shell.tsx` L271/L350：`#F2F3F5` 灰底顶栏 + 灰底侧栏，激活项为 `bg-surface shadow-xs`（白底 1px 微影，落在灰底上对比度很低）；顶栏无品牌体量、搜索框仅 `rounded-sm` 灰描边；⌘K 无真实面板。稿 `总览-1/规范-6`：浅蓝白氛围底，侧栏激活为蓝色底块 + 图标着色，顶栏含 AI 提问入口，页面主体为 KPI 卡 + 图表 + 任务列表的信息分层，卡片 12~16px 圆角。`WorkbenchPage.tsx` 仅 134 行预览骨架，未体现稿中「对话输入 + 场景快捷 + 本周经营概览 + 执行中任务」。 | 双端"进门第一屏"仍是灰白线框，与稿落差最大。 | 壳层随 T-A 之后重做，并以稿对位截图验收。 |
| **V-P1-05** | P1 | **缺少机器可检的"防走偏"机制。** `scripts/check-constraints.mjs` 只拦紫色与 Hex（L108-L116），不拦任意值字号/圆角/阴影。现状：`packages/ui` 与两个应用内仍有 `text-[24px]`、`text-[28px]`、`text-[11px]` 等任意值（`app-shell.tsx` 6 处、`state-views.tsx` 5 处、`auth-visual-showcase.tsx` 5 处、`WorkbenchPage.tsx` 4 处等），说明靠文字规范已在包内部漂移。 | 即便这次做对，三个迭代后仍会走样。 | 门禁升级（见 0.3 的 T-D）。 |
| **V-P1-06** | P1 | **范围归属冲突，需负责人选择。** `988-ui-design-system-and-shell-redesign` 状态仍为 draft，范围（组件样式体系、UI Skill、登录/工作台门面）与本诉求高度重叠，且其 D3 正是登录观感的来源；998 已 done，职责是路由/权限/状态框架。把视觉重做塞回 998 会污染已验收闭环与 `BR-06` 回归口径。 | 两个 Feature 并行改同一批文件会冲突。 | **待用户决定**：见 0.5。 |

### 0.3 建议方案（MVP 分层，先真源后组件，不一次性铺满）

- **T-A 视觉真源重建（先做，约 1 个 Feature 的 1/4 工作量，其余任务依赖它）**
  1. 从 6 张稿抽取「稿值 → token」对照表，**一次定稿**：色板（含数据可视化色板）、字阶（含 Display）、圆角 `4/8/12/16`、间距、三档阴影 + 玻璃 / 光晕、品牌渐变（蓝→青，禁紫）、背景氛围（浅蓝白弥散）、动效（时长 120/200/320ms + 缓动曲线 + 进入/退出规则）。字体：稿规范写明「中文 HarmonyOS Sans / 英文 Inter」，需确认授权与自托管方案后再引入。
  2. Token 分三层：`primitive`（原始值，仅 `tokens.css`）→ `semantic`（`brand/surface/content/...`，业务可用）→ `component`（`button-primary-bg` 等，仅 `packages/ui` 内部使用）。业务层只准消费 semantic 与组件。
  3. 重写 `lingshu-ui-ux/references/{tokens,layout-shell}.md`，新增 `motion-depth.md`（光影与动效）、`data-viz.md`（图表规范）、`component-catalog.md`（组件目录与状态矩阵）。`SKILL.md` §1 的"克制""去圆润"措辞改为与稿一致。
- **T-B 门面与壳层按稿重做**：登录页（商家端与稿 -5 对位；管理端沿用同骨架，仅去注册/权益）、`AppShell`（激活态、顶栏、品牌区、AI 提问入口、Command 面板）、`WorkbenchPage` 的信息分层。
- **T-C 组件体系：按"消费驱动"分三级**
  - **L1（本次必交，约 18 个，所有页面都会用）**：Button 全变体（含渐变主按钮、图标按钮、按钮组）、Input 家族、Checkbox / Radio / Switch、Select / Combobox、Tabs / SegmentedControl、Tag / Badge / StatusBadge、Avatar、Progress、Card / StatCard、DataTable、Pagination、Modal / AlertDialog / Drawer、Dropdown / Popover / Tooltip、Toast / Banner / Callout、Skeleton / EmptyState、Breadcrumb、Command 面板。
  - **L2（对应 Feature 开工时随需交付，不先造）**：图表套件（991/992）、Upload（987）、日期选择、Timeline、JSON/代码块（会话回放）、Accordion、ScrollArea。
  - **L3（007 启动时交付）**：A2UI 套件（Composer、消息气泡、Agent 头像、任务卡、HITL 审批卡、工具调用块、步骤轨升级）。
  - **取舍说明**：负责人要求"补齐所有可能用到的组件"。评审建议不一次性做 L2/L3——没有真实消费方的组件无法验证交互与密度，容易二次返工；但为不影响后续开发，L2/L3 在目录中先登记接口草案与视觉规格，开工时直接实现。若仍要一次做完，需接受工期显著增加。
  - 所有组件须满足：默认 / 悬停 / 按下 / 聚焦 / 禁用 / 加载 / 错误 / 空态矩阵、键盘与 ARIA、画廊条目、至少 1 个交互测试。
- **T-D 防走偏门禁（把规范变成机器检查）**
  1. **组件画廊**：将 `apps/web-admin/ui-preview` 升级为全组件全状态画廊（按目录分组，含亮色/密度/多视口），作为 UI 评审与对稿的唯一载体。
  2. **门禁扩展** `check-constraints.mjs`：禁止任意值字号 / 圆角 / 阴影 / 间距（`text-[Npx]`、`rounded-[..]`、`shadow-[..]`）；`apps/*` 内禁止颜色、圆角、阴影、渐变类（只允许布局类，视觉必须经组件）；`packages/ui` 每个导出组件必须登记在画廊清单；补 `pink`。
  3. **验收方式由"无违规"改为"对稿"**：UI 变更须附同视口「设计稿 vs 实现」并排截图，评审按 0.4 的清单打分。截图基线若用 Playwright 属新增依赖，需负责人确认。
  4. 流程：`lingshu-ui-ux` Skill 更新后，`my-create-prd / create-design / review-design / review-code` 的 UI 门禁已挂载，无需再改流程，只需随 T-A 更新引用文件。
- **需要负责人确认的新增依赖（未经确认不引入）**：Radix 补充包（checkbox / radio-group / switch / avatar / progress / alert-dialog / accordion / scroll-area / toggle-group）、`cmdk`（Command 面板）、图表库（建议 `recharts`，仅 L2 触发时）、`react-day-picker`（L2）、Inter / HarmonyOS Sans 字体文件（需核对授权）。

### 0.4 建议的"对稿验收清单"（取代纯禁止项清单）

- [ ] 登录页同视口并排稿 -5：主视觉层次、卡片圆角与投影、Logo、渐变标题、能力气泡、顶栏三入口、登录方式 / 记住登录 / 企业认证引导全部对应（管理端按 BR-01 裁剪）
- [ ] 壳层同视口并排稿 `总览-1/规范-6`：激活态、顶栏、侧栏信息密度、KPI 卡 + 图表 + 列表的分层
- [ ] 全部颜色 / 圆角 / 阴影 / 字号来自 token，门禁零例外
- [ ] 画廊覆盖当前目录 L1 全部组件与状态，亮暗对比度达 WCAG AA
- [ ] 数字一律等宽对齐，但不使用代码风格字体渲染 KPI 大数字（稿中 KPI 为 Inter 粗体 tabular）
- [ ] 动效遵循 0.3 T-A 规则，且尊重 `prefers-reduced-motion`
- [ ] 零紫色、零外部品牌命名、零原生表单控件（既有硬约束不变）

### 0.5 待负责人决策与下一步

1. **承载 Feature（关键选择）**：A) 新建独立 Feature 承接全部视觉重做，988 标记为被替代；B) 以 988 为载体重写其 PRD/方案（它仍是 draft，但已有代码评审记录，需先核对工作区实际改动再决定回收还是回滚）。评审建议 **A**：边界干净，998 保持 done，不污染其回归口径。
2. **L2/L3 组件是否按"消费驱动"延后**（建议延后，见 0.3 取舍说明）。
3. **新增依赖与字体授权**确认（见 0.3 末项）。
**负责人决策记录（2026-12-03）**：
1. 采用方案 A：新建独立 Feature 承接视觉语言 v4 升级；988 标记为被替代；998 保持 done。
2. L2 / L3 组件按消费驱动延后。登记：L2（图表套件、Upload、日期选择、Timeline、JSON/代码块、Accordion、ScrollArea）由 991/992/987/会话回放等对应 Feature 开工时交付；L3（A2UI 套件：Composer、消息气泡、Agent 头像、任务卡、HITL 审批卡、工具调用块）由 007 启动时交付。新 Feature 的组件目录须先登记其接口草案与视觉规格。
3. 新增依赖按 0.3 清单同意。字体授权：负责人确认 HarmonyOS Sans 可商用，约束为「不得单独售卖字体、不得修改字体」；Inter 为 OFL 1.1 可商用。落地约束：① 不对字体文件做任何修改（含改名、改字形、合并）；② 不单独分发或售卖字体；③ 随产品保留官方许可文本；④ **子集化 / 格式转换（TTF→WOFF2）是否属于「修改」尚未确认**，在确认前中文先用未处理的官方字体或系统字体栈，网页端不引入裁剪后的中文字体文件；⑤ Token 层预留字体变量，便于替换。

   **字体最终决定（2026-12-03）**：负责人指定按「Inter + HarmonyOS Sans」推进。承接 Feature：[986](../../986-ui-visual-language-v4/BRIEF.md)。网页端中文子集化 / WOFF2 转换是否构成「修改」仍待向华为官方确认，作为 986 方案阶段的待决风险登记；确认前的降级方案为网页端中文使用系统字体栈。

4. 按《模块设计拷问与发散简报》门禁，进入方案阶段前须先对齐上述三点；本次不修改 PRD、方案、源码，只落评审结论。

---

## 1. 总体结论（第 3 轮复评，工程正确性，保持有效）

- **评审结论**：**通过（Pass）**
- **复核依据**：
  - 累计 6 项发现（1 项 P0、3 项 P1、2 项 P2）**全部已落实并完成交叉复核**，无未决阻断项或新增风险。
  - `TECH_DESIGN.md`、`CODE_DESIGN.md` 与 `TECH_DESIGN.html` 三份产物保持严格一致，可直接进入编码实现。

---

## 2. 历史发现闭环复核记录

| 编号 | 级别 | 问题摘要 | 复核状态 | 复核依据 |
|---|---|---|---|---|
| **P0-01** | P0 | 前端从 `@lingshu/shared` 主入口 runtime 导入权限函数会拉入 `node:crypto`（`ids.ts`）与 `pino`（`logger.ts`）导致 Vite 打包失败 | **已解决（第 3 轮）** | `TECH_DESIGN.md`（D8、§2.1.3、T1）、`CODE_DESIGN.md`（§2.1/§2.2/§2.3/§3.1）与 `TECH_DESIGN.html` 均已补齐 `packages/shared/package.json` 的 `"./permissions"` 子路径导出；复查确认 `CODE_DESIGN.md` 所有 runtime 权限导入均已改为 `@lingshu/shared/permissions`，仅保留 `import type` 指向 `@lingshu/shared`。 |
| **P1-01** | P1 | 管理端删除 `src/lib/api-client.ts` 后本地联调 `/api/v1/admin/*` 缺认证头报 401 | **已解决（第 2 轮）** | `TECH_DESIGN.md`（D6、§2.2、T4）与 `CODE_DESIGN.md §4.2` 已明确在 `apps/web-admin/vite.config.ts` dev proxy 注入可开关的开发态头（`VITE_DISABLE_DEV_ADMIN_HEADERS=true` 可关，997 后移除），且 `tn_platform` / `usr_admin_dev` 已核实符合 `ids.ts` 校验规则。 |
| **P1-02** | P1 | 全仓缺 `jsdom` / `@testing-library/react`，前端自动测试不可直接运行 | **已解决（第 2 轮）** | `TECH_DESIGN.md`（D7、§2.2、T2~T4）已补齐测试依赖、三包 `vitest.config.ts`（`environment: 'jsdom'`）及移除 `--passWithNoTests`。 |
| **P1-03** | P1 | `FR-05` 套餐权益守卫与 `AppErrorBoundary` 缺失代码与任务落位 | **已解决（第 2 轮）** | 已补齐 `packages/ui/src/error-boundary.tsx` 与 `MerchantRouteGuard` 的 `entitlementKey` 升级引导分支，三份产物一致。 |
| **P2-01** | P2 | 404「上一步」判断站内历史栈防跳出站外 | **已解决（第 2 轮）** | `CODE_DESIGN.md §3.3` 已采用 React Router v7 的 `location.key !== 'default'` 判定。 |
| **P2-02** | P2 | `⌘K` 快捷键防冲突与 500/429/network 次按钮默认提示收口 | **已解决（第 2 轮）** | `TECH_DESIGN.md §2.3.1` 与 `CODE_DESIGN.md §1.2` 已补齐冲突跳过逻辑与内置默认 Toast 回调。 |

---

## 3. 业务测试缺口（非阻断，按需安排）

- `mai-specs/998-dual-web-app-shell/` 尚无独立业务测试计划文档；建议在编码实现并行或提测前，由编排者按需调用 `my-create-test-plan` 补齐多角色权限裁剪、6 类 `ErrorPage`、三档视口响应式抽屉与管理端 M1 回归的业务验收用例清单。
