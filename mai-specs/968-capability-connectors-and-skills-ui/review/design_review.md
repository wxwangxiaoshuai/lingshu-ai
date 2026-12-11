# 968 技术方案评审报告

> Feature：968-capability-connectors-and-skills-ui | 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md) · [CODE_DESIGN.md](../design/CODE_DESIGN.md) · [TECH_DESIGN.html](../design/TECH_DESIGN.html) | 需求依据：[PRD.md](../spec/PRD.md) | 代码基线：`main@32e2e42` | 初评日期：2026-12-10 | 复评日期：2026-12-11

## 1. 总体结论

**复评结论：通过（初评全部 2 项 P0、4 项 P1、3 项 P2 均已闭环修复，无新增阻断问题）**

### 复评核验摘要（2026-12-11）
1. **P0 阻断清零**：
   - **P0-1 已解决**：`CODE_DESIGN.md` §3 已拆解为非阻塞 `startOAuthPopupSession`（同步帧占位弹窗 + 后台双通道/2s 轮询监听 + 立即返回 `{ state, popupBlocked, completion, cancel }`），`useWorkbenchController` 的 `connector.oauth_start(mode='open')` 立即 resolve `{ status: 'PENDING', popupBlocked, state }` 并后台挂接 `completion.then` 续跑/刷新，与 `LiquidActionButton` 的 `busy` 锁定零冲突，弹窗拦截可即时高亮兜底按钮；
   - **P0-2 已解决**：`TECH_DESIGN.md` §1.3(D-03)/§2.1.3/T1 与 `CODE_DESIGN.md` §4 已统一三处后端 `surfaceId` 为确定性合法 `SurfaceId`（`` `sfc_${authRequestId}` ``，覆盖 `runtime-bridge.service.ts`、`capability.module.ts` 与经代码核实同样存在 `cauth_${row.id}` 的 `apps/job-worker/src/handlers/capability-auth-expire.handler.ts` 及对应集成测试），满足 `SurfaceIdSchema` `sfc_` 前缀校验；`a2ui-business-cards.tsx` 已优先消费 `dataModel.status` 并回退 `component.props.status`。
2. **P1 与 P2 全部闭环**：
   - **P1-1~P1-4**：已修正 `GET /connectors/:id/audits` 权限口径并增加抽屉展开懒加载门控；明确 402 预检复用 `credit_insufficient` 卡 + `ConnectorAuthCard` 本地 `localCreditInsufficient` 兜底切态与点数展示；T5 显式登记 `packages/ui/src/ai/workbench-primitives.tsx` 胶囊扩展并修正 `index.tsx` 与 `WorkbenchPage.tsx` 路径；向导补齐隐藏 `slug` 自动生成与「先 `POST` 后 `PATCH DISABLED`」草稿落库契约。
   - **P2-1~P2-3**：OAuth 广播纯类型下沉 `@lingshu/shared`，双端独立实现弹窗协调器杜绝跨 `apps/*` 互引；双端回调页补齐 `useMerchantSession`/`useAdminSession` 登录态守卫；`LiquidSurfaceFrame` 增补向后兼容的 `convergedTone?: 'success' | 'neutral'`，修正 `DENIED` 态图标语义。
3. **产物一致性**：`TECH_DESIGN.md`、`CODE_DESIGN.md` 与 `TECH_DESIGN.html` 已同步刷新并核对一致；未引入新的架构风险、数据库迁移或第三方依赖。

### 初评结论依据（归档保留）
1. **整体方向与 MVP 裁剪合理**：方案充分复用了 969（`@lingshu/capability-hub` 与双端 `/connectors` 路由）、972+971（多会话工作台、`LiquidSurfaceFrame`、`a2ui-actions` 五类动作底座）与 985（计费目录 API），保持**零新增数据库表、零迁移 SQL、零新增第三方 npm 依赖**，且严格对齐 `lingshu-ui-ux` v4 与 U1–U5 / U7 / U8 门禁（无紫粉、无原生表单控件、工作台零抽屉、`packages/ui/src/ai` 零网络/弹窗副作用）。
2. **初评阻断原因（均已在复评中确认修复）**：P0-1（`LiquidActionButton` 与 `runOAuthPopupFlow` 交互死锁）与 P0-2（后端 `surfaceId` 不一致且违反 `sfc_` 前缀校验）。
3. **重点覆盖与未覆盖范围**：本次复评核验了全部 9 项修改点及关联真实代码基线（含 `job-worker` 过期广播与 `SurfaceIdSchema` 校验规则）；未实机运行浏览器端到端联调（留待实现与验收阶段）。

---

## 2. 关键发现汇总

| 编号 | 级别 | 类型 | 所属模块 | 一句话摘要 | 状态 |
|---|---|---|---|---|---|
| **P0-1** | **P0** | 交互死锁 | `ConnectorAuthCard` / `oauth-popup` | `runOAuthPopupFlow` 挂起至终态与 `LiquidActionButton` 冲突，卡片卡死 `PENDING` 且弹窗被拦截无法及时降级 | 已解决（复评确认） |
| **P0-2** | **P0** | 协议断点 | `capability-hub` / `api` / `job-worker` / `ui` | `buildConnectorAuthCard` 与 `publishAuthCardStatus` 的 `surfaceId` 不一致且违反 `sfc_` 前缀校验，卡片未读 `dataModel.status` | 已解决（复评确认） |
| **P1-1** | **P1** | 权限冲突 | 商家端详情抽屉 / `connector.service` | `GET /connectors/:id/audits` 对官方/团队连接器强校验 `connector.manage`，执行专员打开抽屉直接 403 | 已解决（复评确认） |
| **P1-2** | **P1** | 状态缺口 | `ConnectorAuthCard` / `runtime-bridge` | 402 降级未覆盖点击授权返回 402 的本地切态，且需厘清与既有 `credit_insufficient` 卡的分工 | 已解决（复评确认） |
| **P1-3** | **P1** | 契约遗漏 | `packages/ui` / `WorkbenchComposer` | `IntentComposerShellProps.capsules` 仅支持 `'skill' \| 'file'`，T5 漏列 `workbench-primitives.tsx` 且部分路径有笔误 | 已解决（复评确认） |
| **P1-4** | **P1** | 契约缺失 | 商家端 3 步自定义向导 | 缺少 `slug` 自动生成规则与步骤 3「暂存草稿」实现路径（`POST /connectors` 不接受 `status` 字段） | 已解决（复评确认） |
| **P2-1** | **P2** | 架构规范 | `oauth-popup.ts` | 方案提及管理端复用商家端文件，需明确双端独立实现避免踩中「禁止 `apps/*` 互引」红线 | 已解决（复评确认） |
| **P2-2** | **P2** | 边界处理 | 双端 OAuth 回调页 | 回调页位于 `AppShell` 之外，需自行等待 `authenticated` 登录态就绪与未登录带 `redirect` 跳 `/login` | 已解决（复评确认） |
| **P2-3** | **P2** | 视觉语义 | `ConnectorAuthCard` / `LiquidSurfaceFrame` | `DENIED`（已取消）态复用 `state="converged"` 会硬编码渲染绿色成功对勾图标 | 已解决（复评确认） |

---

## 3. 详细发现与可执行修正建议

### P0-1：`ConnectorAuthCard` 与 `runOAuthPopupFlow` 存在交互死锁，无法切换 `AUTHORIZING` 态与拦截兜底

- **级别**：P0（阻断）
- **证据**：
  - 真实代码 `packages/ui/src/ai/liquid-action-button.tsx:244-271`：`LiquidActionButton` 仅提供 `onSuccess` / `onError`（无触发前回调），在 `await dispatch(action)` resolve 之前一直保持 `busy = true` 禁用转圈。
  - 方案代码 `CODE_DESIGN.md:311-399`：`runOAuthPopupFlow` 在 `window.open` 后返回一个需等待弹窗回调、2s 轮询或 **10 分钟超时** 才 resolve 的 Promise。
  - 方案注释 `CODE_DESIGN.md:270` 假设“触发前切 AUTHORIZING”，与 `LiquidActionButton` 现有签名矛盾。
- **触发条件与影响**：
  1. 用户点击「一键授权」后，按钮持续转圈，卡片始终卡在 `PENDING` 态，永远不会进入 `AUTHORIZING` 呼吸态；
  2. 若浏览器拦截弹窗（`popupBlocked === true`），Promise 仍挂起等待 10 分钟超时才返回 `popupBlocked: true`，用户 10 分钟内看不到「弹窗被拦截？新窗口打开」与「已完成，刷新状态」按钮，直接破坏 FR-07 与 AC-06。
- **可执行修正**：
  - 拆解 `connector.oauth_start`（`mode='open'`）的同步与异步生命周期：
    1. 宿主在点击同步帧先 `window.open('about:blank', ...)` 占位（保持手势上下文，防 R-02），`await POST /authorize` 后写入 `popup.location.href`；
    2. 在宿主后台启动 `BroadcastChannel` + `postMessage` + 2s 轮询监听（不阻塞 `dispatch` 返回），并**立即 resolve** `{ status: 'PENDING', popupBlocked, state }`；
    3. `LiquidActionButton` 的 `onSuccess` 立即收到 `{ status: 'PENDING', popupBlocked }`，马上将 `ConnectorAuthCard` 切至 `AUTHORIZING` 态并在 `popupBlocked` 时高亮「弹窗被拦截？新窗口打开」；
    4. 宿主后台监听收到 `AUTHORIZED` / `DENIED` / `EXPIRED` 后，自动调用 `subscribeRun(sessionId, resumeRunId)` 或 `refreshSessionDetail(sessionId)`——借助后端 `agent-session.service.ts:97-102` 的 `mergeReplayCardStates`（或 P0-2 修复后的实时 SSE `updateDataModel`），`ConnectorAuthCard` 自动原地收敛，无需在按钮 Promise 内长时间挂起。

---

### P0-2：后端 `buildConnectorAuthCard` 与 `publishAuthCardStatus` 的 `surfaceId` 不一致且违反 `SurfaceIdSchema`

- **级别**：P0（阻断）
- **证据**：
  - 真实代码 `packages/capability-hub/src/services/runtime-bridge.service.ts:96-103`：`buildConnectorAuthCard` 使用随机 `surfaceId: IdFactory.surface()`（如 `sfc_xxx`），仅将组件 `id` 设为 `cauth_${input.authRequestId}`。
  - 真实代码 `apps/api/src/modules/capability/capability.module.ts:91-106`：`publishAuthCardStatus` 发送的 `updateDataModel` 帧使用 `surfaceId: cauth_${info.authRequestId}`。
  - 真实代码 `packages/shared/src/ids.ts:144` 与 `packages/shared/src/a2ui.ts:72`：`SurfaceIdSchema` 强制校验 `surfaceId` 必须以 `sfc_` 开头。
  - 真实代码 `packages/ui/src/ai/a2ui-renderer.tsx:106-117, 150-157`：`validateA2UIMessage` 会判定 `cauth_*` 协议校验失败并生成降级错误画布；即使通过校验，因 `surfaceId` 与随机 `sfc_xxx` 不匹配也会被静默丢弃。同时 `CODE_DESIGN.md` 中的 `ConnectorAuthCard` 未读取 `dataModel.status`。
- **触发条件与影响**：用户完成 OAuth 回调、点击「暂不授权」（`POST /cancel`）或后台任务标记过期时，后端实时推送的 `a2ui.surface` 更新帧全部失效或产生降级异常卡片。
- **可执行修正（纳入 T1 极简补丁）**：
  1. 在 `packages/capability-hub/src/services/runtime-bridge.service.ts:99` 与 `apps/api/src/modules/capability/capability.module.ts:97`（以及 `apps/job-worker/src/handlers/capability-auth-expire.handler.ts` 如存在同类拼装）统一使用确定性合法 `SurfaceId`：`` `sfc_${authRequestId}` ``（如 `sfc_cauth_xxx`，满足 `SurfaceIdSchema` 前缀与长度校验）；
  2. 在 `packages/ui/src/ai/a2ui-business-cards.tsx` 注册 `connector_auth` 时，从 `dataModel.status` 优先取值并回退 `component.props.status`，传给 `ConnectorAuthCard`。

---

### P1-1：`GET /connectors/:id/audits` 权限口径与后端不一致，执行专员打开官方/团队详情抽屉将 403

- **级别**：P1（重要）
- **证据**：
  - 方案 `TECH_DESIGN.md:176` 将 `GET /api/v1/merchant/connectors/:id/audits` 权限标为 `workspace.chat`，§2.3.2 称详情抽屉包含“折叠审计记录”，未限制角色。
  - 真实代码 `packages/capability-hub/src/services/connector.service.ts:947-952`：`listAudits` 对非 `USER` 连接器（即 `PLATFORM` 官方与 `TENANT` 团队共享）强校验 `assertPermission(ctx, 'connector.manage')`。
- **影响**：执行专员（仅有 `workspace.chat`，无 `connector.manage`）查看官方或团队连接器详情抽屉时若直接请求审计接口，会触发 403 错误（若命中全局 403 守卫还可能误跳 `/forbidden`）。
- **可执行修正**：
  - `ConnectorDetailDrawer` 仅在 `connector.ownerScope === 'USER'` 或当前用户拥有 `connector.manage` 权限时渲染并按需（展开折叠面板时懒加载）调用 `GET /connectors/:id/audits`；对无权查看团队审计的执行专员隐藏该区或展示只读提示。同步修正 `TECH_DESIGN.md` §2.1.3 权限列。

---

### P1-2：`ConnectorAuthCard` 402 算力不足降级缺本地切态，且需明确与既有 `credit_insufficient` 卡的分工

- **级别**：P1（重要）
- **证据**：
  - `TECH_DESIGN.md:152` 要求“若卡片 Props `creditInsufficient === true`（或调用 `oauth_start` 返回 HTTP 402），直接呈现算力不足态”。
  - `CODE_DESIGN.md:139-159, 253` 仅检查了 `props.creditInsufficient`，未维护本地 `localCreditInsufficient` 状态，在 `onError` 收到 402 时只写入 `errorMsg` 而未切换为「前往充值」态；且 `requiredPoints / availablePoints` 字段未在 JSX 中展示。
  - 真实代码 `packages/capability-hub/src/services/runtime-bridge.service.ts:122-136` 与 `packages/ui/src/ai/a2ui-business-cards.tsx:218-247` 已存在专用的 `credit_insufficient` 业务卡用于工具调用前 402 预检。
- **可执行修正**：
  - 在方案中明确：工具调用前 402 预检继续复用既有 `credit_insufficient` 卡（无需重复造轮子）；`ConnectorAuthCard` 的 402 态作为兜底，在 `onError` 命中 HTTP 402 / `BILLING_INSUFFICIENT_CREDITS` 时切换 `localCreditInsufficient = true`，并在正文中渲染 `availablePoints / requiredPoints`（若存在）与 `COPY-09` 文案。

---

### P1-3：工作台连接器范围胶囊缺少 `IntentComposerShell` 变更登记，且任务表存在两处文件路径笔误

- **级别**：P1（重要）
- **证据**：
  - `TECH_DESIGN.md:243` 要求 `connectorMode === 'CUSTOM'` 时在 `WorkbenchComposer` 输入区上方注入紧凑范围胶囊。
  - 真实代码 `packages/ui/src/ai/workbench-primitives.tsx:299`：`IntentComposerShellProps['capsules']` 的 `kind` 联合类型仅支持 `'skill' | 'file'`；`WorkbenchComposer.tsx:181-194` 未暴露外部胶囊插槽或连接器胶囊 props。
  - 文件路径核对：`packages/ui/src/index.tsx` 在 T2 误写为 `packages/ui/src/index.ts`；`apps/web-merchant/src/pages/WorkbenchPage.tsx` 在 T5 误写为 `apps/web-merchant/src/pages/workbench/WorkbenchPage.tsx`。
- **可执行修正**：
  - 在 T5 显式加入 `packages/ui/src/ai/workbench-primitives.tsx` 修改（扩展 `capsules[].kind` 支持 `'connector'`）与 `WorkbenchComposerProps` 扩展；修正 T2 与 T5 中的真实文件路径。

---

### P1-4：自定义连接器 3 步向导缺少 `slug` 自动生成与「暂存为草稿」落库契约说明

- **级别**：P1（重要）
- **证据**：
  - 真实代码 `apps/api/src/modules/capability/merchant-capability.routes.ts:41-55`：`CreateMerchantConnectorSchema` 必填 `slug: ConnectorSlugSchema`（`/^[a-z0-9_]{2,24}$/`），且**不接受 `status` 字段**（创建后默认 `ACTIVE`）。
  - `TECH_DESIGN.md:234` 要求步骤 3 支持“通过启用或暂存草稿”，且面向商家隐藏底层标识，但未说明 `slug` 如何自动生成以及「暂存草稿」如何落库；另 PRD 枚举表将 `connector.status` 写为 `ACTIVE / DRAFT / DISABLED`，而真实代码为 `ACTIVE / DISABLED / SUSPENDED_BY_PLATFORM`。
- **可执行修正**：
  - 在 §2.3.2 明确：向导新建时自动生成合规 `slug`（如 `custom_${Date.now().toString(36)}`）；步骤 3「暂存草稿」采用先 `POST /connectors`（必要时 `skipDiscovery: true`）再 `PATCH /connectors/:id { status: 'DISABLED' }`（或停用 installation）；以真实后端枚举为准，在 `CONNECTOR_STATUS_LABELS` 中将 `DISABLED` 展示为「已停用 / 草稿」。

---

### P2-1：`oauth-popup.ts` 需明确双端独立实现，避免跨 `apps/*` 引用

- **级别**：P2（建议）
- **证据**：`TECH_DESIGN.md:250` 写“公共弹窗协调器（`apps/web-merchant/src/pages/agents/oauth-popup.ts` 与管理端轻量复用）”，而项目宪章 `AGENTS.md` 铁律 #1 禁止 `apps/*` 间直接互引。
- **建议**：管理端 OAuth 场景不涉及 `authRequestId` 2s 轮询，建议双端各自维护轻量实现（或将纯类型定义放在 `@lingshu/shared`，弹窗逻辑各自独立），在方案中明确不跨 app 导入。

---

### P2-2：双端 OAuth 回调页位于 `AppShell` 外，需自行处理登录态加载与未登录重定向

- **级别**：P2（建议）
- **证据**：`apps/web-merchant/src/layout/MerchantAppShell.tsx:97-106` 负责全局未登录跳 `/login?redirect=...`。`TECH_DESIGN.md:257` 将回调页置于 `MerchantAppShell` 之外，若直接挂载发请求，可能在 Session 尚未 hydrate 或未登录时误触 401。
- **建议**：在 T3 明确双端回调页内部消费 `useMerchantSession()` / `useAdminSession()`：仅 `status === 'authenticated'` 时调用单次换票；`status === 'unauthenticated'` 时携带完整 `${pathname}${search}` 跳转登录页。

---

### P2-3：`ConnectorAuthCard` 的 `DENIED` 态复用 `LiquidSurfaceFrame state="converged"` 会显示绿色对勾

- **级别**：P2（建议）
- **证据**：`packages/ui/src/ai/liquid-action-button.tsx:185` 中 `converged` 态固定渲染 `<CheckCircle2 className="h-4 w-4 shrink-0 text-success" />`。`CODE_DESIGN.md:172-178` 将 `DENIED`（已取消）也设为 `state="converged"`，会造成“已取消授权请求”带绿色成功勾的语义反差。
- **建议**：为 `LiquidSurfaceFrame` 增补可选 `convergedTone?: 'success' | 'neutral'`（默认 `'success'` 向后兼容），`DENIED` 态传入 `'neutral'` 渲染灰色图标。

---

## 4. 决策取舍与减法核查

- **初评发现已全部闭环**：P0-1、P0-2、P1-1 ~ P1-4、P2-1 ~ P2-3 均已在 `TECH_DESIGN.md`、`CODE_DESIGN.md` 与 `TECH_DESIGN.html` 落地并通过复评核验。
- **保持现状（无需额外建设）**：
  - 零新增数据库表与迁移 SQL、零新增第三方 npm 依赖；
  - 管理端 720px 沙箱采用轻量递归表单 + JSON 降级（不引 `rjsf`）；
  - 商家端 `⌘K` 复用已有 `CommandPalette` 做导航与 Tab 快捷跳转（不建后端全局搜索）；
  - 管理端 R-03 对 `admin.pricing.manage` 403 的手动输入降级策略合理可行。
- **业务测试计划缺口回传**：
  - Feature 968 尚未建立 `test/TEST_PLAN.md`。本次涉及跨弹窗 OAuth 回调与 2s 轮询闭环、`connector_auth` 7 态状态机、老板/店长 vs 执行专员权限隔离、管理端 720px 沙箱试跑与多视口（1000/1280/1440/1920）布局验收，建议在修改并复评通过技术方案后，安排 `my-create-test-plan` 补齐对应 `AC-01` ~ `AC-10` 的端到端与 UI 业务验收用例。

---

## 5. UI 门禁专项核查（`lingshu-ui-ux` v4）

| 检查项 | 核查结果 | 说明 |
|---|---|---|
| 零紫色 & 三层 Token（U1–U4） | 通过 | 方案未引入任何紫粉系色值、十六进制或业务层视觉类，明确业务层仅写布局类 |
| 禁裸用原生表单/按钮控件 | 通过 | 表单、弹窗、抽屉、Popover、Accordion、CommandPalette 均复用 `@lingshu/ui` |
| 画廊登记（U5） | 通过 | 已规划将 `ConnectorAuthCard` 登记至 `apps/web-admin/src/gallery/registry.ts` 与 `GalleryPage.tsx` |
| 工作台零抽屉（U7）& 业务卡零网络（U8） | 通过 | 工作台快选走 Popover、自定义向导在 `/agents` 走居中 Modal、授权卡严格收口 `DIRECT_API` 零 `fetch`/`window.open` |
| 人类可读名称为主（禁裸 ID） | 通过 | 列表与详情以中文名为主展示，ID 仅作次行等宽辅助；需注意实现时确保 P1-4 的 `slug` 与 `skillCode` 不暴露给商家 |
| `web-design-guidelines` 离线审计规划 | 通过 | T7 已明确纳入离线逐行审计与 P0/P1 清零门禁 |
