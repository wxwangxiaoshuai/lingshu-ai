# 968 专家·技能·连接器双端工作台与对话流原位授权 UI 技术方案

> Feature：968-capability-connectors-and-skills-ui | 有效需求来源：[PRD.md](../spec/PRD.md) | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main@32e2e42` | 状态：待评审

[返回需求简报](../BRIEF.md) · [产品规格 PRD](../spec/PRD.md) · [静态高保真原型](../spec/prototype/index.html) · [代码设计附录](CODE_DESIGN.md)

## 需求依据与验收

本方案严格承接 [PRD.md](../spec/PRD.md) 的全部功能需求（`FR-01` ~ `FR-10`、`FR-CHG-01` ~ `FR-CHG-03`）、业务与非功能规则（`BR-01` ~ `BR-08`、`NFR-01` ~ `NFR-04`）及 10 条验收标准（`AC-01` ~ `AC-10`）。PRD 已为唯一需求维护源，所有 Stage 0 UX/UI 决策均已定稿，无遗留待确认项。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **MVP 与最大复用优先**：Feature 969（`@lingshu/capability-hub` 与双端 `/connectors` 后端路由）、Feature 972 + 971（多会话工作台、`WorkbenchComposer`、`LiquidSurfaceFrame`、`a2ui-actions` 五类动作底座）与 Feature 985（计费计量目录 API）均已落地。本次**零新增数据库表、零迁移 SQL、零新增第三方 npm 依赖**，仅补齐 1 个后端轻量接口（授权请求取消终态）、统一 `connector_auth` 实时帧 `surfaceId` 为合法的 `sfc_${authRequestId}` 并对齐 OAuth 回调页地址，核心交付聚焦双端 UI、`@lingshu/ui` 业务卡沉淀与共享契约增量。
2. **严格遵守 `lingshu-ui-ux` v4 与工程门禁**：
   - 唯一 Token 真源 `packages/ui/src/tokens.css`，彻底零紫色，业务层 `apps/*` 只写布局类（门禁 U1–U4），严禁裸用原生 `<button>` / `<input>` / `<select>` / `<option>` / `<textarea>`；
   - 新增 `@lingshu/ui` 组件 `ConnectorAuthCard` 登记管理端画廊 `apps/web-admin/src/gallery/registry.ts`（门禁 U5）；
   - 工作台对话流严禁唤起 `Drawer`（门禁 U7），`packages/ui/src/ai/**` 严禁出现 `fetch` / `apiClient` / `window.open` / `window.location`（门禁 U8）；
   - 全部业务对象主展示人类可读中文名，内部 ID 仅作次行等宽小字辅助；所有新增/修改 UI 文件在实现阶段必须执行 `web-design-guidelines` 离线逐行审计并清零 P0/P1。
3. **范围边界**：
   - **必做**：商家端 `/agents`「数字员工」三 Tab 工作台与 `⌘K` 快捷跳转、3 步自定义连接器居中弹窗向导、双端同域 OAuth 2.1 回调页与父窗通信/轮询闭环、工作台左下角连接器快选 Popover、`connector_auth` A2UI 原位授权卡、管理端 `/connectors` 官方连接器运营台 + 720px 沙箱试跑抽屉 + 平台/行业 Skill 2.0 联动配置。
   - **不做**：数字员工 Prompt 多版本灰度与会话回放观测台（独立 Feature）、Electron 桌面端本地外跳壳层改造（本期仅保证 Web 2s 轮询契约兼容）、反向标准 MCP Server 暴露。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph Shared["packages/shared（SSOT 契约增量）"]
        S1["a2ui-actions.ts\n新增 3 个 DIRECT_API 白名单键"]
        S2["a2ui-catalog.ts\nconnector_auth 补充可选 402/归属字段"]
        S3["capability.ts\n新增人话中文标签映射常量"]
    end

    subgraph UI["packages/ui/src/ai（零副作用封闭组件）"]
        U1["ConnectorAuthCard\n基于 LiquidSurfaceFrame + LiquidActionButton\n7 态单卡 · 零 fetch / 零 window.open"]
        U2["a2ui-business-cards.tsx\n注册 connector_auth 业务卡"]
    end

    subgraph Merchant["apps/web-merchant（商家端）"]
        M1["/agents 三 Tab 工作台\n数字员工 · 技能库 · 连接器"]
        M2["CustomConnectorWizardModal\n居中 Modal 3 步向导"]
        M3["/workbench 快选 Popover\n+ Host OAuth 弹窗/轮询/SSE 续跑"]
        M4["/connectors/oauth/callback\n同域回调页（BroadcastChannel + postMessage）"]
    end

    subgraph Admin["apps/web-admin（管理端）"]
        A1["/connectors 双 Tab 运营台\n官方连接器 · 平台与行业技能"]
        A2["ConnectorSandboxDrawer\n720px 左右双栏沙箱试跑"]
        A3["/connectors/oauth/callback\n管理端同域回调页"]
        A4["gallery/registry.ts\n登记 ConnectorAuthCard（U5）"]
    end

    subgraph API["apps/api + capability-hub + job-worker（极简补丁）"]
        B1["复用 969/972/985 全部既有路由"]
        B2["新增 POST /connectors/auth-requests/:id/cancel"]
        B3["统一 surfaceId=sfc_{authRequestId} + 对齐回调路由"]
    end

    Shared --> UI
    Shared --> Merchant
    Shared --> Admin
    UI --> Merchant
    UI --> Admin
    Merchant --> API
    Admin --> API
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
|---|---|---|---|---|
| **D-01：`connector_auth` 动作收口与非阻塞弹窗托管** | 在 `A2UI_DIRECT_API_KEYS` 登记 `connector.oauth_start` / `connector.complete_key` / `connector.auth_cancel`，由宿主 `useWorkbenchController` 统一托管受控弹窗、后台双通道/轮询监听与 `resumeRunId` SSE 续订。`connector.oauth_start(mode='open')` 在同步帧占位弹窗、拿到 `authorizeUrl` 并启动后台监听后**立即 resolve** `{ status: 'PENDING', popupBlocked, state }`，不阻塞 `LiquidActionButton` 的 `busy` 态，避免卡片卡死 `PENDING` 与弹窗拦截延迟暴露。 | 备选：在 `dispatch` Promise 内挂起直至回调/10 分钟超时。拒绝理由：与 `LiquidActionButton` 的 `busy` 锁定冲突，导致无法即时切换 `AUTHORIZING` 态与拦截兜底。 | 已确认（对齐 BR-04、FR-07） | [§2.1.2](#212-数据流设计) / [CODE_DESIGN.md](CODE_DESIGN.md#2-connectorauthcard-状态机骨架) |
| **D-02：OAuth 2.1 同域回调链路** | 将外部 OAuth `redirect_uri` 指向前端 SPA 同域路由 `/connectors/oauth/callback`（而非直指后端 JSON API），页面先等待 `useMerchantSession`/`useAdminSession` 就绪（未登录自动带 `redirect` 跳 `/login`），登录态就绪后带 `ls_sid` 单次调后端 `GET /api/v1/{merchant\|admin}/connectors/oauth/callback` 换票，再通过 `BroadcastChannel` + `window.opener.postMessage` 双通道通知父窗，父窗辅以 2s 轮询兜底。 | 代价：需确保部署层将前端与 `/api/v1/*` 置于同源（现有 Vite proxy / Nginx 同域架构已满足），并更新 `capability.module.ts` 开发默认值；双端弹窗逻辑各自独立，仅共享纯类型契约（严禁跨 `apps/*` 互引）。 | 已确认（对齐 FR-05、BR-05） | [§2.2](#22-配置变更) / [§2.3.4](#234-双端同域-oauth-回调页与弹窗轮询协调器) |
| **D-03：授权取消终态与 `surfaceId` 协议统一** | ① 在 `OAuth21Service` 补充 `cancelAuthRequest` 并注册 `POST /connectors/auth-requests/:authRequestId/cancel`，原子落库 `DENIED` 防止刷新复活；② 将 `buildConnectorAuthCard`（`runtime-bridge.service.ts`）、`publishAuthCardStatus`（`capability.module.ts`）与过期扫表任务（`capability-auth-expire.handler.ts`）的 `surfaceId` 统一为确定性合法 `SurfaceId`：`` `sfc_${authRequestId}` ``（满足 `SurfaceIdSchema` 的 `sfc_` 前缀校验），并在 `a2ui-business-cards.tsx` 优先读取 `dataModel.status`。 | 备选：仅靠前端轮询刷新会话、不修后端 `publishAuthCardStatus`。拒绝理由：后端推送的 `cauth_*` 帧会触发 `validateA2UIMessage` 校验失败并渲染降级错误卡片。 | 已确认（对齐 FR-07、BR-05） | [§2.1.3](#213-接口设计) / [CODE_DESIGN.md](CODE_DESIGN.md#4-后端极简补丁授权取消surfaceid-统一与回调默认地址) |
| **D-04：连接器快选与 `selectedConnectorIds` 语义** | 工作台草稿维护 `connectorMode: 'AUTO' \| 'CUSTOM'`。默认 `'AUTO'` 时请求不传 `selectedConnectorIds`（后端自动发现全部已启用且已授权连接器）；仅用户显式固定或屏蔽连接器时切 `'CUSTOM'` 并传勾选后的 ID 列表，同时在输入框上方展示轻胶囊。 | 代价：若用户将全部已连接项均屏蔽，传 `selectedConnectorIds: []` 明确告知本轮不挂载任何外部连接器。 | 已确认（对齐 FR-06、AC-05） | [§2.3.3](#233-工作台连接器快选与-connector_auth-原位授权闭环) |
| **D-05：商家端 `⌘K` 命令栏最小实现** | 在 `MerchantAppShell` 将现有 `onSearchTrigger` 占位 Toast 替换为 `@lingshu/ui` 已有 `CommandPalette`，仅注册主导航与「数字员工 / 技能库 / 连接器」Tab 快捷跳转，满足 `FR-CHG-01` 且零引入后端全文搜索复杂度。 | 备选：构建跨实体后端全局搜索。拒绝理由：超出 968 范围，违反 MVP 原则。 | 已确认（对齐 FR-CHG-01） | [§2.3.2](#232-商家端-agents数字员工三-tab-工作台与自定义向导) |
| **D-06：前端通用 Schema 表单生成器** | 在管理端沙箱抽屉实现轻量递归表单渲染器（仅支持 JSON Schema 常用 `string` / `number` / `integer` / `boolean` / `enum` / `array<string>`），复杂嵌套对象自动降级为 `Textarea` JSON 编辑并附「JSON 精调模式」整体切换。 | 备选：引入 `rjsf` 等重型表单库。拒绝理由：违反克制依赖原则，且 969 工具入参大多为扁平字段。 | 已确认（对齐 FR-09） | [§2.3.5](#235-管理端-connectors-运营台与-720px-沙箱试跑抽屉) |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

本次**无数据库 Schema 变更**，完全复用 969 已落地的 `connectors`、`connector_installations`、`connector_credentials`、`connector_auth_requests`、`connector_audits` 与 `agent_skills` 表。

仅在 `@lingshu/shared` 做三处向后兼容的契约增量：

1. **`packages/shared/src/a2ui-actions.ts`**：扩展白名单直调键
   ```ts
   export const A2UI_DIRECT_API_KEYS = [
     'compliance.rewrite',
     'compliance.check',
     'connector.oauth_start',
     'connector.complete_key',
     'connector.auth_cancel',
   ] as const;
   ```
2. **`packages/shared/src/a2ui-catalog.ts`**：`connector_auth` Props 增补可选降级字段（保留 `.strict()`，所有新增字段 `.optional()` 以兼容既有历史快照）：
   - `authScope?: 'TENANT_SHARED' | 'USER_PERSONAL'`（区分团队共享缺密钥 vs 个人账号授权文案）
   - `creditInsufficient?: boolean`、`requiredPoints?: number`、`availablePoints?: number`（402 算力不足最前置拦截，BR-06）
   - `resumeRunId?: string`（便于卡片完成态展示与回放审计）
3. **`packages/shared/src/capability.ts`**：新增人话中文显示名常量表（对齐真实后端枚举，禁止在各页面重复硬编码）及 OAuth 跨窗消息纯类型契约（`OAUTH_BROADCAST_CHANNEL`、`OAuthCallbackMessage`，供双端独立弹窗模块共享类型，不跨 `apps/*` 互引）：
   - `CONNECTOR_OWNER_SCOPE_LABELS`（`PLATFORM` → `官方内置`，`TENANT` → `团队共享`，`USER` → `仅我可用`）
   - `CONNECTOR_AUTH_SCOPE_LABELS`（`NONE` → `无需授权`，`PLATFORM_SHARED` → `平台托管授权`，`TENANT_SHARED` → `全店共享授权`，`USER_PERSONAL` → `个人账号授权`）
   - `CONNECTOR_TRANSPORT_LABELS`（`NATIVE` → `内置能力`，`MCP_STREAMABLE_HTTP` / `MCP_SSE` → `标准 MCP`，`HTTP_BRIDGE` → `HTTP 接口桥接`，`DESKTOP_BRIDGE` → `桌面端桥接`）
   - `CONNECTOR_STATUS_LABELS`（`ACTIVE` → `已启用`，`DISABLED` → `已停用 / 草稿`，`SUSPENDED_BY_PLATFORM` → `平台维护中`）
   - `CONNECTOR_HITL_LABELS`（`L1_AUTO` → `自动执行`，`L2_INLINE_CONFIRM` → `执行前需确认`，`L3_STRONG_APPROVAL` → `强审批（不可降级）`）

#### 2.1.2 数据流设计

**核心主链路：对话流 `connector_auth` 原位授权与无感续跑（含拦截/失败兜底）**

```mermaid
sequenceDiagram
    autonumber
    participant Card as ConnectorAuthCard<br/>(packages/ui · 零网络)
    participant Host as useWorkbenchController<br/>(DirectApiHandler + OAuth协调器)
    participant API as apps/api<br/>(/connectors/*)
    participant Popup as 外部 OAuth 授权页<br/>→ 同域 /connectors/oauth/callback

    Card->>Host: dispatch(DIRECT_API: connector.oauth_start, mode='open')
    Note over Host: 同步帧先 window.open('about:blank') 占位（防 R-02）
    Host->>API: POST /connectors/:id/oauth/authorize { authRequestId, extraScopes }
    API-->>Host: { authorizeUrl, state }
    Host->>Popup: popup.location.href = authorizeUrl（未拦截时）
    Host-->>Card: 立即 resolve { status: 'PENDING', popupBlocked, state }
    Note over Card: onSuccess 立即切入「授权中」温和呼吸态<br/>popupBlocked 时即时高亮「弹窗被拦截，新窗口打开」与「已完成，刷新状态」
    par 宿主后台实时监听（BroadcastChannel + postMessage，不阻塞按钮）
        Popup->>API: GET /api/v1/merchant/connectors/oauth/callback?state&code
        API-->>Popup: { status: 'AUTHORIZED', resumeRunId }
        Popup-->>Host: BroadcastChannel('lingshu_oauth_callback') + opener.postMessage
    and 宿主后台兜底轮询（2s，上限 10 分钟或会话卸载自动清理）
        loop 每 2 秒（直至终态）
            Host->>API: GET /connectors/auth-requests?limit=20
            API-->>Host: 命中 authRequestId.status !== 'PENDING'
        end
    end
    Note over Host,API: 后端同步推送 a2ui.surface(surfaceId=sfc_{authRequestId}, /status=AUTHORIZED)
    alt resumeRunId 存在
        Host->>API: subscribeRun(sessionId, resumeRunId) 接管 SSE 续跑
    else 无 resumeRunId
        Host->>API: refreshSessionDetail(sessionId)（mergeReplayCardStates）
    end
    Note over Card: 消费 dataModel.status / 回放态，原地收敛为单行绿标（converged 态）
```

**关键失败与边界流转**：
- **402 算力不足最前置与分工（BR-06）**：工具调用前的 402 逾额预检继续复用既有 `credit_insufficient` 业务卡（`runtime-bridge.service.ts` + `a2ui-business-cards.tsx`，不重复造轮子）。`ConnectorAuthCard` 的 402 态作为双保险兜底：当 Props `creditInsufficient === true` 或点击授权/补齐密钥时 `onError` 命中 HTTP 402 / `BILLING_INSUFFICIENT_CREDITS`，立即切换本地 `localCreditInsufficient = true`，直接呈现算力不足态（展示 `COPY-09`、可选 `availablePoints / requiredPoints` 等宽数字与 `INSPECT_NAV` 跳转 `/settings/billing`），严禁打开 OAuth 弹窗。
- **弹窗被浏览器拦截**：`window.open('about:blank', ...)` 返回 `null` 时，宿主仍启动后台双通道/轮询监听并**立即 resolve** `{ status: 'PENDING', popupBlocked: true, state }`，卡片即时切入「授权中」态并高亮「弹窗被拦截，新窗口打开」（重新触发 `connector.oauth_start` `mode='open'`）与「已完成，刷新状态」（触发 `mode='poll_once'`），零等待死锁。
- **API Key 原位补齐**：有权限用户提交 `connector.complete_key` → 宿主依次调用 `PUT /connectors/:id/credentials`（仅提交明文一次，零落盘）→ `POST /connectors/auth-requests/:authRequestId/complete-key` → 拿到 `resumeRunId` 自动续订 SSE 并收敛卡片；无权限用户仅展示 `LOCAL_UI` `copy` 按钮复制提醒发给老板/店长。
- **24h 过期、SSE 实时更新与刷新回放**：`a2ui-business-cards.tsx` 渲染 `connector_auth` 时优先读取 `dataModel.status`（承接后端 `surfaceId = sfc_${authRequestId}` 的实时 `updateDataModel` 帧），回退 `component.props.status`，再与 `new Date(expiresAt) <= Date.now()` 及本地态合并判定终态。`AUTHORIZED` 渲染绿色收敛单行；`DENIED` 渲染中性灰色已取消单行（`convergedTone="neutral"`，不展示绿色成功对勾）；`EXPIRED` 渲染已过期终态并提供「重新发起授权」（触发 `AGENT_CONTINUE`）。

#### 2.1.3 接口设计

**1. 复用既有后端接口（零修改）**

| 端 | 方法与路径 | 用途 | 权限 |
|---|---|---|---|
| 商家端 | `GET /api/v1/merchant/agent/presets` | 数字员工 Tab 列表 | `workspace.chat` |
| 商家端 | `GET/POST/PATCH/DELETE /api/v1/merchant/agent/skills(/:id)` | 技能库 Tab 读写 | 读 `workspace.chat` / 写 `agent.config.manage` |
| 商家端 | `GET/POST /api/v1/merchant/connectors` | 连接器列表与自定义创建 | `workspace.chat`（`TENANT` 需 `connector.manage`） |
| 商家端 | `POST /api/v1/merchant/connectors/parse-http` | 3 步向导解析 cURL / OpenAPI | `workspace.chat` |
| 商家端 | `GET/PATCH/DELETE /api/v1/merchant/connectors/:id` | 连接器详情/更新/删除 | 同归属权限 |
| 商家端 | `POST /api/v1/merchant/connectors/:id/sync` | 同步工具目录 | 同归属权限 |
| 商家端 | `PATCH /api/v1/merchant/connectors/:id/installation` | 启停与单工具 HITL/开关覆写 | `connector.manage`（`USER` 私有本人可改） |
| 商家端 | `PUT/DELETE /api/v1/merchant/connectors/:id/credentials` | 静态凭证配置/断开 | 同凭证作用域权限 |
| 商家端 | `POST /api/v1/merchant/connectors/:id/oauth/authorize` | 获取 OAuth 2.1 授权链接 | 同凭证作用域权限 |
| 商家端 | `GET /api/v1/merchant/connectors/oauth/callback` | 同域回调页换票 | `workspace.chat` + 强校验 `ls_sid` 发起人 |
| 商家端 | `GET /api/v1/merchant/connectors/auth-requests` | 2s 轮询授权请求状态 | `workspace.chat` |
| 商家端 | `POST /api/v1/merchant/connectors/auth-requests/:authRequestId/complete-key` | API Key 补齐后续跑 | `workspace.chat` |
| 商家端 | `POST /api/v1/merchant/connectors/:id/sandbox-run` | 向导步骤 3 & 详情抽屉连通测试 | `workspace.chat` |
| 商家端 | `GET /api/v1/merchant/connectors/:id/audits` | 详情抽屉最近调用审计（懒加载） | `USER` 私有 `workspace.chat`；`PLATFORM`/`TENANT` 强校验 `connector.manage` |
| 商家端 | `POST /api/v1/merchant/agent/sessions/:sessionId/messages` | 透传 `selectedConnectorIds` | `workspace.chat` |
| 管理端 | `GET/POST/PATCH/DELETE /api/v1/admin/connectors(/:id)` | 官方连接器 CRUD 与紧急下线 | `admin.agent.read` / `admin.agent.manage` |
| 管理端 | `POST /api/v1/admin/connectors/:id/sync` | 同步官方工具目录 | `admin.agent.manage` |
| 管理端 | `PUT/DELETE /api/v1/admin/connectors/:id/credentials` | `PLATFORM_SHARED` 凭证管理 | `admin.agent.manage` |
| 管理端 | `POST /api/v1/admin/connectors/:id/oauth/authorize` & `GET .../oauth/callback` | 官方连接器 OAuth 授权 | `admin.agent.manage` |
| 管理端 | `POST /api/v1/admin/connectors/:id/sandbox-run` | 720px 沙箱试跑 | `admin.agent.manage` |
| 管理端 | `GET/POST/PATCH/DELETE /api/v1/admin/agent/skills(/:id)` | 平台/行业 Skill 2.0 管理 | `admin.agent.read` / `admin.agent.manage` |
| 管理端 | `GET /api/v1/admin/pricing/meters` | 985 `meterKey` 下拉选项 | `admin.pricing.manage`（注：需确认运营角色权限，见风险评估 R-03） |

**2. 新增后端极简接口与协议对齐补丁**

- **新增路由 `POST /api/v1/merchant/connectors/auth-requests/:authRequestId/cancel`**：
  - 权限：`workspace.chat`（校验请求记录归属当前 `tenantId` + `userId`）；
  - 行为：调用 `oauth21Service.cancelAuthRequest(ctx, authRequestId)`，原子将 `PENDING` 更新为 `DENIED`（若已非 `PENDING` 则幂等返回当前终态），并触发 `publishAuthCardStatus` 通知前端；
  - 返回：`200 { status: 'DENIED' | AuthSuspendStatus }`。
- **统一 `connector_auth` 实时帧 `surfaceId`**：
  - `packages/capability-hub/src/services/runtime-bridge.service.ts`（`buildConnectorAuthCard`）、`apps/api/src/modules/capability/capability.module.ts`（`publishAuthCardStatus`）与 `apps/job-worker/src/handlers/capability-auth-expire.handler.ts`（24h 过期扫表推送）三处统一使用确定性合法 `SurfaceId`：`` `sfc_${authRequestId}` ``（满足 `SurfaceIdSchema` `sfc_` 前缀校验，确保 `updateDataModel` 帧能准确命中原画布）。

**3. `DirectApiActionKey` 宿主协议（`useWorkbenchController`）**

| `handlerKey` | 入参 `payload` | 返回值 | 宿主副作用 |
|---|---|---|---|
| `connector.oauth_start` | `{ connectorId, authRequestId?, extraScopes?, mode?: 'open' \| 'poll_once' }` | `mode='open'`：**立即返回** `{ status: 'PENDING', popupBlocked: boolean, state: string }`；`mode='poll_once'`：返回 `{ status: 'PENDING' \| 'AUTHORIZED' \| 'DENIED' \| 'EXPIRED', resumeRunId?: string \| null }` | `mode='open'` 同步帧占空白弹窗 → `POST /authorize` → 写入 `popup.location.href` → 启动**非阻塞**后台监听（`BroadcastChannel` + `postMessage` + 2s 轮询，按 `authRequestId` 去重与卸载清理）；后台收到终态自动接管 `subscribeRun(sessionId, resumeRunId)` 或 `refreshSessionDetail(sessionId)` |
| `connector.complete_key` | `{ connectorId, authRequestId, authType: 'API_KEY' \| 'BEARER' \| 'BASIC', secret: { apiKey?, bearerToken?, username?, password? } }` | `{ status: 'AUTHORIZED', resumeRunId?: string \| null }` | 调 `PUT /credentials` → `POST /complete-key` → 接管 `subscribeRun`（明文用完即弃，不落状态/日志） |
| `connector.auth_cancel` | `{ authRequestId }` | `{ status: 'DENIED' }` | 调 `POST /connectors/auth-requests/:authRequestId/cancel` 并清理该 `authRequestId` 的后台监听 |

### 2.2 配置变更

| 配置项 | 当前用途与来源 | 默认值/缺失行为 | 生效时机 |
|---|---|---|---|
| `CAPABILITY_OAUTH_MERCHANT_CALLBACK_URL` | `apps/api/src/modules/capability/capability.module.ts`；商家端 OAuth 2.1 `redirect_uri` | 由 `http://localhost:3000/api/v1/merchant/connectors/oauth/callback` 修正为 `http://localhost:5173/connectors/oauth/callback`（生产配为商家端域名 `https://<merchant-host>/connectors/oauth/callback`） | API 进程启动时读取 |
| `CAPABILITY_OAUTH_ADMIN_CALLBACK_URL` | `apps/api/src/modules/capability/capability.module.ts`；管理端 OAuth 2.1 `redirect_uri` | 由 `http://localhost:3001/api/v1/admin/connectors/oauth/callback` 修正为 `http://localhost:5174/connectors/oauth/callback`（生产配为管理端域名 `https://<admin-host>/connectors/oauth/callback`） | API 进程启动时读取 |

### 2.3 分模块详细设计

#### 2.3.1 `packages/ui`：`ConnectorAuthCard` 与业务卡注册

- **落位**：`packages/ui/src/ai/connector-auth-card.tsx`（单文件 ≤ 280 行），在 `packages/ui/src/ai/a2ui-business-cards.tsx` 注册 `'connector_auth'`（`allowedActionKinds: ['DIRECT_API', 'INSPECT_NAV', 'LOCAL_UI', 'AGENT_CONTINUE']`，并优先从 `dataModel.status` 读取实时状态、回退 `component.props.status`），经 `packages/ui/src/index.tsx` 导出，并登记至 `apps/web-admin/src/gallery/registry.ts` 与 `GalleryPage.tsx` 状态矩阵样张（门禁 U5）。同步为 `packages/ui/src/ai/liquid-action-button.tsx` 的 `LiquidSurfaceFrame` 增补可选 `convergedTone?: 'success' | 'neutral'`（默认 `'success'` 向后兼容，`'neutral'` 渲染灰色中性图标，避免取消态误显绿色对勾）。
- **状态机与 7 种形态**（严格基于 `LiquidSurfaceFrame` + `LiquidActionButton`，满足 U7/U8）：
  1. `creditInsufficient || localCreditInsufficient`（402 最前置拦截 & 点击 402 兜底）：标题带橙色「算力不足」徽标，正文展示 `COPY-09` 及等宽 `availablePoints / requiredPoints`（若存在），底部唯一蓝主按钮 `INSPECT_NAV` 跳转 `/settings/billing`；
  2. `PENDING` + OAuth / Step-Up：顶部显示连接器名称与 `个人账号授权`/`增量权限申请` 胶囊，正文展示业务原因与中文权限清单（超过 3 条折叠展开），底部次按钮「暂不授权」（`DIRECT_API: connector.auth_cancel`）+ 蓝主按钮「一键授权」（`DIRECT_API: connector.oauth_start` `mode='open'`，`onSuccess` 立即切 `AUTHORIZING` 并记录 `popupBlocked`）；
  3. `PENDING` + `API_KEY_REQUIRED` + `canConfigureInPlace: true`：卡片内原位展开 `PasswordInput`（或 `TextInput` 组合），底部次按钮「暂不授权」+ 蓝主按钮「保存并继续」（`DIRECT_API: connector.complete_key`）；
  4. `PENDING` + `API_KEY_REQUIRED` + `canConfigureInPlace: false`：正文展示 `COPY-08`，底部提供 `LOCAL_UI(op='copy')`「复制提醒」按钮（自动切 `✓ 已复制`）；
  5. `AUTHORIZING`（客户端等待态）：点击「一键授权」立即切入温和呼吸提示 `COPY-06`（`aria-live="polite"`），内联「弹窗被拦截，新窗口打开 / 重新打开授权页」（`mode='open'`）与「已完成，刷新状态」（`mode='poll_once'`）；宿主后台监听或 SSE `updateDataModel` 推送终态后自动收敛；
  6. `AUTHORIZED`（收敛态）：`LiquidSurfaceFrame state="converged"`（默认 `convergedTone="success"`）渲染单行绿标 `COPY-07`；
  7. `DENIED` / `EXPIRED`（终态）：`DENIED` 传 `state="converged" convergedTone="neutral"` 呈灰色中性已取消单行态；`EXPIRED` 展示 `COPY-10` 并提供「重新发起授权」（`AGENT_CONTINUE`）。
- **安全与无障碍**：凭证输入框使用 `PasswordInput` + `autoComplete="off"`，提交成功后立即清空组件本地 `secret` state；不写 `localStorage`、不打日志（NFR-03）。

#### 2.3.2 商家端 `/agents`「数字员工」三 Tab 工作台与自定义向导

- **路由与导航变更（FR-CHG-01）**：
  - `apps/web-merchant/src/router/routes.tsx`：`agents` 路由 `label` 改为 `'数字员工'`；
  - `apps/web-merchant/src/layout/MerchantAppShell.tsx`：挂载 `CommandPalette`（支持 `⌘K` / 顶部搜索框唤起），快捷条目含「数字员工（`/agents?tab=agents`）」「技能库（`/agents?tab=skills`）」「连接器（`/agents?tab=connectors`）」及各一级菜单；
  - `apps/web-merchant/src/App.tsx`：`/agents` 指向 `AgentsWorkspacePage`。
- **目录结构（`apps/web-merchant/src/pages/agents/`，每文件 ≤ 300 行）**：
  - `AgentsWorkspacePage.tsx`：`PageContainer` + URL 查询参数同步的 `Tabs`（`agents` / `skills` / `connectors`）+ 右上角动态操作按钮。
  - `AgentsPresetsTab.tsx`（FR-01）：拉取 `GET /agent/presets`、技能与连接器摘要，3 列响应式网格（`grid-cols-1 md:grid-cols-2 xl:grid-cols-3`）展示数字员工中文名、职责、关联技能数与已连外部系统胶囊；点击「找 TA 干活」跳转 `/workbench?agentCode={code}`。
  - `SkillsLibraryTab.tsx` + `TenantSkillDrawer.tsx`（FR-02）：`SegmentedControl`（全部 / 官方与行业 / 门店自建）+ 搜索框；3 列卡片网格展示技能中文名、触发场景、来源胶囊与关联连接器状态微标（未授权高亮「缺连接器」）；老板/店长（`agent.config.manage`）可打开 520px `Drawer` 填写 4 项极简表单（技能名称、触发场景、自然语言指令、可视化勾选连接器——新建时自动生成合规 `skillCode` 如 `skill_{timestamp36}`，不向用户暴露）；执行专员仅可只读浏览与「在对话中使用」（跳转 `/workbench?skillCode={code}`）。
  - `ConnectorsTab.tsx` + `ConnectorDetailDrawer.tsx`（FR-03）：排序固定「官方内置 > 团队共享 > 仅我可用」；卡片严格 4 要素，未连主按钮「一键连接」（OAuth 直接调宿主弹窗协调器、静态凭证打开详情抽屉聚焦凭证区），已连次按钮「管理」打开 560px `Drawer`（凭证重连/脱敏更新/断开、工具治理列表含启用 `Switch` 与 `自动执行 / 执行前需确认` 切换、同步工具、连通测试、折叠审计记录）。权限门控：执行专员查看官方/团队共享连接器时顶部展示只读 `InlineCallout` 并禁用团队写操作，且**仅当 `connector.ownerScope === 'USER'` 或当前用户拥有 `connector.manage` 权限时渲染并在展开折叠面板时懒加载 `GET /connectors/:id/audits`**，避免执行专员触发 403。
  - `CustomConnectorWizardModal.tsx`（FR-04）：居中 `Modal size="lg"` 3 步向导（步骤 1：cURL / OpenAPI / MCP 切换与 `parse-http` 解析出可读工具清单支持勾选改名；步骤 2：中文名、归属 `RadioGroup`——无 `connector.manage` 时禁用「团队共享」并附说明、认证方式与凭证，新建时自动生成合规 `slug` 如 `` `custom_${Date.now().toString(36)}` `` 并对商家完全隐藏；步骤 3：`sandbox-run` 连通测试，点击「完成并启用」直接 `POST /connectors` 保持 `ACTIVE`，点击「暂存为草稿」先 `POST /connectors`（可传 `skipDiscovery: true`）再 `PATCH /connectors/:id { status: 'DISABLED' }` 落库，前端以 `CONNECTOR_STATUS_LABELS.DISABLED` 展示「已停用 / 草稿」）。全档位放行，不弹套餐升级拦截。
- **API 客户端**：新增 `apps/web-merchant/src/api/capability-api.ts` 封装全部商家端 `/connectors/*` 接口；在 `apps/web-merchant/src/api/agent-api.ts` 补充 `listPresets`、`createSkill`、`updateSkill`、`deleteSkill`（扩展 `AgentSkillItemDto` 含 `content`、`requiredConnectors`、`requiredTools`）。

#### 2.3.3 工作台连接器快选与 `connector_auth` 原位授权闭环

- **`ConnectorQuickPicker.tsx`（`apps/web-merchant/src/pages/workbench/`，FR-06）**：
  - 挂载于 `WorkbenchComposer` 的 `connectorLeadingSlot`；
  - 触发胶囊文案 `连接器 · {connectedCount}`（为 0 时显示 `连接器`），数字用 `font-mono tabular-nums`；
  - 点击展开 `Popover`（宽 300px）：顶部说明「默认由 AI 按需调用已连接系统」；已连接项提供 `Switch` 开关控制本会话启用/屏蔽；未连接官方推荐项提供「去连接」文字按钮（OAuth 直接拉起弹窗协调器，静态凭证跳转 `/agents?tab=connectors&openId={id}`）；底部链接「管理全部连接器 →」。
  - 仅当 `connectorMode === 'CUSTOM'` 时，向 `WorkbenchComposer` 注入紧凑范围胶囊（与 `/技能` 胶囊齐平），支持一键点击 × 恢复默认自动发现。为此需扩展 `packages/ui/src/ai/workbench-primitives.tsx` 中 `IntentComposerShellProps['capsules'][number]['kind']` 为 `'skill' | 'file' | 'connector'`，并在 `WorkbenchComposerProps` 中新增连接器胶囊透传参数。
- **`useWorkbenchController.ts` 扩展**：
  - `ComposerDraft` 新增 `connectorMode: 'AUTO' | 'CUSTOM'` 与 `selectedConnectorIds: readonly ConnectorId[]`；发消息时若为 `'CUSTOM'` 则透传 `selectedConnectorIds`；支持 URL 参数 `?skillCode=` 预选技能；
  - `directApiHandlers` 新增 `'connector.oauth_start'`、`'connector.complete_key'`、`'connector.auth_cancel'`，调用商家端 `startOAuthPopupSession` 并在后台收到终态时调用 `subscribeRun(sessionId, resumeRunId)`（无 `resumeRunId` 时 `refreshSessionDetail(sessionId)`），同时在组件卸载或 `auth_cancel` 时统一回收活跃 watcher 句柄。

#### 2.3.4 双端同域 OAuth 回调页与弹窗轮询协调器

- **双端独立弹窗协调器（严禁 `apps/*` 互引）**：纯消息类型 `OAuthCallbackMessage` 与频道常量 `OAUTH_BROADCAST_CHANNEL` 定义在 `@lingshu/shared`；商家端维护 `apps/web-merchant/src/pages/agents/oauth-popup.ts`，管理端维护独立轻量文件 `apps/web-admin/src/pages/connectors/admin-oauth-popup.ts`（管理端无 `authRequestId` 2s 轮询）。
  - 商家端 `startOAuthPopupSession({ authorize, pollStatus, onSettled })`：
    1. 同步帧先 `window.open('about:blank', 'lingshu_oauth_popup', 'width=560,height=680,resizable=yes,scrollbars=yes')` 占位（保留 `opener` 供同域 `postMessage`，回调页强校验 `event.origin === window.location.origin`）；
    2. `await authorize()` 拿到 `{ authorizeUrl, state }`，若未拦截则写入 `popup.location.href = authorizeUrl` 并聚焦；
    3. 启动后台监听：`BroadcastChannel(OAUTH_BROADCAST_CHANNEL)` + `window.addEventListener('message', ...)` + 若提供 `pollStatus` 则同步 2s `setInterval` 轮询（上限 10 分钟或调用 `cancel()` / 页面卸载时自动清理）；
    4. **立即返回** `{ popupBlocked, state, completion: Promise<OAuthTerminalResult>, cancel: () => void }`——工作台 `connector.oauth_start` 立即向卡片 resolve `{ status: 'PENDING', popupBlocked, state }` 并在后台挂接 `completion.then(onSettled)`；`/agents` 页「一键连接」可直接 `await session.completion`。
- **双端同域回调页**（FR-05）：
  - 商家端：`apps/web-merchant/src/pages/agents/ConnectorOAuthCallbackPage.tsx`（路由 `/connectors/oauth/callback`，位于 `MerchantAppShell` 之外，页面内消费 `useMerchantSession()`：`loading` 时展示加载态、`unauthenticated` 时携带完整 `${pathname}${search}` 跳转 `/login?redirect=...`、仅 `authenticated` 时发起换票）；
  - 管理端：`apps/web-admin/src/pages/connectors/AdminOAuthCallbackPage.tsx`（路由 `/connectors/oauth/callback`，同理消费 `useAdminSession()` 等待登录态就绪）；
  - 登录态就绪后通过模块级幂等锁 `exchangeOAuthCodeOnce(state, ...)` 严格单次防重（兼容 React 19 StrictMode 双挂载，避免一次性 `state` 被二次消费导致 `OAUTH_STATE_INVALID`）调用后端 `GET /api/v1/{merchant|admin}/connectors/oauth/callback?state=...&code=...&error=...`；
  - 成功后广播 `{ type: 'CONNECTOR_OAUTH_RESULT', trustDomain, state, status, resumeRunId }` 至 `BroadcastChannel` 与 `window.opener.postMessage(..., window.location.origin)`，展示 1.5s 自动关闭提示；无 `opener` 时展示「返回工作台」按钮；失败时展示人话错误与「关闭窗口 / 返回」动作。

#### 2.3.5 管理端 `/connectors` 运营台与 720px 沙箱试跑抽屉

- **路由激活（FR-CHG-03）**：`apps/web-admin/src/router/routes.tsx` 将 `connectors` 设为 `implemented: true`、`requiredPermissions: ['admin.agent.read']`；`apps/web-admin/src/App.tsx` 挂载 `AdminConnectorsPage` 与 `AdminOAuthCallbackPage`。
- **目录结构（`apps/web-admin/src/pages/connectors/`，每文件 ≤ 300 行）**：
  - `AdminConnectorsPage.tsx`：`PageContainer` + 双 `Tabs`（`官方连接器` / `平台与行业技能`），无 `admin.agent.manage` 时隐藏全部写按钮。
  - `OfficialConnectorsTab.tsx`（FR-08）：`DataTable` 首列 `sticky: 'left'`（中文名主行 + 等宽 `slug / id` 次行可复制），操作列 `sticky: 'right'`（`variant="text"`「试跑」「编辑」「同步」+ `variant="danger-outline"`「紧急下线」）；紧急下线强制经 `AlertDialog` 二次确认（`COPY-11`，调用 `PATCH /api/v1/admin/connectors/:id { status: 'SUSPENDED_BY_PLATFORM' }`）。
  - `ConnectorFormDrawer.tsx`（560px `Drawer`）：新建/编辑官方连接器（Native / MCP / HTTP-to-MCP）、配置 `authScope`/`authType`/`authConfig`、单工具列表配置默认 HITL 级别与 985 `meterKey` 选择器（复用 `adminBillingApi.listMeters({ page: 1, pageSize: 100, mode: 'FLAT_UNIT', status: 'ACTIVE' })`）。
  - `ConnectorSandboxDrawer.tsx`（720px `Drawer`，FR-09）：复用 `ModelPlaygroundDrawer` 左右双栏布局——左栏选择工具 + 轻量 Schema 表单生成器（含「填入示例」与「JSON 模式」切换）+ `dryRun` 开关 + 蓝主按钮「运行试跑」；右栏顶部展示状态、等宽耗时、985 预估扣费点数（若有 `meterKey`）或「免费调用」，中部展示结构化结果摘要，底部 `Accordion` 折叠脱敏原始响应 JSON。
  - `PlatformSkillsTab.tsx` + `PlatformSkillDrawer.tsx`（FR-10）：`DataTable` 展示平台官方 / 行业精选 Skill 2.0，右侧 `Drawer` 表单内置「关联官方连接器 & 工具」可视化多选器（联动已拉取的官方连接器及其 `toolsSnapshot`），支持启停与 `AlertDialog` 删除确认。
- **API 客户端**：新增 `apps/web-admin/src/api/capability-api.ts` 封装管理端 `/connectors/*` 与 `/agent/skills/*` 接口。

### 2.4 供评审的代码设计（for review check）

本次核心契约增量、组件状态机与协调器骨架已单独整理至同目录代码附录 **[CODE_DESIGN.md](CODE_DESIGN.md)**，主文评审重点索引如下：

| 评审模块 | 对应文件（拟新增/修改） | 核心审查重点 | 附录位置 |
|---|---|---|---|
| 共享契约与白名单动作 | `packages/shared/src/a2ui-actions.ts`、`a2ui-catalog.ts`、`capability.ts` | 3 个 `DIRECT_API` 白名单键、`connector_auth` 向后兼容字段、人话中文映射 SSOT | [CODE_DESIGN.md §1](CODE_DESIGN.md#1-契约增量与人话标签映射) |
| `ConnectorAuthCard` 7 态状态机 | `packages/ui/src/ai/connector-auth-card.tsx`、`a2ui-business-cards.tsx`、`liquid-action-button.tsx` | 402 兜底切态、`dataModel.status` 优先消费、非阻塞 `AUTHORIZING` 切态、`convergedTone="neutral"`、U7/U8 零副作用 | [CODE_DESIGN.md §2](CODE_DESIGN.md#2-connectorauthcard-状态机骨架) |
| OAuth 弹窗/轮询协调器与回调页防重 | `apps/web-merchant/src/pages/agents/oauth-popup.ts`、`ConnectorOAuthCallbackPage.tsx`、`apps/web-admin/src/pages/connectors/admin-oauth-popup.ts` | 非阻塞 `startOAuthPopupSession`、双端独立零互引、登录态守卫、StrictMode 单次换票、origin 校验 | [CODE_DESIGN.md §3](CODE_DESIGN.md#3-oauth-弹窗协调器与同域回调页防重) |
| 后端极简补丁 | `packages/capability-hub/src/services/{oauth21,runtime-bridge}.service.ts`、`apps/api/src/modules/capability/*`、`apps/job-worker/src/handlers/capability-auth-expire.handler.ts` | `cancelAuthRequest` 归属校验与幂等终态、三处 `surfaceId = sfc_${authRequestId}` 统一、默认 callbackUrl 对齐 | [CODE_DESIGN.md §4](CODE_DESIGN.md#4-后端极简补丁授权取消surfaceid-统一与回调默认地址) |

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| **R-01：React 19 StrictMode 双挂载消费一次性 OAuth `state`** | 开发环境下回调页 `useEffect` 执行两次，第二次因 Redis `GETDEL` 报错 `OAUTH_STATE_INVALID`，误判授权失败 | 在回调页使用模块级 `Map<state, Promise>` 或 `useRef` 幂等锁，同一 `state` 仅发一次回调请求并共享结果 | 回调页单元测试（StrictMode 双挂载断言仅发 1 次请求） |
| **R-02：浏览器拦截 `window.open` 或异步 `await` 后失去用户手势上下文** | 点击「一键授权」先 `await POST /authorize` 再 `window.open` 易被 Safari/Chrome 拦截弹窗 | 先在点击同步帧 `window.open('about:blank', ...)` 占位空白页，拿到 `authorizeUrl` 后改写 `popup.location.href`；若仍被拦截则检测 `popup === null` 并原位展示「新窗口打开」与 2s 轮询兜底 | 弹窗协调器单元测试（覆盖占位跳转与被拦截降级） |
| **R-03：管理端运营角色无 `admin.pricing.manage` 权限时拉取 985 `meterKey` 列表 403** | 仅具 `admin.agent.manage` 而无 `admin.pricing.manage` 的运营打开连接器表单抽屉时，下拉选 `meterKey` 失败 | 前端拉取 `listMeters` 遇 403 时优雅降级为允许手动输入已知 `meterKey`（后端保存仍强校验 `FLAT_UNIT` 合法性）并提示「当前账号无计费目录读取权限」；同时确认平台运营角色权限配置 | 管理端表单单测（403 降级场景） |
| **R-04：A2UI 门禁（U4 / U5 / U7 / U8）回归** | 业务层误写色值类、原生 `<input>`、在工作台误引 `Drawer` 或在 `packages/ui/src/ai` 误调 `fetch`/`window.open` | 将所有网络与弹窗副作用严格收口在 `apps/*` 宿主 Adapter；实现完成必跑 `pnpm check:constraints` 与 `web-design-guidelines` 离线逐行审计 | CI 静态门禁全绿 + 逐行审计报告 |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| 历史会话回放中的 `connector_auth` A2UI 快照 | 兼容：`a2ui-catalog.ts` 新增的 `authScope` / `creditInsufficient` / `requiredPoints` / `availablePoints` / `resumeRunId` 均为 `.optional()` | 无 breaking change；旧快照缺省按 `status` + `expiresAt` 正常渲染 | 无需特殊顺序 |
| `CAPABILITY_OAUTH_*_CALLBACK_URL` 环境变量 | 需配置同步：若已配置旧的后端直连回调 URL，外部 OAuth 回调会返回裸 JSON 而非前端关闭页 | 需同步更新部署环境变量为前端同域 `/connectors/oauth/callback`（及外部 OAuth App 白名单回调地址） | 先部署前端回调路由，再切换 OAuth 回调环境变量 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T1：共享契约增量与后端极简补丁** | D-01, D-02, D-03 | 修改：`packages/shared/src/a2ui-actions.ts`、`a2ui-catalog.ts`、`capability.ts`；`packages/capability-hub/src/services/{oauth21,runtime-bridge}.service.ts`；`apps/api/src/modules/capability/{merchant-capability.routes,capability.module}.ts`；`apps/job-worker/src/handlers/capability-auth-expire.handler.ts` 及对应集成测试 | 无 | 白名单动作、中文标签映射、`OAuthCallbackMessage` 纯类型、`POST /connectors/auth-requests/:authRequestId/cancel` 及三处 `surfaceId = sfc_${authRequestId}` 统一落地；通过真机 PG+Redis 集成测试 |
| **T2：`@lingshu/ui` `ConnectorAuthCard` 与画廊登记** | D-01, BR-04, BR-08 | 新增：`packages/ui/src/ai/connector-auth-card.tsx`、`connector-auth-card.test.tsx`；修改：`packages/ui/src/ai/liquid-action-button.tsx`（`convergedTone`）、`packages/ui/src/ai/a2ui-business-cards.tsx`（优先读 `dataModel.status`）、`packages/ui/src/index.tsx`、`apps/web-admin/src/gallery/registry.ts`、`GalleryPage.tsx` | T1 | 7 态完整渲染、402 本地切态、非阻塞 `AUTHORIZING` 切态、`DENIED` 中性收敛态、密钥零落盘；画廊登记通过 U5，单测与 U7/U8 全绿 |
| **T3：双端同域 OAuth 回调页与独立弹窗协调器** | D-02, FR-05, BR-05 | 新增：`apps/web-merchant/src/pages/agents/oauth-popup.ts`、`ConnectorOAuthCallbackPage.tsx`、`oauth-popup.test.ts`；`apps/web-admin/src/pages/connectors/admin-oauth-popup.ts`、`AdminOAuthCallbackPage.tsx`；修改：`apps/web-merchant/src/App.tsx`、`apps/web-admin/src/App.tsx` | T1 | 双端独立零互引、非阻塞 `startOAuthPopupSession`、回调页登录态守卫与 StrictMode 单次换票、双通道通知 + 2s 轮询兜底、弹窗拦截降级均通过单测（AC-06） |
| **T4：商家端 `/agents`「数字员工」三 Tab 与自定义向导** | D-05, FR-01~04, FR-CHG-01 | 新增：`apps/web-merchant/src/api/capability-api.ts`、`apps/web-merchant/src/pages/agents/{AgentsWorkspacePage,AgentsPresetsTab,SkillsLibraryTab,TenantSkillDrawer,ConnectorsTab,ConnectorDetailDrawer,CustomConnectorWizardModal}.tsx` 及单测；修改：`apps/web-merchant/src/api/agent-api.ts`、`router/routes.tsx`、`layout/MerchantAppShell.tsx`、`App.tsx` | T1, T3 | 侧栏更名「数字员工」+ `⌘K` 跳转、三 Tab 卡片与抽屉（`audits` 权限门控+懒加载）、全档位 3 步向导（自动 `slug` + 草稿 `POST` 后 `PATCH DISABLED`）、角色权限隔离（AC-01~04） |
| **T5：工作台连接器快选与 `connector_auth` 宿主闭环** | D-01, D-04, FR-06, FR-07, FR-CHG-02 | 新增：`apps/web-merchant/src/pages/workbench/ConnectorQuickPicker.tsx`；修改：`packages/ui/src/ai/workbench-primitives.tsx`（`capsules[].kind` 支持 `'connector'`）、`apps/web-merchant/src/pages/workbench/{WorkbenchComposer,useWorkbenchController}.ts(x)`、`apps/web-merchant/src/pages/WorkbenchPage.tsx`、`apps/web-merchant/src/pages/workbench/workbench.test.tsx` | T2, T3, T4 | 左下角零负担快选 + `connector` 范围胶囊 + `selectedConnectorIds` 透传、原位 OAuth/API Key/无权限/402/24h 过期完整闭环与 SSE 续跑（AC-05~07） |
| **T6：管理端 `/connectors` 运营台、720px 沙箱与 Skill 2.0** | D-06, FR-08~10, FR-CHG-03 | 新增：`apps/web-admin/src/api/capability-api.ts`、`apps/web-admin/src/pages/connectors/{AdminConnectorsPage,OfficialConnectorsTab,ConnectorFormDrawer,ConnectorSandboxDrawer,SchemaArgsForm,PlatformSkillsTab,PlatformSkillDrawer}.tsx` 及单测；修改：`apps/web-admin/src/router/routes.tsx`、`App.tsx` | T1, T3 | 官方连接器固定列宽表、985 `meterKey` 绑定、紧急下线 `AlertDialog`、720px 沙箱双栏抽屉与 Skill 2.0 可视化联动（AC-08~09） |
| **T7：全量门禁、多视口走查与 `web-design-guidelines` 离线审计** | AC-10, NFR-01~04 | 全部新增/修改 UI 文件 | T2~T6 | `pnpm check:constraints`（U1–U5, U7, U8）、`pnpm typecheck`、单测与真机集成测试全绿；按 `.agents/skills/web-design-guidelines/references/command.md` 逐行审计 P0/P1 清零 |

> **测试计划缺口说明**：Feature 968 尚未建立 `test/TEST_PLAN.md`。本次新增了跨弹窗 OAuth 回调闭环、7 态 `connector_auth` 对话流状态机、角色权限隔离（老板/店长 vs 执行专员）及管理端 720px 沙箱试跑等核心业务路径，建议在方案评审通过后补充业务验收测试计划（`my-create-test-plan`），覆盖 `AC-01` ~ `AC-10` 的端到端与多视口验收用例。
