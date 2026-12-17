# 对话流原生 A2UI 与 HITL 交互范式（a2ui-patterns）

> 适用场景：`apps/web-merchant` 主工作台对话流、A2UI 动态组件渲染引擎、分级 HITL 审批与合规改写。

## 1. “原生生长在对话流中”的 4 大原则

1. **AI 回复无外框，文档流共生**：
   - 仅老板/用户的指令带右对齐轻气泡（`rounded-xl` + `surface-selected` 浅蓝底，右下角收小圆角）；
   - AI 总管家的回复**不套气泡外框**，直接平铺在纯白居中阅读流（`max-w-[760px] mx-auto`）中，自然语言段落与 A2UI 结构化块自然穿插，像一篇可交互的文档。
2. **极轻容器，零装饰噪音**：
   - A2UI 块拒绝彩色大顶栏、重阴影与花哨渐变，严格采用：**`surface` 白底 + `1px outline` 极细描边 + `rounded-lg` + 充足内边距（`p-5` 或 `p-6`）**；
   - 通过字重（`font-semibold` vs `font-normal`）、灰度层级（`content` / `content-muted` / `content-subtle`）与留白建立清爽的阅读秩序。
3. **竖向引导轨（Timeline / Stepper Rail）**：
   - 凡涉及多步骤方案、跨 Agent 协同流水（获客官 → 合规闸门 → 私域销售）或任务执行链路，优先采用**极简竖向步骤轨**：左侧序号/状态圆点 + `1px` 浅灰竖向连接线（`hairline`），右侧粗体步骤主标题（14px `content`）+ 精简副说明（12–14px `content-muted`）。
   - **严禁将底层 Tool Call JSON、原始 Prompt 或英文报错堆栈直接吐给商家**。
4. **交互原位生长与收敛**：
   - 需要商家决策时，操作行直接生长在 A2UI 块底部；点击确认后，按钮**原地收敛**为一行紧凑完成态（如 `✓ 已确认并派发至桌面端 #1 · 消耗 145 点`），防二次重复提交，绝不弹多余成功弹窗破坏心流。

## 2. AI 流式对话 4 个生命周期态

1. **调度 / 思考态**：在正文位置展示极轻脉动步骤胶囊（如「正在调度获客官与 GEO 专员…」），允许随时展开轻量进度但不阻塞界面。
2. **流式输出态**：文本逐段平滑渲染，底部输入区按钮切换为「停止生成」，支持随时中止；结构化 A2UI 块在流式数据就绪后平滑淡入（`180ms`），避免页面剧烈跳动。
3. **A2UI 待决策态（L2 HITL）**：
   - 块内必须清晰呈现 3 要素：**合规闸门状态绿标**（`✓ 广告法与违禁词全通过`）、**HITL 级别与预计积分**（`L2 需确认 · 预计 145 点`）、**明确双动作**（左次「行内微调文案」+ 右主「确认并派发」）；
   - 点击「微调文案」时**直接在当前块内展开可编辑区**，保存后自动记录改稿 diff 沉淀为租户偏好记忆；
   - 底部左侧可附带极轻渐进授权提示（如“连续 20 条一次通过，可一键升级为 L1 自动执行”）。
4. **已执行 / 归档态**：收起操作按钮，仅保留结果摘要与轻量「查看交接单 / 改稿对比」（工作台内统一唤起居中 `Modal`，严禁侧滑 `Drawer`；独立 `/approvals` 审批中心属集中处理视图除外）。

## 3. 合规拦截、多字段改写单卡与桌面端离线内联 UX

- **多字段合规改写单卡（`compliance_rewrite`，隶属 `lingshu.business`）**：
  - **单卡收敛**：一次发布涉及标题、正文、标签、首评等多字段时，全部收敛在**同一张 A2UI 卡片**内，绝不拆成多张卡片刷屏；
  - **顶部总览与跳转**：卡片顶部展示聚合红/橙/绿摘要（如 `2 个字段触发拦截 · 1 个字段建议优化`），并提供问题字段锚点跳转胶囊；
  - **合规字段默认折叠**：检查结果为 `PASS` 的字段默认折叠为紧凑单行（`✓ 正文 · 合规通过`），不干扰视线；
  - **原文内联高亮与法规解说**：违规字段直接在原文区间（`original.slice(start, end)`）高亮违禁片段，悬停或展开展示中文法规/平台依据与建议替换词，绝不暴露后端词库 ID 或英文枚举；
  - **三档改写自由度**：提供「AI 一键改写全篇」（Tier 1 静态优先 + Tier 2 兜底）、「单字段改写」与「行内手动微调」（失焦或点击保存自动触发二次 DFA 重检，采纳反馈回流静态进化库）；全部通过后卡片原地收敛为 `✓ 合规已通过`。
- **桌面端离线**：若目标账号绑定的 `desktop-agent` 离线，A2UI 派发主按钮自动灰化，并在按钮旁内联暖橙提示「桌面端 #1 离线 · 查看重连指引」。

## 4. A2UI v1.0 交错流式生长与双轨安全护栏

- **交错流式渲染协议（SSE `text.delta` + `a2ui.surface`）**：
  - 服务端通过 `A2UIMixedStreamParser` 实时消费自然语言与 `<a2ui>` JSONL 混合流，围栏外推 `text.delta`，围栏内逐行推送 `a2ui.surface`；
  - 前端收到 `createSurface` 即原位呈现轻量骨架（`rounded-lg` + `1px outline`），随后随 `updateComponents` / `updateDataModel` 块级平滑生长（≤ 300ms 过渡，严禁原始 JSON 闪屏）；
  - 固定 `catalogId`（`lingshu.basic` / `lingshu.business`）+ 独立 `catalogVersion` 向下兼容；遇到未知组件或主版本不兼容时，前端仅在原位渲染隔离后的纯文本摘要，绝不白屏或阻断后续流。
- **零紫色与高危写域黑名单升轨**：
  - `lingshu.basic` 仅允许 `brand / neutral / success / warning / danger` 五种受控语义色，严禁紫粉系色值与 HTML/JS 注入；
  - 液态按钮开放任意语义 `actionName` 用于本地筛选、对比或续聊，但命中高危写域黑名单（`billing` / `order` / `credit` / `publish` / `outbound` / `kyb` / `team` / `tenant`）时，服务端强制拦截直执并升轨为 `lingshu.business` 强事务卡 + HITL 确认；
  - 客户端回传 `A2UIUserAction` 仅承载意图、受控表单值、服务端引用 ID 与幂等键，严禁透传金额、积分、权限或审批裁决字段。

## 5. 工作台五类前端交互组件与四层防漂移规范（强约束）

> **核心原则**：工作台对话流内的所有卡片与交互操作，必须严格收口在下方 **5 类预置操作组件（`LiquidActionKind`）** 内。**如后续业务遇到超出这 5 类交互语义的新场景（包括但不限于：新增第 6 类动作、突破单卡单态单操作栏、突破工作台零抽屉），必须先停止编码并与用户（主理人）讨论对齐方案后方可实现，严禁 AI Coding 或开发者自行发挥、私自发明新类别或绕过契约写裸回调。**

### 5.1 五类前端交互组件硬约束矩阵（SSOT 口径）

| 动作类（`LiquidActionKind`） | 允许来源（Track） | 允许副作用 | 必填契约字段 | 统一运行时行为（框架强制托管） | 严禁红线 |
|---|---|---|---|---|---|
| **`LOCAL_UI`**<br>前端原地交互 | `basic` & `business`（`draft_chat` 仅限 `business`） | **零网络请求**、仅限当前卡片/页面纯前端状态 | `kind: 'LOCAL_UI'`, `op: 'copy' \| 'toggle' \| 'tab' \| 'anchor' \| 'sort' \| 'draft_chat'` | 复制自动切 `✓ 已复制`（1.5s 恢复）；Tab/折叠受控键盘可访问；`draft_chat` 仅限 `lingshu.business` 轨道切回新会话草稿态并预填受控 `DraftChatPayload` | 禁发请求、禁改 URL、禁弹窗；严禁 `lingshu.basic` 触发 `draft_chat` |
| **`INSPECT_NAV`**<br>居中检视与白名单导航 | `business`（`basic` 仅限只读 Modal 检视） | 仅限打开工作台**居中 `Modal`** 或跳转**白名单站内路由** | `kind: 'INSPECT_NAV'`, `target: { modalKind, refId } \| { routePath }` | 强制过 `isAllowedMerchantPath(path)` 白名单；工作台内强制只唤起居中 `Modal` | **禁外链/`javascript:`**；**工作台内严禁唤起 `Drawer`** |
| **`AGENT_CONTINUE`**<br>意图续聊 | `basic` & `business` | 仅限调用 `sendMessage + a2uiAction` 开启下一轮 Agent SSE | `kind: 'AGENT_CONTINUE'`, `actionName`, `readableIntent`, `collectForm?: boolean` | 强制过 `A2UIUserActionSchema` + `evaluateA2UIActionGuard`；自动生成 `idempotencyKey`；点击后**原地锁定「已触发」防连点** | 禁命中 8 个高危写域黑名单；禁透传 `amount/credits/role/approved` 等特权键 |
| **`DIRECT_API`**<br>白名单直调业务接口 | **仅限 `business`** | 仅限调用 `@lingshu/shared` 登记的白名单 `DirectApiActionKey` | `kind: 'DIRECT_API'`, `handlerKey`（联合枚举）, `payload`, `idempotencyKey?` | 框架统一托管 Loading、原位错误提示、卡片原地刷新；完成后可声明式衔接 `AGENT_CONTINUE` | 严禁 `basic` 触发；严禁自由拼 URL/Method；严禁跳过合规/幂等直接落不可逆写 |
| **`HITL_DECISION`**<br>强事务审批确认 | **仅限 `business`** | 仅限调用审批/授权裁决接口（`/approvals/:id/decide` 或 OAuth 确认） | `kind: 'HITL_DECISION'`, `approvalId \| authRequestId`, `decision`, `idempotencyKey`（必填） | 强制单卡单态单操作栏（In-Place Morph）；409 冲突自动刷新终态；成功后原地收敛 + 自动接管 `resumeRunId` SSE + 刷新侧栏角标 | 严禁非本人代批 `USER_PERSONAL`；严禁 L3 展示自动执行勾选；严禁刷新后复活按钮 |

### 5.2 四层防漂移架构（代码与门禁强制执行）

1. **第一层：SSOT 类型契约锁死（`packages/shared/src/a2ui-actions.ts`）**
   - 定义 5 类动作的判别联合类型 `LiquidActionSpec`（按 `kind: 'LOCAL_UI' | 'INSPECT_NAV' | 'AGENT_CONTINUE' | 'DIRECT_API' | 'HITL_DECISION'` 收口）。
   - 定义白名单 `DIRECT_API` 动作键联合枚举 `A2UI_DIRECT_API_KEYS`（新增直调动作必须先在此登记评审，禁止组件私自 `fetch`）。
   - 定义站内路由白名单 `ALLOWED_MERCHANT_ROUTE_PREFIXES` 与 `isAllowedMerchantPath` 守卫函数（统一收口在 `@lingshu/shared`，禁止散落在 `packages/ui` 或 `apps/*`）。
2. **第二层：组件库封闭式封装（`packages/ui/src/ai/`）**
   - 所有工作台卡片必须包裹在 `<LiquidSurfaceFrame state={...} footerActions={...}>` 内，由壳层强制约束 4 态（`skeleton / streaming / interactive / converged`）与**唯一底部操作栏槽位 `footerActions`**（结构上杜绝卡片套卡片与双排操作栏）。
   - 统一通过 `<LiquidActionButton action={LiquidActionSpec} />` 与 `useLiquidActionDispatch()` 触发交互：业务卡**不直接接收任意 `onClick` 调后端**，由统一 Dispatcher 自动执行 Track 校验、`evaluateA2UIActionGuard`、幂等键生成、防连点锁、409 终态刷新、SSE 续订与角标刷新。
   - 开放式业务卡注册表 `registerA2UIBusinessCard(cardName, spec)` 强制要求 `cardName: A2UIBusinessComponentName`（受 `@lingshu/shared` 联合类型约束）并显式声明 `allowedActionKinds`，**编译期校验边界**。
3. **第三层：L3 零 Token 静态门禁（`scripts/constraints/ui-rules.mjs`）**
   - **U7（工作台零抽屉门禁）**：在 `apps/web-merchant/src/pages/workbench/**` 与 `packages/ui/src/ai/**` 中，禁止导入或渲染 `Drawer`（仅允许 `Modal` / `AlertDialog`；`/approvals` 审批中心不在该目录，不受影响）。
   - **U8（A2UI 业务卡禁直调底层网络）**：在 `packages/ui/src/ai/**` 中，禁止出现 `fetch(`、`apiClient`、`window.open(`、`window.location`，确保所有网络与导航副作用经 5 类动作契约与宿主 Dispatcher 注入。
   - **U5（画廊登记门禁）**：新增的 `@lingshu/ui` 业务卡与动作组件必须登记到 `apps/web-admin/src/gallery/registry.ts`。
4. **第四层：AI Coding 规则真源与新增交互 5 步 SOP**
   - 本文件与 `.agents/rules/AGENTS.md` 为跨会话唯一真源。后续新增工作台交互或卡片必须严格按以下 5 步执行：
     1. **定类（超界必停）**：先判定交互归属上述 5 类中的哪一类（优先 `LOCAL_UI` → `AGENT_CONTINUE`，仅合规改写/强事务才用 `DIRECT_API`/`HITL_DECISION`）；**若无法归入这 5 类，必须立即暂停并与用户讨论对齐，严禁自行发挥**；
     2. **登契约**：若新增业务卡或 `DIRECT_API` `handlerKey`，先在 `packages/shared/src/a2ui-catalog.ts` & `a2ui-actions.ts` 登记 Zod Schema 与联合类型；
     3. **沉组件**：在 `packages/ui/src/ai/` 基于 `LiquidSurfaceFrame` + `LiquidActionButton` 实现（必须覆盖 4 态 + 刷新回放终态 + 单卡单态单操作栏）；
     4. **登画廊**：登记 `apps/web-admin/src/gallery/registry.ts` 并补齐状态/安全/降级单测；
     5. **过门禁**：执行 `pnpm check:constraints`（含 U1–U5 + U7/U8）与 `web-design-guidelines` 离线逐行审计。
