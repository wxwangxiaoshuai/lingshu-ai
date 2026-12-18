# 统一线索模块与跨 Agent 线索交接总线 技术方案

> Feature：944-lead-pool-and-handoff-bus | 有效需求来源：[spec/PRD.md](../spec/PRD.md)（2026-12-17 二轮复评收口版） | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main@224c100` | 状态：已按首轮评审修订，待复评

[返回需求简报](../BRIEF.md) | [供评审的代码设计附录](CODE_DESIGN.md)

## 需求依据与验收

本方案严格对齐 [spec/PRD.md](../spec/PRD.md)（FR-01 ~ FR-11、BR-01 ~ BR-09、UI-01 ~ UI-03、NFR-01 ~ NFR-03、AC-01 ~ AC-07）与静态高保真原型 [spec/prototype/index.html](../spec/prototype/index.html)。

- **必须完成的用户路径**：
  1. 多来源抽象入池（`LeadIngestPort`）→ 强/软归因优先级裁决 → 租户内归一化身份去重合拢（锁定 First-Touch、更新 Last-Touch）→ 事务落盘；
  2. 跨 Agent 线索交接总线（`HandoffBusPort`）→ 逾额/权限/员工就绪最前置只读预检 → 复用 960 `agent_handoffs` 唤醒目标数字员工后台会话（无企微期产出结构化《首响破冰建议》回写时间轴），异常/逾额安全降级绝不丢线索；
  3. 6 态轻量跟进推进（`NEW`/`CONTACTING`/`QUALIFIED`/`WON`/`LOST`/`INVALID`）、成交额整数分可追加、`LOST`/`INVALID` 严格分域、发布 `lead/status_changed` 内部领域事件；
  4. `LeadAttributionQueryPort` 反向 ROI 漏斗与流失/无效原因聚合，供 GEO / 追爆 / 企微 / 总管家 / `/crm` 渠道复盘直接消费；
  5. 商家端 `/crm` 线索中心（固定视口居中 `Modal`，零 `Drawer`）+ 总管家 `sys_lead` 系统能力包与 `lead_handoff` 卡片闭环 + 复用 946 的 0 积分防漏单与后台降级提醒。
- **不做范围**：传统重型 CRM（自定义字段表单设计器、公海抢单、提成核算、外呼）、外部渠道抓取/发布实现（GEO 托管页、桌面 RPA、追爆、企微官方回调由后续顺位交付）、管理端跨租户查看商家线索明文。
- **验收标准**：完全引用 [PRD §9 AC-01 ~ AC-07](../spec/PRD.md#9-验收标准acceptance-criteria)。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **MVP 最小闭环与最大复用**：复用现有 960 `agent_handoffs` + Durable Runtime 唤醒机制、946 `proactive_broadcast_items` 管家播报收件箱、947 `SystemOpConfirmCard`、951 固定视口 `Modal`、现有 `audit_logs` 审计表与 `packages/shared` 既有 `lead.view` / `lead.follow` / `lead.handoff` 权限包。
2. **可扩展来源抽象（OCP 仅用于变体边界）**：`sourceChannel` 与 `sourceObjectType` 采用开放式规范字符串 + 预置字典，上游飞轮接入与反向 ROI 聚合**零线索表 DDL 变更**；不提前建设复杂插件市场或重型消息队列集群。
3. **绝不丢线索与事务外 I/O**：线索入池事务与跨 Agent 交接解耦。先原子落盘 `leads` + `lead_touchpoints`，事务提交后再由 `HandoffBusPort` 执行最前置只读预检与交接派发；任何交接失败仅将交接态置为 `DEGRADED` 并可一键重派，绝不回滚线索。
4. **严格遵守 954 / 946 工作台边界**：后台自动入池（`AUTO_CAPTURE`）唤醒的目标数字员工会话 `spawnSource = 'HANDOFF'` 默认从工作台左侧日常会话栏过滤，不污染日常对话流；其降级告警走 0 积分 946 管家播报收件箱。工作台 `lead_handoff` 卡仅由 AI 总管家在对话流中主动触发。
5. **硬约束与双 UI 门禁**：四重多租户隔离（`TenantTx` + `createTenantScope` + 运行时 SQL 守卫 + `check:constraints` T1/T2）、零物理外键、全表全列中文 `COMMENT`、整数分金额、手机号 AES-256-GCM 加密与脱敏展示；UI 严格遵循 `lingshu-ui-ux`（零紫色、U4 仅布局类、零原生表单控件、零 `Drawer`、无裸 ID、5 类 `LiquidActionKind` 收口）并纳入 `web-design-guidelines` 离线逐行审计。

### 1.2 整体架构

将统一线索域核心逻辑沉淀至 `packages/core-domains/src/lead/`，使 `apps/api`、`apps/agent-worker`、`apps/job-worker` 及未来 Wave 4 上游模块（GEO / 追爆 / 企微）统一通过三大标准端口协作，严禁跨模块直查表。

```mermaid
flowchart TB
    subgraph Callers["多端与多飞轮入口"]
        U1["商家端 /crm<br/>(apps/web-merchant)"]
        U2["AI 总管家工作台<br/>(sys_lead · apps/agent-worker)"]
        U3["未来上游飞轮<br/>(GEO / 追爆 / 企微)"]
        U4["防漏单定时巡检<br/>(apps/job-worker)"]
    end

    subgraph ApiLayer["接入层 (apps/api/src/modules/lead)"]
        R1["merchant-lead.routes.ts<br/>/api/v1/merchant/leads/*"]
    end

    subgraph CoreDomain["核心线索域 (packages/core-domains/src/lead)"]
        P1["LeadIngestPort<br/>归因裁决 + 身份合拢 + 幂等落盘"]
        P2["HandoffBusPort<br/>路由解析 + 最前置预检 + 交接派发/降级"]
        P3["LeadAttributionQueryPort<br/>首触/末触 ROI 漏斗 + 流失/无效 Top 聚合"]
        S1["LeadManagementService<br/>6 态推进 + 成交追加 + 规则配置 + 审计"]
        S2["LeadSlaSweepService<br/>0 积分超 SLA / 预约到期巡检"]
        D1["纯领域层 domain/<br/>状态机 · 归因裁决 · 身份脱敏加密 · 破冰解析"]
    end

    subgraph RuntimeAndInfra["复用底座"]
        H1["AgentHandoffService (960 泛化)<br/>agent_handoffs(biz_entity) + 双触发源 + 声明式策略"]
        H2["TurnSettlementHook & 过期扫表<br/>统一解耦 946/960/944 终态回写与 card/state_updated"]
        B1["ProactiveBroadcast (946)<br/>0 积分防漏单 & 后台降级播报收件箱"]
        O1["resolveBackgroundTenantContext<br/>通用后台身份与权益快照解析器"]
        DB["@lingshu/db (PostgreSQL 16 + RLS)<br/>leads / touchpoints / activities / rules / routing"]
    end

    U1 --> R1 --> P1 & P2 & P3 & S1
    U2 --> P1 & P2 & P3 & S1
    U3 --> P1 & P3
    U4 --> S2
    P1 --> D1 & DB
    P1 -. "事务外直调" .-> P2
    P2 --> O1 & H1 & B1 & DB
    H1 --> H2 -. "同事务回调" .-> DB
    S1 --> D1 & DB
    S2 --> B1 & DB
    P3 --> DB
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
| --- | --- | --- | --- | --- |
| D1：线索核心域落位 `packages/core-domains/src/lead/`，经 Port 反转注入交接执行器 | `api`、`agent-worker`、`job-worker` 均需调用；放在 `core-domains` 避免跨 `apps/*` 互引，且 `LeadAgentHandoffExecutorPort` 在 `core-domains` 内声明、由应用层注入 `AgentHandoffService` 实现，彻底避免 `@lingshu/core-domains` 与 `@lingshu/agent-runtime` 循环依赖（同步在 `packages/core-domains/package.json` 导出 `"./lead"`） | 备选放 `apps/api` 会导致 worker 无法直接复用或走内部 HTTP 回路 | 已确认 | §2.3.1 |
| D2：960 `agent_handoffs` 泛化为双触发源通用业务交接底座（`biz_entity_type` + `biz_entity_id`） | 为通吃 944 与后续 Wave 4（GEO/追爆/企微）无源会话后台交接：① `agent_handoffs` 新增通用列 `biz_entity_type` + `biz_entity_id`（线索固定 `'LEAD'` + `leadId`，语义兼容 PRD FR-10 `lead_id` 且后续零 DDL 变更）并放宽 `source_*`/`root_session_id` 可空；② 服务层用 `HandoffOrigin`（`SESSION` vs `BACKGROUND`）判别联合 + 声明式 `gatePolicy`（`runJevGate` / `hitlMode`）+ `sourceCardPolicy`（`'EMIT_RECEIPT' \| 'NONE'`），杜绝 JEV 误拦与双发卡片；③ 同步放宽 `HandoffPacketSchema`、`HandoffViewDto`、`AdminHandoffLineageItemDto` 可空性并在 `getHandoffView` 做空值保护；④ 新增通用 `resolveBackgroundTenantContext` 解决后台无登录用户的 `userId`/`entitlements` 归属（优先在职 `assigneeUserId`，回落租户 `tenant_owner`） | 备选仅加单列 `lead_id` 或另建独立 `lead_handoffs` 表会造成 Wave 4 反复改表或割裂 960 防环与观测底座 | 已确认（首轮评审共识） | §2.1.1 / §2.3.2 |
| D3：工作台会话列表 `listVisible` 升级为白名单准入（仅 `USER_CHAT`） | 将 `agentSessionRepository.listVisible` 从黑名单排除 `SCHEDULED_JOB` 升级为默认白名单 `eq(spawnSource, 'USER_CHAT')`（保留 `includeBackgroundSessions?: boolean` 供详情溯源），一次性隔离 `SCHEDULED_JOB` / `HANDOFF` / `HEADLESS_API` / `SUBAGENT`，永久守住 954 工作台边界 | 已核查全仓 `listVisible` 仅被工作台左侧会话栏调用，960 详情与管理端观测均不依赖它 | 已确认（首轮评审核验） | §2.3.2 |
| D4：身份去重并发安全 = 分布式锁 + 部分唯一索引兜底 | 同一手机号并发入池时，先取短租约 Redis 锁 `ls:{tenantId}:lead:dedup:{identityKey}` 串行化合拢；同时在 `leads` 表对 `(tenant_id, phone_hash)` 与 `(tenant_id, wecom_external_user_id)` 及 `(tenant_id, external_platform, external_account_id)` 建部分唯一索引（`WHERE deleted_at IS NULL`）做数据库级最终防线 | 备选仅靠应用层先查后插会在高并发下产生双线索，违背 NFR-01 | 已确认 | §2.1.1 / §2.1.2 |
| D5：入池事务外直调 `HandoffBusPort`，`LeadDomainEventBus` 仅做只读广播 | `LeadIngestService` 事务提交后直接调用 `HandoffBusPort.dispatchLeadHandoff`（异常兜底降级，直接返回 `handoffState`/`handoffId`）；进程内 `LeadDomainEventBus` 仅用于向外部监听者广播 `lead/captured` 与 `lead/status_changed` 通知，避免绕远与双触发 | 若未来出现独立部署的外部消费进程，再桥接 Redis Stream/BullMQ | 已确认（P2-1 减法） | §2.1.3 |
| D6：手机号加密与检索哈希复用 AES-256-GCM + 租户加盐 HMAC-SHA256 | 沿用 `packages/model-runtime` 与 `capability-hub` 的 AES-256-GCM 模式，下沉至 `packages/core-domains/src/lead/domain/lead-identity.domain.ts`；检索哈希采用 `HMAC-SHA256(key, "${tenantId}:${normalizedPhone}")`，支持租户内精确检索与去重且防跨租户彩虹表关联 | 需复用现有主密钥环境变量（见 §2.2），不新建密钥中心 | 已确认 | §2.2 / §2.3.1 |
| D7：防漏单 24h 冷却落库 + 后台降级播报 Redis 24h 去重 | 在 `leads` 上维护 `sla_alerted_at`、`followup_alerted_at`（人工跟进或修改预约时间时清零）；后台降级播报使用 Redis 键 `ls:{tenantId}:lead:degraded_alert:{leadId}:{code}`（TTL 24h，重派成功主动删除）实现同线索同原因去重；`lead-sla-sweep` 加 `withLock` 防多实例重扫 | 增加 2 个可空时间戳列与 1 类短租约去重键，索引与内存开销可忽略 | 已确认（含 P1-2 修复） | §2.1.1 / §2.3.4 |
| D8：`TurnSettlementHook` + `HandoffSettlementDispatcher` 统一解耦 946 / 960 / 944 终态回写 | `apps/agent-worker/src/turn-poller.ts` 移除硬编码 `proactiveRoutineExecutor` 与 `handoffRow` 业务分支，改为接收 `settlementHooks: readonly TurnSettlementHook[]`；946 顺手封装为 `createProactiveRoutineSettlementHook`，960+944 封装为 `createHandoffSettlementHook(handoffHandlersByEntityType)`，且同一套 `HandoffSettlementDispatcher` 复用到 `job-worker` 的 24h `EXPIRED` 扫表（同步降级 `leads.handoff_state`） | 仅做约 30 行装配层抽象，不改 946/960 既有表与业务逻辑，全量回归 946/960 集成测试验证 | 已确认（首轮评审共识） | §2.3.2 |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

新增迁移文件 `packages/db/migrations/0044_lead_pool_and_handoff_bus.sql` 与 Drizzle Schema `packages/db/src/schema/lead.ts`（并在 `packages/db/src/schema/agent-durable.ts` 同步 `agentHandoffs` 扩展列）。全部表严禁物理外键、全表全列带中文 `COMMENT`、启用 `FORCE ROW LEVEL SECURITY` 租户策略。

##### 1. 统一线索主表 `leads`

| 列名 | 类型 | 约束 | 中文注释与业务语义 |
| --- | --- | --- | --- |
| `id` | `TEXT` | PK | 线索主键 Branded ID（`ld_` 前缀） |
| `tenant_id` | `TEXT` | NOT NULL | 所属租户 ID（逻辑外键） |
| `store_id` | `TEXT` | NOT NULL | 归属门店 ID（逻辑外键，单店自动补默认主门店） |
| `customer_name` | `TEXT` | NOT NULL | 客户称呼（人类可读主展示，缺省兜底为“未知潜客”） |
| `phone_ciphertext` | `TEXT` | NULL | 客户手机号 AES-256-GCM 密文（`v1:<iv>:<tag>:<ct>`） |
| `phone_masked` | `TEXT` | NULL | 脱敏手机号（如 `138****5678`），列表与日志默认展示 |
| `phone_hash` | `TEXT` | NULL | 租户加盐归一化手机号 HMAC-SHA256 哈希，用于去重与精确检索 |
| `wecom_external_user_id` | `TEXT` | NULL | 企微外部联系人 ID，用于第二优先级去重合拢 |
| `external_platform` | `TEXT` | NULL | 外部平台编码（如 `XIAOHONGSHU`、`DOUYIN`），与 `external_account_id` 组合去重 |
| `external_account_id` | `TEXT` | NULL | 外部平台账号 ID，第三优先级去重合拢 |
| `contact_note` | `TEXT` | NULL | 补充联系方式或备注（无手机号/外部账号时必填） |
| `status` | `TEXT` | NOT NULL DEFAULT `'NEW'` | 6 态生命周期：`NEW`/`CONTACTING`/`QUALIFIED`/`WON`/`LOST`/`INVALID` |
| `intent_level` | `TEXT` | NOT NULL DEFAULT `'B'` | 意向等级：`A`(高)/`B`(中)/`C`(低) |
| `assignee_user_id` | `TEXT` | NULL | 当前人工跟进人用户 ID（逻辑外键，首次跟进自动绑定） |
| `first_touch_channel` | `TEXT` | NOT NULL | 首触来源渠道编码（开放注册键，合拢后永不覆盖） |
| `first_touch_attribution_mode` | `TEXT` | NOT NULL | 首触归因方式：`STRONG`/`SOFT`/`DIRECT` |
| `first_touch_object_type` | `TEXT` | NULL | 首触上游业务对象类型（开放字符串，如 `GEO_PAGE`/`VIRAL_CONTENT`） |
| `first_touch_object_id` | `TEXT` | NULL | 首触上游业务对象 ID |
| `first_touch_object_name` | `TEXT` | NULL | 首触上游业务对象可读名称快照（防裸 ID 展示） |
| `first_touch_engine` | `TEXT` | NULL | 首触来源引擎（如 `DOUBAO`/`DEEPSEEK`/`KIMI`） |
| `first_touch_intent_tag` | `TEXT` | NULL | 首触意图标签/核心诉求 |
| `first_touch_rule_id` | `TEXT` | NULL | 首触命中的归因规则 ID（逻辑外键） |
| `first_touch_at` | `TIMESTAMPTZ` | NOT NULL | 首次触达时间（UTC，不可变） |
| `last_touch_channel` | `TEXT` | NOT NULL | 末触来源渠道编码（每次合拢更新） |
| `last_touch_attribution_mode` | `TEXT` | NOT NULL | 末触归因方式：`STRONG`/`SOFT`/`DIRECT` |
| `last_touch_object_type` | `TEXT` | NULL | 末触上游业务对象类型 |
| `last_touch_object_id` | `TEXT` | NULL | 末触上游业务对象 ID |
| `last_touch_object_name` | `TEXT` | NULL | 末触上游业务对象可读名称快照 |
| `last_touch_engine` | `TEXT` | NULL | 末触来源引擎 |
| `last_touch_intent_tag` | `TEXT` | NULL | 最新意图标签 |
| `promised_offer` | `TEXT` | NULL | 页面/活动承诺给客户的福利或权益（透传给下游防失忆） |
| `touchpoint_count` | `INTEGER` | NOT NULL DEFAULT 1 | 累计触达次数 |
| `last_touch_at` | `TIMESTAMPTZ` | NOT NULL | 最近一次触达时间（UTC） |
| `handoff_state` | `TEXT` | NOT NULL DEFAULT `'NONE'` | 跨 Agent 交接状态：`NONE`/`DISPATCHED`/`ACCEPTED`/`COMPLETED`/`DEGRADED` |
| `latest_handoff_id` | `TEXT` | NULL | 最近一次关联的 `agent_handoffs.id`（逻辑外键） |
| `handoff_target_agent_code` | `TEXT` | NULL | 最近交接目标数字员工编码 |
| `handoff_degraded_reason` | `TEXT` | NULL | 交接降级中文原因（仅 `DEGRADED` 时有值） |
| `handoff_degraded_code` | `TEXT` | NULL | 交接降级程序化编码（`INSUFFICIENT_CREDITS`/`AGENT_UNAVAILABLE`/`NO_ROUTE`/`HANDOFF_FAILED`） |
| `deal_amount_cents` | `BIGINT` | NULL | 已核算成交总额（整数分；未填金额为 `NULL` 不记 0） |
| `deal_count` | `INTEGER` | NOT NULL DEFAULT 0 | 已核算成交笔数（追加成交时递增） |
| `won_at` | `TIMESTAMPTZ` | NULL | 首次成交时间（UTC） |
| `lost_reason` | `TEXT` | NULL | 真实流失原因枚举（仅 `LOST` 有效） |
| `invalid_reason` | `TEXT` | NULL | 无效流量原因枚举（仅 `INVALID` 有效） |
| `close_note` | `TEXT` | NULL | 流失或无效补充备注 |
| `last_followed_at` | `TIMESTAMPTZ` | NULL | 最近一次人工跟进时间（为空表示尚未首响） |
| `next_follow_up_at` | `TIMESTAMPTZ` | NULL | 预约下次跟进时间（UTC） |
| `sla_alerted_at` | `TIMESTAMPTZ` | NULL | 最近一次超 SLA 未首响播报时间（24h 冷却去重） |
| `followup_alerted_at` | `TIMESTAMPTZ` | NULL | 最近一次预约到期播报时间（24h 冷却去重） |
| `metadata_json` | `JSONB` | NOT NULL DEFAULT `'{}'` | 扩展业务元数据（非索引展示属性） |
| `created_at` / `updated_at` / `deleted_at` | `TIMESTAMPTZ` | NOT NULL / NOT NULL / NULL | 创建、更新与软删除时间 |

**核心索引（满足 NFR-01 并发防重与 NFR-02 十万级 P95 < 300ms）**：
- `uq_leads_tenant_phone_hash`：`UNIQUE (tenant_id, phone_hash) WHERE deleted_at IS NULL AND phone_hash IS NOT NULL`
- `uq_leads_tenant_wecom_uid`：`UNIQUE (tenant_id, wecom_external_user_id) WHERE deleted_at IS NULL AND wecom_external_user_id IS NOT NULL`
- `uq_leads_tenant_ext_account`：`UNIQUE (tenant_id, external_platform, external_account_id) WHERE deleted_at IS NULL AND external_platform IS NOT NULL AND external_account_id IS NOT NULL`
- `idx_leads_tenant_list`：`(tenant_id, status, last_touch_at DESC, id DESC) WHERE deleted_at IS NULL`
- `idx_leads_tenant_store_touch`：`(tenant_id, store_id, first_touch_at DESC) WHERE deleted_at IS NULL`（支持多店筛选与首触 ROI 时间范围聚合）
- `idx_leads_tenant_channel_first`：`(tenant_id, first_touch_channel, first_touch_at DESC) WHERE deleted_at IS NULL`
- `idx_leads_tenant_handoff_state`：`(tenant_id, handoff_state, updated_at DESC) WHERE deleted_at IS NULL`
- `idx_leads_sla_scan`：`(status, intent_level, last_followed_at, first_touch_at) WHERE deleted_at IS NULL AND last_followed_at IS NULL AND status = 'NEW'`（供 `job-worker` 零全表扫描）
- `idx_leads_followup_scan`：`(next_follow_up_at) WHERE deleted_at IS NULL AND next_follow_up_at IS NOT NULL AND status IN ('NEW', 'CONTACTING', 'QUALIFIED')`

##### 2. 不可变触点明细表 `lead_touchpoints`

| 列名 | 类型 | 约束 | 中文注释与业务语义 |
| --- | --- | --- | --- |
| `id` | `TEXT` | PK | 触点主键（`ltp_` 前缀） |
| `tenant_id` | `TEXT` | NOT NULL | 所属租户 ID |
| `lead_id` | `TEXT` | NOT NULL | 关联线索 ID（逻辑外键） |
| `store_id` | `TEXT` | NOT NULL | 本次触达门店 ID |
| `idempotency_key` | `TEXT` | NOT NULL | 入池幂等键（租户内唯一，防并发重放） |
| `source_channel` | `TEXT` | NOT NULL | 本次触达来源渠道编码 |
| `attribution_mode` | `TEXT` | NOT NULL | 归因方式：`STRONG`/`SOFT`/`DIRECT` |
| `matched_rule_id` | `TEXT` | NULL | 命中的归因规则 ID |
| `raw_code_or_param` | `TEXT` | NULL | 原始页面参数/活码标识/暗号词 |
| `source_object_type` / `source_object_id` / `source_object_name` | `TEXT` | NULL | 上游业务对象类型、ID 与可读名称快照 |
| `source_engine` | `TEXT` | NULL | 来源 AI 引擎或平台引擎 |
| `intent_tag` | `TEXT` | NULL | 本次触达意图标签 |
| `promised_offer` | `TEXT` | NULL | 本次触达承诺福利 |
| `metadata_json` | `JSONB` | NOT NULL DEFAULT `'{}'` | 本次触达扩展载荷 |
| `touched_at` / `created_at` | `TIMESTAMPTZ` | NOT NULL | 触达时间与落库时间 |

- 索引：`uq_lead_touchpoints_tenant_idem (tenant_id, idempotency_key)`、`idx_lead_touchpoints_tenant_lead (tenant_id, lead_id, touched_at DESC)`。

##### 3. 不可变活动与成交/交接流水表 `lead_activities`

| 列名 | 类型 | 约束 | 中文注释与业务语义 |
| --- | --- | --- | --- |
| `id` | `TEXT` | PK | 活动主键（`lac_` 前缀） |
| `tenant_id` | `TEXT` | NOT NULL | 所属租户 ID |
| `lead_id` | `TEXT` | NOT NULL | 关联线索 ID |
| `activity_type` | `TEXT` | NOT NULL | 类型：`NOTE`/`STATUS_CHANGE`/`DEAL_RECORDED`/`ATTRIBUTION_CORRECTED`/`HANDOFF_DISPATCHED`/`HANDOFF_COMPLETED`/`HANDOFF_DEGRADED`/`REPEAT_INQUIRY_WON` |
| `actor_type` | `TEXT` | NOT NULL | 操作主体类型：`USER`/`AGENT`/`SYSTEM` |
| `actor_id` | `TEXT` | NOT NULL | 操作人用户 ID / 数字员工编码 / 系统标识 |
| `actor_name` | `TEXT` | NOT NULL | 操作主体可读名称快照 |
| `from_status` / `to_status` | `TEXT` | NULL | 状态变更前后值（仅 `STATUS_CHANGE`） |
| `amount_cents` | `BIGINT` | NULL | 本次追加成交额（整数分，仅 `DEAL_RECORDED`） |
| `handoff_id` | `TEXT` | NULL | 关联交接单 ID（仅 `HANDOFF_*`） |
| `summary` | `TEXT` | NOT NULL | 人类可读中文摘要 |
| `payload_json` | `JSONB` | NOT NULL DEFAULT `'{}'` | 结构化详情（如《首响破冰建议》JSON、降级原因码、归因纠偏前后值） |
| `created_at` | `TIMESTAMPTZ` | NOT NULL | 记录时间 |

- 索引：`idx_lead_activities_tenant_lead (tenant_id, lead_id, created_at DESC, id DESC)`。

##### 4. 归因规则表 `lead_attribution_rules`

| 列名 | 类型 | 约束 | 中文注释与业务语义 |
| --- | --- | --- | --- |
| `id` | `TEXT` | PK | 归因规则主键（`lar_` 前缀） |
| `tenant_id` | `TEXT` | NOT NULL | 所属租户 ID |
| `store_id` | `TEXT` | NULL | 绑定的门店 ID（NULL 表示归入默认主门店） |
| `name` | `TEXT` | NOT NULL | 规则可读名称（如“豆包春季种植牙活动页”） |
| `rule_type` | `TEXT` | NOT NULL | 规则类型：`PAGE_PARAM`/`QRCODE`/`SECRET_CODE` |
| `match_value` | `TEXT` | NOT NULL | 匹配值（参数值/活码标识/精准暗号词） |
| `target_channel` | `TEXT` | NOT NULL | 命中后映射的来源渠道编码 |
| `source_object_type` / `source_object_id` / `source_object_name` | `TEXT` | NULL | 映射的上游业务对象信息 |
| `source_engine` | `TEXT` | NULL | 映射的来源引擎 |
| `default_intent_tag` | `TEXT` | NULL | 默认意图标签 |
| `default_intent_level` | `TEXT` | NULL | 命中后默认意向等级（`A`/`B`/`C`） |
| `default_promised_offer` | `TEXT` | NULL | 默认承诺福利 |
| `default_agent_code` | `TEXT` | NULL | 命中后优先交接的目标数字员工编码 |
| `is_enabled` | `BOOLEAN` | NOT NULL DEFAULT TRUE | 是否启用 |
| `created_by` | `TEXT` | NOT NULL | 创建人用户 ID |
| `created_at` / `updated_at` / `deleted_at` | `TIMESTAMPTZ` | NOT NULL / NOT NULL / NULL | 审计与软删时间 |

- 索引：`uq_lead_attr_rules_active_match UNIQUE (tenant_id, rule_type, lower(btrim(match_value))) WHERE deleted_at IS NULL AND is_enabled = true`、`idx_lead_attr_rules_tenant (tenant_id, is_enabled) WHERE deleted_at IS NULL`。

##### 5. 自动交接路由与防漏单 SLA 配置表 `lead_routing_configs`

| 列名 | 类型 | 约束 | 中文注释与业务语义 |
| --- | --- | --- | --- |
| `id` | `TEXT` | PK | 配置主键（`lrc_` 前缀） |
| `tenant_id` | `TEXT` | NOT NULL | 所属租户 ID |
| `store_id` | `TEXT` | NULL | 适用门店 ID（`NULL` 表示租户级默认兜底配置） |
| `auto_handoff_enabled` | `BOOLEAN` | NOT NULL DEFAULT TRUE | 新线索入池是否默认自动触发交接 |
| `default_agent_code` | `TEXT` | NULL | 默认承接数字员工编码（如 `private_sales`） |
| `high_intent_sla_minutes` | `INTEGER` | NOT NULL DEFAULT 15 | A 级高意向线索未首响超时阈值（分钟） |
| `normal_sla_minutes` | `INTEGER` | NOT NULL DEFAULT 120 | B/C 级普通新线索未首响超时阈值（分钟） |
| `updated_by` | `TEXT` | NOT NULL | 最后修改人用户 ID |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | NOT NULL | 审计时间 |

- 索引：`uq_lead_routing_tenant_default UNIQUE (tenant_id) WHERE store_id IS NULL`、`uq_lead_routing_tenant_store UNIQUE (tenant_id, store_id) WHERE store_id IS NOT NULL`。

##### 6. 存量表增量变更：`agent_handoffs`（通用业务实体关联 + 无源会话支持）

- `ALTER TABLE agent_handoffs ADD COLUMN IF NOT EXISTS biz_entity_type TEXT;` + 中文 `COMMENT`（关联业务实体类型，如 `'LEAD'`，后续 Wave 4 可直接扩展 `'GEO_PAGE'`/`'VIRAL_TASK'` 零 DDL 变更）；
- `ALTER TABLE agent_handoffs ADD COLUMN IF NOT EXISTS biz_entity_id TEXT;` + 中文 `COMMENT`（关联业务实体主键，逻辑外键，线索交接时存 `leads.id`）；
- `ALTER TABLE agent_handoffs ALTER COLUMN source_session_id DROP NOT NULL;`（同对 `source_thread_id`、`source_turn_id`、`root_session_id` 执行 `DROP NOT NULL`，以支持无源会话的后台入池与 `/crm` 手动交接）；
- `CREATE INDEX IF NOT EXISTS idx_agent_handoffs_tenant_biz_entity ON agent_handoffs (tenant_id, biz_entity_type, biz_entity_id, created_at DESC) WHERE biz_entity_id IS NOT NULL;`。
- > 兼容说明：PRD FR-10 原表述为增量 `lead_id` 关联列；经架构评审确认升级为通用 `(biz_entity_type, biz_entity_id)`，线索场景固定写入 `('LEAD', leadId)`，100% 满足按 `leadId` 关联与防环查询需求且免去后续 Wave 4 重复改表。

#### 2.1.2 数据流设计

##### 主链路 A：多飞轮统一入池、去重合拢与异步交接

```mermaid
sequenceDiagram
    participant Caller as 上游飞轮 / API / sys_lead
    participant Ingest as LeadIngestPort
    participant Redis as Redis Lock
    participant PG as PostgreSQL (TenantTx)
    participant Bus as HandoffBusPort
    participant Handoff as AgentHandoffService (960)
    participant Brief as ProactiveBroadcast (946)

    Caller->>Ingest: ingestLead(ctx, input)
    Ingest->>Ingest: 1. 手机号归一化 + HMAC哈希 + AES加密
    Ingest->>Redis: 2. 获取身份去重短锁 (5s, 无身份标识则跳过)
    Ingest->>PG: 3. 开启 TenantTx
    PG-->>Ingest: 3a. 查 lead_touchpoints.idempotency_key (命中直接幂等返回)
    PG-->>Ingest: 3b. 查启用归因规则 -> 确定性优先级裁决 (PAGE_PARAM > QRCODE > SECRET_CODE)
    PG-->>Ingest: 3c. 按 phone_hash > wecom > platform+account 查既有线索
    alt 新建线索
        Ingest->>PG: INSERT leads (NEW, first=last) + INSERT lead_touchpoints
    else 合拢至既有线索
        Ingest->>PG: UPDATE leads (锁定 first_touch, 更新 last_touch, touchpoint_count+1)<br/>活跃态不重派 / LOST·INVALID重激活NEW / WON保留并记复购活动
        Ingest->>PG: INSERT lead_touchpoints
    end
    PG-->>Ingest: 提交事务（线索已 100% 安全落盘）
    Ingest->>Redis: 释放去重锁
    alt 满足交接条件 (新建或重激活 且 autoHandoff=true)
        Ingest->>Bus: dispatchLeadHandoff(ctx, { leadId, triggerSource })
        Bus->>Bus: 4. 最前置只读预检 (路由/员工就绪/套餐/积分余额)
        alt 预检通过
            Bus->>Handoff: initiateLeadHandoff (写 agent_handoffs.lead_id + 唤醒后台目标会话)
            Handoff-->>Bus: handoffId (DISPATCHED)
            Bus->>PG: UPDATE leads.handoff_state='DISPATCHED' + INSERT lead_activities
        else 预检未通过或异常 (绝不抛错回滚线索)
            Bus->>PG: UPDATE leads.handoff_state='DEGRADED', degraded_reason + INSERT lead_activities
            opt triggerSource === 'AUTO_CAPTURE'
                Bus->>Brief: 写入 0 积分 946 管家播报告警 (COPY-08)
            end
        end
    end
    Ingest-->>Caller: 返回 { leadId, isMerged, matchedRuleId, handoffStatus, handoffId }
```

##### 主链路 B：目标数字员工执行完成 / 24h 超时 → 统一 `TurnSettlementHook` 与 `card/state_updated` 同步

1. `AgentHandoffService` 通过判别联合 `HandoffOrigin`（`SESSION` / `BACKGROUND`）与声明式策略（`gatePolicy: { runJevGate: false, hitlMode: 'AUTO' }`、`sourceCardPolicy: 'NONE'`）唤醒目标数字员工后台会话（`spawnSource: 'HANDOFF'`、`leadId`），并在 `handoff_context` 注入两阶段执行约束：
   - **Phase 1（无企微/外发连接器）**：明确告知数字员工「当前未接入外部发信渠道，**严禁声称已发送消息**」，必须输出结构化 JSON/Markdown《首响破冰建议》（含 `openingScript` 定制首句话术、`sellingPoints` 2–3 条核心卖点、`suggestedFollowUpMinutes` 建议回访间隔）。
   - **Phase 2（后续接入企微连接器后）**：沿用既有 `connector` HITL 工具链路自动或确认外发。
2. `apps/agent-worker/src/turn-poller.ts` 在 Turn 进入终态（`COMPLETED` / `FAILED` / `CANCELLED`）时，同事务依次执行已装配的 `settlementHooks`：
   - `createProactiveRoutineSettlementHook`（946 顺手解耦）；
   - `createHandoffSettlementHook`（960 + 944 + 未来 Wave 4）：推进 `agent_handoffs` 终态，并按 `handoffRow.bizEntityType` 分发至注册好的 `HandoffSettlementHandler`（`'LEAD'` 处理器解析《首响破冰建议》合并写入 `outcome_json`、更新 `leads.handoff_state` 为 `COMPLETED`/`DEGRADED`、写 `lead_activities`；若 `handoffRow.sourceSessionId` 非空，同事务追加 `card/state_updated` 事件并发布 `agentSessionCommittedChannel`，保证工作台实时与刷新回放终态一致）。
3. `apps/job-worker/src/handlers/agent-wait-deadline-sweep.handler.ts` 将 24h 超期交接单标记为 `EXPIRED` 时，若 `bizEntityType === 'LEAD'`，复用同一 `'LEAD'` 处理器将 `leads.handoff_state` 同步降级为 `DEGRADED`（`HANDOFF_FAILED`）并记 `HANDOFF_DEGRADED` 活动，杜绝状态撕裂。

#### 2.1.3 接口设计

##### 1. 三大标准领域端口（`packages/core-domains/src/lead/ports.ts`）

- **`LeadIngestPort`**：
  - `ingestLead(ctx: TenantContext, input: IngestLeadInput): Promise<IngestLeadResult>`
  - `importLeadsCsv(ctx: TenantContext, input: ImportLeadsCsvInput): Promise<ImportLeadsCsvResult>`（单次上限 500 行，`autoHandoff: false`，返回 `{ totalRows, createdCount, mergedCount, failedRows: Array<{ rowNumber, reason }> }`）
  - `registerSourceChannel(spec: LeadSourceChannelSpec): void`（供未来新飞轮启动期注册中文显示名与默认归类，零表结构变更）
- **`HandoffBusPort`**：
  - `dispatchLeadHandoff(ctx: TenantContext, input: DispatchLeadHandoffInput): Promise<DispatchLeadHandoffResult>`（支持 `AUTO_CAPTURE` / `MANUAL_UI` / `AGENT_TOOL` 与降级一键重试；路由优先级严格为 **`显式入参 targetAgentCode > 归因规则默认员工 > 门店路由配置 > 租户默认路由配置`**；当传入 `sourceSessionId` + `cardRefId` 且重派成功时，同事务落盘 `card/state_updated` 同步刷新工作台卡片终态）
  - `onHandoffSettledInTx(tx: TenantTx, tenantId: TenantId, input: LeadHandoffSettledInput): Promise<LeadHandoffSettledResult>`（同时承接 `turn-poller` 的 `COMPLETED`/`FAILED` 与 `job-worker` 24h 过期扫表的 `EXPIRED`）
- **`LeadAgentHandoffExecutorPort`**（依赖反转端口，定义在 `packages/core-domains/src/lead/ports.ts`，由 `apps/api` / `apps/agent-worker` 注入 `AgentHandoffService` 适配器，严守单向包依赖）
- **`LeadAttributionQueryPort`**：
  - `queryAttributionSummary(ctx: TenantContext, query: LeadAttributionQueryInput): Promise<LeadAttributionSummaryDto>`（支持 `FIRST_TOUCH` / `LAST_TOUCH` 口径、多维分组、权限自动收窄门店，输出漏斗指标 + `LOST` 抗拒点 Top 榜 + `INVALID` 无效流量 Top 榜）

##### 2. 内部领域事件总线（`packages/core-domains/src/lead/lead-event-bus.ts`）

- `lead/captured`：`{ tenantId, storeId, leadId, isReactivated, sourceChannel, intentLevel, autoHandoff, triggerSource, traceId }`
- `lead/status_changed`：`{ tenantId, storeId, leadId, fromStatus, toStatus, isConverted, dealAmountDeltaCents, totalDealAmountCents, lostReason, invalidReason, firstTouch, lastTouch, occurredAtIso }`

##### 3. 商家端 HTTP API（`apps/api/src/modules/lead/merchant-lead.routes.ts`，前缀 `/api/v1/merchant/leads`）

| 方法与路径 | 所需权限 | 用途与关键约束 |
| --- | --- | --- |
| `GET /api/v1/merchant/leads` | `lead.view` | 分页列表（支持状态/意向/渠道/交接态/跟进人/门店/关键词[姓名·脱敏号·精确手机号哈希·意图词]筛选）；单店自动收敛；返回脱敏手机号与可读名称投影 |
| `GET /api/v1/merchant/leads/summary` | `lead.view` | 顶部 4 枚漏斗指标胶囊 + 渠道复盘聚合（直连 `LeadAttributionQueryPort`，支持 `7d`/`30d`/`all` 与 `FIRST_TOUCH`/`LAST_TOUCH`） |
| `GET /api/v1/merchant/leads/:leadId` | `lead.view` | 线索详情（基本信息、首/末触归因、触点明细、交接与跟进时间轴、关联交接单含《首响破冰建议》）；校验门店越权 |
| `POST /api/v1/merchant/leads/:leadId/reveal-phone` | `lead.view` | 按需解密返回完整手机号，同步写入 `audit_logs`（`action: 'lead.phone_revealed'`），日志严禁打明文 |
| `POST /api/v1/merchant/leads` | `lead.follow` | 手动录入单条线索（可选 `autoHandoff`），校验至少 1 项联系方式或备注 |
| `POST /api/v1/merchant/leads/import-csv` | `lead.follow` | 轻量 CSV 批量导入（JSON 文本或解析行，上限 500 行，固定 `autoHandoff: false`，返回逐行错误报告） |
| `PATCH /api/v1/merchant/leads/:leadId/progress` | `lead.follow` | 统一推进状态/意向等级/跟进备注/跟进人/下次跟进时间/成交额追加/流失或无效原因胶囊；无跟进人时自动绑定操作人；触发 `lead/status_changed` |
| `PATCH /api/v1/merchant/leads/:leadId/attribution` | `lead.handoff` | 人工纠偏线索归因渠道/门店，写入 `lead_activities`（`ATTRIBUTION_CORRECTED`）与 `audit_logs` |
| `POST /api/v1/merchant/leads/:leadId/handoff` | `lead.handoff` | 手动发起交接或降级一键重派（同时承接工作台 `DIRECT_API: lead.retry_handoff`；支持可选 `sourceSessionId` + `cardRefId`，重派成功后同事务写 `card/state_updated` 并发布 SSE 保证刷新回放终态一致） |
| `GET / POST / PATCH / DELETE /api/v1/merchant/leads/attribution-rules` | `lead.view`（读）/ `lead.handoff`（写） | 活码/暗号/页面参数归因规则 CRUD 与启停；冲突返回 `409 LEAD_ATTRIBUTION_RULE_CONFLICT` |
| `GET / PUT /api/v1/merchant/leads/routing-config` | `lead.view`（读）/ `lead.handoff`（写） | 查询与更新自动交接默认数字员工与防漏单 SLA 分钟数配置 |

##### 4. 工作台 A2UI 契约增量与终态回放（`packages/shared/src/a2ui-actions.ts`、`a2ui-catalog.ts`、`agent-durable.ts`、`system-capability-pack.ts`）

- `ALLOWED_MERCHANT_ROUTE_PREFIXES`：新增 `'/crm'`；
- `MERCHANT_DEEP_LINK_REGISTRY`（`system-capability-pack.ts`）：新增 `crm_leads`（`routePath: '/crm'`、`requiredPermissions: ['lead.view']`、`allowedQueryKeys: ['leadId', 'status']`），供总管家 `sys_nav` 主动引导直达线索中心；
- `A2UI_DIRECT_API_KEYS`：新增 `'lead.retry_handoff'`；
- `CardStateEventKind`（`agent-durable.ts`）：新增 `'lead_handoff'` 并定义类型化 `leadHandoffPatch`（`status` / `handoffId` / `degradedReasonZh` / `degradedCode` / `canRetry` / `summary`），同步接入 `session-format.ts`（历史回放）与 `workbench-sse-reducer.ts`（实时 SSE）原地合并，确保刷新页面与多端在线终态一致、绝不复活「重试交接」按钮（AC-05 ④）；
- `lead_handoff` 组件 Props Schema 升级为完整交接态模型（向下兼容旧版极简 props）：
  - `cardRefId`（稳定锚点，降级未建单时仍可匹配 `card/state_updated`）、`handoffId`（可空）、`leadId`、`customerName`、`sourceChannelName`、`intentTag`、`fromAgentCode`、`toAgentCode`、`toAgentName`、`status`（`DISPATCHED`/`ACCEPTED`/`COMPLETED`/`DEGRADED`）、`summary`、`degradedReasonZh`、`degradedCode`、`canRetry`。
  - 允许动作：`['INSPECT_NAV', 'DIRECT_API', 'LOCAL_UI']`（严格收口在 5 类 `LiquidActionKind` 内，支持居中 `handoff_detail` Modal / 跳 `/crm?leadId=...` / 降级态 `lead.retry_handoff` 一键重派）。

### 2.2 配置变更

| 配置项 | 当前用途与来源 | 默认值/缺失行为 | 生效时机 |
| --- | --- | --- | --- |
| `LEAD_PII_ENCRYPTION_KEY`（可选） | 手机号 AES-256-GCM 加密与 HMAC-SHA256 哈希密钥 | 未显式配置时自动复用项目既有 `CREDENTIAL_ENCRYPTION_KEY`；`prod` 环境二者均缺失则启动期 Fail-Fast 报错，本地开发允许固定 dev 派生密钥 | 进程启动（`api` / `agent-worker`） |

> 不新增独立配置中心或密钥服务；防漏单巡检间隔复用 `job-worker` 周期调度常量（每 5 分钟扫描一次 `lead.sla-followup-sweep`）。

### 2.3 分模块详细设计

#### 2.3.1 核心线索域（`packages/core-domains/src/lead/`）

- **纯领域层（`domain/`，零 I/O）**：
  - `lead-identity.domain.ts`：中国大陆手机号标准化（清洗 `+86`/空格/短横线）、脱敏（保留前 3 后 4）、AES-256-GCM 加解密、租户加盐 HMAC-SHA256 哈希；
  - `lead-attribution.domain.ts`：强/软归因裁决纯函数（严格按 `PAGE_PARAM > QRCODE > SECRET_CODE > input > DIRECT_MANUAL`）；
  - `lead-lifecycle.domain.ts`：6 态状态机校验、`LOST`/`INVALID` 原因码严格分域、`WON` 金额累加与合拢分状态策略（活跃态不重派、`LOST`/`INVALID` 重激活、`WON` 保留仅记复购）；
  - `lead-handoff-packet.domain.ts`：《线索交接单》组装（绝不带手机号明文，仅带脱敏号/称呼/来源/意图/承诺福利/历史跟进摘要）与《首响破冰建议》结构化解析器。
- **核心服务**：
  - `lead-ingest.service.ts`、`lead-handoff-bus.service.ts`、`lead-attribution-query.service.ts`、`lead-management.service.ts`、`lead-sla-sweep.service.ts`。
- **多店权限收窄辅助**：统一函数 `resolveScopedStoreIds(ctx, requestedStoreId?)`——`tenant_owner` 可看全租户或指定门店；`store_manager`/`store_operator` 强制收窄至 `ctx.storeId`（若请求其他 `storeId` 返回 403/404，杜绝跨店越权）。

#### 2.3.2 通用后台交接底座与终态钩子解耦（`packages/core-domains/org` + `packages/agent-runtime` + `packages/db` + `apps/agent-worker` + `apps/job-worker`）

1. **通用后台上下文解析器（`packages/core-domains/src/org/background-context.ts`）**：
   - 导出 `resolveBackgroundTenantContext(tx, { tenantId, storeId?, preferredActorUserId?, traceId })`：
     - 优先校验并采用 `preferredActorUserId`（如线索 `assigneeUserId` / 托管任务 `ownerUserId`），若为空或已离职则自动回落至该租户在职 `tenant_owner`；
     - 自动装载 `tenants.entitlements_snapshot` 注入 `ctx.entitlements`，供后台 `AUTO_CAPTURE` 与定时任务统一复用，彻底消除伪造系统用户 ID 或漏传权益快照风险。
2. **`packages/agent-runtime/src/adapters/agent-handoff.service.ts`（双触发源 + 声明式策略）**：
   - 引入判别联合 `HandoffOrigin`（`SESSION` | `BACKGROUND`）与声明式 `gatePolicy: { runJevGate: boolean; hitlMode: 'AUTO' | 'DEFAULT_POLICY' }`、`sourceCardPolicy: 'EMIT_RECEIPT' | 'NONE'`；
   - `BACKGROUND` 模式允许 `source_*` / `root_session_id` 为 `null`，防环链按 `agentHandoffRepository.listByBizEntity(tx, tenantId, bizEntityType, bizEntityId)` 查询（沿用最大 5 跳 + `visitedAgents`）；线索交接固定 `runJevGate: false`、`hitlMode: 'AUTO'`、`sourceCardPolicy: 'NONE'`（杜绝 JEV 误杀与和 `lead_handoff` 双发卡片）；
   - `getHandoffView` 对 `sourceSessionId === null` 分支增加空值保护，通过 `targetSession` 可见性（按门店 `STORE_SHARED` / 租户 `TENANT_SHARED`）或 `lead.view` 权限校验；同步将 `HandoffPacketSchema.sessionId`、`HandoffViewDto.sourceSessionId/rootSessionId`、`AdminHandoffLineageItemDto.sourceSessionId` 改为可空。
3. **`packages/db/src/repositories/agent-session.repo.ts`（白名单隔离）**：
   - `listVisible` 升级为白名单模式：默认仅返回 `eq(agentSessions.spawnSource, 'USER_CHAT')`（提供 `includeBackgroundSessions?: boolean` 默认 `false`），一次性将 `SCHEDULED_JOB`、`HANDOFF`、`HEADLESS_API`、`SUBAGENT` 全部隔离在工作台日常对话栏之外。
4. **`apps/agent-worker` `TurnSettlementHook` 与 `HandoffSettlementDispatcher`（统一解耦 946 / 960 / 944）**：
   - 定义 `TurnSettlementHook` 接口，`turn-poller.ts` 移除对 `proactiveRoutineExecutor` 等上层业务的直接耦合，在 `isTerminal` 事务内遍历执行已装配的 `settlementHooks`；
   - 946 终态逻辑封装为 `createProactiveRoutineSettlementHook`；960+944 封装为 `createHandoffSettlementHook(handoffHandlersByEntityType)`，推进 `agent_handoffs` 终态后按 `bizEntityType` 分发至 `'LEAD'` 处理器（解析《首响破冰建议》回写 `outcome_json`、更新 `leads.handoff_state`、写 `lead_activities`，且当 `sourceSessionId` 非空时同事务写 `card/state_updated` + 发布 `agentSessionCommittedChannel`）；
   - `apps/job-worker/src/handlers/agent-wait-deadline-sweep.handler.ts` 将超期 24h 交接单置为 `EXPIRED` 后，复用同一 `'LEAD'` 处理器将 `leads.handoff_state` 同步降级为 `DEGRADED`，根治状态撕裂。

#### 2.3.3 AI 总管家 `sys_lead` 系统能力包（`apps/agent-worker/src/system-packs/sys-lead.pack.ts`）

- 在 `SYSTEM_CAPABILITY_PACK_CODES` 新增 `'sys_lead'`，并挂载到 `assembleWorkerSystemPacks` 与总管家默认系统能力包集合；
- 按调用方角色权限在工具装配期前置剪枝（遵循 948 规范）：
  - **只读工具（`lead.view`，L1 自动执行）**：
    - `sys_lead_list`：按状态/意向/渠道/关键词查询线索列表（脱敏输出，含可读名称与状态）；
    - `sys_lead_roi_summary`：调用 `LeadAttributionQueryPort` 返回渠道转化漏斗与 `LOST` 抗拒点 / `INVALID` 无效流量摘要；
  - **写工具（`lead.follow`，L2 原位确认卡 `SystemOpConfirmCard`）**：
    - `sys_lead_create`：自然语言解析客户称呼、联系方式、来源与意图，经原位确认卡落盘（复用 `LeadIngestPort`）；
    - `sys_lead_progress`：自然语言推进状态（含成交额与流失/无效标签）、追加成交额或记录跟进，经原位确认卡落盘；
  - **交接工具（`lead.handoff`，L1 发起并在当前对话流原位渲染 `lead_handoff` 业务卡）**：
    - `sys_lead_handoff`：固定发起方 `fromAgentCode: 'orchestrator'` → 目标数字员工，调用 `HandoffBusPort`（`triggerSource: 'AGENT_TOOL'`）；正常或降级均在当前总管家对话流原位吐出 `lead_handoff` 卡片（降级态带「重试交接」`DIRECT_API: lead.retry_handoff` 与「前往线索中心」`INSPECT_NAV`）。

#### 2.3.4 防漏单 0 积分定时巡检与后台降级播报（`apps/job-worker` + 946 复用）

- 在 `packages/shared/src/jobs.ts` 的 `MAINTENANCE_JOB_NAMES` 注册 `LEAD_SLA_FOLLOWUP_SWEEP: 'lead.sla-followup-sweep'`，在 `apps/job-worker/src/worker-app.ts` 挂入 5 分钟周期调度，并使用 `@lingshu/redis` `withLock`（锁键 `ls:sys:lead:sla_sweep_lock`）防多实例并发重扫；
- `LeadSlaSweepService.runSweepPlatform()`（0 积分纯 DB 两段式巡检）：
  1. 第一段经 `idx_leads_sla_scan` 与 `idx_leads_followup_scan` 拉取存在候选未首响或预约到期线索的 `tenantId` 列表（批量上限控制）；
  2. 第二段逐租户进入 `withTenantTransaction`，加载该租户/门店的 `lead_routing_configs` 动态 SLA 阈值（`high_intent_sla_minutes` / `normal_sla_minutes`，缺省 15/120 分钟），精确过滤超期且 24h 内未告警（`sla_alerted_at` / `followup_alerted_at`）的线索；
  3. 确定性解析接收人：`lead.assigneeUserId` 非空 → `[lead.assigneeUserId]`；为空 → 查该门店在职 `store_manager` 与 `tenant_owner`；
  4. 批量写入 `proactive_broadcast_items`（严格通过 `ProactiveBriefPropsSchema` 校验，补齐必填 `timestampLabel`、`broadcastKind: 'THRESHOLD_ALERT'`、`primaryNavPath: '/crm?leadId=...'`、`allowDraftChat: true`，标题遵循 `COPY-06`/`COPY-07`），并更新 `sla_alerted_at` / `followup_alerted_at`。
- 后台 `AUTO_CAPTURE` 触发交接降级时，由 `HandoffBusPort` 先校验 Redis 24h 去重键 `ls:{tenantId}:lead:degraded_alert:{leadId}:{code}`（重派成功后主动清除），未命中则复用同一接收人路由函数写入 0 积分 `proactive_broadcast_items`（标题遵循 `COPY-08`，不插入工作台对话流）。

#### 2.3.5 商家端 `/crm` 线索中心与 `lead_handoff` 卡片（`packages/ui` + `apps/web-merchant` + `apps/web-admin`）

- **`@lingshu/ui`（`packages/ui/src/ai/`）**：
  - 升级 `lead_handoff` 业务卡为独立组件 `packages/ui/src/ai/lead-handoff-card.tsx`（导出并在 `a2ui-business-cards.tsx` 注册）：使用 `LiquidSurfaceFrame`（白底 + `1px outline`）+ `LiquidActionButton` 唯一底部操作栏，覆盖 `DISPATCHED` / `ACCEPTED` / `COMPLETED` / `DEGRADED` 四态，严格满足 U7（零 `Drawer`）与 U8（零底层 `fetch`）；
  - 在 `apps/web-admin/src/gallery/registry.ts` 补齐 `lead_handoff` 多态画廊预览与状态矩阵。
- **`apps/web-merchant`**：
  - `src/router/routes.tsx` 点亮 `/crm`（标题改「线索中心」对齐 `COPY-01`，移除 `comingSoon: true`），同步更新 `merchant-nav.test.ts`；
  - 新建 `src/pages/crm/` 模块（遵循 U4 仅布局类、零原生表单控件、零 `Drawer`）：
    - `LeadCenterPage.tsx`：顶栏操作区（次按钮「渠道复盘」+「归因与交接设置」+ 主按钮 `variant="primary"`「录入线索」）+ 4 枚 `MetricCapsule`（等宽数字、白底无灰块）+ 多维筛选条（单店自动隐藏门店下拉）+ 列表表格（白底表头、脱敏号眼睛点显、`sticky: 'right'` 操作列）；支持 URL `?leadId=...` 自动打开对应详情 Modal；
    - `LeadDetailModal.tsx`：固定视口居中 `Modal`（双 Tab：「线索与归因」/「跨 Agent 接力与跟进时间轴」，支持一键复制《首响破冰建议》、1-Click `WON`/`LOST`/`INVALID` 紧凑原位推进区[其中 `WON` 快捷客单价胶囊复用当前租户最近已成交记录去重取前 3，无历史成交时隐藏，零新增统计接口]、追加成交额、降级一键重派）；
    - `LeadAttributionReviewModal.tsx`：固定视口居中 `Modal`（直连 `/leads/summary`，切首触/末触口径，2 张精简表：来源渠道转化漏斗排行 + `LOST` 抗拒点 / `INVALID` 无效流量 Top 榜）；
    - `LeadCreateImportModal.tsx`：居中 `Modal`（双 Tab：单条录入 / CSV 批量导入[500 行上限与错误行报告]）；
    - `LeadSettingsModal.tsx`：居中 `Modal`（双 Tab：活码/暗号归因规则 CRUD[删除经 `AlertDialog` 二次确认] / 自动交接路由与防漏单 SLA 设置）；
  - `src/pages/workbench/useWorkbenchController.ts` & `workbench-sse-reducer.ts`：在 `DIRECT_API` 分发器注册 `'lead.retry_handoff'`（携带当前 `sourceSessionId` 与 `cardRefId` 调用 `POST /api/v1/merchant/leads/:leadId/handoff`），并在 `applyCardStateEvent` 补齐 `lead_handoff` 补丁合入（与 `session-format.ts` 历史回放一致）。

### 2.4 供评审的代码设计（for review check）

核心类型契约、数据库 Schema、纯领域状态机/归因/加密函数、三大 Port 编排与 `turn-poller` 回调代码骨架完整沉淀于同目录代码附录：[CODE_DESIGN.md](CODE_DESIGN.md)。

评审重点索引：
1. **共享契约与开放渠道字典**：[CODE_DESIGN.md §1](CODE_DESIGN.md#1-共享契约与开放式来源渠道packagessharedsrcleadts)
2. **数据表 Schema 与索引防线**：[CODE_DESIGN.md §2](CODE_DESIGN.md#2-数据库-schema-与-agent_handoffs-扩展packagesdb)
3. **纯领域核心逻辑（状态机 / 归因裁决 / 身份加密脱敏 / 破冰建议解析）**：[CODE_DESIGN.md §3](CODE_DESIGN.md#3-纯领域逻辑packagescore-domainssrcleaddomain)
4. **三大标准 Port 与交接降级编排**：[CODE_DESIGN.md §4](CODE_DESIGN.md#4-三大领域端口与核心编排packagescore-domainssrclead)
5. **960 Handoff 扩展与 `turn-poller` 终态回写**：[CODE_DESIGN.md §5](CODE_DESIGN.md#5-960-交接底座扩展与-turn-poller-回写)
6. **工作台 `lead_handoff` 业务卡（5 类动作收口）**：[CODE_DESIGN.md §6](CODE_DESIGN.md#6-工作台-lead_handoff-卡片与-direct_api-契约)

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
| --- | --- | --- | --- |
| 同一手机号高并发同时通过两个渠道入池 | 可能产生双线索或违反唯一索引报错 | Redis 租户级身份短锁串行化 + PG 部分唯一索引 `uq_leads_tenant_phone_hash` 兜底；冲突捕获后回查重试合拢 | 真机 PG 16 + Redis 7 并发 `Promise.all` 集成测试（AC-01） |
| 后台自动交接创建的 `HANDOFF` 会话出现在工作台左侧日常会话栏 | 违反 954 边界，污染老板日常对话列表 | `agentSessionRepository.listVisible` 默认过滤 `spawnSource = 'HANDOFF'`，仅在详情溯源时显式按 `handoffId` 读取 | 944 + 954 会话列表集成测试（AC-02） |
| 目标数字员工无外发连接器时幻觉回复“已给客户发微信” | 严重误导一线导致漏跟进 | 在 `handoff_context` 强约束两阶段执行契约，结构化解析器强制标注 `mode: 'ICEBREAKER_ADVISORY'`，UI 明确呈现为「首响破冰建议（待复制发送）」 | 单元测试 + 集成测试断言 `outcome_json` 结构（AC-02） |
| 明文手机号意外打印到结构化日志或接口响应 | 隐私合规风险（BR-06） | 列表/详情/交接单接口永远只吐 `phoneMasked`；明文仅经独立 `POST /reveal-phone` 接口返回并写 `audit_logs`；Logger 脱敏字段白名单覆盖 `phone` | 单元 + API 集成测试断言响应与日志无明文（AC-04） |
| `agent_handoffs` 放宽 `source_*` 可空性影响既有 960 查询代码 | 旧代码若假设 `sourceSessionId` 非空可能出现 TS/运行时空值异常 | 逐一核查 `agent-handoff.repo.ts` 与 `agent-handoff.service.ts` 消费处，对非会话触发分支做显式空值保护并跑全量 960 既有测试 | 运行 960 既有单测与集成测试回归 |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
| --- | --- | --- | --- |
| 960 既有 `agent_handoffs` 跨会话交接 | 100% 向下兼容：`lead_id` 可空，`source_*` 放宽可空仅影响新建线索交接，既有会话交接写入不变 | 无 | 先执行迁移 `0044`，再发 `api` / `agent-worker` / `job-worker` |
| `lead_handoff` A2UI 卡片历史回放 | 兼容旧版极简 props（仅 `handoffId/fromAgentCode/toAgentCode/summary`），新增字段均设安全默认值 | 无（旧会话回放平滑渲染为已交接态） | 前端 `packages/ui` 与 `apps/web-merchant` 同步发布 |
| `apps/web-merchant` 侧栏路由 `/crm` | 替换原 `comingSoon` 占位页为正式「线索中心」，同时 `/crm` 加入 `ALLOWED_MERCHANT_ROUTE_PREFIXES` | 无 | 前后端同批发布 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
| --- | --- | --- | --- | --- |
| T1：共享契约、白名单与深链登记 | `packages/shared` / D1, D2, D5 | 新增 `src/lead.ts`、`src/lead.test.ts`；修改 `src/ids.ts`、`src/hitl-handoff.ts`（可空 `sessionId`/`sourceSessionId`）、`src/agent-durable.ts`（`CardStateEventKind` 新增 `lead_handoff` + `leadHandoffPatch`）、`src/a2ui-actions.ts`、`src/a2ui-catalog.ts`、`src/system-capability-pack.ts`（`sys_lead` + `crm_leads` 深链）、`src/jobs.ts`、`src/index.ts` | 无 | 全量枚举/Zod Schema/Branded ID/`/crm` 白名单与 `crm_leads` 深链/`lead.retry_handoff`/`lead_handoff` 卡片状态补丁/`sys_lead`/`lead.sla-followup-sweep` 登记并通过单测 |
| T2：数据库迁移与仓储实现 | `packages/db` / D2, D3, D4, D7 | 新增 `migrations/0044_lead_pool_and_handoff_bus.sql`、`src/schema/lead.ts`、`src/repositories/lead.repository.ts`、`src/repositories/lead-config.repository.ts`；修改 `src/schema/agent-durable.ts`、`src/schema/index.ts`、`src/repositories/agent-handoff.repo.ts`（支持 `bizEntityType`/`bizEntityId` 可空 `source_*`）、`src/repositories/agent-session.repo.ts`（`listVisible` 白名单 `USER_CHAT`）、`src/repositories/index.ts` | T1 | 5 张新表 + `agent_handoffs(biz_entity_type, biz_entity_id)` 迁移可执行、全中文 COMMENT、FORCE RLS、零物理外键；`listVisible` 白名单过滤后台会话且 960 既有回归全绿；`pnpm check:constraints` T1/T2 0 违例 |
| T3：通用后台上下文 + 核心线索域与三大 Port 实现 | `packages/core-domains` / D1, D2, D4, D5, D6 | 新增 `src/org/background-context.ts`、`src/lead/domain/*.ts`（含单测）、`src/lead/ports.ts`（含 `LeadAgentHandoffExecutorPort` 依赖反转）、`src/lead/lead-event-bus.ts`、`src/lead/lead-ingest.service.ts`、`src/lead/lead-handoff-bus.service.ts`（路由优先级：显式入参最优先）、`src/lead/lead-attribution-query.service.ts`、`src/lead/lead-management.service.ts`、`src/lead/lead-sla-sweep.service.ts`、`src/lead/index.ts`、`src/lead/lead.pg-redis.integration.test.ts`；修改 `packages/core-domains/package.json`（新增 `"./lead"` export） | T2 | 纯领域层 100% 单测通过（含显式目标员工覆盖默认路由单测）；真机 PG 16 + Redis 7 覆盖 AC-01/AC-02/AC-03/AC-06 核心断言且 `afterAll` 零残留 |
| T4：960 通用交接泛化、`TurnSettlementHook` 解耦与 `agent-worker` 集成 | `packages/agent-runtime`, `apps/agent-worker` / D2, D8 | 修改 `packages/agent-runtime/src/adapters/agent-handoff.service.ts`（`HandoffOrigin` + 声明式 `gatePolicy`/`sourceCardPolicy` + `getHandoffView` 空值保护）、`packages/agent-runtime/src/core/session-format.ts`（回放 `lead_handoff` 补丁）、`apps/agent-worker/src/turn-poller.ts`（改用 `settlementHooks`）、`apps/agent-worker/src/system-packs/index.ts`、`apps/agent-worker/src/worker-app.ts`；新增 `apps/agent-worker/src/settlement-hooks.ts`（946 + 960/944 钩子）、`apps/agent-worker/src/system-packs/sys-lead.pack.ts`、`sys-lead.pack.test.ts` | T3 | 946 & 960 既有回归全绿；支持无源会话 `BACKGROUND` 交接与 `getHandoffView` 鉴权、两阶段《首响破冰建议》回写、`card/state_updated` 刷新回放闭环、`sys_lead` 权限剪枝（AC-02, AC-05） |
| T5：商家端 API 与 `job-worker` 巡检/过期同步 | `apps/api`, `apps/job-worker` / D7, D8 | 新增 `apps/api/src/modules/lead/merchant-lead.routes.ts`、`apps/api/test/lead-center.http.test.ts`、`apps/job-worker/src/handlers/lead-sla-sweep.handler.ts`（含 `withLock`）；修改 `apps/api/src/app.ts`、`apps/api/src/modules/agent/agent-ops.service.ts`（兼容可空 `sourceSessionId`）、`apps/job-worker/src/handlers/agent-wait-deadline-sweep.handler.ts`（24h `EXPIRED` 复用 `'LEAD'` 处理器同步降级）、`apps/job-worker/src/worker-app.ts` | T3, T4 | 全部 `/api/v1/merchant/leads/*` 接口权限/门店隔离/明文审计/CSV 导入、无源会话 `getHandoffView` & 管理端观测、24h 过期同步降级、0 积分 SLA 巡检跑通真机集成测试（AC-04, AC-06） |
| T6：`@lingshu/ui` `lead_handoff` 卡升级与画廊登记 | `packages/ui`, `apps/web-admin` | 新增 `packages/ui/src/ai/lead-handoff-card.tsx`、`lead-handoff-card.test.tsx`；修改 `packages/ui/src/ai/a2ui-business-cards.tsx`、`packages/ui/src/index.ts`、`apps/web-admin/src/gallery/registry.ts` | T1 | `lead_handoff` 覆盖 4 态 + 5 类动作收口 + 键盘测试 + 画廊登记（U5/U7/U8 0 违例） |
| T7：商家端 `/crm` 线索中心与工作台重派/回放闭环 | `apps/web-merchant` | 新增 `src/pages/crm/{LeadCenterPage,LeadDetailModal,LeadAttributionReviewModal,LeadCreateImportModal,LeadSettingsModal,lead-api}.tsx`；修改 `src/router/routes.tsx`、`src/layout/merchant-nav.test.ts`、`src/pages/workbench/useWorkbenchController.ts`、`src/pages/workbench/workbench-sse-reducer.ts` | T5, T6 | 点亮 `/crm` 线索中心与 4 个居中 Modal、单多店适配、工作台 `lead.retry_handoff` 实时更新与刷新回放终态一致（AC-04, AC-05） |
| T8：全量门禁与 `web-design-guidelines` 离线逐行审计 | 全仓 | 无新增业务文件（按审计发现定点修复） | T7 | `pnpm typecheck`、`pnpm check:constraints`（T1/T2/U1–U5/U7/U8）全绿、`web-design-guidelines` 离线逐行审计 P0/P1 清零、真机集成测试零数据残留（AC-07） |
