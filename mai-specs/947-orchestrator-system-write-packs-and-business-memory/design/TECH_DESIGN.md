# AI 总管家全域系统写操作包与租户经营画像记忆 技术方案

> Feature：947 | 有效需求来源：[PRD.md](../spec/PRD.md)（2026-12-17 二轮审查修订版）、[BRIEF.md](../BRIEF.md) | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main` @ `f244d09` | 状态：二轮复评通过（已闭环 F-01~F-11）

[返回需求简报](../BRIEF.md) | [查看供评审代码设计附录](CODE_DESIGN.md)

## 需求依据与验收

本方案唯一有效需求来源为 [PRD.md](../spec/PRD.md)，完整覆盖：
- **功能范围**：FR-01（`sys_store_team` 门店与团队写操作包）、FR-02（`sys_agent_ops` 数字员工/技能/连接器能力包）、FR-03（`sys_compliance` 合规黑白名单/触达时段/白名单资质转存）、FR-04（`sys_memory` 双层记忆分层写入）、FR-05（Layer 3 三段式记忆注入与子 Agent 透传）、FR-06（工作台「画像与偏好」固定视口三 Tab 居中弹窗升级）。
- **视觉与交互**：UI-01（`SystemOpConfirmCard`）、UI-02（`BusinessProfileUpdateCard`）、UI-03（`PersonalMemoryNoticeBar`）、UI-04（升级 `AiPreferenceModal`），严格对照 [prototype/index.html](../spec/prototype/index.html) 与视觉真源 [`docs/design/lingshu-design-v4.html`](../../../docs/design/lingshu-design-v4.html)。
- **核心约束与验收**：BR-01 ~ BR-08、NFR-01 ~ NFR-03 及 AC-01 ~ AC-06。
- **不做范围**：物理删除门店对话写操作（引导 `/settings/stores`）、连接器明文 API Key 与自定义 HTTP-to-MCP 编排（引导 `/settings/connectors`）、定时巡检（946）、联网/AIGC/沙箱/桌面执行插件（945）、订阅支付/发票/KYB 专页表单。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **零重复造轮子，单向依赖下沉共享领域服务**：严格遵守 `AGENTS.md` 铁律（禁止 `apps/*` 互引、严禁 Monorepo 循环依赖），将现有已在 `apps/api` 验证成熟的 `store` / `team` / `invite`、`agent-skill` / `agent-dossier` / `agent-memory` 与 `compliance-merchant` 纯工厂服务下沉至 `packages/core-domains`（`org/`、`agent-ops/`、`compliance/`），保持 `packages/compliance` 零 DB 依赖的纯引擎分层，`packages/core-domains` 不反向依赖 `@lingshu/agent-runtime` 或 `@lingshu/capability-hub`，使 `apps/api` 与 `apps/agent-worker` 共用同一套业务规则、事务边界与审计落盘。
2. **最小 Schema 增量，平滑兼容存量**：复用现有 `tenant_agent_memories` 表，仅追加 `owner_user_id TEXT NULL` 列、重建包含 `COALESCE(owner_user_id, '')` 的主唯一索引 `uq_tenant_agent_memories_key` 并新增 1 个 `USER` 隔离索引，零新表、零新 RLS 策略、零存量数据清洗；历史 `category='PROFILE'` 扁平记录自然共存生效。
3. **三层安全防线与逾额预检最前置**：复用 948 `SystemCapabilityPack` 底座的 Turn 初始化剪枝（`ROLE_PERMISSIONS ∩ 套餐 ∩ allowedRoles`）、`ToolPlane` 逾额预检最前置与 `beforeHitlGuard` 对象级预检；L3 强审批动作固定 `isHardRedline: true` 永久禁降级；对话流全链路零明文密码与零明文 API Key。
4. **体验契约与双 UI 门禁零漂移**：严格落实 `.agents/skills/lingshu-ui-ux/SKILL.md` 与 `a2ui-patterns.md`——三层语义 Token、彻底零紫色、业务层零原生表单控件、工作台零抽屉、五类预置动作契约收口（`LOCAL_UI` / `INSPECT_NAV` / `AGENT_CONTINUE` / `DIRECT_API` / `HITL_DECISION`），新增 `@lingshu/ui` 业务卡登记画廊 `registry.ts`，交付前全量通过 `pnpm check:constraints`（U1–U5、U7–U8、T1–T2）与 `web-design-guidelines` 离线逐行审计。

### 1.2 整体架构

```mermaid
flowchart TB
  subgraph MerchantWeb["apps/web-merchant + packages/ui"]
    WB["WorkbenchPage & 顶栏入口「画像与偏好」"]
    Modal["AiPreferenceModal（固定视口三 Tab 弹窗）"]
    Cards["A2UI 业务卡：SystemOpConfirmCard / BusinessProfileUpdateCard / PersonalMemoryNoticeBar"]
    Disp["useWorkbenchController（5 类动作统一分发 + memory.undo_personal）"]
  end

  subgraph ApiProcess["apps/api（BFF 与控制面）"]
    MemRoute["记忆与经营画像 HTTP 路由（/merchant/agent/memories, /profile, /personal/:id/undo）"]
    HitlRoute["HITL 审批裁决（/approvals/:id/decide）+ 会话回放终态补丁"]
  end

  subgraph WorkerProcess["apps/agent-worker（无状态执行进程）"]
    Packs["SystemCapabilityPack 注册表（+4 包：sys_store_team / sys_agent_ops / sys_compliance / sys_memory）"]
    HitlGate["DbHitlGateAdapter（customCardBuilders + 审批中心可读摘要同步）"]
    MemSlot["DbMemorySlotAdapter（三段式 1500 Tokens + 子 Agent 透传）"]
    OAuth["CapabilityHub RuntimeBridge（官方 OAuth 原位 connector_auth 挂起）"]
  end

  subgraph SharedPackages["共享领域与基础设施包（packages/*）"]
    Shared["@lingshu/shared（Pack 枚举、6 维画像 Schema、A2UI 契约、DIRECT_API 白名单）"]
    OrgPkg["@lingshu/core-domains/org（store / team / invite + SessionStorePort / SmsProviderPort）"]
    AgentOpsPkg["@lingshu/core-domains/agent-ops（skill / dossier 写绑定 / memory & profile，仅依赖窄端口）"]
    CompDomainPkg["@lingshu/core-domains/compliance（compliance-merchant + 批量黑名单 + 复用 FileService 资质转存）"]
    CompEngine["@lingshu/compliance（纯合规引擎，零 DB 依赖）"]
    DbPkg["@lingshu/db（tenant_agent_memories + owner_user_id 与重建唯一索引迁移 0042）"]
  end

  WB --> Modal
  WB --> Cards
  Cards --> Disp
  Disp --> MemRoute
  Disp --> HitlRoute
  MemRoute --> AgentOpsPkg
  HitlRoute --> AgentOpsPkg
  Packs --> OrgPkg
  Packs --> AgentOpsPkg
  Packs --> CompDomainPkg
  Packs --> OAuth
  HitlGate --> DbPkg
  MemSlot --> DbPkg
  OrgPkg --> DbPkg
  AgentOpsPkg --> DbPkg
  CompDomainPkg --> CompEngine
  CompDomainPkg --> DbPkg
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
|---|---|---|---|---|
| **D1：跨进程业务服务复用与单向依赖边界** | 将 `store` / `team` / `invite`、`agent-skill` / `agent-dossier` / `agent-memory` 与 `compliance-merchant` 统一下沉至 `packages/core-domains`（`org/`、`agent-ops/`、`compliance/`），保持 `packages/compliance` 零 DB 依赖的纯引擎分层；`agent-ops` 严禁依赖 `@lingshu/agent-runtime` 或 `@lingshu/capability-hub`，将治理红线与连接器查询收敛为窄端口由宿主注入；`apps/api` 仅留薄路由与 re-export，`apps/agent-worker` 同进程直调。 | 代价：一次性搬迁约 12 个文件并补齐窄端口接口（零业务语义变更）。<br>备选：worker 调 `apps/api` 内部 HTTP——会引入鉴权透传、网络抖动与双倍延迟；或下沉至 `packages/compliance`——破坏纯引擎零 DB 依赖分层。 | 已确认（消除循环依赖与逆向分层） | [2.3.1](#231-共享领域服务下沉与基础设施窄端口) |
| **D2：6 维经营画像与个人偏好存储模型** | 复用 `tenant_agent_memories` 表：新增 `owner_user_id TEXT NULL`（`USER` 作用域必填）、重建主唯一索引 `uq_tenant_agent_memories_key` 纳入 `COALESCE(owner_user_id, '')` 并新增 1 个 `USER` 隔离索引；6 维画像使用 `category='PROFILE'` + `agent_code=NULL` + `owner_user_id=NULL` + 固定 `memory_key`（`profile.industry` 等），天然受主唯一索引原子 upsert 保护，无需冗余部分唯一索引。 | 代价：查询 6 维画像需将至多 6 行聚合为 DTO（内存 O(6)，毫秒级）。<br>备选：新建 `tenant_business_profiles` 表——对 6 个固定文本字段属于过度建表；额外建 6 键部分唯一索引——已被重建后的主唯一索引覆盖，徒增写放大。 | 已确认（MVP 最小增量，解决多用户 `topicKey` 冲突） | [2.1.1](#211-数据结构设计) |
| **D3：审批中心可读摘要与自定义确认卡同步** | 扩展 `HitlCustomCardBuilder` 返回值兼容 `A2UIV1Message \| { a2uiCard, title?, summary?, cardKind? }`，并将调用时机前置到 `hitlApprovalRepository.replacePendingAndCreate` 之前（使用预生成 `approvalId`），同时将 `cardKind`（与 `sys_memory` 所需的 `memoryScope`/`targetStoreId`）写入 `checkpointRef`，使对话流确认卡、`/approvals` 列表与 `card/state_updated` 实时收敛共用单一事实源。 | 代价：仅修改 `db-hitl-gate.ts` 约 25 行并 100% 向后兼容旧 `HitlCustomCardBuilder`。<br>备选：在 `hitl_approvals` 新增摘要/卡片类型列——增加迁移成本且破坏既有审批页 DTO。 | 已确认 | [2.3.2](#232-hitl-自定义确认卡与审批中心可读摘要同步) |
| **D4：聊天图片转存合规资质文件策略** | 在 `FileService` 增加受控转存能力 `promoteChatAttachmentToScene(ctx, { sourceFileId, targetBizDomain: 'compliance', targetBizScene: 'qualification_doc', idempotencyKey })`：校验原文件属于当前租户且 `status === 'CONFIRMED'`、`bizScene === 'chat_attachment'`、MIME 为合规图片（PNG/JPG/WEBP）、大小不超限，直接复用 `StorageProviderPort.getObjectBuffer` + `Readable.from(buf)` + 现有 `FileService.ingestServerStream` 落盘新 `compliance / qualification_doc` 文件记录（免扩 `StorageProviderPort`），再传新 `fileId` 调 `complianceMerchantService.createEntry`；并在 `apps/agent-worker` 补齐合规文件场景策略注册。 | 代价：资质图片（≤ 5MB）经 Worker 内存流转一次，换取零改动云存储端口契约并完整复用 `ingestServerStream` 的幂等与大小校验。<br>备选：扩展 `StorageProviderPort.copyObject`——需改所有云存储适配器与 Mock；或直接接受 `chat_attachment`——会话清理会导致法务资质凭证丢失。 | 已确认（对齐真实 `FileService` 契约） | [2.3.5](#235-sys_compliance-合规能力包与白名单资质转存) |
| **D5：个人偏好语义覆写与 20 条软上限** | L1 工具 `sys_memory_save_personal` 要求模型传入归一化 `topicKey`（如 `report_format`、`tone_concise`）与 `content`，工具层先查当前用户活跃 `USER` 记忆（依赖含 `owner_user_id` 的唯一索引实现同租户跨用户零冲突），命中同 `topicKey` 直接原位 `update`；未命中时检查活跃数，≥ 20 条返回 `PERSONAL_MEMORY_LIMIT_REACHED` 引导合并或清理，不静默丢弃旧偏好。 | 代价：依赖模型在 `sys_memory` 的 `usageGuide` 指导下复用既有 `topicKey`（工具入参同时提供当前已有 `topicKey` 列表作为上下文参考）。<br>备选：引入向量相似度聚类——增加延迟与外部模型调用，违反 L1 轻量无感原则。 | 已确认 | [2.3.6](#236-sys_memory-双层记忆能力包与-layer-3-透传) |
| **D6：官方 OAuth 原位授权与自动恢复** | 扩展 `ToolSpec` 增加可选 `resolveDynamicConnectorId(args)`，让 `ToolPlane` 步骤 ⑤ `toolAuthGate.ensureCredentialReady` 支持从运行时入参解析目标 `connectorId`；`sys_connector_request_oauth` 声明该回调，未授权/过期时由 `runtimeBridge.toolAuthGate` 落库 `capability_auth_requests` 并返回 `SUSPEND_AUTH` + `connector_auth` 卡片；用户授权回调后经 `SignalKeys.auth` 自动唤醒原 Turn 恢复执行并继续后续任务。 | 代价：仅在 `ToolSpec` 与 `tool-plane.ts` 增加 4 行动态 `connectorId` 解析，100% 复用 969 持久化授权表、回调唤醒与回放水合机制。<br>备选：工具内直接返回 `ToolA2uiResultMarker`——无真实 `authRequestId` 会导致前端点击授权报错且无法自动恢复 Turn。 | 已确认（满足 FR-02 自动恢复语义） | [2.3.4](#234-sys_agent_ops-数字员工技能与连接器能力包fr-02) |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

新增增量迁移文件 `packages/db/migrations/0042_tenant_business_profile_and_user_memory.sql`（严禁物理外键 DDL，所有列与索引带中文 `COMMENT`）：

```sql
-- 0042: 双层记忆升级（新增 USER 作用域个人偏好 owner_user_id，重建主唯一索引纳入 owner_user_id）
ALTER TABLE tenant_agent_memories
  ADD COLUMN IF NOT EXISTS owner_user_id TEXT NULL;

COMMENT ON COLUMN tenant_agent_memories.owner_user_id
  IS '个人偏好归属用户 ID（逻辑外键 -> users.id；仅 scope=USER 时必填，TENANT/STORE 为 NULL）';

-- 1. 重建主唯一索引：纳入 COALESCE(owner_user_id, '')，确保同租户不同用户可写入相同 topicKey 个人偏好，
--    同时天然覆盖 6 维经营画像（category=PROFILE, agent_code=NULL, owner_user_id=NULL）的原子 upsert，无需冗余部分唯一索引
DROP INDEX IF EXISTS uq_tenant_agent_memories_key;

CREATE UNIQUE INDEX uq_tenant_agent_memories_key
  ON tenant_agent_memories (
    tenant_id,
    scope,
    COALESCE(store_id, ''),
    category,
    COALESCE(agent_code, ''),
    COALESCE(owner_user_id, ''),
    memory_key
  )
  WHERE deleted_at IS NULL;

-- 2. 个人偏好按租户+用户快速检索与隔离索引
CREATE INDEX IF NOT EXISTS idx_tenant_agent_memories_tenant_user
  ON tenant_agent_memories (tenant_id, owner_user_id, scope)
  WHERE deleted_at IS NULL AND scope = 'USER';
```

**数据不变量**：
- `scope = 'TENANT'` ⇒ `store_id IS NULL AND owner_user_id IS NULL`（仅 `tenant_owner` 可写）；
- `scope = 'STORE'` ⇒ `store_id IS NOT NULL AND owner_user_id IS NULL`（仅 `tenant_owner` 或归属该店的 `store_manager` 可写）；
- `scope = 'USER'` ⇒ `store_id IS NULL AND owner_user_id IS NOT NULL`（仅 `owner_user_id === ctx.userId` 可读写，全角色可用）；
- 历史 `category = 'PROFILE'` 且 `memory_key` 不在 6 维白名单内的旧自由文本记录，完全不受唯一索引影响，继续在「团队规范」或 Layer 3 兼容区生效（BR-07）。

**共享枚举与常量变更（`packages/shared/src/agent.ts` & `packages/shared/src/system-capability-pack.ts`）**：
- `SYSTEM_CAPABILITY_PACK_CODES` 追加 `'sys_store_team'`, `'sys_agent_ops'`, `'sys_compliance'`, `'sys_memory'`；
- `TENANT_AGENT_MEMORY_SCOPES` 扩展为 `['TENANT', 'STORE', 'USER']`；
- `TENANT_AGENT_MEMORY_SOURCE_TYPES` 扩展为 `['MANUAL', 'HITL_EDIT', 'PROGRESSIVE_TRUST', 'CHAT_EXTRACTED']`；
- `AGENT_MEMORY_TOKEN_BUDGET` 由 `1_000` 升级为 `1_500`，新增 `AGENT_PERSONAL_MEMORY_SOFT_LIMIT = 20`；
- 新增 6 维经营画像标准元数据常量 `BUSINESS_PROFILE_DIMENSIONS`（键名、中文标签、单字段最大字数、placeholder，前后端 SSOT 共用）。

#### 2.1.2 数据流设计

##### 链路 A：系统写操作分级确认、审批同步与原地收敛

```mermaid
sequenceDiagram
  autonumber
  participant U as 商家（工作台）
  participant W as agent-worker（ToolPlane + Pack）
  participant G as DbHitlGateAdapter
  participant S as 共享领域 Service（PG/Redis/SMS）
  participant API as apps/api（/approvals/:id/decide）

  U->>W: 自然语言写指令（如“给西湖店直建专员张三”）
  W->>W: Turn 初始化按权限/套餐剪枝 -> system_pack_load 解锁
  W->>W: ToolPlane 逾额预检 -> beforeHitlGuard 对象/配额/防越权预检
  alt 预检失败（配额满/主店禁冻/老板禁停/词条重复超额）
    W-->>U: 直接返回中文原因或 DeepLinkNavCard（不建审批单）
  else 预检通过（L2 或 L3）
    W->>G: evaluateBeforeTool（调用 customCardBuilder）
    G->>G: 生成可读 title/summary + SystemOpConfirmCard，写入 hitl_approvals
    G-->>U: 推送 A2UI SystemOpConfirmCard（含变更对比与 L2/L3 徽章）
    U->>API: 点击确认（HITL_DECISION + idempotencyKey）
    API->>API: 校验权限/幂等/行内编辑 Zod -> 更新审批态并唤醒 Turn
    API-->>U: 推送 card/state_updated（原确认卡原地收敛为“已确认执行”）
    W->>S: 恢复执行工具 execute() -> 调领域 Service 落库 + 写审计日志
    S-->>W: 返回结构化结果（如 smsSent 标志、邀请链接）
    W-->>U: 若需复制邀请链接或 smsSent=false 降级提示，经 ToolA2uiResultMarker 输出轻量回执卡（SystemOpConfirmCard mode='RECEIPT'）+ 最终完成摘要
  end
```

##### 链路 B：双层记忆分层写入与子 Agent 透传

```mermaid
sequenceDiagram
  autonumber
  participant U as 商家（老板/店长/专员）
  participant W as 总管家（sys_memory）
  participant DB as tenant_agent_memories
  participant Sub as 专项数字员工（delegate/handoff）

  alt 经营画像 / 团队规范变动
    U->>W: “我们主做高端轻医美，客单价 3000-8000…”
    W->>W: beforeHitlGuard 校验写入权（老板/本店店长）
    W-->>U: 挂起渲染 BusinessProfileUpdateCard（L2 diff + 勾选微调 + 多店作用域切换）
    U->>W: 勾选 3 项并确认（APPROVED_WITH_EDITS）
    W->>DB: 事务批量 upsert 选中维度（sourceType='CHAT_EXTRACTED'）
    W-->>U: 卡片原地收敛“已更新 3 项经营画像 · 全部数字员工已同步”
  else 个人工作偏好变动
    U->>W: “以后汇报先给结论，最多列 3 点”
    W->>DB: L1 同 topicKey 原位覆写或新增（scope='USER', ownerUserId=ctx.userId）
    W-->>U: 回复正文 + 轻量 PersonalMemoryNoticeBar（撤销 / 管理）
  end

  Note over W,Sub: 下一轮推理或委派子 Agent（透传 tenantId + storeId + userId）
  Sub->>DB: DbMemorySlotAdapter.listForPromptInjection(tenantId, storeId, userId)
  DB-->>Sub: 三段确定性快照（<=1500 Tokens）：经营画像（门店覆写品牌）-> 团队规范 -> 本人个人偏好
```

#### 2.1.3 接口设计

##### 1. 新增 A2UI 契约（`packages/shared/src/a2ui-actions.ts` & `a2ui-catalog.ts` & `agent-durable.ts`）

- **`A2UI_DIRECT_API_KEYS`** 追加 1 项：`'memory.undo_personal'`（入参 `{ memoryId: string }`，后端校验 `scope === 'USER' && ownerUserId === ctx.userId` 后软删除，幂等返回 `{ undone: true, memoryId }`）。
- **`LIQUID_INSPECT_MODAL_KINDS`** 追加 1 项：`'memory_manager'`（`refId` 为目标 Tab：`'profile' | 'team' | 'personal'`，工作台内唤起居中 `AiPreferenceModal` 并切至对应 Tab，零抽屉）。
- **`A2UI_BUSINESS_COMPONENTS`** 追加 3 项（全部标注 `server_only`）：
  1. `system_op_confirm`（`SystemOpConfirmCardPropsSchema`）：支持两种展示模式（`mode?: 'CONFIRM' | 'RECEIPT'`，默认 `'CONFIRM'`）：
     - `CONFIRM` 模式：含 `approvalId`、`level`（`L2_INLINE_CONFIRM | L3_STRONG_APPROVAL`）、`operationTitle`、`targetDisplayName`、`diffRows`（`{ label, before?, after, highlight? }[]`）、`riskNotice?`、`affectedNames?`、`confirmLabel`、`confirmTone`（`primary | danger`）、`allowProgressiveTrust`（L3 强制 `false`）、`canDecide?`、`cannotDecideReason?`、`resolvedState?`（仅表达审批终态：已确认执行/已拒绝/已过期、审批人与时间，不混入异步执行后产出）；
     - `RECEIPT` 模式（轻量执行回执态，由 `execute()` 完成后按需经 `ToolA2uiResultMarker` 持久化输出）：无审批按钮，仅展示执行结果摘要、可选 `copyableLink`（供 `LOCAL_UI` 一键复制邀请链接）或可选 `degradedNotice` + `fallbackRoutePath`（供 `smsSent=false` COPY-05 暖橙降级提示与 `/settings/team` 入口），天然支持实时推送与刷新回放且零改 `hitl_approvals` 表。
  2. `business_profile_update`（`BusinessProfileUpdateCardPropsSchema`）：含 `approvalId`、`scope`（`TENANT | STORE`）、`storeId?`、`storeName?`、`canSwitchScope`（多店老板为 `true`，单店/店长 `false`）、`availableStores?`、`items`（`{ key, label, beforeValue: string | null, afterValue: string, maxLength: number }[]`）、`canDecide?`、`cannotDecideReason?`、`resolvedState?`。
  3. `personal_memory_notice`（`PersonalMemoryNoticeBarPropsSchema`）：含 `memoryId`、`summary`、`actionMode`（`'CREATED' | 'UPDATED'`）、`resolvedState?: { status: 'UNDONE'; undoneAt: string }`。
- **`card/state_updated` 联合类型（`packages/shared/src/agent-durable.ts` `CardStateEventPayload.cardKind`）**：追加 `'system_op_confirm' | 'business_profile_update'`；`db-hitl-gate.ts` 落库审批单时将 `cardKind` 写入 `checkpointRef.cardKind`，`agent-hitl.service.ts` 直接透传（兼容旧数据回退映射），同步接入 `agent-session-snapshot.service.ts` 与 `workbench-sse-reducer.ts`。

##### 2. 记忆与经营画像 HTTP 接口（`apps/api/src/modules/agent/merchant-agent.routes.ts`）

| 方法与路径 | 权限与隔离 | 请求体 / 查询参数 | 响应结构 |
|---|---|---|---|
| `GET /api/v1/merchant/agent/business-profile` | `workspace.chat`；店长仅可读品牌+本店；专员全只读 | `?storeId=sto_xxx`（多店可选） | `{ brandProfile, storeProfile, effectiveProfile, fieldSources, lastUpdated: { byName, sourceType, updatedAt }, canEditBrand, canEditStore }` |
| `PUT /api/v1/merchant/agent/business-profile` | `workspace.chat` + 服务层按作用域校验（老板可写 `TENANT`/`STORE`，店长仅可写本店 `STORE`，专员 403） | `{ scope: 'TENANT' \| 'STORE', storeId?, fields: Partial<Record<BusinessProfileKey, string \| null>> }`（`null` 表示门店恢复继承品牌值） | 同上最新聚合视图 |
| `GET /api/v1/merchant/agent/memories`（变更） | `workspace.chat` | `?scope=TENANT\|STORE\|USER&storeId=...&category=...` | 新增返回 `USER` 作用域（严格过滤 `ownerUserId = ctx.userId`）及 `tokenBreakdown: { profile, team, personal, total, budget: 1500 }` |
| `POST /api/v1/merchant/agent/memories`（变更） | `workspace.chat`；`scope='USER'` 全角色可写并强制绑定 `ctx.userId` | 原字段，支持 `scope: 'USER'` | 返回新建记录（含 `ownerUserId`） |
| `POST /api/v1/merchant/agent/memories/:memoryId/undo-personal` | `workspace.chat` + `ownerUserId === ctx.userId` | `Idempotency-Key` Header | `{ undone: true, memoryId }`（重复调用幂等返回 200） |

---

### 2.2 配置变更

- **`apps/agent-worker/src/config/env.ts` 同步接入短信配置**：与 `apps/api/src/config/env.ts` 保持完全一致的变量名与 fail-fast 校验规则，补齐：
  - `SMS_PROVIDER`（`'dev' | 'aliyun'`，默认 `'dev'`）、`SMS_DEV_FIXED_CODE`（默认 `'123456'`）；
  - 当 `SMS_PROVIDER === 'aliyun'` 时必填：`ALIYUN_SMS_ACCESS_KEY_ID`、`ALIYUN_SMS_ACCESS_KEY_SECRET`、`ALIYUN_SMS_SIGN_NAME`、`ALIYUN_SMS_TEMPLATE_CODE`、`ALIYUN_SMS_NOTIFY_TEMPLATE_CODE_MEMBER_CREATED`、`ALIYUN_SMS_NOTIFY_TEMPLATE_CODE_PASSWORD_RESET`、`ALIYUN_SMS_NOTIFY_TEMPLATE_CODE_JOIN_APPROVED`。
  - 生产部署需确保 `agent-worker` 与 `api` 注入相同的短信配置与同一 Redis 实例（保证 `SessionStorePort` 踢下线命中同一 Redis Key 命名空间）。
- **常量变更**：`packages/shared/src/agent.ts` 中将 `AGENT_MEMORY_TOKEN_BUDGET` 由 `1_000` 调整为 `1_500`，新增 `AGENT_PERSONAL_MEMORY_SOFT_LIMIT = 20` 与 `COMPLIANCE_CHAT_BATCH_MAX_WORDS = 50`。

---

### 2.3 分模块详细设计

#### 2.3.1 共享领域服务下沉与基础设施窄端口

- **`packages/core-domains/src/org/`**（新建目录）：
  - 下沉 `store.service.ts`、`store.store.ts`、`domain/store.types.ts`；
  - 下沉 `team.service.ts`、`team-member.store.ts`、`team-invite.store.ts`、`invite.service.ts`、`password-notice.ts`、`domain/team.rules.ts`、`domain/team.types.ts`；
  - 同步将 `SessionStorePort`（Redis session 踢下线，复用与 `apps/api` 一致的 Redis Key 规则）、`SmsProviderPort`（`dev`/`aliyun` 短信下发）与 `password.ts` 移入 `packages/core-domains/src/infra/`；
  - `apps/api/src/modules/store/` 与 `apps/api/src/modules/team/` 路由改为从 `@lingshu/core-domains/org` 导入，既有 HTTP 路由与单测零破坏。
- **`packages/core-domains/src/agent-ops/`**（新建目录，**严禁依赖 `@lingshu/agent-runtime` 或 `@lingshu/capability-hub`**）：
  - 下沉 `agent-skill.service.ts`、`agent-dossier-ops.service.ts`（含 `listTeamDirectoryForMerchant`、`getAgentDossierForMerchant`、`updateAgentKbBindingForMerchant`）与升级后的 `agent-memory.service.ts`（新增 `getBusinessProfile`、`upsertBusinessProfile`、`savePersonalPreference`、`undoPersonalPreference`、`listMemoriesWithBreakdown`）；
  - 依赖反转解耦：将原 `AgentToolGovernanceRegistry` 依赖收敛为窄回调 `isHardRedlineAction?: (actionType: string) => boolean`；将原 `ConnectorService` 与 `agent-preset` 依赖收敛为窄只读端口 `ConnectorQueryPort` / `AgentPresetQueryPort`，由 `apps/api` 与 `apps/agent-worker` 宿主分别装配注入，彻底杜绝 Monorepo 循环依赖。
- **`packages/core-domains/src/compliance/`**（新建目录，保持 `packages/compliance` 纯引擎零 DB 依赖）：
  - 下沉 `compliance-merchant.service.ts`，单向依赖 `@lingshu/compliance` 纯引擎并直接复用同包内的 `FileService`；
  - 新增 `batchCreateBlacklistEntries(ctx, words)`（一次事务内归一化、去重、剩余配额预检、批量写入、单次缓存版本号递增与审计）以及 `createWhitelistFromChatAttachment(ctx, { word, qualificationNote, chatFileId, idempotencyKey })`（内部调用 `fileService.promoteChatAttachmentToScene` 受控转存为 `compliance / qualification_doc` 后调用 `createEntry`）。
- **`apps/agent-worker/src/worker-app.ts`**：
  - 补齐 `registerComplianceFileScenePolicies(filePolicyRegistry)`（注册 `compliance / qualification_doc` 场景策略）；
  - 装配与 `apps/api` 共享 Redis Key 规则的 `SessionStorePort`、基于 `env.SMS_PROVIDER` 的 `SmsProviderPort` 及上述 `@lingshu/core-domains` 共享服务，注入 `assembleWorkerSystemPacks`。

#### 2.3.2 HITL 自定义确认卡与审批中心可读摘要同步

- 改造 `packages/agent-runtime/src/adapters/db-hitl-gate.ts`：
  - 将 `HitlCustomCardBuilder` 返回类型扩展为 `Promise<A2UIV1Message | { readonly a2uiCard: A2UIV1Message; readonly title?: string; readonly summary?: string; readonly cardKind?: string; readonly checkpointRefExtra?: Record<string, unknown> }>`；
  - 在 `hitlApprovalRepository.replacePendingAndCreate` 之前调用 `customBuilder`（传入预生成 `approvalId`），将返回的 `title` / `summary` 覆盖默认占位文案落库，并将 `cardKind`（从返回值或 `a2uiCard` 首个组件提取）与 `checkpointRefExtra`（如 `sys_memory` 的 `memoryScope`、`targetStoreId`）合并写入 `checkpointRef`。
  - **收益**：`/approvals` 审批中心直接读取 `hitl_approvals.title` / `summary` 即可展示与对话流一致的可读中文对象名与变更对比；`agent-hitl.service.ts` 发送 `card/state_updated` 直接读取 `checkpointRef.cardKind`，无需硬编码 `actionType` 映射。
- 改造 `packages/agent-runtime/src/adapters/approval-policy.ts` 与 `apps/api/src/modules/agent/agent-hitl.service.ts`（裁决人作用域强鉴权）：
  - 在 `evaluateCanDecideApproval` 中读取 `checkpointRef.memoryScope` 与 `checkpointRef.targetStoreId`：若 `memoryScope === 'TENANT'`，仅允许 `ctx.role === 'tenant_owner'` 裁决；若 `memoryScope === 'STORE'`，仅允许 `tenant_owner` 或 `ctx.storeId === targetStoreId` 的 `store_manager` 裁决；
  - 在 `agent-hitl.service.ts#decideApproval` 中，不仅按**裁决人 `ctx`** 校验原始审批单 `checkpointRef` 作用域，当 `decision === 'APPROVED_WITH_EDITS'` 时，同样按**裁决人 `ctx`** 强校验 `editedArgs.scope` 与 `editedArgs.storeId`（彻底封堵店长通过编辑参数将 `STORE` 提权为 `TENANT` 或跨店篡改）。
- 改造 `packages/agent-runtime/src/core/system-pack-governance.ts`：
  - 统一注册 4 个新包的声明式 `AgentToolGovernanceSpec`（入参 Zod Schema、`hitlLevel`、`actionType`、`isHardRedline`、`editableFieldDefs`），供 `apps/api`（`POST /approvals/:id/decide` 校验 `APPROVED_WITH_EDITS`）与 `apps/agent-worker` 双向复用。
- **L3 不可降级强保障**：`sys_store_freeze`、`sys_team_disable_member`、`sys_team_change_role`、`sys_team_reset_password`、`sys_agent_delete_skill` 均声明 `hitlLevel: 'L3_STRONG_APPROVAL'` 且 `isHardRedline: true`；`db-hitl-gate.ts` 已有 `isToolHardRedline` 双重拦截，永久禁止 `hitlActionOverrides` 或 `progressiveTrust` 降级。

#### 2.3.3 `sys_store_team` 门店与团队能力包（FR-01）

- **Pack 元数据**：`packCode: 'sys_store_team'`，`preload: false`，`requiredPermissions: []`（按单工具分别细剪 `store.manage` / `team.manage`，并加 `allowedRoles: ['tenant_owner']`），`minPlanCode: 'TRIAL'`。
- **工具清单（16 个）**：
  - **L1 只读（4 个）**：`sys_store_list`（含配额使用）、`sys_team_list_members`（脱敏手机号+中文角色+门店名）、`sys_team_list_invites`、`sys_team_list_join_requests`；
  - **L2 确认写（8 个）**：`sys_store_create`、`sys_store_update`、`sys_store_restore`、`sys_team_create_invite`（执行完成后经 `ToolA2uiResultMarker` 输出轻量 `SystemOpConfirmCard` `RECEIPT` 回执卡附 `LOCAL_UI` 一键复制链接）、`sys_team_create_member_direct`（零密码参数，调用 `teamService.createMemberDirect` 自动生成密码发短信；若 `smsSent === false` 经 `ToolA2uiResultMarker` 输出 `RECEIPT` 回执卡附 COPY-05 暖橙降级提示与 `/settings/team` 入口）、`sys_team_review_join_request`（通过/拒绝）、`sys_team_update_member`（仅改姓名/门店，不含角色变更）、`sys_team_enable_member`；
  - **L3 强审批写（4 个，`isHardRedline: true`）**：`sys_store_freeze`、`sys_team_disable_member`、`sys_team_change_role`、`sys_team_reset_password`（若 `smsSent === false` 同样经 `ToolA2uiResultMarker` 输出 `RECEIPT` 暖橙降级提示）。
- **关键 `beforeHitlGuard` 预检**：
  - 配额类（建门店、直建成员、通过申请、启用成员）：调用 `storeStore` / `teamStore` 只读预检套餐门店数/成员席位，超限直接拦截不弹卡；
  - `sys_store_freeze`：禁止冻结唯一主门店，查询受影响在线/活跃成员姓名与数量存入预检上下文供确认卡披露 COPY-11；
  - `sys_team_disable_member` / `sys_team_change_role` / `sys_team_reset_password`：禁止对 `tenant_owner` 本人操作；校验目标成员存在且状态合法；
  - `usageGuide` 明确指示：用户要求「物理删除门店」时严禁调用任何写工具，直接说明影响并调用 `sys_nav_open(pageKey='settings_stores')` 输出 `DeepLinkNavCard`。

#### 2.3.4 `sys_agent_ops` 数字员工、技能与连接器能力包（FR-02）

- **Pack 元数据**：`packCode: 'sys_agent_ops'`，`preload: false`，`requiredPermissions: ['workspace.chat']`（按单工具细剪 `agent.config.manage` / `connector.manage`，`allowedRoles: ['tenant_owner', 'store_manager']`），`minPlanCode: 'TRIAL'`。
- **工具清单（7 个）**：
  - **L1 只读（3 个）**：`sys_agent_list_dossier`（员工名录与档案详情：已绑 KB、已分配/置顶技能、所需连接器与授权就绪度）、`sys_agent_list_skills`（官方+租户私有技能）、`sys_connector_list`（连接器列表、授权范围 `TENANT`/`USER_PERSONAL` 与授权状态）；
  - **L2 确认写（2 个）**：`sys_agent_update_kb_binding`（多店店长自动保留他店私域绑定）、`sys_agent_upsert_private_skill`（新建/更新/启停租户私有技能，支持分配与置顶；`beforeHitlGuard` 校验总管家 `orchestrator` 硬锁定不可分配普通技能、单员工置顶 ≤ 2 席、租户私有技能总数 ≤ 50）；
  - **L1 官方 OAuth 原位授权触发（1 个，走 `SUSPEND_AUTH` 自动恢复）**：`sys_connector_request_oauth`（实现 `resolveDynamicConnectorId: (args) => args.connectorId`；`beforeHitlGuard` 校验目标为官方 `OAUTH_2_1` 连接器且非 API Key/BASIC，并按 `TENANT_SHARED` 校验 `connector.manage`、`USER_PERSONAL` 限本人；随后由 `ToolPlane` 步骤 ⑤ `runtimeBridge.toolAuthGate.ensureCredentialReady` 自动落库 `capability_auth_requests` 并返回 `SUSPEND_AUTH` + `connector_auth` 卡片；用户授权完成后经 `SignalKeys.auth` 自动唤醒原 Turn 恢复执行，`execute()` 返回 `{ ok: true, status: 'AUTHORIZED' }`，总管家自动继续后续任务；若已授权有效则直接返回 `{ ok: true, status: 'ALREADY_AUTHORIZED' }`）；
  - **L3 强审批写（1 个，`isHardRedline: true`）**：`sys_agent_delete_skill`（`beforeHitlGuard` 调用 `agentSkillService.getTenantSkillReferences` 查出受影响员工名称列表，写入确认卡 `affectedNames`）。
- **密钥防线**：`usageGuide` + `beforeHitlGuard` 双重拦截 API Key / 自定义 HTTP-to-MCP 连接器，直接调用 `sys_nav_open(pageKey='agents_connectors')` 引导去 `/agents?tab=connectors`（或 `/settings/connectors` 白名单路径）。

#### 2.3.5 `sys_compliance` 合规能力包与白名单资质转存（FR-03）

- **Pack 元数据**：`packCode: 'sys_compliance'`，`preload: false`，`requiredPermissions: ['compliance.manage']`，`minPlanCode: 'TRIAL'`。
- **工具清单（8 个）**：
  - **L1 只读与检测（4 个）**：`sys_compliance_list_entries`（企业黑/白名单）、`sys_compliance_list_whitelistable`（平台可豁免词）、`sys_compliance_get_policy`（东八区触达时段）、`sys_compliance_check_text`（调用 `complianceGuard.check` 即时检测并给违规说明与建议替换）；
  - **L2 确认写（4 个）**：
    - `sys_compliance_batch_add_blacklist`（单次上限 50 词；`beforeHitlGuard` 执行全量归一化去重、计算待新增净数与已跳过重复词数、校验企业黑名单剩余配额；若全重复或超配额直接前置拦截；确认卡清晰标注「将新增 X 词 · 已自动跳过 Y 个重复词」）；
    - `sys_compliance_update_or_delete_blacklist`（更新/删除单条黑名单）；
    - `sys_compliance_update_reach_policy`（校验 `0 <= start < end <= 1440` 或跨日规则，展示原时段→新时段对比）；
    - `sys_compliance_submit_whitelist`（`beforeHitlGuard` 校验：① 目标词在平台可豁免词表中；② `qualificationNote` 非空；③ `chatFileId` 指向当前租户已上传的图片 `chat_attachment`。未附图片时提示上传或调用 `sys_nav_open(pageKey='settings_compliance')`。确认落库时调用 `fileService.promoteChatAttachmentToScene` 转存为 `compliance / qualification_doc` 后再写入白名单并递增合规缓存版本号）。

#### 2.3.6 `sys_memory` 双层记忆能力包与 Layer 3 透传（FR-04、FR-05）

- **Pack 元数据**：`packCode: 'sys_memory'`，`preload: false`，`requiredPermissions: ['workspace.chat']`（Pack 对全角色可见，单工具细粒度鉴权：L1 个人偏好工具 `requiredPermission: 'workspace.chat'`，L2 经营画像/团队规范工具 `requiredPermission: 'agent.config.manage'` 使专员在剪枝与审批两层均不可见/不可裁决），`minPlanCode: 'TRIAL'`。
- **工具清单（5 个）**：
  1. `sys_memory_get_effective`（L1 只读，`workspace.chat`）：返回当前生效的 6 维经营画像（含继承/覆写来源）、团队规范、当前用户个人偏好及已有 `topicKey` 清单；
  2. `sys_memory_propose_business_profile`（L2 确认，`agent.config.manage`，自定义确认卡 `business_profile_update`）：入参含 `scope`（`TENANT | STORE`）、`storeId?`、`updates: Array<{ key, value }>`。`beforeHitlGuard` 校验写入权（老板可写 `TENANT`/`STORE`；店长仅可写本店 `STORE`），并在 `checkpointRef` 记录 `memoryScope` / `targetStoreId` 供审批裁决人二次强校验。用户确认时支持 `APPROVED_WITH_EDITS` 回传 `{ scope, storeId, selectedKeys, updates }`，仅将用户勾选且微调后的维度原子 upsert 落库（`sourceType: 'CHAT_EXTRACTED'`）；
  3. `sys_memory_propose_team_rule`（L2 确认，`agent.config.manage`，`system_op_confirm`）：沉淀团队话术/禁忌/习惯（`TONE/TABOO/HABIT`），作用域与裁决人校验同上；
  4. `sys_memory_save_personal`（L1 静默写，`workspace.chat`）：支持同 `topicKey` 语义原位覆写（依赖含 `owner_user_id` 的主唯一索引确保跨用户零冲突）+ 20 条活跃软上限拦截，落库后通过 `ToolA2uiResultMarker` 返回轻量 `personal_memory_notice` 提示条（带 `DIRECT_API: memory.undo_personal` 撤销按钮与 `INSPECT_NAV: memory_manager(personal)` 管理入口）；
  5. `sys_memory_delete_personal`（L1 删本人偏好，`workspace.chat`）：严格限定 `scope === 'USER' && ownerUserId === ctx.userId` 软删除。
- **Layer 3 记忆注入与子 Agent 透传（`packages/agent-runtime/src/adapters/db-memory-slot.ts`）**：
  - `tenantAgentMemoryRepository.listForPromptInjection(tx, tenantId, storeId, userId)` 扩展第 4 参数 `userId?: UserId`，同时拉取：
    1. `scope = 'TENANT'`；
    2. `scope = 'STORE' AND store_id = storeId`（若 `storeId` 非空）；
    3. `scope = 'USER' AND owner_user_id = userId`（若 `userId` 非空）。
  - `formatMemorySlotSummary` 升级为**确定性三段拼接**（总预算 `1500 Tokens`，零动态时间戳）：
    1. `[品牌与门店经营画像]`（最高优先级，6 维按固定顺序输出，同维度门店有值覆盖品牌值，门店无值继承品牌值）；
    2. `[企业与门店偏好规范]`（`TONE/TABOO/HABIT` + 历史非标准 `PROFILE`，按 `STORE > TENANT` → 员工专属 > 全局 → `weight` 降序 → `id` 升序）；
    3. `[当前用户工作偏好]`（`scope = 'USER'`，按 `weight` 降序 → `id` 升序）。
  - **子 Agent 透传核查**：`pg-delegation-handoff.adapter.ts` 创建子 Turn 时已将 `triggeredBy: ctx.userId` 与 `storeId: ctx.storeId` 写入子 Turn，`turn-poller.ts` 恢复子 Turn 时直接构造含发起人 `userId` 与 `storeId` 的 `TenantContext`；因此 `DbMemorySlotAdapter.buildMemorySummary(ctx, agentCode)` 自动拿到发起人 `userId` 与当前 `storeId`，天然实现全员工共享经营画像 + 跨用户个人偏好 100% 物理隔离！只需在集成测试中显式验证该透传链路即可。

#### 2.3.7 工作台 A2UI 卡片与「画像与偏好」居中弹窗（UI-01 ~ UI-04）

- **`packages/ui/src/ai/` 新增 3 个组件并登记画廊 `apps/web-admin/src/gallery/registry.ts`**：
  1. `system-op-confirm-card.tsx`（`SystemOpConfirmCard`，注册名 `system_op_confirm`）：包裹在 `LiquidSurfaceFrame` 内，严格单卡单态单操作栏；L3 卡片严禁渲染渐进授权复选框；`CONFIRM` 模式支持透传 `canDecide`、`cannotDecideReason` 与 `readonlyMode`（无权角色或只读视图不渲染可点击按钮），收敛态仅表达审批结果；`RECEIPT` 模式作为执行完成后的轻量回执卡，按需展示 `LOCAL_UI` 复制邀请链接按钮或暖橙色 COPY-05 短信降级提示与 `/settings/team` 入口；
  2. `business-profile-update-card.tsx`（`BusinessProfileUpdateCard`，注册名 `business_profile_update`）：支持透传 `canDecide`、`cannotDecideReason` 与 `readonlyMode`；多店老板可在头部切 `TENANT / STORE` 作用域、逐项 Checkbox 勾选与行内微调（使用 `@lingshu/ui` `Checkbox` / `TextInput` / `Textarea`），确认时将 `{ scope, storeId, selectedKeys, updates }` 经 `HITL_DECISION`（`APPROVED_WITH_EDITS`）提交，收敛态展示 COPY-06；
  3. `personal-memory-notice-bar.tsx`（`PersonalMemoryNoticeBar`，注册名 `personal_memory_notice`）：极轻单行贴合在回复下方，含 `DIRECT_API: memory.undo_personal`「撤销」与 `INSPECT_NAV: memory_manager(personal)`「管理」；撤销后原地收敛为 COPY-08，刷新回放由 `agent-session-snapshot.service.ts` 批量检查 `deletedAt` 注入 `resolvedState: { status: 'UNDONE' }`，绝不复活按钮。
  - **回放态权限水合**：`agent-session-snapshot.service.ts` 将 `system_op_confirm` 与 `business_profile_update` 纳入审批卡水合分支并统一调用 `evaluateCanDecideApproval(ctx, approvalRow, nowMs)` 注入 `canDecide` / `cannotDecideReason`，与 `hitl_approval` 保持一致。
- **`apps/web-merchant/src/pages/workbench/AiPreferenceModal.tsx` 升级**：
  - 顶栏按钮文案由「AI 偏好」升级为「画像与偏好」（COPY-01）；
  - 保持 `Modal size="lg" viewport="stable" scroll="pane"` 固定视口外壳，切换 3 个 Tab（`经营画像` / `团队规范` / `个人偏好`）高度零抖动；
  - 顶部替换为紧凑单行三段式容量条（经营画像=科技蓝、团队规范=青绿、个人偏好=中性深灰，总上限 `1,500 Tokens`，超 85% 温和提示）；
  - Tab 1（经营画像）：单店自动隐藏门店切换器；多店支持品牌通用 / 具体门店切换，未覆写字段淡显品牌继承值并标「继承自品牌」，已覆写字段标「本店专属」+「恢复继承」轻动作；6 维全空时提供「让总管家帮我聊出来」冷启动按钮（关闭弹窗并预填引导语到工作台输入框，不自动发送）；表单底部一行协作溯源；未保存离开触发 `AlertDialog` 防丢字确认（COPY-13）；只读角色隐藏提交按钮；
  - Tab 2（团队规范）：承接原 `TONE/TABOO/HABIT` + 历史非标准 `PROFILE` 兼容展示与审批沉淀高亮定位；
  - Tab 3（个人偏好）：全角色可增删改启停本人 `USER` 偏好。
  - **门禁约束**：全程仅使用 `@lingshu/ui` 语义原语（`Text`/`Heading`/`Surface`/`Button`/`Tabs`/`Checkbox`/`TextInput`/`Textarea`/`SelectInput`/`AlertDialog`），零原生表单控件、零硬编码色值、零紫色、零 Drawer。

---

### 2.4 供评审的代码设计（for review check）

由于本次变更跨 6 个子系统且包含核心数据模型、HITL 摘要同步机制、4 个能力包预检逻辑、三段式 Prompt Cache 稳定拼接纯函数及前端 A2UI 契约，完整代码骨架、关键不变量、权限/幂等分支与逐项 Review 问题清单已拆分至同目录附录：

- **[CODE_DESIGN.md](CODE_DESIGN.md)**（按模块组织：1. 数据契约与 DB 迁移仓储；2. HITL 自定义卡与审批摘要同步；3. 四大 System Packs 关键 `beforeHitlGuard` 与 `execute` 骨架；4. Layer 3 三段式记忆拼接纯函数；5. A2UI 业务卡契约与 `DIRECT_API` 撤销分发）。

**核心评审重点**：
1. **权限与安全红线**：`sys_store_team` 零明文密码与 L3 禁降级；`sys_agent_ops` 密钥拦截与 `USER_PERSONAL` 连接器防代批；`sys_compliance` `chat_attachment` 受控转存校验；`sys_memory` 跨用户 `ownerUserId` 绝对隔离。
2. **审批中心摘要复用**：`HitlCustomCardBuilder` 前置调用与 `replacePendingAndCreate` 的事务内执行顺序（见附录 §2）。
3. **Cache 稳定性**：`formatMemorySlotSummary` 确定性排序与 1500 Token 优先级裁剪（见附录 §4）。

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| **服务下沉引入循环依赖或 `apps/api` 测试回归** | `core-domains` 与 `agent-runtime` / `capability-hub` / `compliance` 构建失败或已有路由报错 | `packages/core-domains` 严禁依赖 `@lingshu/agent-runtime` 与 `@lingshu/capability-hub`（通过窄回调与只读端口解耦）；`compliance-merchant.service.ts` 归属 `core-domains/compliance/` 保持 `packages/compliance` 零 DB 依赖；`apps/api` 原路径保留薄 re-export | 运行 `pnpm typecheck`、`pnpm build` 与已有 `store`/`team`/`compliance`/`agent` 真机集成测试 |
| **经营画像/团队规范审批跨角色越权裁决或 `APPROVED_WITH_EDITS` 篡改** | 专员或店长在共享会话或 `/approvals` 批准或篡改老板发起的 `TENANT` 级画像审批单 | 1) `sys_memory_propose_*` 工具级 `requiredPermission: 'agent.config.manage'` 拦截专员；2) `checkpointRef` 记录 `memoryScope`/`targetStoreId`，`evaluateCanDecideApproval` 与 `agent-hitl.service.ts#decideApproval` 按**裁决人 `ctx`** 强校验原始及 `editedArgs` 作用域 | 真机集成测试覆盖店长/专员尝试批准或 `APPROVED_WITH_EDITS` 篡改老板 `TENANT` 审批单均被 403 拦截且 DB 零变更 |
| **合规白名单转存恶意大文件、状态不符或策略缺失** | 非法访问他租户聊天附件、非图片入库或 `agent-worker` 转存报策略缺失 | `promoteChatAttachmentToScene` 在 `TenantTx` 内强制按 `ctx.tenantId` 查询原文件，严格校验 `bizScene === 'chat_attachment'`、`status === 'CONFIRMED'`、图片 MIME 白名单与大小上限，组合 `getObjectBuffer` + `ingestServerStream`；`worker-app.ts` 补齐 `registerComplianceFileScenePolicies` | 单元测试 + 真机跨租户 `fileId` 越权拒绝与 `agent-worker` 转存闭环测试 |
| **个人偏好撤销刷新后按钮复活** | 用户刷新页面后再次看到可点击的「撤销」按钮 | `agent-session-snapshot.service.ts` 回放时批量查询 `personal_memory_notice` 对应 `memoryId` 的 `deletedAt`，已删则注入 `resolvedState: { status: 'UNDONE' }`；后端撤销接口同时幂等 | 回放集成测试 + 前端组件终态单测 |
| **4 个新包导致总管家首轮 Prompt 膨胀** | 挤占上下文窗口或降低工具选择准确率 | 4 个新包全部配置 `preload: false`，首轮仅注入 4 行精简目录摘要（合计 < 180 Tokens），按角色/套餐剪枝后再由 `system_pack_load` 按需加载 | `system-capability-pack.test.ts` 断言剪枝与目录体积 |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| **数据库迁移 `0042` 与存量记忆数据** | 完全向后兼容：新增 `owner_user_id` 为可空列，重建 `uq_tenant_agent_memories_key` 纳入 `COALESCE(owner_user_id, '')` 对存量 `owner_user_id IS NULL` 行 100% 兼容且无需回填；历史 `category='PROFILE'` 非标准 `memory_key` 正常共存。 | 无 breaking change（迁移窗口内重建唯一索引短暂持锁，建议低峰执行）。 | 先执行 DB 迁移 `0042`，再灰度/滚动发布 `apps/api` 与 `apps/agent-worker`。 |
| **旧版 `HitlCustomCardBuilder` 实现（如 948 `sys_kb_update_chunk`）** | 完全兼容：`db-hitl-gate.ts` 通过结构判别同时支持返回 `A2UIV1Message` 与 `{ a2uiCard, title?, summary? }`。 | 无 breaking change。 | 随 `agent-worker` 同批发布。 |
| **旧版工作台前端与新版 A2UI 业务卡** | 向下兼容：A2UI 渲染器遇到未注册组件时自动降级展示纯文本摘要，不白屏。 | 旧前端无法操作新确认卡按钮，仅见摘要。 | 建议 `apps/api`、`apps/agent-worker`、`apps/web-merchant` 配套发版。 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T1：共享契约与 DB 迁移 0042** | D2, FR-01~06 | 修改：`packages/shared/src/system-capability-pack.ts`、`agent.ts`、`a2ui-actions.ts`、`a2ui-catalog.ts`、`agent-durable.ts`（`card/state_updated`）、`packages/db/src/schema/agent.ts`、`packages/db/src/repositories/tenant-agent-memory.repo.ts`<br>新增：`packages/db/migrations/0042_tenant_business_profile_and_user_memory.sql`（含重建 `uq_tenant_agent_memories_key`） | 无 | 枚举、Zod Schema、迁移 SQL 与仓储单测通过（含同租户跨用户同 `topicKey` 写入零冲突）；`pnpm check:constraints`（T1/T2）通过 |
| **T2：共享领域服务下沉与增强** | D1, D4, FR-01~04 | 新增：`packages/core-domains/src/org/*`、`packages/core-domains/src/agent-ops/*`（窄端口零循环依赖）、`packages/core-domains/src/compliance/compliance-merchant.service.ts`、`packages/core-domains/src/infra/{session,sms,password}.ts`<br>修改：`packages/core-domains/src/file/file.service.ts`（新增 `promoteChatAttachmentToScene` 复用 `getObjectBuffer` + `ingestServerStream`）、`apps/api/src/modules/{store,team,agent,compliance}/*`（薄路由复用） | T1 | 既有 `apps/api` 路由与真机集成测试全绿；`pnpm build` 零循环依赖、零 `apps/*` 互引、`packages/compliance` 保持零 DB 依赖 |
| **T3：HITL 摘要/权限同步与动态 OAuth `SUSPEND_AUTH`** | D3, D6, BR-02, BR-03 | 修改：`packages/agent-runtime/src/adapters/db-hitl-gate.ts`、`packages/agent-runtime/src/adapters/approval-policy.ts`、`packages/agent-runtime/src/core/system-pack-governance.ts`、`packages/agent-runtime/src/core/tool-plane.ts`（`resolveDynamicConnectorId`）、`apps/api/src/modules/agent/agent-hitl.service.ts`、`agent-session-snapshot.service.ts` | T1 | 自定义确认卡与 `/approvals` 共用可读摘要；`card/state_updated` 透传 `checkpointRef.cardKind`；裁决人作用域防越权/防篡改单测通过；L3 禁降级单测通过；动态 `SUSPEND_AUTH` 挂起与恢复单测通过；回放水合覆盖 3 类新卡及 `canDecide` |
| **T4：Layer 3 记忆升级与子 Agent 透传** | D2, D5, FR-05, NFR-01 | 修改：`packages/agent-runtime/src/adapters/db-memory-slot.ts`、`apps/api/src/modules/agent/merchant-agent.routes.ts` | T1, T2 | 三段式确定性拼接 ≤ 1500 Tokens 单测通过；多店覆写+跨用户同 `topicKey` 隔离+子 Agent 透传真机集成测试通过（AC-05） |
| **T5：Worker 装配与 4 个总管家系统能力包** | FR-01~04, BR-01~07 | 新增：`apps/agent-worker/src/system-packs/sys-store-team.pack.ts`、`sys-agent-ops.pack.ts`、`sys-compliance.pack.ts`、`sys-memory.pack.ts` 及配套 helpers/card builders<br>修改：`apps/agent-worker/src/config/env.ts`（补齐 `SMS_PROVIDER` 及阿里云短信配置）、`apps/agent-worker/src/system-packs/index.ts`、`apps/agent-worker/src/worker-app.ts`（补齐 `registerComplianceFileScenePolicies`、`SessionStorePort`、`SmsProviderPort`） | T2, T3, T4 | 真机 PG + Redis 集成测试覆盖 AC-01 ~ AC-04（含零残留清理、权限剪枝、配额预检、L3 强审批踢下线、官方 OAuth `SUSPEND_AUTH` 自动恢复、白名单资质转存、短信失败 `RECEIPT` 回执降级） |
| **T6：A2UI 业务卡、弹窗升级与双 UI 门禁** | UI-01~04, FR-06, NFR-03 | 新增：`packages/ui/src/ai/{system-op-confirm-card,business-profile-update-card,personal-memory-notice-bar}.tsx` 及单测<br>修改：`packages/ui/src/ai/a2ui-business-cards.tsx`（透传 `canDecide`/`cannotDecideReason`/`readonlyMode`）、`apps/web-admin/src/gallery/registry.ts`、`apps/web-merchant/src/pages/workbench/{AiPreferenceModal,useWorkbenchController,workbench-sse-reducer}.tsx`、`apps/web-merchant/src/pages/WorkbenchPage.tsx`、`apps/web-merchant/src/api/agent-api.ts` | T1, T3, T4 | 覆盖 AC-06 全角色态；通过 `pnpm check:constraints`（U1–U5、U7–U8、T1–T2）与 `web-design-guidelines` 离线逐行审计（P0/P1 清零） |

---

## 业务验证与测试计划缺口说明

本 Feature 尚未创建 `test/` 业务测试计划，本次新增以下高风险业务链路建议在进入开发或提测前由 `my-create-test-plan` 补齐端到端验收用例：
1. **L3 强审批跨会话强下线闭环**：老板在工作台重置/停用在线成员或冻结门店，验证目标成员端即时失效且 L3 无法降级（AC-01）；
2. **对话附件转存合规白名单端到端链路**：上传图片 `chat_attachment` → 确认卡核对 `qualificationNote` → 落库 `compliance / qualification_doc` → 即时合规检测生效（AC-03）；
3. **跨角色与跨用户记忆隔离端到端走查**：多店老板/店长/专员四态弹窗 + 委派专项员工验证品牌/门店覆写与个人偏好零串味（AC-05、AC-06）；
4. **记忆审批防越权与防篡改反例**：多店店长或专员在 `/approvals` 或共享会话尝试批准或通过 `APPROVED_WITH_EDITS` 篡改老板发起的 `TENANT` 级经营画像审批单，验证被 403 拦截且 DB 零变更；
5. **同租户跨用户同 `topicKey` 个人偏好并发写入**：老板 A 与店长 B 先后写入 `topicKey='report_format'` 个人偏好，验证均成功落库、互不冲突且 Layer 3 注入零串味（AC-05）。
