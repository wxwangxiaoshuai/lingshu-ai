# AI 总管家对话体验与审批续跑修复 技术方案

> Feature：929 | 有效需求来源：[spec/PRD.md](../spec/PRD.md)（FR-01～FR-15 / AC-01～AC-15 / BR-01～BR-12） | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main` @ `d306437` | 状态：草案（2026-12-24 并入全系统 17 能力包审计补全与工作台 5 态体验重构，待复评）

[返回需求简报](../BRIEF.md)

## 需求依据与验收

有效需求与 AC 唯一维护于 [PRD](../spec/PRD.md)。本设计不新增、不降低 AC。交付批次沿用 PRD §4.3：第一批 FR-01～FR-05、FR-11、FR-14、FR-15；第二批 FR-06～FR-10；第三批 FR-12、FR-13。

代码定位以 `d306437` 复核。file:line 以实现时再核为准。风险 L4：方案评审需 3 位独立评审者，覆盖权限与恢复、架构复用与性能、测试可信度。

本修订闭合首轮 F-01～F-09 及第二轮复评 R2-01～R2-09：12 张审批卡 `.strict()` Schema、异构 `resolvedState` 映射、`viral_draft_card` ID 兼容、`CardStateEventKind` 与 `HitlCustomCardResult.cardKind` 全量对齐；邀请回执复制升级为 `DIRECT_API`（`team.copy_invite_link`），严格遵守 `LOCAL_UI` 零网络请求铁律且解除 50 条窗口误杀；跨店点名禁止渐进授权绕过、`sys_wecom_prepare_handback` 补齐 `targetStoreId` 与 `beforeHitlGuard`、`assertStoreExecutable` 走 fencing 早退收口；`acquireKbIngestSlot` 同步提升至 4 小时上限；`updateChunk` 查 `kb_chunk_assets` 统一按模态分流且同步遇 429 快速返回；实时 `a2ui.surface` 3 条分支统一 `{ message, turnId }` 信封并按实时读者重算 `canDecide`；补齐 AC-14/15 硬否证断言、`afterAll` 清理清单与任务依赖。

## 1. 方案概述

### 1.1 设计目标和设计原则

当前要闭环的用户路径：老板在二店会话生成运营邀请 → 审批卡目标与期限正确 → 批准后无需刷新看到可复制回执 → 共享阅读者只见脱敏结果；同时纯文字标准问答能按文字审核入库。

原则：

- MVP：不改角色权限包、计费口径、自动批准；不新建业务表。复用会话/轮次已有 `store_id`、邀请服务、HITL、SSE 双轨、A2UI 五类动作、审核原语。
- 「当前门店」= 该会话创建时写入的 `agent_sessions.store_id`。本轮执行钉在会话门店，不随浏览器切店或账号所属店漂移。
- 邀请凭证仅在**当前仍具备 `team.manage` 的读者**点击回执卡 `DIRECT_API` 复制按钮时按 `inviteId` 实时拉取写入剪贴板；回执卡 props 本身与所有读者的模型正文、thinking、tool 行、共享历史、回答复制、预览文本和日志都不携带明文 token / 完整路径。
- 审核按请求模态选模，主备不跨模态；缺模 Fail-Close。文字、图片、图文一律遵守厂商 2000 字上限，禁止截断后只审前缀。
- UI 遵守 `lingshu-ui-ux`：`@lingshu/ui` 复用、零原生控件、工作台零抽屉、五类 A2UI 动作。实施任务含 `web-design-guidelines` 离线逐行审计。

不做：历史存量邀请作废或重发；管理端重配厂商密钥；跨设备同步工作台偏好（PRD 只要求跨菜单、刷新、新会话）；设置页 REST 继续返回完整邀请路径。

### 1.2 整体架构

```mermaid
flowchart LR
    UI[商家工作台] --> API[apps/api 会话与审批]
    API --> PG[(sessions.store_id / turns.store_id)]
    Worker[agent-worker] --> PG
    Worker --> HITL[HITL 门闸]
    Worker --> Invite[invite.service]
    Worker --> Runtime[agent-runtime 恢复与 A2UI]
    API --> Snap[快照与 SSE 按当前读者投影]
    KB[kb ingest / chunk edit] --> Mod[moderation.check]
    Mod --> Plan[createModerationCapability 按模态过滤]
```

| 层 | 复用 | 本次修改 |
|---|---|---|
| 会话门店 | 创建会话已写 `agent_sessions.store_id`；入队已写 `agent_turns.store_id` | 入队钉会话门店；请求门店与会话不一致则拒绝。Worker **先读 session/turn，再装** `TenantContext`，不再读 `users.store_id` |
| 邀请 | `createInvite({ expiresInHours })`、现有 `system_op_confirm` 回执 | 传入天数换算小时；创建与列表工具 `data` 去掉 token/path；总管家创建一律带稳定幂等键 |
| 审批恢复 | decide 已返回 `turnStatus`；`executeTool` 已返回 `emittedA2uiCards`；正常路径已持久化 `a2ui/surface` | 前端消费 decide 回执；恢复前重读裁决人实时角色；以 `appliedAtEventSeq` 判断是否已交付；恢复路径补发 A2UI；同轮 QUEUED 更新 `activeTurn`；仅连接失活时只读拉快照 |
| 凭证投影 | GET 详情 / 历史 / SSE 已共用快照投影 | 读者出口覆盖 tool、正文、thinking、A2UI、spill、预览轨；失权后客户端立即去掉复制 |
| 计划卡 | `SurfaceIdSchema` 要求 `sfc_` | `srf_plan_` 改为 `sfc_plan_` |
| 审核 | `safety.moderation` + 已挂载三类模型；内置目录已有 `modalities` | 过滤放在 `createModerationCapability`；KB 按草稿拆分；文字与联合审核都按 2000 字窗口 |
| 工作台 | 现有 Feed / Composer / Reducer / `web_sources` | 按轮聚合、偏好本地持久化、引用卡、费用与控制态 |

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
|---|---|---|---|---|
| D1 执行门店钉会话 `store_id` | PRD BR-01：当前门店 = 发起该会话时的有效门店。走查中 session/turn 已是二店，Worker 却用 `users.store_id` | 备选继续用发送时 `X-Store-Id`：切店后新轮会漂。工作台虽会因跨店重置会话，API 仍须钉死 | 已按 PRD 与代码事实选定 | §2.3.1、[CODE_DESIGN](./CODE_DESIGN.md) |
| D2 邀请期限：`expiresInDays * 24` 传入现有 `expiresInHours` | 服务已支持小时；卡片缺省 7 天与服务缺省 168 小时对齐 | 不改邀请表业务语义 | 无 | §2.3.2 |
| D3 凭证：WAL 可含历史完整回执，读者出口按当前用户投影，复制改走 `DIRECT_API` | 严格遵守 `a2ui-patterns.md` §5.1「`LOCAL_UI` 零网络请求」铁律；客户端不缓存明文链接，点击 `team.copy_invite_link` 时复用现有 `GET /team/invites`（`team.manage`）实时拉取并核验会话可读性，避免 50 条窗口误杀历史页 | 备选保留 `LOCAL_UI`：需违规发网络请求或在客户端缓存明文链接，已否决 | 无 | §2.3.3 |
| D4 审批后续跑：decide 回执 + 恢复路径补 A2UI + 连接失活才核对快照 | 单靠 SSE 在断流时会停在 WAITING。健康待审批期间 keepalive 仍在，不能按无业务帧轮询 | 不重放写操作 | 无 | §2.3.4 |
| D5 审核：同一 `safety.moderation` 链按模态过滤，不拆三个 profile | 现表只有一条 fixed 链；过滤即可禁止跨模态降级 | 备选三策略：管理端更直观，但要改种子、运营台和所有调用方 | 实施时需把图文联合审核加入该链 | §2.3.5 |
| D6 偏好用 `localStorage`，键含 tenantId+userId | 满足跨菜单/刷新/新会话；无新表 | 不跨设备 | 无 | §2.3.7 |
| D7 新增 `kb_citations` 业务卡，对标已有 `web_sources` | 工作台目前不渲染 KB 命中 | 需登记 catalog 与画廊 | 无 | §2.3.8 |
| D8 复制资格 = 当前仍具备 `team.manage` | PRD BR-04：完整链接只给当前仍有权限的操作人。当前仅老板具备该权限。老板可跨店批准，不要求窗口门店等于审批门店 | 收窄为仅会话创建者会挡住同企业其他老板查看自己未创建的共享会话 | 无 | §2.3.3 |
| D9 邀请创建按稳定意图键幂等 | BR-05：一次意图一条邀请。`createInvite` 每次新 token；L2 邀请可被渐进授权或 override 降为自动放行，此时没有 `approvalId`。decide 后账本先标 `COMPLETED`，恢复以 `appliedAtEventSeq` 判断是否已交付 | 备选只靠账本：崩溃发生在写入邀请与提交 `tool/result` 之间仍会再创建。因此在现表 `team_invites` 增加可空幂等键，不新建表 | 无 | §2.3.2、§2.3.4 |
| D10 全系统 17 个能力包契约、A2UI 协议与 12 卡终态统一收口 | 全仓审计发现 1200 字静态截断尾部 4–6 包、`media_generate_video`/`geo_batch_syndicate_dispatch`/`sys_viral` 审批与权限绕过、4 个业务包 A2UI 坏帧、7 张审批卡 SSE+回放漏接、明文手机号回落与跨店故障 | `@lingshu/shared` 抽统一 `HITL_CONVERGEABLE_CARD_COMPONENTS` 供 SSE 与快照回放共用；`db-hitl-gate.ts` 统一覆盖全部 14 个门店级工具 | 已按 2026-12-24 用户决策纳入第一批 | §2.3.10、[CODE_DESIGN](./CODE_DESIGN.md) |
| D11 工作台单轮布局 + 5 态控制条 × 发送模式二选一重构 | 消除多头像割裂、双打勾 `✓ ✓` 与驳回绿勾、待审批态“暂停”按钮视觉竞争，以及“排入下一条”点击反切纠偏的语义反转 | 严守 V4 明亮科技蓝 + 零紫色 + 五类 A2UI 动作；全量工具补齐中文进度标签 | 已按 2026-12-24 整体体验方案定稿 | §2.3.6、PRD UI-01 |

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

不新增表。沿用并做一处列扩展：

- `agent_sessions.store_id`：会话创建门店，列表隔离与「当前门店」真源。
- `agent_turns.store_id`：本轮执行门店。入队改为写入会话门店（允许企业全局/主动托管会话为 `null`）。
- `agent_runs.store_id`：随 Worker 上下文写入，与本轮门店一致。
- `hitl_approvals.store_id`：全部 14 个门店级 HITL 工具统一按 `resolveHitlStoreId` 写校验后的目标门店；其余工具写本轮执行门店。
- `HITL_CONVERGEABLE_CARD_COMPONENTS`（`@lingshu/shared` 新增共享常量）：集中枚举全部 12 张需随 `hitl_approvals` 同步终态的业务审批卡，前后端（`workbench-sse-reducer.ts` 与 `agent-session-snapshot.service.ts`）共同引用。
- `team_invites.expires_at`：由传入小时计算。
- `team_invites.idempotency_key`：**新增可空列**。HITL 创建写入 `approvalId`；设置页 REST 保持空值，继续每次新建。唯一索引 `(tenant_id, idempotency_key)`，仅约束非空键。中文 COMMENT 必填。无物理外键。
- 工作台偏好：浏览器 `localStorage`，键 `ls.workbench.prefs:{tenantId}:{userId}`，值 `{ thinkingMode, webSearchMode }`。
- 草稿：`sessionStorage`，键 `ls.workbench.draft:{tenantId}:{userId}:{storeId}:{sessionId|__new__}`。

A2UI 新增组件名 `kb_citations`（`lingshu.business`）。`A2UI_DIRECT_API_KEYS` 登记 `team.copy_invite_link`。邀请回执继续用现有 `system_op_confirm` RECEIPT（`SystemOpConfirmCardPropsSchema` 补可选 `inviteId: TeamInviteIdSchema.optional()`）；新回执卡仅写 `inviteId` 与确定性 `surfaceId`（`sfc_inv_${inviteId}`），历史 WAL 回执卡在投影层对有权限读者替换为 `inviteId`、对无权读者去掉 `copyableLink`/`inviteId` 并写入 COPY-06。

#### 2.1.2 数据流设计

**邀请主路径**

1. 创建会话时写入当时有效门店。
2. 发送时若请求门店 ≠ 会话门店，拒绝并提示 COPY-14；否则 `turn.store_id = session.store_id`。
3. Worker **先加载 session 与 turn**，再用 `turn.storeId ?? session.storeId` 组装 `TenantContext`。角色取实时用户角色。认领时复核门店属于本租户且未冻结。
4. 模型若给出与会话门店不同的 `storeId`，`beforeHitlGuard` 校验门店存在且未冻结；审批卡必须展示目标店名，由老板确认。会话口吻不得被改写成账号所属店。
5. 批准后执行前按 `decidedBy` 重读裁决人实时角色，再走该工具自己的权限校验。邀请工具额外要求实时 `team.manage`。`createInvite` 使用卡面 `storeId/role/expiresInDays`，总管家路径带稳定幂等键：有审批单用 `approvalId`，否则用 `executionId`。
6. 正常执行与审批恢复都走同一回执发射：持久化 `a2ui/surface`（payload 键 `message`），模型只看到无凭证摘要。

**审批恢复**

```mermaid
sequenceDiagram
    participant UI as 工作台
    participant API as decideApproval
    participant SSE as session stream
    participant W as Worker
    UI->>API: HITL_DECISION
    API-->>UI: turnStatus / signalApplied
    UI->>UI: 立即刷新卡片与 activeTurn
    API->>W: 唤醒 turn
    W->>W: 重读裁决人实时角色后执行已批准工具
    W->>W: 持久化 tool/result 与回执卡
    SSE-->>UI: card.state / a2ui.surface / turn.state
    UI->>API: 仅当连接失活时只读拉一次已投影快照
```

失败：decide 成功但 SSE 中断 → 只读快照追平，界面给「查看进度」。禁止再次提交批准。同一 `approvalId` + `idempotencyKey` 重放不得创建第二条邀请。同键重放 decide 必须返回与首次相同的 `turnStatus`。

**审核**

按用户提交形态分组，不得只看切片后草稿是否同时有 `content` 与 `assets`：

- 纯文字标准问答、纯文字切片、无图切片改正文 → 文字窗口逐条送审。
- 纯图片资料（`sourceType === 'IMAGE'`）及其 `IMAGE_DESC` 草稿 → 原图逐条走图片审核。VLM 描述和文件名标题是系统派生文本，另走文字窗口审核，禁止据此改判图文联合。
- 文档内嵌图生成的 `IMAGE_DESC` 同样：原图走图片审核，派生描述走文字审核。周围正文切片仍走文字审核。
- 标准问答同时含回答文字和附件图、以及带图切片改正文（查询 `kb_chunk_assets` 存在图片时） → 每个文字窗口与每张图组成一次图文联合审核。

文字、切片改正文与联合审核的文本上限都是 2000 字：超长正文按 2000 字窗口切分，每个窗口单独送审。禁止 `slice(0, 4000)` 后只审前缀，也禁止把最多 16 条塞进同一次 `moderation.check`。任一条非 pass 则整篇 Fail-Close。幂等键纳入窗口序号。

#### 2.1.3 接口设计

复用现有：

- `POST /api/v1/merchant/agent/approvals/:approvalId/decide`，首次响应已含 `turnStatus`、`signalApplied`。
- `GET /api/v1/merchant/agent/sessions/:id`、`/messages` 与 `/stream`。
- `moderation.check({ target: { mode: 'profile', profileKey: 'safety.moderation' }, items })`。

变更：

- 发送消息：会话门店与请求门店不一致时返回可读错误，不入队。
- 会话详情、历史消息、SSE `snapshot.reset` / `message.committed` / `a2ui.surface` 在 spill 还原后调用读者出口投影 `projectInviteSecretsForReader`。
- 同键重放 decide 补回 `turnStatus`（读当前 turn 状态）。
- `sys_team_create_invite` 的模型可见 `data` 改为 `{ ok, inviteId, storeName, roleLabel, expiresAt }`。
- 工作台 `handleHitlDecide` 返回并消费 `turnStatus`；409 / `idempotentHit` 只读刷新。
- 不新增商家 HTTP 路径。

### 2.2 配置变更

| 配置项 | 当前用途与来源 | 默认值/缺失行为 | 生效时机 |
|---|---|---|---|
| `safety.moderation.fixedChainJson` | 内容安全审核主备 | 2026-12-23 本地库为文本输入审核 Pro → 图片输入审核；缺对应模态模型时 Fail-Close | 管理端保存后热缓存刷新 |
| 图文联合审核资产 | 已挂载 `mod.qianwen.text_img_security_check` | 未入链则带图问答失败并提示审核不可用 | 实施时加入同一策略链，规划器按模态挑选 |
| 新环境种子 | `model-runtime.seed.ts` 当前把 `fixedChainJson` 写成 `[]` | 空链环境必须同步写入文字、图片、图文三类模型键，否则 Fail-Close | 种子与本地链配置同批更新 |

不新增配置中心。运营需保证链上至少有文字、图片、图文三类模型；同类可再挂同模态备援。过滤优先使用 `findBuiltInGuardrailService(...).modalities`，不依赖 `ModerationModelConfigSchema` 缺省值 `['text','image']`。

### 2.3 分模块详细设计

#### 2.3.1 执行门店与权限（FR-01、FR-12、AC-01、AC-12）

现状：

- `apps/api/src/modules/agent/agent.service.ts:515` 入队写 `ctx.storeId`（请求门店）。
- `apps/agent-worker/src/turn-poller.ts:246-258` 用 `users.store_id` 覆盖上下文；session 到 `:348-351` 才加载。`agent_runs.storeId` 随之写成账号所属店。
- `packages/agent-runtime/src/adapters/db-hitl-gate.ts:303-306` 把该值写入审批 `store_id`。
- 工作台跨店会 `startNewSession()`，但不提示 COPY-14。

目标：

- 入队：`turn.storeId = session.storeId ?? ctx.storeId ?? null`。两者都有且不一致则拒绝。
- Worker：先读 session/turn，再装 `TenantContext`。`executionStoreId = turn.storeId ?? session.storeId ?? null`，**绝不回落到 `users.store_id`**。当 `executionStoreId` 非空时校验本租户归属且未冻结；若门店已冻结或不可执行，**复用 `turn-poller.ts:261-305` 的 fencing 早退收口路径**（`assertFencingToken` + `transitionStatusFenced(FAILED, { errorCode: 'STORE_FROZEN' })` + `updateActiveTurn(..., null)` + 必要时 `finalizeCustomRoutineTurnInTx` + `appendTurnStateInTx(..., runId: null, ...)` + `notifyCommitted`），严禁抛入通用 `catch` 落成 `SYS_INTERNAL_ERROR` 或引用未落库 `runId`。允许企业全局视角、主动托管及无门店历史会话继续执行，门店级写工具（如邀请创建）再按需校验必填门店（避免全局抛 `STORE_REQUIRED` 误杀合法会话）。
- `hitl_approvals.store_id` 与跨店渐进授权拦截：由 `db-hitl-gate.ts` 统一按 `resolveHitlStoreId` 提取，覆盖全部 14 个门店级 HITL 工具（`sys_store_update/restore/freeze`、`sys_team_create_invite/create_member_direct/update_member`、`sys_kb_create_kb`、`sys_memory_propose_business_profile/team_rule`、`sys_routine_propose_create`、`sys_lead_create`、`geo_draft_anchor_page`、`sys_wecom_prepare_channel_code/handback`，其中 `sys_wecom_prepare_handback` 的 card builder 显式返回 `checkpointRefExtra: sess?.storeId ? { targetStoreId: sess.storeId } : undefined`）；其余工具写本轮执行门店。**在查询 `findProgressiveTrust` 之前先预解析 `prelimTargetStoreId = resolveHitlStoreId(toolName, rawArgs, ctx.storeId)`**：若 `prelimTargetStoreId !== null && ctx.storeId !== undefined && prelimTargetStoreId !== ctx.storeId`（跨店点名），**禁止渐进授权降级**（必须出审批卡，遵守 BR-01）；同店或全局视角下改用 `prelimTargetStoreId` 查询 `findProgressiveTrust`。
- 老板全局/跨店视角修复：`geo_publish_anchor`/`geo_publish_content`（`geo-approvals.ts`）在 `ctx.role === 'tenant_owner'` 且 `ctx.storeId == null` 时允许操作租户内门店资产；`geo_run_poi_audit` 移除硬编码假门店 `'st_default'`；`kb_search` / `sys_kb_diagnose_search` 在 `tenant_owner` 显式指定 `kbIds` 或处于全局视角时不被当前 `ctx.storeId` 静默过滤。
- 发起人角色仍读实时 `users.role`。HITL 恢复执行前，按 `decidedBy` 重读裁决人实时角色写入执行上下文，再走该工具自己的 `requiredPermission` / `allowedRoles`。不得沿用信号里的 `decidedByRole` 快照。仅邀请工具额外要求实时 `team.manage`。店长批准其有权裁决的非邀请 HITL 不得被恢复路径误杀。
- 邀请工具继续 `requiredPermission: team.manage` + `allowedRoles: ['tenant_owner']`。店长/运营在能力剪枝后直接看到 COPY-12，不进入多轮工具试探。
- 「当前门店」由系统提示注入本轮门店可读名称。
- 查询加入申请走已有 `sys_team_list_join_requests`，不得用 `sys_approval_list` 代替。目标门店、角色、期限齐全时直接出审批卡。
- 老板裁决不比较窗口门店与审批门店（现有 `evaluateCanDecideApproval` 已对 `tenant_owner` 跳过门店比较）。
- 冻结/他租户门店复用现有 `beforeHitlGuard` 与 `createInvite` 的 ACTIVE 本租户校验。

反例：D15 切店后旧列表晚到；总店→二店→审批→切回总店，本轮目标仍为二店；批准后、续跑前老板被降权，不得创建邀请；D6 换账号后不得看到上一账号草稿或偏好。

AC-01 以 turn / run / approval / invite 四处 `store_id` 一致为通过，不能只看卡面。

#### 2.3.2 邀请期限与创建幂等（FR-02、AC-02、BR-05）

`sys-store-team.pack.ts:226-229` 创建时只传 `storeId+role`，服务按 168 小时生效。改为补传 `expiresInHours: (args.expiresInDays ?? 7) * 24`。超界由现有 Zod `1..30` 拒绝。回执展示 `expiresAt` 服务端时刻，不用「N 天后」替代。

总管家创建邀请一律向 `createInvite` 传入稳定幂等键：有审批单用 `approvalId`，否则用 `executionId`。`sys_team_create_invite` 是 L2 且非硬红线，渐进授权或 `hitlActionOverrides` 可把它降为自动放行，此时没有审批单，恢复仍可能再次 `executeTool`。先查后插；唯一索引冲突后按该键回读原行，用 `toInviteDto` 返回原邀请（含原 token，仅供回执卡投影），不生成第二条。冲突识别复用现有 PG `23505` 判定。实体无 `invitePath` 字段，路径由 token 生成。`sys_team_list_invites` 的模型可见结果同样去掉 `token` / `invitePath`。设置页 REST 不传该键，行为不变。

#### 2.3.3 可信回执与共享脱敏（FR-04、AC-04、NFR-02）

现状：工具 `data` 含完整 `TeamInviteDto`（token + invitePath）；`tool-plane.ts` 把 `data` 序列化给模型；GET 详情、历史、SSE 把 `tool/result` 原文放进 `role:'tool'`；RECEIPT 卡原样直出；恢复路径不发 A2UI；共享读者拿到未脱敏快照。工作台虽不渲染 tool 行，网络响应仍带原文。回答复制取 `msg.content`。

目标：

- 模型 `data` 去凭证。模型上下文组装（`projectHistoryWithSeqs`、当轮 `loopMessages`、恢复路径单独注入的 `compactionSummaryText`）对历史与当轮文本做同等剥离，避免旧 WAL 凭证回流后再写进正文。剥离必须传入本会话已收集 token，与读者出口同一精确匹配；禁止只剥 `/invite/` 路径。compaction 在生成摘要前先剥 `olderTranscript`。spill 还原给模型或 `read_attachment` 前同样剥路径与 token。
- 新邀请回执卡 WAL 仅存 `inviteId`（及确定性 `surfaceId = sfc_inv_${inviteId}`），不再写入明文 `copyableLink`；历史 WAL 遗留的含 `copyableLink` 回执卡在读者出口按**当前**读者实时角色投影：具备 `team.manage` 时由服务端将 `copyableLink` 替换为 `inviteId`（按本租户 `team_invites` token 映射，找不到则不渲染复制按钮）并去除明文链接；无权读者一律去掉 `copyableLink` / `inviteId` 与复制动作，展示 COPY-06。
- **所有读者**（含老板）的 assistant 正文、thinking、tool 行 content、回答复制、回执卡 props 均不携带 `token` 字段、`invitePath`、`copyableLink`、`/invite/{token}` 与完整 URL。对本次会话已出现过的邀请 token 再做精确匹配；token 从该会话历史 WAL 回执 `copyableLink` 与本会话相关邀请记录收集，`createInvite` 的 token 为 `base64url`，可脱离路径单独出现。完整链接不得出现在正文或卡片 props 中。
- 预览轨脱敏发生在服务端：`agent-sse.gateway.ts` 按连接累积 `text.delta` / `thinking.delta`，对已能判定的完整 `/invite/{token}`、完整 URL 和本次会话已出现 token 剥离后再写出。帧尾保留尚未闭合的路径或 token 前缀，单连接残留上限 256 字符。禁止只对单条 delta 做正则。残留超过 256 字符仍无法判定时，不向浏览器写出该尾巴。关流或轮次结束时丢弃仍无法判定的尾巴，不得把未脱敏尾巴发给浏览器。浏览器缓冲只用于渲染，不能当读者出口。模型上下文先剥干净仍要做。
- 预览连接在放行 `liveReady` 前，从本会话 WAL 回执 `copyableLink` 与邀请记录收集 token 集合。事实轨出现新的邀请回执 `a2ui.surface` 后刷新该集合。`text.delta` 与 `thinking.delta` 共用同一累积器。`tool.progress` 现网只带工具名和等待说明，本批不剥；禁止把工具输出摘要写入该事件。
- 无权读者的回执卡去掉 `copyableLink` 与复制动作，展示 COPY-06。
- 投影覆盖：GET 详情、历史上翻、SSE `snapshot.reset`、`message.committed`（含 tool）、实时 `a2ui.surface`，以及 spill 还原后的 payload。快照投影固定在 spill 还原且 `mergeReplayCardStates` 之后。`mapDurableEventToSseFrames` 的 `message.committed` 与 `a2ui.surface` 使用同一读者函数。
- SSE 每批复验与投影都按 `userId` 重读实时角色和账号状态，再构造读者上下文。建连 `ctx` 只保留 `tenantId` / `userId`。`requireReadableSession`、`loadSnapshot`、`loadEventsAfterSeq` 与读者投影都不得继续用建连时捕获的 `ctx.role`。门店继续沿用该连接已解析的窗口门店，禁止用 `users.store_id` 覆盖老板当前 `X-Store-Id`。
- 历史已写入的完整路径同样走读路径脱敏，不改写 WAL。恢复路径写入的 `tool/result` 与正常路径保持同一无凭证 `data` 形状。`read_attachment` 读 spill 前同样剥路径。compaction 生成摘要前，对 `olderTranscript` 做与模型上下文相同的路径与 token 剥离；恢复注入 `compactionSummaryText` 前继续剥。日志继续只记 `inviteId`。
- 撤回共享、降权、换号：
  1. 可见性变更成功后，用已注入的 Redis 客户端向 `RedisKeys.agentSessionCommittedChannel` 发布唤醒。现网 `AgentSseStreamHub` 没有 `publish`，committed 订阅也忽略载荷，只负责唤醒。各 API 实例上的 `streamSessionDualTrack` 被唤醒后立即走 `verifyAccess`：按 `userId` 重读实时角色和账号状态，门店仍用该连接已解析的窗口门店，失败则 `closeRevoked`。不能只关本机连接。禁止把唤醒复验写成重读 `users.store_id`。
  2. **邀请回执复制升级为白名单 `DIRECT_API`（`team.copy_invite_link`）**：严格遵守 `a2ui-patterns.md` §5.1「`LOCAL_UI` 零网络请求」铁律。`packages/shared/src/a2ui-actions.ts` 的 `A2UI_DIRECT_API_KEYS` 登记 `'team.copy_invite_link'`；`SystemOpConfirmCard` 的 RECEIPT 模式在存在 `inviteId` 时渲染 `action={{ kind: 'DIRECT_API', handlerKey: 'team.copy_invite_link', payload: { inviteId } }}`。工作台宿主 `directApiHandlers['team.copy_invite_link']` 执行两步校验并写入剪贴板（不新增任何商家 HTTP 路径，且不依赖 50 条快照消息窗口）：① 若处于会话中，先调 `GET /api/v1/merchant/agent/sessions/:id` 仅校验 HTTP 200 可读性（**绝不**在返回的 50 条消息里查找 `surfaceId`，历史翻页 100% 可用；401/403/404 立即失败关闭并调用 `stripLocalInviteCopy()`）；② 调用现有受 `team.manage` 保护的 `GET /api/v1/merchant/team/invites` 按 `inviteId` 找到有效邀请，经 `resolveShareableUrl(invite.invitePath)` 拼接完整 URL 写入 `navigator.clipboard.writeText`，成功后按钮切 `✓ 已复制`。审批详情、画廊等未注册该 `directApiHandlers` 的宿主天然失败关闭。
  3. 关流或开始重连时禁用复制并清本地回执 `inviteId`/复制入口；重连得到 401/403/404 或会话不可读时保持清除。
- 仍具备 `team.manage` 且会话仍可读的窗口（例如老板撤回共享后自己的窗口）保留复制。不得只 toast。降权、停用、换号目前没有独立的跨实例唤醒入口，继续靠 keepalive 前 `reverifyAuth`（最长约 15 秒）关流；这期间点击复制会被 `DIRECT_API` 后端 `team.manage` 实时鉴权 403 直接拦截并失败关闭。可见性变更仍须立即 Redis 唤醒。

采用 `DIRECT_API`（`team.copy_invite_link`）后，既遵守五类动作「`LOCAL_UI` 零网络请求」红线、无需新增 HTTP 路径、彻底消除 50 条快照窗口误杀历史页，又避免客户端长期持有明文邀请链接。

#### 2.3.4 审批续跑与计划卡（FR-03、FR-05、AC-03、AC-05）

- `handleHitlDecide` 使用返回的 `turnStatus` 更新本地状态，并 `refreshSessionDetail`。
- 同键重放 decide 返回 `turnId` 与当前 `turnStatus`。前端遇到 409 / `idempotentHit` 只读刷新，不再次批准。
- `applyTurnStateEvent`：同轮 `QUEUED` 必须把 `activeTurn.status` 更新为 `QUEUED`，不得留在 `WAITING`。
- SSE 看门狗：阈值取 `2 × KEEPALIVE_INTERVAL_MS`（30s）。网关每 15s 写 keepalive，且写前还要复验、写后还要扫 PG，阈值不得等于一个 keepalive 周期。`reader.read()` 收到任意字节（含 keepalive 注释）都重置计时器；`parseSseFrame` 会丢弃注释行，不能只在业务帧后续期。超过 30s 仍无任何字节才视为连接失活；重连失败后再 **只读拉取一次** 已投影 GET 快照。`onFatalError` 若为 401/403/404，只回收本地复制，不再拉快照。健康 HITL 等待期间 keepalive 仍到达，**不得**因无业务帧轮询快照。一次失活只核对一次；仍未知则展示 COPY-07。
- 恢复是否已交付以 `appliedAtEventSeq !== null` 为准。`signalTurn` 把账本标为 `COMPLETED` 只表示裁决已写入，**批准后的首次执行仍必须 `executeTool`**。禁止写「账本已是 COMPLETED 时不得再次 executeTool」。
- 执行前重读裁决人实时角色，并按该工具权限校验。邀请工具在裁决人失去 `team.manage` 时失败且不创建邀请。
- `turn-recovery.ts` / `turn-recovery-signals.ts`：HITL 批准恢复与 OAuth 恢复路径在 `executeTool` 成功返回 `emittedA2uiCards` 时，均与 `step-loop-tools.ts:692-697` 一样持久化 `a2ui/surface`，payload 使用 `{ message: card }`（覆盖 `sys_team_create_invite`、`sys_team_create_member_direct`、`sys_team_reset_password` 等全部回执卡）。按 `surfaceId` 幂等，重复恢复不追加第二张回执。
- 计划卡 `surfaceId` 改为 `sfc_plan_${planId}`，同步修正单测，断言必须通过 `validateA2UIMessage`。旧 `srf_` 帧继续走现有降级摘要，不展示协议错误原文。
- `WecomCodeConfirmCard` 与邀请回执复制均经 `resolveShareableUrl` 补全完整可访问域名。
- 过程展开控件改为双向可展开/可收起（`查看过程 ▾` / `收起过程 ▴`）。

#### 2.3.5 审核按模态分流（FR-11、AC-11、BR-11）

现状：规划器只过滤 `moderation` 能力；`moderation.check` 把整批 items 交给当前候选；KB 把最多 16 条文字和图片混批，文字 `slice(0, 4000)`；图文联合审核要求恰好一段文字加一张图片，文本上限 2000 字。`executeModalityWithGovernance` 同时服务 embedding / OCR / speech，不能把审核过滤写进该通用管道。

目标：

- `resolveModerationNeed(items)` → `text` | `image` | `text_image` | `file`。
- 过滤点放在 `createModerationCapability`。现网 `executeModalityWithGovernance` 会按 `target.profile` **再次**解析完整 `fixedChainJson`，因此不能只在 `check()` 里算出需求却仍把原 profile 原样交给管道。交接方式：给治理管道增加**仅审核使用**的可选 `candidateFilter`；审核能力传入该钩子，管道在 `resolveModalityCandidatePlan` 之后、估价与 `acquireOrThrow` 之前过滤候选，并立刻用过滤后的列表替换 `plan.candidates` 与 `plan.totalTimeoutMs`，随后重算 `deadlineMs` / `leaseTtlMs`、估价、`lastCandidate` 和 attempt 循环。过滤后为空则在占租约前 Fail-Close。禁止改 embedding / OCR / speech 的通用选模语义，也禁止改走 `mode:'model'`（会丢掉 profile 超时，且 fallback 最多 4 个）。
- 候选模态优先取内置服务目录 `modalities`。`direction` 为 `output` 的服务只从 **KB 入库与切片改正文** 的候选中排除，避免文字落到输出审核；playground 试跑输出审核、媒资输出复检仍可选 `output` / `both`。调用方标记不得靠调用栈猜测，也不得用 `billingContext.parentBizKey === 'kb.ingest'`：该字段只在 Hold 成功后才有，平台租户或未占 Hold 时会漏标。`ModerationCheckRequest` 增加可选 `inputModerationOnly?: boolean`。KB 入库与切片改正文必须传 `true`；playground 与媒资复检不传或传 `false`。`createModerationCapability` 仅在该标记为真时排除 `output`。非内置服务再读资产 `supportedModalities`。非内置回退若配置缺失，Fail-Close，禁止用 schema 默认 `['text','image']` 把单模态模型当成全模态。
- 禁止文字请求落到图片模型；主备只在过滤后的同模态列表内切换。`VALIDATION_FAILED` 不得跳到不同模态。
- 单模态服务可对同类型 items 逐条请求（现有 `buildRequests`）；联合服务每次只接受 1 文本 + 1 图片。调用方必须先拆批，规划器不再接收混模一批。
- 文字窗口与图片条目都改为逐条 `moderation.check`，不再把最多 16 条塞进同一次 `check()`。现网单次审核 `attemptTimeoutMs=15000`、`totalTimeoutMs=30000`，单模态 `buildRequests` 会在同一次 `check()` 内串行打上游，16 条会打满超时。异步媒资输出复检同样逐条送审。
- KB 入库按 §2.1.2 拆分；切片改正文（`updateChunk`）须查询该切片关联的 `kb_chunk_assets`：无图走 2000 字窗口纯文字审核，有图按窗口 × 图片走图文联合审核（闭合“先传合规图文、再改违规正文绕过联合审核”缺口，与 PRD FR-11 对齐），禁止 `slice(0, 4000)` 截断。窗口字符计数与护栏一致，使用 `[...text].length`。切片改正文补与入库相同的 Hold 心跳；超时或心跳失败则 Fail-Close，不留下半更新。
- 图文联合审核按窗口 × 图片串行送审，不做跨条目并发。单条问答上限按现 schema：回答 10000 字、附件 10 张，最坏约 6×10 次联合调用。`QA_SET` 单次最多 500 条，纯文字短问答至少 500 次文字审核。现网 `acquireModelSlot` 超 RPM 立即 `MODEL_RATE_LIMITED`，不会等待。不改全局 rate limiter，也不改 `QA_SET` 500 / 回答 10000 / 附件 10 的产品上限。
- 最坏规模与预算（种子 `safety.moderation.tenantRpmLimit = 180`，现网入库版本锁与并发槽 `maxDurationMs = 7_200_000`）：

| 场景 | 最坏审核次数 | 仅按 RPM 180 的下限耗时 | 现网 120 分钟锁/槽 |
|---|---|---|---|
| 纯文字 `QA_SET` 500 条短问答 | 500 | 约 3 分钟 | 够 |
| 单条带图长问答 / 带图切片改正文 | 60 | 1 分钟内 | 够 |
| 带图 `QA_SET` 500 条，每条 10000 字 + 10 图 | 30,000 | 约 167 分钟 | 不够 |

- KB 入库遇到 `MODEL_RATE_LIMITED` 时，等到下一分钟窗口再重试该条，单次等待上限 65 秒；同一文档可多次等待。单次等待后仍 429 则整篇 Fail-Close。**入库版本锁（`kb-ingest.pipeline.ts`）与并发槽 `acquireKbIngestSlot`（`kb-ingest-concurrency.ts:52`）共用常量 `KB_INGEST_MAX_DURATION_MS = 14_400_000`（4 小时）同步提升**，避免第 120 分钟并发槽先过期导致 `assertKbIngestLease` 409 反复重入。Hold 继续 300s TTL + 60s 心跳，等待期间心跳不得停。锁或槽续期失败、或将超过 4 小时上限时 Fail-Close，文档保持失败态，商家可读原因用 COPY-13 或稍后重试。**切片改正文（`updateChunk`）是同步 HTTP 接口**：无图最多 5–6 次文字审核，带图最坏 60 次图文联合审核；同步接口遇 `MODEL_RATE_LIMITED`（429）**不做 65s 长等待**，立即快速失败返回可读 429 提示“审核通道繁忙，请稍后重试”，不留下半更新，避免打爆 HTTP 网关超时。不改回只审前 2000 字，也不为省调用改回混批。
- 管理端 playground 接口当前允许文本最长 8000 字，护栏上限是 2000 字。超过 2000 字直接返回可读超长错误：先 trim，再按 `[...text].length > 2000` 拒绝。图文仍最多一段文本加一张图。
- 异步媒资输出复检改为逐条 `moderation.check`；若只含图片，过滤后走图片模型。该路径允许 `direction` 为 `output` 或 `both`，且不传 `inputModerationOnly`。逐条幂等键为 `mod:{job.id}:{outputIndex}`，避免重试时后图命中前图结果。
- 商家可见错误用 PRD COPY-13，不暴露服务码。
- 实施时把图文模型加入现链，并写明空链环境的补齐步骤。

#### 2.3.6 一轮展示、费用与控制（FR-06～FR-08、AC-06～AC-08）

- Feed 按 `turnId` 聚合：用户消息开启一轮，后续助手/工具/卡片归入同一轮，只渲染一次管家身份。`ProjectedSessionMessage` 当前没有 `turnId`。真源是 `agent_events.turn_id`（可空），不要依赖 payload，也不要把 `turnId` 塞进 A2UI 卡片 schema。第二批须扩展 `packages/agent-runtime` 的 `LingshuSessionEvent`、`packages/db` 的 `DurableSessionEventView` / `toLingshuSessionEvent`，让快照与历史上翻带出该列；实时 SSE `message.committed` 走 `mapDurableEventToSseFrames`，该路径当前不经过 `toLingshuSessionEvent`，必须单独写入 `turnId`。实时 `a2ui.surface` 涵盖 `a2ui/surface`、`plugin:lingshu/hitl-suspended`、`plugin:lingshu/auth-suspended` **全部 3 条分支**，统一将 SSE 帧 `data` 封装为 `{ message: A2UIV1Message, turnId: AgentTurnId | null }`（前端解包兼容裸消息；同时 `plugin:lingshu/hitl-suspended` 在实时分支按 `liveReaderCtx` 重算 `canDecide`/`cannotDecideReason`）。`ProjectedSessionMessage.turnId` 落在 `packages/shared`。若 A2UI 先于助手消息到达，服务端 `upsertSurfaceIntoMessages` 与客户端 `applyA2uiSurfaceEvent` 合成的 assistant 消息都必须继承该事件 `turnId`。无 `turnId` 的历史消息保持单条，不跨轮合并。
- 默认一行业务进展（COPY-01）；详细过程可展开可收起（COPY-02）。`AGENT_TOOL_STEP_LABELS`（`packages/shared/src/agent-labels.ts`）补全 `plan_board`、`geo_*`、`viral_*`、`wecom_*`、`asset_*`、`media_*`、`desktop_*`、`routine_*`、`kb_ingest` 中文标签，彻底消除「执行业务工具处理」。`AiReasoningBlock` 去掉 `{content.length} 字`。默认不展示原始推理或内部协议报错。
- 历史步骤使用真实终态，不再一律 `complete`。工具行继续不渲染给商家。
- 一轮底部一处费用：优先 `agent_runs.consumed_credits` 按 `turnId` 汇总；结算中显示「费用结算中…」；取消且用量未知显示 COPY-09；暂停与待审批不提前显示最终费用。
- 402 卡：`requiredPoints` 缺失或为 0 时不渲染「还差 0」，只展示已知余额；发送失败恢复原文、附件与技能。
- **5 态控制条与发送模式重构（D11）**：
  - `WorkbenchTurnControlBar`：空闲隐藏；`RUNNING` 保留 `暂停` + `停止`；`WAITING(HITL)` **隐藏“暂停”**，改为 `查看待确认`（滚至并轻高亮待审卡）+ 弱化 `取消本轮`；`WAITING(ASYNC/TIMER)` 展示离页继续提示 + 弱化 `停止`；`PAUSED` 展示 `继续执行`（primary）+ `停止`（及待生效补充条数）；失活未知仅给只读 `查看进度`。
  - `WorkbenchComposer`：空闲隐藏模式控件；活动轮中在发送按钮旁提供显式二选一胶囊（`下一条执行` vs `补充当前任务`，暂停态注明“继续后生效”），彻底消除原幽灵按钮“显示排入下一条、点下切纠偏”的语义反转。
- **确认卡与审批弹窗视觉修复**：
  - 消除 `SystemOpConfirmCard`、`BusinessProfileUpdateCard`、`KbChunkEditConfirmCard` 与 `LiquidSurfaceFrame` 叠加导致的双打勾 `✓ ✓`，按 `APPROVED`/`REJECTED`/`EXPIRED`/`CANCELLED` 传递正确 `convergedTone`（驳回/取消不画绿勾）。
  - 移除 `HitlApprovalCard`（`:353-358` 与 `:519`）对非内容审批硬编码的“已完成发布前合规检查”。
  - 修复 `ApprovalInspectModal` 缺失 `onInspectModal`、漏传 props、以及 `EXPIRED`/`CANCELLED` 绿色徽章；`WorkbenchPage` 补齐 `geo_citation_evidence` 弹窗路由；`SubagentResultModal` 不暴露裸 `delegationId`。
- 重试成功且输入仍等于已发送快照时清空草稿；用户已改过的新草稿保留。
- 跨店打开历史：提示 COPY-14，提供切店并保留返回，不静默开空白新会话。
- 用户上滚时不强制粘底。

#### 2.3.7 偏好与草稿（FR-09、AC-09）

发送成功后恢复该用户该企业的思考/联网偏好，不再写回 `EMPTY_DRAFT` 的 AUTO。切菜单、刷新、新会话读取同一 localStorage 键 `ls.workbench.prefs:{tenantId}:{userId}`。换账号或换企业读新键。能力不可用时按钮禁用并展示原因。草稿键 `ls.workbench.draft:{tenantId}:{userId}:{storeId}:{sessionId|__new__}`，切店不串稿。退出登录后旧键仍在本机，但新主体读自己的键（D6）。

#### 2.3.8 知识引用（FR-10、AC-10）

`kb_search` 已返回 `documentTitle`、`pageNo`、`sectionPath`、`content`。运行时在命中后发射 `kb_citations` 卡，字段至少包含：`documentTitle`、可选 `pageNo` / `sectionPath`、可展示片段、引用状态（未检索 / 零命中 / 命中未采用 / 确实引用 / 检索故障）。点击用现有居中 Modal 看片段（`INSPECT_NAV`）。零命中展示 COPY-11。无权/删除/过期不返回原文，卡片解释原因。联网继续用 `web_sources`，两组分开。模型正文与卡片都禁止输出内部文档编号（`documentId` / `chunkId`）。

#### 2.3.9 澄清与既有能力回归（FR-12、FR-13、AC-12、AC-13）

- 目标门店、角色、期限齐全时直接出邀请审批卡，不再先要文字确认。缺项只补问缺项。
- 角色枚举（`SYS_TEAM_CREATE_INVITE_ARGS_SCHEMA` 等）补齐中文同义词描述（如「运营/运营决策/运营专员」→ `store_operator`）；全局提示明确“L2/L3 工具直接调用即弹交互审批卡，不要先文字追问确认”与“严禁输出内部 ID”；`sys_store_team` 目录描述补齐“加入申请”以区分 `sys_approval`；消除 `geo_draft_anchor_page` 与 `geo_publish_anchor` 的无效双层审批。
- 查询加入申请必须调用 `sys_team_list_join_requests`，禁止用 `sys_approval_list` 代替。
- 店长/运营邀请立即 COPY-12。
- 提示词禁止输出内部文档编号、工具标识和协议错误原文。
- 不改会话管理、技能、连接器、附件、合规、审批中心、管家设置、主动托管、播报的主路径。桌面离线、连接器未授权、合规拦截沿用原位说明。

#### 2.3.10 全系统 17 个能力包契约、A2UI 协议与状态同步加固（FR-14、FR-15、AC-14、AC-15、D10）

1. **静态内省预算扩容（P0-1）**：`orchestrator-introspection.plugin.ts` 将 `MAX_STATIC_INTROSPECTION_CHARS` 由 `1200` 扩容至 `3200`（并紧凑化单行格式），确保全部 17 个能力包完整注入，不再静默截断尾部 `sys_geo`/`sys_viral`/`sys_wecom`/`open_web`/`open_media`/`open_desktop`。
2. **权限与 HITL 治理闭环（P0-2）**：
   - 将 `media_generate_video` 与 `geo_batch_syndicate_dispatch` 注册进 `ALL_SYSTEM_PACK_GOVERNANCE_SPECS`（`system-pack-governance.ts`），并将 `geo_batch_syndicate_dispatch` 权限由 `content.generate` 修正为 `content.publish`。
   - `sys-viral.pack.ts` 全部 5 个工具补齐 `requiredPermission` / `isReadOnly`，`viral_submit_or_publish` 补齐 `requiredPermission: 'content.publish'` + `hitlLevel: 'L2_INLINE_CONFIRM'` + 治理注册，移除缺依赖时的假数据兜底 `vtsk_preview`。
   - `sys-wecom.pack.ts`（`prepare_channel_code`/`prepare_add_keyword`/`prepare_handback`）与 `sys-routine.pack.ts`（3 个 `propose_*`）补齐 `beforeHitlGuard`，未绑定企微、会话不存在/归属不符/已处于 `AI_HOSTED` 或无权时在审批前直接拦截。
   - `sys-geo.pack.ts`（`geo_trigger_probe`/`geo_draft_syndicate_content`）、`sys-viral.pack.ts`（`viral_feed_and_deconstruct`/`viral_generate_drafts`）、`sys-routine.pack.ts`（`sys_routine_run_now`）补齐 `meterKey` 余额前置预检。
   - 对齐 `open-desktop.pack.ts` 与 `system-pack-governance.ts` 的 `desktop_zhihu_article` 权限声明；修正 `geo-approvals.ts`/`sys-wecom.pack.ts` 硬编码 `canDecide: true`。
3. **A2UI v1.0 协议信封全量修复（P0-3）**：
   - `sys-viral.pack.ts`（3 工具）：改用标准 `ToolA2uiResultMarker`（`{ __a2uiSurfaces: [A2UIV1Message], data }`），补齐 `version: '1.0'` + `updateComponents`，组件名改为已注册的 `viral_deconstruct_card` / `viral_draft_card` / `viral_publish_card`，禁止 `items: []`。
   - `sys-wecom.pack.ts`（`sys_wecom_daily_brief` + 3 个 HITL 构建器）：改用标准 `ToolA2uiResultMarker` 与 `{ version: '1.0', updateComponents: { surfaceId, components } }`。
   - `open-desktop.pack.ts`（`buildDesktopExecutionCard`）：拆离非法 `createSurface + updateComponents` 双键对象，仅输出合法 `updateComponents` 消息。
   - `sys-kb.pack.ts`（`sys_kb_add_qa` / `sys_kb_ingest_attachment`）：传给 `kb_ingest_summary` 的 `title` 截断至 `<= 120` 字符。
4. **12 张业务审批卡 Schema 对齐与 SSE + 快照回放统一收口（P0-4，闭合 R2-01）**：
   - **`.strict()` Schema 与 ID 契约适配（`packages/shared`）**：
     - `packages/shared/src/wecom.ts`：`WecomCodeConfirmCardPropsSchema` 与 `WecomOpsConfirmCardPropsSchema` 补可选 `cannotDecideReason: z.string().max(200).optional()`。
     - `packages/shared/src/geo.ts`：`GeoAnchorSyncCardPropsSchema` 与 `GeoPublishApprovalCardPropsSchema` 补可选 `cannotDecideReason: z.string().max(200).optional()`；两者 `resolvedState` 保持字符串枚举兼容现有 UI，并补齐缺失终态（`GeoAnchorSyncCardPropsSchema` 补 `'APPROVED_WITH_EDITS'`、`'CANCELLED'`；`GeoPublishApprovalCardPropsSchema` 补 `'EXPIRED'`、`'CANCELLED'`）。
     - `packages/shared/src/viral.ts`：`ViralDraftCardPropsSchema.approvalId` 放宽为 `z.union([ViralApprovalIdSchema, HitlApprovalIdSchema]).optional()`，兼容 `vapp_*` 与 `hitl_approvals.id`（`hitl_*`）。
     - `packages/shared/src/a2ui-catalog.ts`：`temp_hire_confirm` 与 `KbChunkEditConfirmCardPropsSchema` 补可选 `canDecide?: boolean`、`cannotDecideReason?: string`，使 12 张卡全部支持统一 `canDecide`/`cannotDecideReason` 写入而不撞 `.strict()`。
   - **事件类型与 Builder 契约对齐**：
     - `packages/shared/src/agent-durable.ts`：`CardStateEventKind` 补齐 5 个枚举（`'routine_config_confirm' | 'geo_multi_syndicate' | 'viral_draft_card' | 'wecom_code_confirm' | 'wecom_ops_confirm'`）。
     - `packages/agent-runtime/src/adapters/db-hitl-gate.ts`：`HitlCustomCardResult.cardKind` 补齐 `'geo_anchor_sync_card' | 'geo_publish_approval_card' | 'geo_multi_syndicate' | 'viral_draft_card' | 'wecom_code_confirm' | 'wecom_ops_confirm'`。
   - **统一收敛常数与异构 `resolvedState` 映射**：
     - 在 `packages/shared/src/a2ui-catalog.ts` 导出 `HITL_CONVERGEABLE_CARD_COMPONENTS`（全部 12 卡）与纯函数 `formatConvergedResolvedState(component, resolvedStateObj)`：对 `geo_anchor_sync_card`/`geo_publish_approval_card` 提取字符串枚举 `resolvedStateObj.status`，对其余 10 卡返回对象型 `HitlApprovalResolvedState`。
     - `agent-session-snapshot.service.ts`（`mergeReplayCardStates`）与 `workbench-sse-reducer.ts`（`applyCardStateEvent`）共同调用该函数；且 `applyCardStateEvent` 允许 `payload.cardKind === 'hitl_approval'`（如超时清扫事件）按 `approvalId` 兜底收敛全部 12 张卡（排除 `system_op_confirm` 的 `RECEIPT` 模式），确保回放与 SSE 写入后 12 张卡全部通过 `validateA2UIMessage(..., { allowServerBusinessCatalog: true })`。
5. **丢参数与隐私脱敏修复**：
   - `sys-lead.pack.ts`（`sys_lead_handoff`）透传 `args.note`；`sys-geo.pack.ts`（`geo_draft_anchor_page`）与治理 Schema 对齐；`sys-compliance.pack.ts`（`update_or_delete_blacklist`）审批卡展示词条、`severity` 与 `suggestedReplacement`。
   - `sys-overview.pack.ts:86` 与 `agent-projection.helpers.ts:53` 对无昵称成员使用脱敏手机号掩码（如 `138****1234`），严禁回落未脱敏明文手机号。

### 2.4 供评审的代码设计（for review check）

关键骨架见同目录 [CODE_DESIGN.md](./CODE_DESIGN.md)。主文只保留决策，代码片段只维护一份。示意代码未实现、未跑测试。

### 2.5 不变量、失败状态与恢复

| 不变量 | 保证机制 | 失败后状态 | 恢复动作 | 验证 |
|---|---|---|---|---|
| 执行目标不漂移 | 入队钉会话门店；Worker 先读 session 再装 ctx；禁用 `users.store_id`；跨店点名禁渐进授权绕过 | 绑定门店冻结 → fencing 早退落 `FAILED(STORE_FROZEN)`、`runId: null`（允许合法无门店全局/主动托管会话） | 用户切回正确门店后新开会话 | AC-01：turn/run/approval/invite 四处 `store_id` |
| 期限不被静默改写 | 天数换算小时写入 `expiresInHours` | 超界拒绝，不创建 | 用户改天数后重发 | AC-02 对 `team_invites.expires_at` |
| 批准后续跑可见 | decide 回执 + 恢复补 A2UI + 连接失活才拉快照 | 流中断则界面停在只读「查看进度」 | 只读拉快照，不重放批准 | AC-03 双窗口/断流；健康等待不轮询 |
| 一次意图一条邀请 | HITL 幂等键 + `team_invites.idempotency_key=approvalId` + `appliedAtEventSeq` | 未知结果不二次创建 | 对账已有邀请记录 | 重放 decide 后邀请仍 1 条 |
| 降权后不继续写 | 恢复执行前重读裁决人实时角色 | 失权则工具失败，不创建邀请 | 重新授权后由用户再次发起 | AC-01 降权 |
| 凭证最小可见 | 读者出口覆盖全部读者通道；完整链接只留授权回执卡；失权立即清本地复制 | 失权后旧窗口不能复制 | 重新登录/授权后再投影 | AC-04 双账号；查详情/历史/SSE/tool/日志无 token |
| 审核不串模态 | `createModerationCapability` 过滤 + KB 拆批 + 2000 字窗口 | 缺模或非 pass → 入库失败 | 改内容或补配置后重试 | AC-11 调用记录中的模型与模态 |
| 费用展示不改账本 | 只改展示，停止后冻结仍按现规则 | 用量未知显示待核算 | 现有结算/补偿 | AC-07 对照 hold |

命中案例：D6/D7/D15/D16（上下文）、审批恢复（09）、审核批量 N=1/16/17 与多图（07）。

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| Worker 仍先装 ctx 再读 session | 回落到错误门店 | 装载顺序写入 CODE_DESIGN；空值失败，不读 `users.store_id` | 真机二店会话邀请，核对四处 `store_id` |
| 审批恢复漏发回执卡 | 批准后仍无复制入口 | 恢复路径与正常路径共用发射函数，payload 键 `message` | 批准后不刷新可见回执 |
| 脱敏只做 A2UI / 只做前端 | 共享接口 tool 行或正文仍泄露路径 | 服务端读者出口覆盖全部通道；SSE 按当前订阅者脱敏 | 运营读共享会话与网络响应 |
| 失权后本地仍持有复制链接 | 旧窗口继续复制 | 关流或开始重连时禁用复制；重连得到 401/403/404 后清除本地 copyableLink | 撤回后不刷新也不能复制 |
| 恢复沿用裁决快照角色 | 降权后仍创建邀请 | 执行前重读实时角色 | 批准后续跑前降权 |
| 邀请崩溃窗口重复创建 | 一次意图两条邀请 | `idempotency_key=approvalId` 唯一约束 | 重放与恢复后邀请条数 |
| 审核链未加入图文模型或空链种子 | 带图问答 Fail-Close | 实施任务含配置核对；缺模明确失败 | AC-11 真机入库 |
| 把健康待审批当成断流去拉快照 | 放大读负载 | 仅连接失活才核对一次 | 观察审批等待期间 GET 次数 |
| 文字仍按 4000 截断 | 长问答 Fail-Close 或只审前缀 | 一律 2000 字窗口 | 2000/2001 字入库 |
| 停止后误释放冻结 | 账实不符 | 只改展示为待核算，不改结算规则 | 对照 hold 与界面文案 |

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| 商家工作台与 API 同仓发布 | 同仓 | 旧前端不消费 `turnStatus` 时仍可靠 SSE；新前端两者都用 | 先后端投影与 Worker，再前端 |
| 历史计划卡 `srf_` | 读路径已有降级 | 旧帧显示任务摘要，不渲染计划板 | 无需数据迁移 |
| 历史邀请回执含路径 | 读路径脱敏 | 旧事件保留原文，出口脱敏 | 无需改写 WAL |
| `team_invites.idempotency_key` | 可空列，旧行保持空 | 设置页 REST 不传键，行为不变 | 先迁移再发 Worker |
| `safety.moderation` 旧链 | 过滤后可能无可用模 | 缺模 Fail-Close，不跨模态凑合 | 先改链配置再放量入库 |

项目处于首期，代码一步替换；仅对已落库事件做读兼容。

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| T1 执行门店、跨店视角、跨店渐进授权拦截与 14 工具审批归属 | D1 D10 / FR-01、FR-14 | 修改 `apps/api/src/modules/agent/agent.service.ts`、`apps/agent-worker/src/turn-poller.ts`（含 `STORE_FROZEN` fencing 早退）、`packages/agent-runtime/src/adapters/db-hitl-gate.ts`（`resolveHitlStoreId` 与跨店禁渐进授权）、`apps/agent-worker/src/system-packs/sys-wecom.pack.ts`（`sys_wecom_prepare_handback` `checkpointRefExtra.targetStoreId` 与 `beforeHitlGuard`）、`apps/agent-worker/src/system-packs/geo-approvals.ts`、`apps/agent-worker/src/system-packs/sys-geo.pack.ts`、`apps/agent-worker/src/tools/builtin-tools.ts`、`packages/kb/src/services/kb-search.service.ts` | 无 | AC-01、AC-14；turn/run/approval/invite 四处 `store_id`；跨店点名不绕过审批；冻结门店落 `STORE_FROZEN`；允许合法无门店全局/托管会话；真机 PG 集成，测后清数据 |
| T2 邀请期限、无凭证 data、创建幂等、丢参数与手机号脱敏 | D2 D9 D10 / FR-02、FR-15 | 修改 `apps/agent-worker/src/system-packs/sys-store-team.pack.ts`（创建与列表去凭证、稳定幂等键、确定性 `sfc_inv_${inviteId}` 与 `inviteId` props）、`apps/api/src/modules/team/invite.service.ts`、`apps/api/src/modules/team/team-invite.store.ts`、`packages/db/src/schema/team.ts` 与迁移（`team_invites.idempotency_key`）、`apps/agent-worker/src/system-packs/sys-lead.pack.ts`、`apps/agent-worker/src/system-packs/sys-compliance.pack.ts`、`apps/agent-worker/src/system-packs/sys-overview.pack.ts`、`apps/api/src/modules/agent/agent-projection.helpers.ts` | T1 | AC-02 对 `expires_at`；HITL 与自动放行重放都不产生第二条邀请；AC-15 无明文手机号与丢参数 |
| T3 回执发射、恢复补卡（HITL+OAuth）、读者出口脱敏与 `DIRECT_API` 复制 | D3 D8 D10 / FR-03、FR-04、FR-15 | 修改 `packages/agent-runtime/src/runtime/turn-recovery.ts`、`packages/agent-runtime/src/runtime/turn-recovery-signals.ts`（HITL 与 OAuth 均补发 `emittedA2uiCards`）、`packages/agent-runtime/src/core/compaction.ts`、`packages/agent-runtime/src/core/session-format.ts`、`apps/agent-worker` 向恢复路径注入 `loadLiveUser`、`apps/api/src/modules/agent/agent-session-snapshot.service.ts`（含 `mapDurableEventToSseFrames` 与 `mergeReplayCardStates` 之后投影、历史 WAL `copyableLink` 转 `inviteId`、实时 `hitl-suspended` 重算 `canDecide`）、`apps/api/src/modules/agent/merchant-agent.routes.ts`、`apps/api/src/modules/agent/agent-sse.gateway.ts`、`apps/api/src/modules/agent/agent-session.service.ts`、`packages/agent-runtime/src/tools/read-attachment.tool.ts`、`packages/shared/src/a2ui-actions.ts`（登记 `team.copy_invite_link`）、`packages/shared/src/a2ui-catalog.ts`（`SystemOpConfirmCardPropsSchema.inviteId`）、`packages/ui/src/ai/system-op-confirm-card.tsx`、`packages/ui/src/ai/wecom-cards.tsx`（`resolveShareableUrl`）、`apps/web-merchant/src/pages/workbench/useWorkbenchController.ts`（`directApiHandlers['team.copy_invite_link']` 与 403 回收） | T2 | AC-03、AC-04、AC-15、NFR-02；详情/历史/SSE/tool/日志无 token；长会话>50条历史页复制可用；撤回/降权后旧窗不刷新点击复制失败关闭；`LOCAL_UI` 零网络请求 |
| T4b 静态内省扩容、审批绕过修复与前置门禁补齐 | D10 / FR-14 | 修改 `apps/agent-worker/src/plugins/orchestrator-introspection.plugin.ts`（含 17 包拼接长度不截断单测）、`apps/agent-worker/src/system-packs/system-pack-governance.ts`、`apps/agent-worker/src/system-packs/open-media.pack.ts`、`apps/agent-worker/src/system-packs/geo-approvals.ts`、`apps/agent-worker/src/system-packs/sys-viral.pack.ts`、`apps/agent-worker/src/system-packs/sys-wecom.pack.ts`、`apps/agent-worker/src/system-packs/sys-routine.pack.ts`、`apps/agent-worker/src/system-packs/open-desktop.pack.ts` | T1 | AC-14；17 包全部可见，高风险写与扣费必经权限/预检/HITL，越权与零余额 `hitl_approvals` 零新增 |
| T4 全量 A2UI 协议修复、12 卡 Schema/终态收口与可收起过程 | D10 / FR-05、FR-15 | 修改 `packages/shared/src/geo.ts`、`packages/shared/src/wecom.ts`、`packages/shared/src/viral.ts`、`packages/shared/src/agent-durable.ts`（`CardStateEventKind`）、`packages/shared/src/a2ui-catalog.ts`（`HITL_CONVERGEABLE_CARD_COMPONENTS`、`formatConvergedResolvedState`、`temp_hire_confirm`/`KbChunkEditConfirmCardPropsSchema`）、`packages/agent-runtime/src/adapters/db-hitl-gate.ts`（`HitlCustomCardResult.cardKind`）、`packages/agent-runtime/src/tools/plan-board-tools.ts` 及测试、`apps/agent-worker/src/system-packs/sys-viral.pack.ts`、`apps/agent-worker/src/system-packs/sys-wecom.pack.ts`、`apps/agent-worker/src/system-packs/open-desktop.pack.ts`、`apps/agent-worker/src/system-packs/sys-kb.pack.ts`、`apps/web-merchant/src/pages/workbench/workbench-sse-reducer.ts`、`apps/api/src/modules/agent/agent-session-snapshot.service.ts`、`apps/web-merchant/src/pages/workbench/WorkbenchMessageFeed.tsx` | T4b | AC-05、AC-15；全量卡片及 12 卡经 `mergeReplayCardStates` 后均过 `validateA2UIMessage(..., { allowServerBusinessCatalog: true })`；7 张业务审批卡 SSE（含 `hitl_approval` 兜底）+ 刷新均收敛 |
| T5 审核模态过滤与 KB 拆批 | D5 / FR-11 | 修改 `packages/model-runtime/src/types.ts`（`inputModerationOnly`）、`packages/model-runtime/src/capabilities/moderation.ts`（传入 `candidateFilter`）、`packages/model-runtime/src/core/modality-pipeline.ts`（`let plan`、占租约前过滤、`MODERATION_NO_CANDIDATE` `retryable: false`）、`packages/model-runtime/src/core/async-job-helpers.ts`（输出复检逐条与分图幂等键）、`packages/kb/src/services/kb-ingest-concurrency.ts`（`KB_INGEST_MAX_DURATION_MS = 14_400_000` 同步并发槽 4 小时）、`packages/kb/src/services/kb-ingest.pipeline.ts`（拆批、RPM 等待、版本锁 4 小时）、`packages/kb/src/services/kb-management.service.ts`（`updateChunk` 查 `kb_chunk_assets` 按模态分流、2000 字窗口、Hold 心跳、`inputModerationOnly`、同步 429 快速失败）；管理端 playground 超 2000 字返回可读错误；核对并更新 `safety.moderation` 链与种子 | 无 | AC-11；查真实 `model_key`；纯图片不得落到图文模型；覆盖 2000/2001 字、带图与无图切片改正文、版本锁与并发槽 4 小时一致 |
| T6 审批回执消费、断流核对与双打勾/弹窗修复 | D4 D10 / FR-03、FR-15 | 修改 `apps/web-merchant/src/pages/workbench/useWorkbenchController.ts`、`apps/web-merchant/src/pages/workbench/workbench-sse-reducer.ts`、`apps/web-merchant/src/api/sse-stream.ts`（独立 `AbortController` + `AbortSignal.any` 30s 看门狗）、`apps/api/src/modules/agent/agent-hitl.service.ts` 重放回执、`packages/ui/src/ai/system-op-confirm-card.tsx`、`packages/ui/src/ai/business-profile-update-card.tsx`、`packages/ui/src/ai/kb-chunk-edit-confirm-card.tsx`、`packages/ui/src/ai/hitl-approval-card.tsx`、`apps/web-merchant/src/pages/workbench/ApprovalInspectModal.tsx`、`apps/web-merchant/src/pages/workbench/WorkbenchPage.tsx` | T3、T4 | AC-03、AC-15、NFR-01；健康等待不出现周期性 GET 快照；零双打勾/驳回绿勾 |
| T7 一轮聚合、费用、5 态控制条/发送模式、工具标签、草稿、跨店提示 | D11 / FR-06～FR-08 | 修改 `packages/shared/src/agent.ts` 的 `ProjectedSessionMessage.turnId`、`packages/shared/src/agent-labels.ts`、`packages/agent-runtime/src/core/types.ts`、`packages/db/src/repositories/agent-event.repo.ts`、`packages/agent-runtime/src/core/session-format.ts`、`apps/api/src/modules/agent/agent-session-snapshot.service.ts`（`a2ui.surface` 3 条分支统一 `{ message, turnId }` 信封）、`apps/web-merchant/src/pages/workbench/workbench-sse-reducer.ts`（解包信封兼容裸消息）、Feed、Composer、控制条、402 卡、`packages/ui/src/ai/ai-chat.tsx`、`apps/web-merchant/src/pages/workbench/CollabInspectModals.tsx` | T6 | AC-06～AC-08；实时（含审批/OAuth 挂起卡先到）与刷新同一轮结构；5 态控制条与发送模式匹配 |
| T8 偏好与草稿隔离 | D6 / FR-09 | 修改 controller 与存储键 | 无 | AC-09 |
| T9 知识引用卡 | D7 / FR-10 | 修改 `a2ui-catalog.ts`、新增 UI 卡、画廊登记、kb_search 后发射 | T5 | AC-10 |
| T10 澄清与回归 | FR-12 FR-13 | 修改总管家提示、角色枚举中文同义词描述、`sys_store_team` 描述；回归走查清单 | T1～T9 | AC-12、AC-13 |
| T11 UI 门禁 | NFR-03 NFR-04 | 上述 UI 文件 | T7～T9 | `pnpm check:constraints`；`web-design-guidelines` 离线逐行审计，P0/P1 清零 |

第一批对应 T1～T6（含 T4b）；第二批 T7～T9；第三批 T10～T11。每批后端改动后跑受影响模块的真机 PG + Redis 集成测试，临时数据在结束后清理。连接串使用 `TEST_DATABASE_URL=postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai`、`TEST_RLS_DATABASE_URL=postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai`、`TEST_REDIS_URL=redis://localhost:6379/0`。

## 测试缺口

PRD 已给出可判定 AC，但当前仓库检查不能单独证明这些 AC 已通过。现有计划卡单测断言错误前缀 `srf_plan_*`；设置页邀请 HTTP 测试走内存夹具且显式传小时，不经过总管家工具；KB 集成测试把 `moderation.check` mock 成 pass/block；HITL 套件不断言工作台消费 `turnStatus`，也不驱动断流。实施与验收必须另用下列否证字段，不能把现有绿套件当成 AC 通过：

| AC | 必须核对的字段 / 现象 | 现有检查为何不够 |
|---|---|---|
| AC-01 | turn / run / approval / invite 的 `store_id` 同为会话门店；降权后无新邀请 | 只看卡面或账号所属店会假绿 |
| AC-02 | `team_invites.expires_at` 相对创建时刻约 1/7/30 天；31 天拒绝 | 设置页测试不经过总管家工具 |
| AC-03 | ① decide 与同键重放响应含当前 `turnStatus`，本窗不刷新出现回执卡，不得同时显示已批准与等待同一审批；② 重放后该意图键对应邀请仍 1 条，驳回为 0 条；覆盖 HITL 与自动放行；③ 复现走查 F03 半开 stream，只读追平，界面只出现 COPY-07，禁止再次 decide；④ 另测等待约 3 分钟后批准、另一窗口批准或驳回；⑤ 健康待审批等待期间，`GET /sessions/:id` 与 `/messages` 次数为 0，进页首次详情请求不计入 | HITL / 内存 SSE 套件不驱动工作台与半开断流；页面上已有的其他「查看进度」入口不是 COPY-07 |
| AC-04 | 老板可复制；运营只见 COPY-06；撤回后旧窗不刷新、点击复制也不能复制；GET 详情、`/messages`、SSE `snapshot.reset` / `message.committed` / `a2ui.surface`、`role:'tool'`、回答复制剪贴板、预览 `text.delta` / `thinking.delta` 均无 `token` 字段、`/invite/`、完整 URL，以及脱离路径单独出现的本会话 token；API/Worker 结构化日志与 `audit_logs` 只记 `inviteId` | UI 不渲染 tool 行不等于网络响应已脱敏；只扫路径字符串会漏掉 JSON `token` 与裸 token |
| AC-05 | 新计划卡 `validateA2UIMessage(...).ok === true` 且渲染器接受 `plan_board`；旧 `srf_` 只出摘要，不出现协议错误原文 | 现单测断言 `srf_` 会假绿 |
| AC-06 | 同一 `turnId` 只出现一次管家身份；过程可收起；思考块无字数节点；无原始推理和工具标识 | 现 Feed 按消息出头像，现有工作台套件不覆盖 |
| AC-07 | 每轮一处费用，刷新前后相同；对照 `agent_runs.consumed_credits` 与 hold；停止未知显示 COPY-09；零余额不出现「还差 0」 | 只看界面数字不能证明与账本一致 |
| AC-08 | 控制条与空闲/执行/待审批/暂停匹配；重试成功清已发送草稿；跨店 COPY-14；上滚不抢位置；390px 主按钮仍在视窗 | 现有套件不覆盖控制态 |
| AC-09 | 切菜单、刷新、新会话后请求体 `thinkingMode` / `webSearchMode` 保持；换账号/企业读新键 | 只看按钮高亮不够 |
| AC-10 | 引用卡五态；可打开有权限片段；无权/过期不展示原文；无 `documentId`/`chunkId`；联网与企业资料分开 | 现工作台不渲染 KB 命中 |
| AC-11 | 真机入库后按本次 `tenant_id` + `capability_family='moderation.check'` 查 `model_invocation_logs.model_key`。本租户对应 `moderation.check` 行数为 0 直接判失败。`model_invocation_logs` 没有 `provider_model_id`，如需核厂商服务码，再用 `model_key` 关联 `model_assets.provider_model_id`。纯文字当前本地库 `model_key` 为 `mod.qianwen.query_security_check_pro`；纯图片资料必须是 `mod.qianwen.img_query_security_check`，其 VLM 派生文本可另有文字审核记录，但不得出现 `text_img_security_check`；带图问答才对应 `mod.qianwen.text_img_security_check`。2001 字（先 trim，再按 `[...text].length`）入库后，须出现 `idempotency_key` 含 `t0` 与 `t1` 的两条文字审核记录，与 `kb_mod:{documentId}:v{version}:t{windowIndex}:b{batch}` 对齐。切片改正文 2001 字后，须按 `idempotency_key` 前缀 `kb_chunk_mod:{chunkId}:{editSeq}` 看到两个文字窗口，禁止只断言保存成功。N=17 图片须有 17 条图片审核记录；一条多图按图片条数核对。缺模 Fail-Close：临时从共享 `safety.moderation.fixed_chain_json` 去掉对应模态模型，或停用该资产；`finally` 恢复原链与原状态，并失效 `ls:sys:model_runtime:config_ver`。禁止 mock `moderation.check` | mock `moderation.check` 不能证明分流；只看入库成功不能否证截断前缀；只查日志表上不存在的列会让验收无法执行；缺模用例不恢复会污染共享开发库 |
| AC-12 | 目标齐全直接出邀请审批卡；缺项只补问；按本轮 `agent_events.turn_id` 过滤 `event_type='tool/call'`，读取 `payload_json->>'toolName'`。查询加入申请只出现 `sys_team_list_join_requests`，不得出现 `sys_approval_list`；店长/运营 COPY-12 | 只看界面待办不能否证先调了通用审批工具；`agent_events` 没有独立 `toolName` 列 |
| AC-13 | 按 PRD AC-13 能力项勾选，不以 `WALKTHROUGH.md` 的 F01–F15 缺陷编号代替：会话管理、技能、连接器空态、附件、联网、合规标注、审批中心、管家设置、主动托管、播报均仍可用；外部未连接、桌面离线或合规拦截时原位说明原因和下一步；390px 与键盘可完成主路径；`web-design-guidelines` 无 P0/P1。WALKTHROUGH 只作修复前缺陷证据 | 现有回归套件未按本需求清单执行；走查文档本身不是可勾选回归清单 |
| AC-14 | ① 老板 PRO/ENTERPRISE 静态内省输出断言包含全部 17 个 `packCode` 且无截断提示，并补 17 包真实拼接长度单测；② `store_operator` 越权调用及零余额账号调用 `media_generate_video`、`geo_batch_syndicate_dispatch`、`viral_submit_or_publish`、`geo_trigger_probe`、`viral_feed_and_deconstruct`、`sys_routine_run_now` 时，断言 `hitl_approvals` 新增行数为 0；③ 未绑定企微/已托管会话/无权托管在 `beforeHitlGuard` 拦截且 `hitl_approvals` 零新增；④ 全部 14 个门店级工具（含 `sys_wecom_prepare_handback`）审批单 `store_id` 精确等于目标门店，且跨店点名时渐进授权不绕过审批；⑤ 老板全局视角 GEO 发布与跨店指定 `kbIds` 检索命中，无 `'st_default'` | 现有测试未覆盖尾部能力包截断、跨包治理注册、跨店渐进授权拦截与老板全局视角 |
| AC-15 | ① `sys_viral`/`sys_wecom`/`open_desktop`/`sys_kb`(>120字)/`plan_board` 卡片在发射时过 `validateA2UIMessage(..., { allowServerBusinessCatalog: true })`；② 全部 12 张审批卡（重点 7 张新增卡，覆盖 `APPROVED`/`REJECTED`/`EXPIRED`/`CANCELLED` 终态与 `canDecide=false` 无权态）在经 `mergeReplayCardStates` 回放及 SSE `card.state`（含 `cardKind:'hitl_approval'` 超时兜底）更新后，**再次执行 `validateA2UIMessage(..., { allowServerBusinessCatalog: true })` 全绿**；③ HITL 与 OAuth 恢复均落盘回执卡（`sfc_inv_${inviteId}` 去重不双卡）；④ 确认卡单图标且驳回非绿勾、非内容审批无合规文案；⑤ 无昵称成员在概览/审批详情/快照中用正则 `/1[3-9]\d{9}/` 断言 0 命中 | 现有单测未覆盖 12 卡回放后再次协议校验、超时兜底收敛与手机号正则脱敏断言 |

AC-02 判定窗口：`|expires_at - created_at - N*24h| ≤ 5 分钟`，回执时刻与表字段同一秒级。必须走总管家批准路径，覆盖 1/7/30 天、缺省 7 天、31 天拒绝。AC-01 除四处 `store_id` 外，覆盖点名确认、切回总店、店长/运营 COPY-12、冻结店与他租户。现有工作台绿套件不能当这些 AC 的通过证据。

真机用例每次使用唯一 `tenantId`；注入 `TEST_DATABASE_URL=postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai`、`TEST_RLS_DATABASE_URL=postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai`、`TEST_REDIS_URL=redis://localhost:6379/0`；沿用 `requireTestEnv` + `assertTestPing`，跨租户用例使用 `requireTestEnv({ rls: true })`，环境探测失败即停，禁止 `skipIf` 静默跳过。`afterAll` 按本租户删除：`team_invites`、`team_join_requests`、`agent_sessions`、`agent_threads`、`agent_turns`、`agent_runs`、`agent_events`、`agent_thread_states`、`agent_ledger_entries`、`hitl_approvals`、`model_invocation_logs`、`model_async_jobs`、`knowledge_bases`、`kb_tenant_mounts`、`kb_documents`、`kb_parent_chunks`、`kb_child_chunks`、`kb_chunk_vectors`、`kb_chunk_assets`、`kb_document_replay_inputs`、`kb_reindex_jobs`、`kb_search_logs`、`storage_file_parse_caches`、`storage_files`、`credit_accounts`、`credit_buckets`、`credit_holds`、`credit_ledger`、`credit_ledger_allocations`、`audit_logs`、`agent_skills`、`tenant_agent_memories`、`proactive_routines`、`proactive_routine_runs`、`proactive_broadcast_items`、`agent_handoffs`、`leads`、`tenant_agent_bindings`、`geo_*`、`wecom_*`、`users`、`stores`、`tenants`（其中 `viral_*` 与 `capability_*` / 通用能力夹具直接复用已有 [`packages/db/src/testing/viral-fixture-cleanup.ts`](../../../packages/db/src/testing/viral-fixture-cleanup.ts) 与 [`packages/db/src/testing/capability-fixture-cleanup.ts`](../../../packages/db/src/testing/capability-fixture-cleanup.ts)），以及 `ls:{tenantId}:*`。真机登录还会写入 `ls:sys:session:*` 与 `ls:sys:user_sessions:*`，必须按本次测试用户删除，不得只清租户前缀。清理后按这些表断言本租户行数为 0，无关哨兵仍在。禁止整库清理。缺模用例结束后必须恢复共享审核链并失效配置缓存。

尚无独立测试计划。L4 的审批断流、共享失权、审核混批和停止待核算需要把正常/失败/恢复用例落到隔离夹具。建议由编排者决定是否调用 `my-create-test-plan`。本阶段不派发。禁止用 in-memory 邀请测试或 mock 审核充当 AC-02 / AC-11。

---

## 6. 929 增量技术方案 · FR-16～20 工作台液态精修与文内引用

> 增量基线：2026-12-26 定稿 PRD [FR-16～20 / AC-16～20](../spec/PRD.md#workbench-polish) 与唯一视觉高保真主稿 [workbench-liquid.html](./workbench-liquid.html)。本节增量维护，不修改或回退上方 FR-01～15 的已交付记录与不变量。

### 6.1 关键设计决策（D12～D17）

| 编号 | 决策 | 取舍与理由 | 关联需求 |
|---|---|---|---|
| **D12** | **液态语义 Token 下沉 `tokens.css` + 44 种业务卡全量统一 `LiquidSurfaceFrame`** | 在 `packages/ui/src/tokens.css` 沉淀 `--radius-composer(22px)`、`--text-prose(15px)`、`--shadow-liquid-card`、`--shadow-composer`、`--color-signal(#0085FF)`、`--color-halo`、发丝渐隐线 `.workbench-hairline-fade` 与句内引用胶囊 `.workbench-cite-pill`；`.workbench-surface` 去浅蓝渐变与 560px 窄限，统一为纯白 `16px` 圆角 + `1px` 冷灰描边 + 极轻漫反射投影 + `20–24px` 内边距；唯一未包裹卡 `PersonalMemoryNoticeBar` 接入 `LiquidSurfaceFrame`，5 张将操作按钮散落正文的业务卡统一收口到 `footerActions` 槽位。**本轮不扩展 `lingshu.basic` 图表/滑块原语**。 | FR-20 / AC-20 |
| **D13** | **会话级 `turn.timeline` 原位锚点归并 + 协议多帧保序 + 审批双锁防重入** | 在 `workbench-turn-grouping.ts` / `workbench-timeline.ts` 的**实际渲染层 `turn.timeline`（`CardSlot.frames`）**执行会话级 `surfaceId` 首次位置归并：后续轮同 `surfaceId` 帧 `push` 回首次出现槽位的 `slot.frames`（保留 `createSurface + updateComponents + updateDataModel` 完整协议帧序列交由 `reduceA2UISurfaces` 归并），剔除后续重复槽位并重算 `pending` / `hasPendingApprovalCard`，同时将 `resolveCards` 提升至会话级处理跨轮 `system_op_confirm` 审批卡与回执卡替换。`applyA2uiSurfaceEvent` 通用同 `surfaceId` 去重仅当新旧均为 `updateComponents` 时原位替换，否则保留并追加。前端 Dispatcher 维护提交中与终态双锁，已处理审批及断线/只读态禁止重复提交。 | FR-16 / AC-16 |
| **D14** | **视口可见性驱动的离屏任务入口 + 审阅回位 + 邀请回执跨轮收起** | 在 `WorkbenchMessageFeed` 通过 `IntersectionObserver` 监听待确认审批卡（`data-pending-approval`）与执行中计划卡（`data-active-plan`），仅当原卡离开视口时向输入胶囊顶部一体状态槽上报摘要（显现加 `120ms` 防抖且跳过 `loadingEarlier` 期间，入屏/终态/切会话 `0ms` 即时清除；优先级：断线追平 > 离屏待确认审批 > 离屏执行中计划 > 待审批控制条 > 执行/暂停控制条）。点击「立即审阅」复用 `ApprovalInspectModal` 作为通用快审兜底（裁决后 `refreshSessionDetail()`）并保留「定位」按钮直达原卡查看专用 Diff；点击「查看完整计划」打开居中 `PlanBoardInspectModal`（`INSPECT_NAV: plan_board_detail`）；打开前记录 `scrollTop`、关闭后无跳动回位；邀请回执卡在本轮可复制，存在下一轮用户消息后自动收起为紧凑已生成态（仍受权限保护）。 | FR-17 / AC-17 |
| **D15** | **计划卡聚焦下一步、合并计数、按项展开失败与权限门禁** | 遵循“只增可选、只放宽不缩窄”兼容历史快照：`PlanBoardStepSchema` 保留 `errorMessage.max(300)` 并新增可选 `startedAtIso`/`completedAtIso`/`deliveredSummary`；`PlanBoardCardPropsSchema` 保留 `collapsedByDefault` 并新增可选 `canOperate`/`readonlyReason`；`LIQUID_INSPECT_MODAL_KINDS` 增补 `'plan_board_detail'` 且 `a2ui-business-cards.tsx` 为 `plan_board` 补齐 `allowedActionKinds: ['LOCAL_UI', 'AGENT_CONTINUE', 'INSPECT_NAV']` 并透传 `readonlyMode`。`PlanBoardCard` 通过 `state={allDone && collapsed ? 'converged' : 'interactive'}`（零改动 `LiquidSurfaceFrame`，不波及 16 张审批卡）解决完成态吞掉 `children` 的缺陷；默认展示合并状态计数 + 下一步聚焦项，失败按项独立折叠/展开，单步「重试此步/跳过继续」严格受 `canOperate !== false && !readonlyMode` 控制；提供「查看完整计划」居中 Modal 按时间序展示全部步骤与已交付产物。 | FR-18 / AC-18 |
| **D16** | **零改动 184px 主导航 + 纯白一体化输入胶囊 + 3 项 `+` 菜单 + 三态联网浮层** | 完全复用现有 `MerchantAppShell`（184px）；`WorkbenchSidebarPanel` 补 `⌘K` 搜索聚焦；主画布顶栏升级为半透明无底线悬浮渐变头 + 居中 `744px` 阅读流。`AiChatComposer` 去除彩虹渐变边框，将顶部一体状态槽、排队列表（`WorkbenchQueueStrip`）、录音条（`AudioRecorderBar`）及右下角蓝色文字互斥按钮（`排队发送` ｜ `插入补充`）**全部封装进 `packages/ui/src/ai/`**（严格遵守 U4，`apps/web-merchant` 零视觉类名）；左侧收敛为 3 项 `+` 级联菜单（上传附件按网关能力直列类型 / 技能 / 连接器，不含素材库）；`ConnectorQuickPicker` 增加顶部搜索、`授权已过期` 警示与「本轮屏蔽全部 / 恢复自动」；联网搜索由单键循环升级为三态卡片式 Popover（自动判断 / 开启联网 / 关闭联网）。 | FR-19 / AC-19 |
| **D17** | **轻量 AI 身份头 + 去原始推理展开态 + 句内引用泡泡全链路** | 每轮头部升级为 `26px` 机甲人头像（执行中呼吸环）+ `AI 总管家` + 单行思考摘要（零字数），展开态采用左侧 `1.5px` 细冷灰竖线呈现脱敏中文业务摘要与动作微胶囊，严禁透传 `reasoning_content` / 裸 JSON / 英文工具名。后端：`DEFAULT_PLATFORM_BASELINE_PROMPT` 注入 `[kb:N]` / `[web:N]` 句内引用协议；**`kb_search`（`builtin-tools.ts`）与 `open-web.pack.ts` 均基于 `execCtx.turnState` 维护本轮去重合并列表并分配全局递增稳定 `refIndex`/`sourceKey`**（避免同轮多次检索编号错位）；`KbCitationItemSchema` 增可选 `refIndex`，`WebSourceItemSchema` 保持 `url` 的 `max(2048).refine(isSafeExternalHttpUrl)` 安全校验并增可选 `sourceKey`，`WebSourcesCardPropsSchema` 保留 `defaultExpanded` 且放宽 `items` 允许空数组并增可选 `status`/`statusMessage`；`agent-session-snapshot.service.ts` 优先按 `refIndex` 识别 `[kb:N]`。前端：`AiMarkdown` 将 `[kb:N]`/`[web:N]` 解析下沉为叶子文本渲染（支持 `**`/`*`/`~~` 嵌套，严格跳过代码块与行内代码，流式未闭合尾巴防闪现，幻觉编号静默剥离，无权/过期降级不透原文）；`ComplianceHighlightedText` 严格先按原始 UTF-16 `start/end` 切片再对各段独立处理泡泡/清洗，零偏移错位；回答底部保留 1 枚 `N 处来源` 汇总胶囊作无标记平滑降级，零命中与故障态清晰区分。 | FR-20 / AC-20 |

### 6.2 核心链路与防漂移架构

#### 6.2.1 句内引用泡泡流式解析与降级链路

```mermaid
flowchart LR
    A["kb_search / web_search<br/>分配稳定 refIndex (1..N)"] --> B["模型按提示词输出<br/>正文 + [kb:N] / [web:N]"]
    B --> C["AiMarkdown 流式解析器"]
    C --> D{"末尾未闭合标记?<br/>streaming=true"}
    D -->|是| E["缓冲隐藏未闭合尾巴<br/>绝不闪现裸标记"]
    D -->|否| F{"编号在当前轮<br/>citationIndex 中存在?"}
    F -->|否 幻觉编号| G["静默剥离标记<br/>仅留纯文本"]
    F -->|是| H["渲染 18px 超轻泡泡<br/>蓝点 KB / 绿点 Web"]
    H -->|点击| I["原位滑出精简摘录卡<br/>无权/过期仅显示原因"]
    I -->|查看完整切片| J["INSPECT_NAV 居中 Modal"]
    B -->|无句内标记但有来源| K["底部 N 处来源汇总胶囊<br/>平滑降级核对"]
```

#### 6.2.2 顶部纯白一体状态槽优先级仲裁（输入胶囊内部）

按严格优先级渲染（同一时刻最多展示 1 条主状态槽，下方可选紧跟排队列表或录音条，全部位于 `22px` 纯白外壳内，以两端渐隐发丝线分隔）：
1. **断线只读追平态**（`connectionState === 'disconnected' | 'reconnecting'`）：展示「连接已断开，正在同步进展…」+ 只读 `查看进度`（不重发写操作）。
2. **离屏待确认审批摘要（FR-17）**（存在离屏 `pendingApproval`）：展示琥珀圆点 + 待确认标题与剩余数量 + `立即审阅`（居中 Modal，关闭回位）+ `定位`（滚动到原卡）。
3. **待审批控制条（在屏待审批）**（`activeTurn.status === 'WAITING'` 且有待确认卡在视口内）：隐藏「暂停」，展示 `查看待确认` + 弱化 `取消本轮`。
4. **离屏执行中计划摘要（FR-17）**（原执行中 `plan_board` 离开视口）：展示当前步骤进度与下一步摘要 + `查看完整计划`（居中 Modal，关闭回位）。
5. **执行中 / 已暂停 / 异步等待控制条**（`RUNNING` / `PAUSED` / `WAITING(ASYNC|TIMER)`）：`7px` 呼吸点 + 业务进展 + `暂停/继续` + `停止` 红方块。

#### 6.2.3 44 种业务卡全量核查与收口清单

- **已覆盖 `LiquidSurfaceFrame` 且符合 `footerActions` 槽位**：34 张（随 `.workbench-surface` Token 升级自动获得 `16px` 圆角、`1px` 冷灰描边、`20–24px` 内边距与 `--shadow-liquid-card` 漫反射投影）。
- **本次定点改造（7 张）**：
  1. `personal_memory_notice`（`personal-memory-notice-bar.tsx`）：接入 `LiquidSurfaceFrame`（compact 轻提示形态），补齐 44/44 全覆盖。
  2. `deep_link_nav`（`deep-link-nav-card.tsx`）：操作按钮迁入 `footerActions`。
  3. `public_content_intel_card`（`public-content-intel-card.tsx`）：卡片级主操作迁入 `footerActions`。
  4. `content_inspect_card`（`content-inspect-card.tsx`）：卡片级操作迁入 `footerActions`。
  5. `geo_realtime_probe_card`（`geo-realtime-probe-card.tsx`）：卡片级操作迁入 `footerActions`。
  6. `wecom_feedback_digest`（`wecom-nurture-cards.tsx`）：卡片级操作迁入 `footerActions`。
  7. `system_op_confirm`（`system-op-confirm-card.tsx`）：移除 `max-w-xl` 覆写，并支持 `collapsedByNextTurn` 跨轮收起邀请回执复制区。
- **专项升级（3 张）**：`plan_board`（FR-18 聚焦下一步 + 权限门禁 + 保留已交付内容 + `allDone` 可展开）、`kb_citations` & `web_sources`（FR-20 底部汇总胶囊联动 + `web_sources` 零命中/故障态）。
- **16 种审批收敛卡**：同步修正 `HITL_CONVERGEABLE_CARD_COMPONENTS` 注释（16 张），确认 `workbench-sse-reducer.ts`、`agent-session-snapshot.service.ts`、`wecom-hitl-sync.adapter.ts` 全量一致，终态统一收敛为单行回执（单图标语义色，零双打勾）。

### 6.3 供评审的代码设计（FR-16～20）

关键类型、纯函数、跨轮归并、离屏监听与流式引用解析骨架见同目录 [CODE_DESIGN.md](./CODE_DESIGN.md#fr16-20-code-design)（§12）。示意代码尚未实现、未跑测试。

### 6.4 不变量与失败恢复（FR-16～20 增量）

| 不变量 | 保证机制 | 失败/异常后状态 | 恢复动作 | 验证 |
|---|---|---|---|---|
| 同一 `surfaceId` 全会话单位置 | `groupMessagesIntoTurns` 会话级 `surfaceAnchorMap` 跨轮归并 + `applyA2uiSurfaceEvent` 全卡去重 | 加载早期消息/重连后仅保留首次位置与最新 props | 刷新快照与实时流输出同构时间线 | AC-16 单测 |
| 已处理审批与断线禁重复提交 | 前端 Dispatcher 提交中/终态双锁 + `canDecide` 门禁 + 断线禁用写按钮 | 409/断线不重放写操作，切只读追平 | `查看进度` 拉取最新快照核对 | AC-16 / AC-19 |
| 离屏入口不残留、关闭精准回位 | `IntersectionObserver` + 会话切换/终态自动清空 + `savedScrollTopRef` 恢复 | 无离屏卡或切换会话立即消失 | 原卡入屏自动隐藏摘要条 | AC-17 单测 |
| 计划卡完成不丢详情、无权禁操作 | `PlanBoardCard` 不再被 `converged` 吞掉 `children`；单步重试/跳过受 `canOperate && !readonlyMode` 约束 | 部分失败保留已完成步骤与已交付摘要 | 有权限者单步重试/跳过；无权仅只读查看 | AC-18 单测 |
| 流式引用零裸标记闪现、越权不透原文 | `AiMarkdown` 流式末尾未闭合标记缓冲；幻觉编号剥离；`excerptUnavailableReason` 隐藏摘录 | 模型未输出标记时降级底部 `N 处来源` 胶囊 | 零命中/故障态以轻量提示条区分 | AC-20 单测 |
| 零紫色、零原生控件、工作台零抽屉 | 全部新视觉值收口 `tokens.css`；`apps/*` 只用 `@lingshu/ui` 原语；审阅/完整计划均用居中 `Modal` | `pnpm check:constraints` 静态拦截 | 修复后过 U1–U5、U7/U8 与 `web-design-guidelines` | AC-20 门禁 |

### 6.5 增量任务分解（T12～T17）

| 任务 | 关联决策 / 需求 | 变更文件（新增/修改） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T12** 契约扩展与后端引用/计划支持 | D15 D17 / FR-18、FR-20 | 修改 `packages/shared/src/system-capability-pack.ts`（`PlanBoardStepSchema` 可选时间戳/交付摘要）、`packages/shared/src/a2ui-catalog.ts`（`PlanBoardCardPropsSchema` 权限字段、`HITL_CONVERGEABLE_CARD_COMPONENTS` 注释同步）、`packages/shared/src/open-execution.ts`（`WebSourcesCardPropsSchema` 允许空数组 + `status`/`statusMessage`/`sourceKey`）、`packages/agent-runtime/src/ports/extension-ports.ts`（提示词 `[kb:N]`/`[web:N]` 约定）、`packages/agent-runtime/src/adapters/builtin-tools.ts`（`kb_search` 稳定 `refIndex`）、`packages/agent-runtime/src/adapters/plan-board-tools.ts`（记录步骤时间戳并保护已完成步骤）、`apps/agent-worker/src/system-packs/open-web.pack.ts`（同轮 `merged` 全局编号 + 零命中/故障态发卡）、`apps/api/src/modules/agent/agent-session-snapshot.service.ts`（优先识别 `[kb:N]` 判定采用态） | 无 | 单测验证 `web_sources` 多次搜索编号不漂移、零命中/故障态发卡合法、`kb_search` 编号与快照 `[kb:N]` 识别通过 |
| **T13** 液态语义 Token 与 44 种业务卡全量统一 | D12 D15 / FR-18、FR-20 | 修改 `packages/ui/src/tokens.css`（新增液态圆角/投影/正文字阶/发丝线/引用泡泡语义 Token，升级 `.workbench-surface` 与 `.workbench-composer`）、`packages/ui/src/ai/liquid-action-button.tsx`（`LiquidSurfaceFrame` 内边距与 `converged` 可展开支持）、`packages/ui/src/ai/personal-memory-notice-bar.tsx`、`packages/ui/src/ai/deep-link-nav-card.tsx`、`packages/ui/src/ai/public-content-intel-card.tsx`、`packages/ui/src/ai/content-inspect-card.tsx`、`packages/ui/src/ai/geo-realtime-probe-card.tsx`、`packages/ui/src/ai/wecom-nurture-cards.tsx`、`packages/ui/src/ai/system-op-confirm-card.tsx`（去 `max-w-xl` + `collapsedByNextTurn`）、`packages/ui/src/ai/plan-board-card.tsx`（聚焦下一步、合并计数、按项展开失败、权限门禁与完整计划触发）、`packages/ui/src/ai/web-sources-card.tsx`（零命中/故障态展示）、`packages/ui/src/ai/a2ui-business-cards.tsx`（向 `plan_board` 透传 `readonlyMode`） | T12 | 44/44 业务卡统一 `LiquidSurfaceFrame`；`PlanBoardCard` 完成态可展开且无权禁操作；画廊与组件单测通过 |
| **T14** 流式句内引用泡泡、降级与轻量 AI 身份头 | D17 / FR-20 | 修改 `packages/ui/src/ai/ai-markdown.tsx`（新增 `parseInlineCitations`、`streaming` 未闭合防闪现、18px 超轻泡泡、原位摘录卡展开与居中 Modal 回调）、`packages/ui/src/ai/compliance-highlighted-text.tsx`（透传引用索引并在合规高亮时防裸标记泄露）、`packages/ui/src/ai/workbench-feed-chrome.tsx`（26px 机甲头像呼吸环 + 单行思考摘要 + 1.5px 左侧细竖线脱敏展开态 + 底部 `N 处来源` 汇总胶囊） | T12、T13 | 流式半截 `[kb:` 不闪现、幻觉编号静默剥离、无权项不透原文、无标记平滑降级、零原始 `reasoning_content` 泄露 |
| **T15** 跨轮同画布归并、离屏任务入口与回位 | D13 D14 / FR-16、FR-17 | 修改 `apps/web-merchant/src/pages/workbench/workbench-sse-reducer.ts`（全卡会话级 `surfaceId` 去重）、`apps/web-merchant/src/pages/workbench/workbench-turn-grouping.ts` & `workbench-timeline.ts`（会话级 `surfaceAnchorMap` 跨轮归并保序 + `isLatestTurn` 判定）、`apps/web-merchant/src/pages/workbench/WorkbenchMessageFeed.tsx`（接入 `IntersectionObserver` 离屏检测、聚合当轮 `citationIndex`、应用轻量身份头与跨轮邀请收起）、`apps/web-merchant/src/pages/workbench/ApprovalInspectModal.tsx`（复用并补齐 `PlanBoardInspectModal` 完整计划时间序居中弹窗）、`apps/web-merchant/src/pages/workbench/useWorkbenchController.ts`（审阅前记录 `scrollTop`、关闭恢复位置、Dispatcher 提交双锁防重入） | T13、T14 | AC-16 跨轮/前插/刷新顺序稳定、已处理审批不可重提；AC-17 离屏显现、关闭回位、邀请下一轮收起 |
| **T16** 纯白一体输入胶囊、3 项 `+` 菜单、连接器屏蔽与三态联网浮层 | D16 / FR-19 | 修改 `packages/ui/src/ai/ai-chat-composer.tsx`（纯白 `22px` 一体壳 + 顶部状态槽/排队/录音槽位与发丝分隔）、`packages/ui/src/ai/workbench-turn-control-bar.tsx`（融入顶部纯白槽并支持离屏摘要态优先级）、`packages/ui/src/ai/workbench-primitives.tsx`（半透明无底线悬浮顶栏 + `744px` 阅读流）、`apps/web-merchant/src/pages/workbench/WorkbenchComposer.tsx`（3 项 `+` 级联菜单按能力直列文件类型、蓝色文字 `排队发送｜插入补充` 互斥切换、三态「联网搜索」卡片式 Popover）、`apps/web-merchant/src/pages/workbench/ConnectorQuickPicker.tsx`（顶部搜索、`授权已过期` 警示、「本轮屏蔽全部 / 恢复自动」、图标簇触发胶囊）、`apps/web-merchant/src/pages/workbench/WorkbenchSidebarPanel.tsx`（`⌘K` 搜索聚焦，保持 184px 主导航不变） | T13、T15 | AC-19 全态输入区、3 项 `+` 菜单、连接器屏蔽/恢复自动、三态联网浮层、窄屏 390px 与键盘路径通过 |
| **T17** 测试补齐、约束门禁与 `web-design-guidelines` 离线审计 | NFR-03 NFR-04 / AC-16～20 | 新增/更新 `packages/ui/src/ai/` 与 `apps/web-merchant/src/pages/workbench/` 及 `apps/agent-worker/` / `apps/api/` 对应单测与集成测试；更新 `mai-specs/929-orchestrator-turn-experience/test/TEST_PLAN.md` | T12～T16 | `pnpm check:constraints`（U1–U5、U7/U8 全绿）、真机 PG+Redis 集成测试（零残留）、`web-design-guidelines` 离线逐行审计 P0/P1 清零 |

### 6.6 增量测试缺口（AC-16～AC-20）

| AC | 必须核对的证据 | 现有测试为何不够 |
|---|---|---|
| AC-16 | 跨轮同 `surfaceId` 更新、加载早期消息前插（`hasEarlier`）与刷新后的卡片槽位顺序一致；已处理审批（含 16 种收敛卡）在提交中/终态无法再次调用裁决 | 现有 `workbench-batch2.test.tsx` 仅测单轮内 `kb_citations` / `web_sources` 去重，未测跨轮归并与前插保序 |
| AC-17 | 模拟 `IntersectionObserver` 离屏/入屏切换，断言仅离屏显示摘要、待确认优先于执行中计划、关闭居中 Modal 恢复 `scrollTop`、切换会话立即清除、邀请回执在下一轮自动收起 | 现有控制条单测无视口可见性驱动、无回位断言、无跨轮邀请收起断言 |
| AC-18 | `PlanBoardCard` 渲染相同进度合并计数、失败步骤独立折叠/展开、`readonlyMode=true` 或 `canOperate=false` 时单步重试/跳过不可触发、`allDone=true` 仍可展开查看全部步骤与已交付摘要 | 现有计划卡测试仅断言 `srf_`/`sfc_` 协议校验，未测失败按项展开与权限门禁 |
| AC-19 | `+` 菜单精确呈现 3 项（无素材库）、按模型能力过滤附件 `accept`；连接器搜索 + `授权已过期` + 「本轮屏蔽全部 / 恢复自动」；三态联网 Popover 切换与禁用态；执行中蓝色文字 `排队发送｜插入补充` 互斥且插入补充保留附件并提示；输入法组词不触发发送；184px 壳层零改动 | 现有 `WorkbenchComposer` 测试为旧平铺工具栏与单键循环联网 |
| AC-20 | `AiMarkdown` 流式分片输入 `[kb:1]` 过程无裸标记闪现、幻觉 `[kb:99]` 静默剥离、无权项点击不透原文、无标记降级底部 `N 处来源`；`open-web.pack.ts` 同轮两次搜索编号递增不冲突且零命中/报错发卡合法；全量 44 张卡在 `a2ui-business-cards.tsx` 均包裹 `LiquidSurfaceFrame`；`pnpm check:constraints` 与 `web-design-guidelines` P0/P1 清零 | 现有无句内引用流式解析单测，无 44 卡全量壳层与 `web_sources` 异常态测试 |
