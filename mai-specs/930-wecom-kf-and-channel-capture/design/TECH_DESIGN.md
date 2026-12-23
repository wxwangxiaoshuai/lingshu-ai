# 企微官方接入、活码归因与微信客服 7×24 AI 自动承接 技术方案

> Feature：930 | 有效需求来源：[产品规格 PRD v1.4](../spec/PRD.md) | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main @ 7958738` | 风险分级：**L4** | 状态：v1.4 增量评审见 review/design_review.md

[返回需求简报](../BRIEF.md) | [供评审代码设计附录](./CODE_DESIGN.md)

---

## 需求依据与验收

本方案承接 [PRD v1.4](../spec/PRD.md)，新增 §2.3.7，覆盖：

- **功能需求**：FR-01（企微自建应用接入、分项探测与双通道免登录回调）、FR-02（活码与微信客服入口工坊）、FR-03（跨通道 `unionid` 收敛与 944 强归因入池）、FR-04（微信客服 7×24 多轮 AI 承接、3 秒防抖、图片/`.amr` 语音多模态、980 合规与 48h/5 条窗口）、FR-05（20 秒窗 0 积分变量模板欢迎语）、FR-06（无感 CRM 回写与企微原生 `mark_tag` 同步）、FR-07（三层转人工防线、`kf/service_state/trans` 双向同步、2 小时顺延静音与到期前 15 分钟提醒、企微应用消息与 946 播报）、FR-08（商家端独立一级「私域中心」`/scrm` 三 Tab 轻工作台）、FR-09（总管家 `sys_wecom` 能力包与 3 张 A2UI 业务卡）、FR-10（四档套餐配额、降级不断链、分级计费与付费档 `-50` 点私域应急透支）。
- **变更需求**：CHG-01（`PLAN_CATALOG` 扩展 `wecom` 四档权益）、CHG-02（934 GEO 页挂载活码/客服链接 & 931 追爆绑定暗号规则）、CHG-03（商家端侧栏 `tools` 分组新增 `/scrm`）、CHG-04（944 扩展 `LeadAttributionRuleSyncPort` 与新增 `LeadEnrichmentPort`）、CHG-05（`@lingshu/shared` 与 `@lingshu/agent-runtime` 登记路由、深链、能力包、A2UI 业务卡与 `HITL_DECISION` 审批治理）。
- **验收标准**：完整对齐 PRD 第 9 节 **AC-01 ~ AC-10** 与第 6.2 节 **INV-01 ~ INV-06** 业务不变量。
- **不做范围**：Feature B（沉默唤醒/群发/朋友圈/AI 动态记忆欢迎语）、Feature C（侧边栏 H5/社群）、企微代开发 `prod` 服务商协议栈、发版前压测加固，以及永久红线（外挂 Hook/RPA 代发、独立 App、平行客户主表）。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **官方合规双轨 + 零外挂红线**：所有外发与状态切换 100% 经企业微信官方 OpenAPI（`kf/sync_msg`、`kf/send_msg`、`kf/service_state/trans`、`kf/customer/batchget`、`kf/add_contact_way`、`externalcontact/add_contact_way`、`externalcontact/send_welcome_msg`、`externalcontact/mark_tag`、`message/send`）。
2. **最大化复用项目底座（零造轮子、零循环依赖）**：
   - **计费与 `-50` 应急透支（P0-1 / P1-1）**：930 统一经 985/978 **`MeteringService.estimateAndHold`**（登记父 `meterKey: 'wecom.kf_reply'`，`allowOverdraft: entitlements.allowEmergencyOverdraft, overdraftLimitPoints: 50`）完成最前置余额/冻结/订阅状态预检与预冻结（所有图片/ASR/LLM 子调用挂 `billingContext: { mode: 'AGGREGATE_TO_PARENT', parentBizKey, parentHoldId }`，透支态下多模态照常放行）；终态经 **`MeteringService.settleAggregatedCommit`** 透传 `capOverdraftAtLimit: true` 至 `credit-commit.service.ts`，触发封顶时令 `chargedPoints = bucketDeductedSum + finalOverdraftDelta`，账本写入 `deltaPoints: -chargedPoints`、`overdraftDelta: finalOverdraftDelta`（严格守恒第三会计恒等式 `totalRemainingPoints - overdraftPoints === Σledger.deltaPoints`），并将 `rawActualPoints` 与 `platformAbsorbedPoints` 记入 `meta`。
   - **合规闸门（980，P0-3）**：直接复用 `ComplianceGuardService` 已原生支持的 `channel: 'WECHAT_PRIVATE'`、`scene: 'private_assist'`、`aiDisclosureIncluded`（首轮或 `session.aiDisclosureSent === true` 均传 `true`，避免非首轮写爆合规审计表）、不传 `scheduledAt` 天然跳过主动触达时段；仅当 `checkRes.decision === 'WARN' && !hasContentRuleWarn && checkRes.aiDisclosureCheck?.decision === 'WARN' && checkRes.warnCount === 1 && checkRes.blockCount === 0` 时作为纯披露 `WARN` 放行，其余内容/语义 `WARN` 经 `rewriteFields({ mode: 'auto' })` 改写，复检严格判定 **`rewritten.decision === 'PASS' && Boolean(rewritten.rewrittenText)`**（严禁误用 `rewritten.passed`）。
   - **线索与播报（944 / 946，P1-8）**：入池复用 `LeadIngestPort.ingestLead`（强制 `autoHandoff: false`）；归因与回写走 CHG-04 扩展端口，严禁直查/直写 944 表；管家播报复用 `resolveLeadAlertRecipients` + **`pushLeadBroadcastAlertsInTx`**。
   - **凭证加密下沉与零循环依赖（969，P0-2 / R2-P1-3）**：`packages/capability-hub` 与 `packages/kb` 均依赖 `@lingshu/core-domains`，为杜绝 Monorepo 包循环依赖，将无业务依赖的纯加密工具 `credential-cipher.ts`（仅依赖 `node:crypto` 与 `@lingshu/shared`）下沉至 `@lingshu/shared`，**仅通过 `packages/shared/package.json` 独立 subpath `"./credential-cipher"` 导出（严禁从 `packages/shared/src/index.ts` 导出，避免污染前端 Vite 浏览器打包）**，`packages/capability-hub` 保留 re-export 兼容；同时在 `packages/core-domains/src/wecom/ports.ts` 定义窄 Port（`WecomKbSearchPort`、`WecomModelPort`、`WecomAssetSearchPort`），由 `apps/api` / `apps/job-worker` 装配层注入。
   - **多模态与知识/素材（956 / 976 / 932，P1-7 / P1-8）**：图片下载限 `≤ 5MB` 后经 `WecomModelPort` 走 `ModelRuntimeClient.chat.invoke`（`ChatContentPartImage`），`.amr` 语音在 `apps/job-worker` 经沙箱 `execFile('ffmpeg', ['-protocol_whitelist', 'file', '-threads', '1', '-max_alloc', '134217728', ...], { timeout: 10_000, killSignal: 'SIGKILL' })` 转码后走 `ModelRuntimeClient.speech.transcribe`；知识检索经 `WecomKbSearchPort` 注入 `KbSearchPort.search`；932 实拍图经 `WecomAssetSearchPort` 走后台无人值守只读检索口（不触发交互态 `verifyActor` 403）并经 `assetId → COS 下载 → 企微 media/upload → kf/send_msg(image)` 下发。
   - **独立队列隔离**：欢迎语独立 `wecom_welcome` 消费槽，客服同步与防抖在 `wecom_realtime`（并发 10），归因与标签走 `async_workload`。
3. **无状态与四重多租户防线（P0-7 / P1-5）**：所有 Webhook 回调先验签解密再由 `PlatformTx` 最小列集按唯一激活 `corpId` 解析 `tenantId`；**全部 `wecom` 仓储统一落在 `packages/db/src/repositories/wecom-*.repository.ts`**（严格遵守 T1/T2 静态门禁，禁止 `@lingshu/db` 之外引 `drizzle-orm`，单表优先 `createTenantScope(tx, tenantId)` / `tenantWhere(...)`，跨租户 `*Platform` 强制 `tx: PlatformTx`）；Redis Key 严格经 `RedisKeys.tenant(tenantId, 'wecom', ...)` 生成；所有 PG 表无物理外键（逻辑外键必建索引）且全表/全列带中文 `COMMENT`。
4. **双 UI 门禁（`lingshu-ui-ux` + `web-design-guidelines`，P0-8 方案 A）**：严格对照 `docs/design/lingshu-design-v4.html`（灵动版 + 明亮科技蓝 `--brand: #0073EB`）与 `spec/prototype/index.html` 实现；彻底零紫色、零 `Drawer`（新建/编辑/接入全用居中 `Modal`）、`apps/*` 零原生表单/按钮标签且零颜色/字阶/圆角/阴影类；总管家 `sys_wecom` 3 个写工具统一接入既有 `system-pack-governance.ts` L2 **`HITL_DECISION`** 审批流（含 `approvalId`、`canDecide`、`HitlApprovalResolvedStateSchema` 服务端终态防刷新复活），不新增 `A2UI_DIRECT_API_KEYS`；实施后执行 `pnpm check:constraints` 与 `web-design-guidelines` 离线逐行审计。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph Ext["外部平台"]
        WeCom["企业微信官方服务器<br/>Webhook / OpenAPI"]
    end

    subgraph Edge["接入与展示层"]
        MerchantUI["apps/web-merchant<br/>/scrm 三 Tab 轻工作台 + TRIAL 沙箱<br/>934/931 挂载器 + /workbench A2UI 卡"]
        ApiRoutes["apps/api/src/modules/wecom<br/>1. 免登录 Webhook 验签解密入队 (≤3s)<br/>2. /api/v1/scrm/* 商家管理 API"]
        AgentPack["apps/agent-worker<br/>sys_wecom 系统能力包<br/>3 张 A2UI 业务卡 + L2 治理"]
    end

    subgraph Worker["异步执行层 (apps/job-worker)"]
        QSync["wecom_realtime (c=10): wecom.kf_sync_msg<br/>autoRenew 锁 + 脏标记补拉 + origin 排序分流"]
        QReply["wecom_realtime (c=10): wecom.kf_debounce_reply (attempts=1)<br/>3s 防抖 + ffmpeg 沙箱 + 父 Hold + AI/980/逐条校验外发"]
        QWelcome["wecom_welcome: wecom.contact_welcome<br/>20s 优先发欢迎语，入池任务独立推进"]
        QEnrich["async_workload: wecom.lead_enrich_and_tag / service_state_retry<br/>异步意向回写 + 实时态推导补偿"]
        QSweep["system_maintenance: wecom.mute_expiry_sweep<br/>系统锁 + 分页 LIMIT 100 + 单会话短锁 + 冲突反向补偿"]
    end

    subgraph Domain["领域与底座层"]
        WecomDomain["packages/core-domains/src/wecom (纯领域 + 窄 Port)<br/>packages/db/src/repositories/wecom-*.repository.ts (T1/T2 仓储)"]
        Reuse["已有公共底座 (SSOT 复用，装配层注入)<br/>944 Lead Ports · 946 pushLeadBroadcastAlertsInTx · 980 Compliance<br/>985/978 Metering & Credit · @lingshu/shared Cipher<br/>956 ModelRuntime · 976 KB · 932 Assets (系统只读口)"]
        Infra["基础设施<br/>PostgreSQL 16 (wecom_* 10 表) · Redis 7 (锁/脏标记/防抖/透支闸门) · COS"]
    end

    WeCom -->|回调推送| ApiRoutes
    MerchantUI -->|REST + SSE| ApiRoutes
    MerchantUI -->|对话流| AgentPack
    ApiRoutes -->|快速入队| QSync
    ApiRoutes -->|快速入队| QWelcome
    ApiRoutes --> WecomDomain
    AgentPack --> WecomDomain
    QSync --> WecomDomain
    QReply --> WecomDomain
    QWelcome --> WecomDomain
    QEnrich --> WecomDomain
    QSweep --> WecomDomain
    WecomDomain -->|prod/mock 适配| WeCom
    WecomDomain --> Reuse
    WecomDomain --> Infra
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
|---|---|---|---|---|
| **D-01：回调持久化与队列隔离** | 验签、解密和最小路由后，好友事件先在租户事务登记快照和任务，再返回 success，目标 <3 秒。欢迎语专用队列与独立扫描不排在慢回复之后。 | 增加独立消费池和扫描，规避非抢占式排队 | 需以饱和测试验证 | 2.3.7 |
| **D-02：3 秒防抖 + 外发逐条复核 + `attempts: 1` 防双发（P0-5）** | 收到 `origin=3` 递增 Redis `debounceSeq` 投递 `delay: 3000ms` 任务（`attempts: 1`）；每条 `kf/send_msg` 前均在短事务复核 `hostState === 'AI_HOSTED' && !isMuted && muteVersion === snapshot.muteVersion && windowSentCount < 5`，主文本发前额外复核 Redis `currentSeq === expectedSeq`；主文本发出后立即原子落库并标记 `replied_by_debounce_seq = expectedSeq`，附发图/活码 best-effort 发送。 | 代价：每条外发多一次轻量短事务校验；备选：仅推理前校验一次（LLM 耗时期间新消息或人工接入会导致连发双回复或中途抢话）。 | 已确认（满足 INV-02） | §2.1.2 / `CODE_DESIGN.md` §3 |
| **D-03：`-50` 应急透支经 985/978 统一入口与第三恒等式守恒（P0-1 / P1-1）** | 首次调 956 多模态/LLM 前统一走 `MeteringService.estimateAndHold`（父 `meterKey: 'wecom.kf_reply'`，`allowOverdraft: true, overdraftLimitPoints: 50`），所有子调用挂 `AGGREGATE_TO_PARENT`；`settleAggregatedCommit` 透传 `capOverdraftAtLimit: true` 至 `credit-commit.service.ts`，触发封顶时令 `chargedPoints = bucketDeductedSum + finalOverdraftDelta`，账本写 `deltaPoints: -chargedPoints`、`overdraftDelta: finalOverdraftDelta`（第三会计恒等式严格守恒），将 `rawActualPoints` 与 `platformAbsorbedPoints` 写入 `meta`。 | 代价：`metering.service.ts` 与 `credit-commit.service.ts` 各增加少量向后兼容逻辑；备选：仅截断 `overdraftDelta` 不调 `deltaPoints`（击穿第三恒等式导致每日 `credit.reconciliation` 持续报 `HIGH`）。 | 已确认（满足 BR-04 / INV-04） | §2.3.3 / `CODE_DESIGN.md` §4 |
| **D-04：凭证加密工具下沉 `@lingshu/shared` 与窄 Port 解耦（P0-2）** | 将无业务依赖的 `credential-cipher.ts` 下沉至 `@lingshu/shared`（`packages/capability-hub` 保留 re-export 兼容）；`packages/core-domains/src/wecom/ports.ts` 定义 `WecomKbSearchPort` / `WecomModelPort` / `WecomAssetSearchPort`，由 `apps/*` 装配层注入。 | 代价：新增 3 个窄 Port 接口定义；备选：在 `core-domains` 直接 import `@lingshu/capability-hub` 或 `@lingshu/kb`（直接触发 pnpm/Turborepo 包循环依赖报错）。 | 已确认 | §1.1 / §2.3.1 |
| **D-05：`.amr` 语音沙箱转码归属 `job-worker`（P1-8）** | 微信客服 `.amr` 语音下载、准入校验（≤2MB / ≤60s）、`execFile('ffmpeg', ['-protocol_whitelist', 'file', '-threads', '1', '-max_alloc', '134217728', ...], { timeout: 10_000, killSignal: 'SIGKILL' })` 转 `wav`（`finally` 必清临时目录）与调 956 `speech.transcribe` 均在 `apps/job-worker` 执行；任意异常降级回复 `COPY-06`。 | 代价：依赖 `job-worker` 内置 `ffmpeg`（931 已就绪）；未开启沙箱参数易受恶意媒体文件攻击。 | 已确认（符合 BR-07） | §2.3.1 / `CODE_DESIGN.md` §3 |
| **D-06：企微 `access_token` 租户隔离缓存、单飞刷新与解绑清理（P1-5）** | 按 `(tenantId, connectionId, tokenScope)` 缓存在 Redis `ls:{tenantId}:wecom:token:{connId}:{scope}`（TTL = `expires_in - 300s`），配合 `withLock` 单飞刷新；返回 `40014`/`42001` 删缓存重试一次；解绑或换配置时主动 `DEL` 全部关联 Token 缓存。 | 备选：不清理缓存（解绑后在途任务继续持旧 Token 调企微接口）。 | 已确认 | §2.3.1 |
| **D-07：`sys_wecom` 3 个写工具统一接入 `HITL_DECISION` 治理（P0-8 方案 A）** | 3 个写工具（建活码、加转人工词、交回 AI 托管）对齐既有 `system-pack-governance.ts` L2 `HITL_DECISION` 审批流，卡片补齐完整执行参数与 `approvalId`、`canDecide`、`HitlApprovalResolvedStateSchema` 服务端终态持久化，移除原 3 个 `A2UI_DIRECT_API_KEYS` 与前端直调处理器。 | 代价：同步微调 PRD `CHG-05`/`UI-02`（v1.4 已完成）；收益：复用成熟 4 态审批底座，彻底杜绝刷新复活重复写企微。 | 已由负责人拍板（2026-12-23） | §2.3.5 / `CODE_DESIGN.md` §5 |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

新增独立 Schema 文件 `packages/db/src/schema/wecom.ts`（10 张业务表，**零物理外键 `FOREIGN KEY`/`REFERENCES`**，全表含必填 `tenant_id`、逻辑外键索引、中文 `COMMENT` 与标准 RLS 策略），并通过 Drizzle 迁移脚本落地。944 `lead_attribution_rules`（已有 `default_promised_offer`）、934 `geo_anchor_pages`（`conversion_config_json`）、931 `viral_drafts`（`attribution_hook_json`）**零 DDL 变更**。

```mermaid
erDiagram
    wecom_connections ||--o{ wecom_kf_accounts : "1:N 逻辑外键 connection_id"
    wecom_connections ||--o{ wecom_members : "1:N 逻辑外键 connection_id"
    wecom_connections ||--o{ wecom_corp_tags : "1:N 逻辑外键 connection_id"
    wecom_connections ||--o{ wecom_channel_entries : "1:N 逻辑外键 connection_id"
    wecom_corp_tags ||--o{ wecom_tag_mappings : "1:N 按连接与 wecom_tag_id 关联"
    wecom_kf_accounts ||--o{ wecom_sessions : "1:N 逻辑外键 kf_account_id"
    wecom_channel_entries ||--o{ wecom_sessions : "1:N 逻辑外键 channel_entry_id"
    wecom_contact_identities ||--o{ wecom_sessions : "1:N 逻辑外键 contact_identity_id"
    wecom_connections ||--o{ wecom_action_jobs : tasks
    wecom_sessions ||--o{ wecom_messages : "1:N 逻辑外键 session_id"
```

| 表名 | 核心字段（均含 `tenant_id`、`created_at`、`updated_at`） | 关键唯一/普通索引 | 用途与不变量保障 |
|---|---|---|---|
| `wecom_connections` | `id (wconn_*)`, `connect_mode ('SELF_BUILT'\|'TEMPLATE_AUTH')`, `corp_id`, `corp_name`, `agent_id`, `encrypted_credentials` (AES-256-GCM 信封), `key_version`, `status ('ACTIVE'\|'DISCONNECTED'\|'ERROR')`, `probe_result_json`, `config_version`、`tag_policy_json`（授权组、互斥组、门店覆盖集合）、`welcome_template_text`, `custom_handoff_keywords_json`, `last_synced_at`, `deleted_at` | **部分唯一索引**：`UNIQUE (corp_id) WHERE status = 'ACTIVE' AND deleted_at IS NULL`；**单租户单活索引（P1-5）**：`UNIQUE (tenant_id) WHERE status = 'ACTIVE' AND deleted_at IS NULL`；`INDEX (tenant_id, status)` | 保障免登录 Webhook 由 `corpId` 唯一反查 `tenantId`（INV-03）且单租户不会并发双活；绑定在 `withSavepoint` 内捕获 `23505` 转 `AppError.conflict` |
| `wecom_kf_accounts` | `id (wkf_*)`, `connection_id`, `open_kfid`, `name`, `avatar_url`, `default_store_id`, `default_servicer_wecom_userid`, `sync_cursor`, `is_enabled` | `UNIQUE (tenant_id, connection_id, open_kfid)`；`INDEX (tenant_id, connection_id)` | 持久化 `kf/sync_msg` 游标与自然流量默认门店/兜底接待员 |
| `wecom_members` | `id (wmem_*)`, `connection_id`, `wecom_userid`, `name`, `department_ids_json`, `bound_user_id` (灵枢 `UserId`), `store_id`, `is_active` | `UNIQUE (tenant_id, connection_id, wecom_userid)`；`INDEX (tenant_id, store_id)` | 支撑转人工指定接待员、应用消息推送目标与多店权限映射 |
| `wecom_corp_tags` | `id (wtag_*)`, `connection_id`, `wecom_tag_id`, `wecom_group_id`, `group_name`, `tag_name`, `is_deleted` | `UNIQUE (tenant_id, connection_id, wecom_tag_id)` | 缓存企微企业标签库，供 Tab 3 映射配置与 `mark_tag` 校验 |
| `wecom_tag_mappings` | id、connection_id、scope_key（企业或门店）、match_kind、match_value、wecom_tag_id | UNIQUE (tenant_id, connection_id, scope_key, match_kind, match_value, wecom_tag_id)，连接与标签复合索引 | 每个命中标签一行，显式空覆盖由连接策略记录 |
| `wecom_channel_entries` | `id (wce_*)`, `connection_id`, `entry_type ('CONTACT_WAY'\|'KF_LINK')`, `name`, `store_id`, `source_channel`, `kf_account_id`, `servicer_wecom_userids_json`, `wecom_config_id`, `state_code` (≤30), `scene_code` (≤32 `[0-9a-zA-Z_-]*`), `scene_param` (≤128), `qr_code_url`, `kf_url`, `intent_tag`, `promised_offer`, `entry_version`, `secret_code`, `is_enabled`, `lead_count` | `UNIQUE (tenant_id, state_code) WHERE state_code IS NOT NULL`；`UNIQUE (tenant_id, scene_code) WHERE scene_code IS NOT NULL`；`INDEX (tenant_id, store_id, entry_type, is_enabled)` | 活码与微信客服入口工坊；停用仅置 `is_enabled=false` 不硬删历史归因（BR-01） |
| `wecom_contact_identities` | `id (wcid_*)`, `connection_id`, `unionid`, `kf_external_userid`, `contact_external_userid`, `nickname`, `avatar_url`, `follow_wecom_userid`, `lead_id` (944 `LeadId`), `pending_tag_sync` (bool) | `UNIQUE (tenant_id, connection_id, unionid) WHERE unionid IS NOT NULL`；**外键部分唯一索引（P1-2）**：`UNIQUE (tenant_id, connection_id, kf_external_userid) WHERE kf_external_userid IS NOT NULL`；`UNIQUE (tenant_id, connection_id, contact_external_userid) WHERE contact_external_userid IS NOT NULL`；`INDEX (tenant_id, lead_id)` | 跨通道 `unionid` 身份收敛（FR-03，写入统一走 `ON CONFLICT DO UPDATE` 防 `23505`）；`pending_tag_sync` 只作展示，按关系任务去重 |
| `wecom_sessions` | `id (wsess_*)`, `connection_id`, `session_kind ('KF_CHAT'\|'CONTACT_WELCOME')`, `kf_account_id`, `channel_entry_id`, `contact_identity_id`, `lead_id`, `store_id`, `host_state ('AI_HOSTED'\|'PENDING_HUMAN'\|'HUMAN_ACTIVE'\|'WINDOW_LIMITED'\|'CLOSED')`, `official_service_state (0\|1\|2\|3\|4)`, `official_sync_pending` (bool), `assigned_servicer_wecom_userid`, `window_expires_at`, `window_sent_count`, `ai_disclosure_sent` (bool), `muted_until`, `mute_reason`, `mute_remind_sent_at`, `mute_version` (int 乐观锁), `suggested_reply_text`, `last_message_preview`, `last_message_at` | `UNIQUE (tenant_id, kf_account_id, contact_identity_id) WHERE session_kind = 'KF_CHAT'`；`INDEX (tenant_id, host_state, last_message_at DESC)`；**跨租户扫表友好索引（P1-7）**：`INDEX (muted_until, id) WHERE muted_until IS NOT NULL`；`INDEX (tenant_id, store_id, last_message_at DESC)` | 实时托管台主表；支撑待人工置顶、分页静音扫描（`LIMIT 100`）与 `mute_version` 乐观并发防抢话 |
| `wecom_messages` | `id (wmsg_*)`, `session_id`, `wecom_msg_id`, `origin (3\|4\|5\|99)`, `direction ('INBOUND'\|'OUTBOUND'\|'SYSTEM')`, `msg_type`, `content_text`, `media_meta_json`, `ai_citations_json`, `sync_badges_json`, `replied_by_debounce_seq`, `sent_at` | `UNIQUE (tenant_id, wecom_msg_id) WHERE wecom_msg_id IS NOT NULL`；`INDEX (tenant_id, session_id, sent_at ASC)`；**未回复部分索引（P1-7）**：`INDEX (tenant_id, session_id, sent_at ASC) WHERE origin = 3 AND replied_by_debounce_seq IS NULL` | `msgid` 强幂等去重（INV-03）；高效拉取单批未回复客户消息（上限 10 条）与托管台微胶囊展示 |
| `wecom_action_jobs` | 见 §2.3.7 | 连接内按任务种类和业务键唯一 | 欢迎语、入池、标签补偿及回执快照 |

#### 2.1.2 数据流设计

##### 流 A：双通道免登录 Webhook 接入与 `sync_msg` 游标分流

```mermaid
sequenceDiagram
    participant W as 企业微信官方
    participant API as apps/api Webhook
    participant Q as job-worker (实时客服与欢迎语分池)
    participant R as Redis 7
    participant DB as PostgreSQL 16
    participant L944 as 944 LeadIngestPort

    W->>API: POST /api/v1/webhooks/wecom/callback/:corpId (验签参数 + Encrypt)
    API->>DB: PlatformTx 最小列集查 ACTIVE wecom_connections (corpId → tenantId)
    API->>API: 解密 AES-256-GCM 凭证 → 校验企微 msg_signature & 解密 XML
    alt 非法签名或 corpId 未激活
        API-->>W: 403 + 写脱敏审计日志
    else kf_msg_or_event (微信客服触发器)
        API->>Q: 入队 wecom_realtime: wecom.kf_sync_msg (tenantId, openKfId, token)
        API-->>W: 200 "success" (< 3s)
        Q->>R: withLock(kf-sync:{openKfId}, autoRenew=true, ttl=30s, max=120s)
        alt 未抢到锁
            Q->>R: SET ls:{tenantId}:wecom:kf-sync-dirty:{openKfId} = token EX 600 → 退出
        else 持锁拉取循环
            loop has_more === 1 或末尾 GETDEL dirty 存在新 token (每页 checkpoint('remote'))
                Q->>W: POST kf/sync_msg (cursor, token, open_kfid)
                Q->>DB: 按 (send_time ASC, wecom_msg_id ASC) 排序，CAS 更新 sync_cursor + 去重落库
                Q->>DB: 先处理 origin=4(enter_session 入池) 与 origin=5(聚合顺延 2h 静音 + mute_version++)
                Q->>L944: origin=3 确保入池(autoHandoff: false, 0 积分) + 刷新 48h 窗
                Q->>R: 仅最终非静音会话 INCR debounceSeq → 入队 3s 延迟 wecom.kf_debounce_reply (attempts=1)
            end
        end
    else add_external_contact (好友加联回调)
        API->>Q: 持久化后投递 wecom_welcome (actionJobId)
        API-->>W: 200 "success" (< 3s)
        Q->>W: 按已受理快照发 send_welcome_msg (保 20s 窗) ，并行推进 INGEST 与关系唤醒
    end
```

##### 流 B：3 秒防抖、多模态转码、`-50` 透支闸门、980 合规与 5 条上限外发

```mermaid
flowchart TD
    S["wecom.kf_debounce_reply (attempts=1) 到期触发"] --> C1{"Redis currentSeq === expectedSeq?"}
    C1 -->|否: 有更新连发| E0[幂等退出等待最新任务]
    C1 -->|是| C2[TenantTx 查最新会话: 复核 host_state 与 muted_until]
    C2 -->|已静音/人工接管/已关闭| E1[零抢话直接退出]
    C2 -->|AI_HOSTED| M1["拉取本批未回复 origin=3 消息 (部分索引 LIMIT 10)"]
    M1 --> M2{纯非支持类型 / 含文本 L0 词 / 本地转码?}
    M2 -->|仅定位/小程序/视频/文件| M2c[不扣算力 · 经窗口校验发送 COPY-06]
    M2 -->|纯文本命中 L0/自定义词| H1[转人工路径: kf/service_state/trans 2/3<br/>+ 2h 静音 + 企微应用消息 + 946 pushLeadBroadcastAlertsInTx]
    M2 -->|需多模态或 LLM| M2a["本地校验图片 ≤5MB / .amr ≤2MB ≤60s 经 ffmpeg 沙箱转 wav (0 积分)"]
    M2a -->|转码失败且无有效文本| M2c
    M2a -->|就绪| G1["首次调 956 前最前置 MeteringService.estimateAndHold<br/>meterKey=wecom.kf_reply · 付费档 allowOverdraft=true, limit=50"]
    G1 -->|余额触及 -50 / 冻结 / 非活跃订阅| H1
    G1 -->|父 Hold 成功| MM["956 图片/ASR 理解 (挂 AGGREGATE_TO_PARENT)<br/>+ 理解文本二次校验 L0/自定义词"]
    MM -->|命中 L0 词| H1S[转人工并按已耗多模态子调用结算]
    MM -->|未命中| AI["并行召回 976 KB + 932 系统只读实拍图 + 944 上下文<br/>单轮 LLM 推理 (挂 AGGREGATE_TO_PARENT)"]
    AI -->|模型判定情绪升级/低置信| H1S
    AI -->|生成候选回复| G980["调 980 ComplianceGuardService.checkFields<br/>aiDisclosureIncluded = isFirstTurn || aiDisclosureSent"]
    G980 -->|BLOCK| H1S
    G980 -->|仅纯 aiDisclosureCheck WARN| SEND
    G980 -->|内容或语义 WARN| RW["调 980 rewriteFields mode='auto'<br/>严格校验 rewritten.decision === 'PASS'"]
    RW -->|仍非 PASS| H1S
    RW -->|PASS| SEND["发主文本前复核 Redis currentSeq === expectedSeq<br/>每条 kf/send_msg 前短事务校验 muteVersion & windowSentCount < 5"]
    SEND -->|被新消息或人工打断| SETTLE[放弃外发 · 算力如实聚合结算]
    SEND --> OUT["主文本发出后原子登记 WAIT_SETTLE + window_sent_count++ + ai_disclosure_sent=true<br/>+ 标记 replied_by_debounce_seq; 附发图/活码 best-effort"]
    OUT --> SETTLE2["978 settleAggregatedCommit(capOverdraftAtLimit=true)<br/>封顶写 chargedPoints 守恒第三会计恒等式"]
    SETTLE2 --> ENR{"查 PG 真源 signedNetAvailablePoints > 0?"}
    ENR -->|是| QE[释放持久 ENRICH 任务，经独立非透支 Hold 后抽取]
    ENR -->|否: 处于透支态| DONE[跳过抽取不占透支额 · 结束]
```

##### 失败后状态与恢复矩阵（SDD 06 / 09 强制证据）

| 故障点 | 持久化状态 | 恢复者与恢复动作 | 重放结果（幂等性） |
|---|---|---|---|
| Webhook 推送后企微未收到 200（超时重推） | 任务已入队或尚未入队 | `wecom.kf_sync_msg` 走 `autoRenew` 客服锁 + `next_cursor` + `wecom_msg_id` 唯一索引；`wecom.contact_welcome` 走 `wecom_action_jobs` 唯一键 去重 | 零双回复、零重复欢迎语 |
| 并发 `kf_msg_or_event` 抢锁或分页超 30s（P0-6） | 持锁方推进 `sync_cursor`（CAS 防回退） | 锁配置 `autoRenew: true, ttlMs: 30_000, maxDurationMs: 120_000`，每页前 `checkpoint('remote')`；抢锁失败方写入 Redis 脏标记 `ls:{tenantId}:wecom:kf-sync-dirty:{openKfId}`（存最新 `token`）后退出，持锁方循环末尾 `GETDEL` 脏标记补拉 | 零锁过期失权、零漏拉滞留、游标严格单调 |
| 3 秒防抖窗口或 LLM 耗时/多条外发期间员工回复（`origin=5`）或客户补发（P0-5） | `origin=5` 置 `muted_until = now + 2h` 且 `mute_version++`；客户补发递增 `debounceSeq` | 每条 `kf/send_msg` 前均短事务校验 `hostState === 'AI_HOSTED' && !isMuted && muteVersion === snapshot.muteVersion && windowSentCount < 5`；主文本发前额外比对 Redis `currentSeq === expectedSeq`；主文本发出后立即原子落库并标记 `replied_by_debounce_seq` | 100% 零抢话、零双回复（INV-02） |
| 调 `kf/send_msg` 网络超时（结果未知，P0-5） | 主文本可能已送达，`wecom.kf_debounce_reply` 设 `attempts: 1` | 捕获 `UNKNOWN` 不抛出重试，记录 `external_send_unknown` 告警日志，按已消耗 LLM 算力走 `settleAggregatedCommit` 结算 | 避免 BullMQ 重试导致主文本双发骚扰客户 |
| 转人工时 `kf/service_state/trans` 接口失败（P1-7） | 本地已置 `PENDING_HUMAN` + `muted_until = now + 2h` + `official_sync_pending = true` | 投递 `wecom.service_state_retry`（指数退避 3 次）；**补偿执行时必须实时查当前 `host_state` + `mute_version` 推导目标状态**（若期间已被人工交回 AI 则切 `1` 或跳过），绝不盲按历史入参覆盖 | 本地绝不抢话，外侧状态最终一致不反切 |
| 静音到期扫描期间并发 `origin=5` 顺延静音（P0-4） | `origin=5` 递增 `mute_version` 并顺延 `muted_until` | 外层系统锁 `withLock({ scope: 'system', resource: 'wecom:mute-expiry-sweep' })` + `LIMIT 100` + 有界并发（5）+ 单条 `try/catch`；调 `trans(1)` 前对单会话加短锁二次校验 `muteVersion`；若 `trans(1)` 后本地更新命中版本冲突（0 行），立刻查最新态：若仍为 `HUMAN_ACTIVE`/`PENDING_HUMAN`，置 `official_sync_pending = true` 并入队反向补偿切回 `3/2` | 杜绝“两头不接待”状态撕裂，单条失败不拖垮同批租户 |
| 静音到期自动切回 `1` 时官方返回已为 `4`（已结束） | 本地原为 `HUMAN_ACTIVE` / `PENDING_HUMAN` | 不强转 `1`，本地直接置 `host_state = 'CLOSED'`、`official_service_state = 4`、`muted_until = NULL` | 尊重官方终态，下次客户发 `origin=3` 自动回 `AI_HOSTED` |
| `ffmpeg` 转码超时（>10s）/ 音频 >2MB / >60s / 图片 >5MB / 环境无 `ffmpeg`（P1-8） | 临时文件在 `finally` 中 `rm -rf` 销毁 | 沙箱参数 `-protocol_whitelist file -threads 1 -max_alloc 134217728` + `killSignal: 'SIGKILL'`；异常时不发起 Hold，按窗口发送 `COPY-06` 礼貌引导 | 零临时文件泄漏、零无效扣分、零报错透传 |
| 余额 `-40` 时 3 会话并发预估各 `8` 点 | Redis Lua 原子放行 1 个，另 2 个返回余额不足 | 被拒的 2 个会话立即走转人工路径（0 积分），线索已在前置步骤入池 944 | 严守 `-50` 硬底线（INV-04），零丢单（INV-01） |
| 单轮实际 Token 尾差导致结算后透支超出 `-50`（P0-1） | AI 回复已生成并发送 | `credit-commit.service.ts` 在 `capOverdraftAtLimit: true` 下封顶 `finalOverdraftDelta`，令 `chargedPoints = bucketDeductedSum + finalOverdraftDelta` 写入 `deltaPoints: -chargedPoints`，超出部分记 `meta.platformAbsorbedPoints` | 租户透支债绝不突破 `-50`，第三会计恒等式严格守恒（每日对账 0 异常） |
| 企微打标失败或好友并发收敛 | 944 已更新 | 唯一任务按关系对账并重验 BR-09，有效差集重试 | 不回滚 944，不重复推理 |

#### 2.1.3 接口设计

##### 1. 免登录企微回调端点（`apps/api/src/modules/wecom/wecom-webhook.routes.ts`）

- `GET /api/v1/webhooks/wecom/callback/:corpId`：企微回调 URL 有效性校验（验签并解密 `echostr` 返回明文）。
- `POST /api/v1/webhooks/wecom/callback/:corpId`：双通道事件接收（`msg_signature` + `timestamp` + `nonce` 验签 → 解密 XML → 按事件类型分别入队 `wecom.kf_sync_msg` 或 `wecom.contact_welcome` → 立即返回 `200 text/plain: success`）。

##### 2. 商家端私域中心 API（`apps/api/src/modules/wecom/wecom.routes.ts`，均走标准 `authMiddleware` + `tenantContext`）

| 方法与路径 | 权限与套餐门禁 | 核心职责 |
|---|---|---|
| `GET /api/v1/scrm/overview` | `lead.view`（`TRIAL` 返回沙箱标记与空统计） | 返回 4 项 KPI（AI 接待中、待人工接管、今日入池线索、连接状态）、应急透支已用点数（`overdraftUsedPoints`）与套餐配额占用 |
| `GET /api/v1/scrm/sessions` | `lead.view`（按门店作用域） | 分页查询托管台列表，支持 `filter: ALL \| PENDING_HUMAN \| AI_HOSTED \| HUMAN_ACTIVE \| CONTACT_WELCOME`、`storeId`、`q`；`PENDING_HUMAN` 置顶，返回可读昵称、来源渠道与未读/静音态 |
| `GET /api/v1/scrm/sessions/:sessionId` | `lead.view`（校验门店归属） | 返回会话详情、消息流（含 AI 引用与同步微胶囊）、右栏只读 944 线索摘要、48h/5 条窗口余量与 1 条建议回复 |
| `POST /api/v1/scrm/sessions/:sessionId/takeover` | `lead.follow` + 非 `TRIAL` + 非老板校验门店归属（P1-6） | 暂停 AI 人工接管：置 `HUMAN_ACTIVE` + 2h 静音 + 调 `kf/service_state/trans(3/2)` |
| `POST /api/v1/scrm/sessions/:sessionId/handback` | `lead.follow` + 非 `TRIAL` + 非老板校验门店归属（P1-6） | 一键交回 AI 托管：调 `kf/service_state/trans(1)`（若官方已为 `4` 则落 `CLOSED`），清除 `muted_until` |
| `GET /api/v1/scrm/channel-entries` | `lead.view`（按门店作用域） | 查询活码与微信客服入口列表（含配额占用、934/931 挂载选择器复用此接口） |
| `POST /api/v1/scrm/channel-entries` | `connector.manage` 或 `lead.handoff` + 非 `TRIAL` + 配额校验 + 非老板限本门店 | 新建 `CONTACT_WAY` / `KF_LINK`，调企微官方接口生成码/链，同步 944 `LeadAttributionRuleSyncPort`（含 `promisedOffer`） |
| `PATCH /api/v1/scrm/channel-entries/:id` / `POST .../:id/disable` | `connector.manage` 或 `lead.handoff` + 非 `TRIAL` + 非老板限本门店 | 编辑或停用入口（停用不硬删历史归因并停用 944 软归因规则） |
| `GET /api/v1/scrm/connection` | `lead.view` | 获取企微连接状态（脱敏，绝不返回明文 Secret/AESKey）、分项探测结果、客服账号列表、成员列表、仅本店有效标签与规则（禁止返回原始全库和其他门店配置）、欢迎语模板、自定义转人工词 |
| `POST /api/v1/scrm/connection/probe` | `connector.manage` + 多店仅 `tenant_owner`（单店放开 `store_manager`）+ 非 `TRIAL`（P1-6） | 分项探测通讯录可见范围、客户联系权限、微信客服 API 权限及「API 管理会话消息」互斥占用，返回中文排查指引 |
| `PUT /api/v1/scrm/connection` | 同上 | 保存自建应用配置（先过分项探测 → `@lingshu/shared` AES-256-GCM 加密落库 + `withSavepoint` 捕获 `23505` + 清理旧 Token 缓存 → 触发首次同步客服/成员/标签） |
| `DELETE /api/v1/scrm/connection` | 同上 | 解除企微绑定（置 `DISCONNECTED` + 清空敏感密文 + 主动 `DEL` Redis Token 缓存，保留历史线索与只读会话记录） |
| `POST /api/v1/scrm/connection/sync-resources` | 多店仅老板，单店老板或有 `connector.manage` 的店长，非 TRIAL | 手动重新同步客服账号、企微成员与企业标签库 |
| `PATCH /api/v1/scrm/kf-accounts/:id` | `connector.manage` + 多店仅 `tenant_owner`（单店放开 `store_manager`）+ 非 `TRIAL`（P1-6） | 配置客服账号「默认归属门店 + 默认兜底接待 `wecom_userid`」 |
| `PATCH /api/v1/scrm/members/:id/bind` | 同上 | 配置企微成员 ↔ 灵枢 `userId` / 门店的可选绑定 |
| `PUT /api/v1/scrm/rules/welcome` | 多店仅老板，单店老板或有 connector.manage 的店长，非 TRIAL | 保存 0 积分变量模板欢迎语（保存前强制走 980 合规闸门校验） |
| `PUT /api/v1/scrm/rules/handoff-keywords` | 与 welcome 相同，校验配额 | 企业关键词增删，试测为纯本地操作 |
| `GET /api/v1/scrm/rules/tags` | lead.view + 校验门店，full 仅企业授权维护人 | 分页搜索组及标签，返回当前版本、可用规则与来源 |
| `PUT /api/v1/scrm/rules/tag-policy` | 同 sync-resources | 提交 groupIds、exclusiveGroupId、expectedVersion、idempotencyKey，撤权与清理同事务 |
| `PUT /api/v1/scrm/rules/tag-mappings` | 非 TRIAL，企业默认仅老板，门店需 connector.manage 或 lead.handoff 且校验归属 | 按 scope、trigger、tagIds、expectedVersion、idempotencyKey 整组替换，空数组显式覆盖，越权拒绝，版本冲突 409 |

##### 3. `@lingshu/shared` 与跨模块 SSOT 变更（CHG-01 / CHG-02 / CHG-04 / CHG-05）

- **`packages/shared/src/security/credential-cipher.ts`**（下沉，P0-2）：从 `packages/capability-hub` 下沉纯 AES-256-GCM 密钥环信封加密工具（`packages/capability-hub` 保留 re-export 兼容）。
- **`packages/shared/src/ids.ts`**：新增 Branded IDs：`WecomConnectionId (wconn_)`、`WecomKfAccountId (wkf_)`、`WecomChannelEntryId (wce_)`、`WecomSessionId (wsess_)`、`WecomMessageId (wmsg_)`、`WecomContactIdentityId (wcid_)`。
- **`packages/shared/src/wecom.ts`**（新增）：定义 `WecomConnectModeSchema`、`WecomChannelEntryTypeSchema`、`WecomSessionHostStateSchema`、`WecomPlanEntitlementsSchema`（P2-1，由 `@lingshu/billing` re-export）、`SYSTEM_DEFAULT_HANDOFF_KEYWORDS`、3 张 A2UI 业务卡 Props Zod Schema（`.strict()`，`WecomDailyBriefCardPropsSchema.deepLinkPath` 使用 `z.string().refine(isAllowedMerchantPath)`；两张写确认卡补齐完整执行入参 + `approvalId` + `canDecide` + `HitlApprovalResolvedStateSchema`）及全部 `/scrm` DTO。
- **`packages/shared/src/viral.ts`**（P1-3）：`UpdateViralDraftBodySchema` 新增可选 `wecomChannelEntryId?: WecomChannelEntryId | null`。
- **`packages/shared/src/a2ui-actions.ts`**：`ALLOWED_MERCHANT_ROUTE_PREFIXES` 追加 `'/scrm'`（P0-8 方案 A：**不再新增** `A2UI_DIRECT_API_KEYS` 3 个直调键）。
- **`packages/shared/src/a2ui-catalog.ts`**：`A2UI_BUSINESS_COMPONENTS` 及 `A2UI_BUSINESS_COMPONENT_SCHEMAS` 登记 `'wecom_daily_brief'`、`'wecom_code_confirm'`、`'wecom_ops_confirm'`。
- **`packages/shared/src/system-capability-pack.ts`**：
  - `SYSTEM_CAPABILITY_PACK_CODES` 追加 `'sys_wecom'`；
  - `MERCHANT_DEEP_LINK_REGISTRY` 与 `DEFAULT_PAGE_QUERY`（P2-1）登记 `scrm_hosting`（`/scrm`, 默认 `tab: 'hosting'`, `allowedQueryKeys: ['tab', 'sessionId']`, `lead.view`）、`scrm_codes`（`/scrm`, 默认 `tab: 'codes'`）、`scrm_settings`（`/scrm`, 默认 `tab: 'settings'`）。
- **`packages/shared/src/jobs.ts`**（P1-2）：
  - `JOB_QUEUES` / `JOB_DLQ_QUEUES` 新增 `WECOM_REALTIME: 'wecom_realtime'` / `WECOM_REALTIME_DLQ: 'wecom_realtime_dlq'`，承载 `'wecom.kf_sync_msg'`、`'wecom.kf_debounce_reply'`；另登记 `wecom_welcome` 与 `wecom_welcome_dlq`，仅处理 `wecom.contact_welcome`；
  - `ASYNC_WORKLOAD_JOB_NAMES` 追加 `'wecom.ingest'`、`'wecom.tag'`、`'wecom.lead_enrich_and_tag'`、`'wecom.service_state_retry'`；
  - `MAINTENANCE_JOB_NAMES` / `MAINTENANCE_JOB_DEFINITIONS` 追加 `'wecom.mute_expiry_sweep'`（每分钟 `*/1 * * * *`）。
- **`packages/billing/src/domain/plans.ts`**（CHG-01）：`PlanSpec` 新增 `wecom: WecomPlanEntitlements`，导出 `getWecomPlanEntitlements(planCode)`：
  - `TRIAL`: `{ allowRealBinding: false, maxKfAccounts: 0, maxChannelCodes: 0, allowMultiStoreRouting: false, maxCustomHandoffKeywords: 0, allowEmergencyOverdraft: false, emergencyOverdraftLimitPoints: 0 }`
  - `LITE`: `{ allowRealBinding: true, maxKfAccounts: 1, maxChannelCodes: 5, allowMultiStoreRouting: false, maxCustomHandoffKeywords: 10, allowEmergencyOverdraft: true, emergencyOverdraftLimitPoints: 50 }`
  - `PRO`: `{ allowRealBinding: true, maxKfAccounts: 10, maxChannelCodes: 50, allowMultiStoreRouting: true, maxCustomHandoffKeywords: 50, allowEmergencyOverdraft: true, emergencyOverdraftLimitPoints: 50 }`
  - `ENTERPRISE`: `{ allowRealBinding: true, maxKfAccounts: 100, maxChannelCodes: 500, allowMultiStoreRouting: true, maxCustomHandoffKeywords: 200, allowEmergencyOverdraft: true, emergencyOverdraftLimitPoints: 50 }`
- **`packages/core-domains/src/lead/ports.ts`**（CHG-04）：
  - `SoftAttributionSourceChannel` 扩展为 `'GEO_PAGE' | 'GEO_CONTENT' | 'VIRAL_CONTENT' | 'WECOM_PRIVATE'`；`upsertSoftAttributionRule` 入参增加 `promisedOffer?: string | null`（写入已有 `default_promised_offer` 列）；
  - 新增 `LeadEnrichmentPort`：`enrichLeadFromAgent(ctx: TenantContext, input: EnrichLeadFromAgentInput): Promise<EnrichLeadFromAgentResult>`（见 `CODE_DESIGN.md` §2）。

### 2.2 配置变更

| 配置项 | 当前用途与来源 | 默认值/缺失行为 | 生效时机 |
|---|---|---|---|
| `WECOM_ADAPTER_MODE` | 控制企微网关装配 `prod`（真实企微 HTTP OpenAPI）还是 `mock`（本地开发/集成测试确定性替身） | 默认 `mock`（生产部署必须显式设为 `prod`） | 进程启动装配 |
| `WECOM_API_BASE_URL` | 企微官方 OpenAPI 基地址（便于内网代理或测试 Mock Server 覆盖） | 默认 `https://qyapi.weixin.qq.com` | 进程启动装配 |
| `WECOM_FFMPEG_BIN` | 复用 `job-worker` 现有 `ffmpeg` 可执行路径配置 | 默认 `'ffmpeg'`（缺失或报错时 `.amr` 语音自动降级回复 `COPY-06`） | 任务执行期 |
| `CAPABILITY_CREDENTIAL_KEY_RING` | **已有配置**（969 凭证保险箱 AES-256-GCM 密钥环），930 直接复用不新增密钥变量 | 开发态按 969 现有逻辑回退 `MODEL_CREDENTIAL_SECRET` | 进程启动装配 |

### 2.3 分模块详细设计

#### 2.3.1 企微领域包与 DB 仓储（`packages/core-domains/src/wecom/` + `packages/db/src/repositories/wecom-*.repository.ts`）

按战术轻量六边形组织，显式工厂注入、零跨域直查表、严格满足 T1/T2 静态门禁（P0-2 / P0-7）：
- **DB 仓储（`packages/db/src/repositories/wecom-*.repository.ts`）**：`wecom-connection.repository.ts`（含 `PlatformTx` 最小列集反查 `lookupActiveConnectionRouteByCorpIdPlatform`）、`wecom-channel-entry.repository.ts`、`wecom-identity.repository.ts`（`ON CONFLICT DO UPDATE` 与 `claimPendingTagSyncAtomically`）、`wecom-session.repository.ts`（`LIMIT 100` 静音扫描、原子窗口计数与 `muteVersion` 乐观锁更新）、`wecom-message.repository.ts`。所有租户侧方法强制 `tx: TenantTx` + 必填 `tenantId: TenantId`，跨租户 `*Platform` 方法强制 `tx: PlatformTx`。
- `packages/core-domains/src/wecom/ports.ts`：定义 `WecomGatewayPort`（涵盖 `probePermissions`、`syncKfMessages`、`sendKfMessage`、`transKfServiceState`、`batchGetKfCustomers`、`createContactWay`、`createKfContactWay`、`sendWelcomeMsg`、`listCorpTags`、`markExternalContactTag`、`sendAppMessage`、`downloadMedia`、`uploadTempMedia`、`listKfAccounts`、`listMembers`）及 **3 个窄依赖 Port**（`WecomKbSearchPort`、`WecomModelPort`、`WecomAssetSearchPort`），彻底消除与 `@lingshu/kb` / `@lingshu/model-runtime` / `@lingshu/capability-hub` 的循环依赖。
- `adapters/wecom-prod.gateway.ts` & `adapters/wecom-mock.gateway.ts`：`prod` 实现企微官方 XML 加解密（WXBizMsgCrypt）、`access_token` Redis 单飞缓存（解绑/换配置主动 `DEL`）、分项探测（调用 `user/list_id` / `externalcontact/get_follow_user_list` / `kf/account/list` / `kf/sync_msg` 探测互斥错误码 `95017`/`95018`）、图片下载 `5MB` 上限保护与全部 OpenAPI；`mock` 提供可编程故障注入（缺失权限、互斥占用、返回 `service_state=4`、标签超限等）供真机 PG+Redis 集成测试使用。
- `services/wecom-connection.service.ts`：管理企微连接、多店仅 `tenant_owner`（单店放开 `store_manager`）+ `assertPermission` 权限校验、`TRIAL` 硬拦截、`@lingshu/shared` 信封加密落库（`withSavepoint` 捕获 `23505` 转 `AppError.conflict`）、解绑清理 Redis Token 缓存与资源同步。
- `services/wecom-channel-entry.service.ts`：活码与微信客服入口工坊，严格校验 `state`（≤30 字符）与 `scene`（≤32 字节 `[0-9a-zA-Z_-]*`）+ `scene_param`（≤128 字节）、四档配额与降级不断链（仅新建拦配额）、同步 944 `LeadAttributionRuleSyncPort`。
- `services/wecom-identity.service.ts`：跨通道身份收敛（优先 `unionid` 合并 `kf_external_userid` 与 `contact_external_userid`，无 `unionid` 降级按 `external_userid`）；封装调 944 `LeadIngestPort.ingestLead({ ..., autoHandoff: false })` 确保不丢单且防重复派发。
- `services/wecom-session-host.service.ts`：微信客服 AI 自动承接、3 秒防抖消费（`attempts: 1`）、`.amr` 语音沙箱转码（先于父 Hold 执行，0 积分）、首次调 956 前走 `MeteringService.estimateAndHold`（`meterKey: 'wecom.kf_reply'`，透支态多模态挂 `AGGREGATE_TO_PARENT` 照常放行）、三层转人工防线、980 合规严格复检（`rewritten.decision === 'PASS'` + 纯披露 `WARN` 精确判定 + 非首轮 `aiDisclosureIncluded: true`）、每条外发前短事务复核 `muteVersion` 与 `windowSentCount < 5`、932 实拍图经系统只读口检索后走 `COS → media/upload → kf/send_msg(image)`、终态 `settleAggregatedCommit({ capOverdraftAtLimit: true })` 及 PG 真源 `signedNetAvailablePoints > 0` 触发意向抽取。
- `services/wecom-handoff-mute.service.ts`：转人工与 2 小时顺延静音状态机，负责 `kf/service_state/trans`（`2/3 ↔ 1`）双向同步、`origin=5` 顺延 2 小时、`COPY-03` 到期前 15 分钟提醒（防重发）、系统锁 + `LIMIT 100` + 有界并发（5）+ 单会话短锁 + 版本冲突反向补偿的到期恢复、`wecom.service_state_retry` 实时状态推导补偿、企微 `message/send` 手机推送与 944/946 `resolveLeadAlertRecipients` + **`pushLeadBroadcastAlertsInTx`** 管家播报。

#### 2.3.2 944 线索域扩展（`packages/core-domains/src/lead/`，P0-7 / P1-4 / P2-3）

- `lead-attribution-rule-sync.service.ts`：补齐 `WECOM_PRIVATE` 完整分支：`resolveSourceObjectType` 返回 `'WECOM_CHANNEL_ENTRY'`、`resolveRuleNamePrefix` 返回 `'企微私域 · '`、重复暗号冲突抛 `409 ATTRIBUTION_RULE_CONFLICT`，并在创建/更新时透传 `defaultPromisedOffer: params.promisedOffer ?? null`。
- `lead-enrichment.service.ts`（新增）：接收 `LingShuDb`（**零引入 `drizzle-orm`**，完全复用 `@lingshu/db` 既有 `leadRepository.findByIdForUpdate` / `leadRepository.updateById` / `leadRepository.createActivity`），在 `withTenantTransaction` 中锁线索行：
  1. 若 `lead.status` 属于 `WON | LOST | INVALID` 终态，直接返回 `{ updated: false, skippedReason: 'TERMINAL_STATUS' }`；
  2. 意向保护（P2-3 明确边界）：首期采用**单调只升不降**策略（比较 `INTENT_RANK`: `A: 3, B: 2, C: 1`，即使默认 `B` 级咨询也不由 AI 自动降级为 `C`，彻底避免误降人工已确认意向）；
  3. 仅在字段有实际增益时更新 `intentLevel`、`lastTouchIntentTag`、`nextFollowUpAt` 并调用 `leadRepository.createActivity` 写入轨迹（使用 `IdFactory.leadActivity()`、`activityType: 'NOTE'`、`actorType: 'AGENT'`、`actorId: 'agent:wecom_host'`、`actorName: '私域 AI 接待助手'`、`summary`）。

#### 2.3.3 计费透支尾差封顶与 978 透传（`packages/core-domains/src/catalog-pricing/` + `credit/`，P0-1）

- **计量项登记**：在计费目录/seed 登记父 `meterKey: 'wecom.kf_reply'` 及独立抽取项 `wecom.lead_enrich`，930 统一走 `MeteringService.estimateAndHold`（自动覆盖租户冻结 `TENANT_FROZEN_READONLY` 与非活跃订阅 `SUBSCRIPTION_NOT_ACTIVE` 拦截）。
- **978 透传**：在 `SettleAggregatedCommitInput`（`catalog-pricing.types.ts`）与 `CommitHoldInput`（`credit.types.ts`）新增可选 `capOverdraftAtLimit?: boolean`（默认 `false`），`metering.service.ts` `settleAggregatedCommit` 透传至 `deps.creditService.commitHold`。
- **第三会计恒等式严格守恒**：`credit-commit.service.ts` 当 `capOverdraftAtLimit === true && hold.allowOverdraft && plan.overdraftDelta > 0` 时，计算 `maxAdditionalOverdraft = Math.max(0, hold.overdraftLimitPoints - locked.overdraftPoints)`；若 `plan.overdraftDelta > maxAdditionalOverdraft`，截断 `finalOverdraftDelta = maxAdditionalOverdraft`、`platformAbsorbedPoints = plan.overdraftDelta - finalOverdraftDelta`，并令 **`chargedPoints = bucketDeductedSum + finalOverdraftDelta`**；账本写 `deltaPoints: -chargedPoints`、`overdraftDelta: finalOverdraftDelta`、`overdraftAfterPoints: locked.overdraftPoints + finalOverdraftDelta`，`meta` 写入 `rawActualPoints: input.actualPoints` 与 `platformAbsorbedPoints`（`credit_holds.actual_points` 保留 `input.actualPoints` 以维持幂等重放校验一致），保证 `totalRemainingPoints - overdraftPoints === Σledger.deltaPoints` 恒成立。

#### 2.3.4 934 GEO 与 931 追爆挂载点改造（CHG-02，P1-3）

- **934 GEO 托管页**：`packages/core-domains/src/geo/services/geo-anchor.service.ts` 与 `apps/web-merchant/src/pages/growth/GeoAnchor.tsx` 在「转化组件」Tab 显式透传并校验 `wecomChannelEntryId` / `wecomKfUrl`（`wecomKfUrl` 强制 `https://work.weixin.qq.com/` 白名单前缀），选用 930 活码时自动填充 `wecomQrUrl`，完全兼容原有手工上传二维码。
- **931 追爆内容**：`packages/shared/src/viral.ts` `UpdateViralDraftBodySchema` 新增可选 `wecomChannelEntryId`；`packages/core-domains/src/viral/services/viral-draft.service.ts` 与 `ViralCenterPage.tsx` 仅开放绑定 930 关联的「专属暗号归因规则」，**硬禁止**公域正文写入微信二维码或外链；**`packages/core-domains/src/viral/services/viral-publish.service.ts`** 识别已绑定 930 `wecomChannelEntryId` 时，校验该 930 规则处于启用态后直接复用，不再重复调用 `upsertSoftAttributionRule` 写入同暗号（彻底避免 `409 ATTRIBUTION_RULE_CONFLICT`）。

#### 2.3.5 总管家 `sys_wecom` 能力包（`apps/agent-worker/src/system-packs/sys-wecom.pack.ts`，P0-8 方案 A）

- 工具清单（受 `ROLE_PERMISSIONS ∩ PLAN_CATALOG.wecom` 前置剪枝，`TRIAL` 返回沙箱引导提示）：
  1. `sys_wecom_daily_brief`（只读，`lead.view`）：查询今日私域战报，输出 `wecom_daily_brief` 卡（动作：`INSPECT_NAV` → `/scrm`）；
  2. `sys_wecom_prepare_channel_code`（L2 写确认，`requiredPermission: 'connector.manage'`）：接入 `system-pack-governance.ts` `HITL_DECISION`，输出 `wecom_code_confirm` 卡（含完整执行参数 `kfAccountId`/`servicerWecomUserIds` 等 + `approvalId` + `canDecide` + `resolvedState`，审批执行成功后原地收敛为二维码 + `LOCAL_UI` `copy`）；
  3. `sys_wecom_prepare_add_keyword`（L2 写确认，多店仅 `tenant_owner`，单店允许 `store_manager`）：接入 `HITL_DECISION`，输出 `wecom_ops_confirm` 卡；
  4. `sys_wecom_prepare_handback`（L2 写确认，`lead.follow`，非老板校验门店归属）：接入 `HITL_DECISION`，输出 `wecom_ops_confirm` 卡。
- 3 张业务卡均封装在 `packages/ui/src/ai/a2ui-business-cards.tsx`（使用 `LiquidSurfaceFrame` + `LiquidActionButton`，两张写确认卡基于 `HitlApprovalResolvedStateSchema` 覆盖 4 态与刷新终态回放防复活），登记 `apps/web-admin/src/gallery/registry.ts`（满足门禁 U5/U7/U8），**无需修改 `useWorkbenchController.ts` 新增直调处理器**。

#### 2.3.6 商家端「私域中心」（`/scrm`，`apps/web-merchant/src/pages/scrm/`）

严格对照 [`docs/design/lingshu-design-v4.html`](../../../docs/design/lingshu-design-v4.html) 与 [`spec/prototype/index.html`](../spec/prototype/index.html)：
- 路由注册：`apps/web-merchant/src/router/routes.tsx` 在 `tools` 分组（`crm` 线索中心旁）新增 `scrm`（`/scrm`，标题「私域中心」，权限 `lead.view`），`App.tsx` 挂载 `<MerchantRouteGuard requiredPermissions={['lead.view']}>`。
- 组件拆解（单文件 ≤ 300 行，100% 复用 `@lingshu/ui` 语义原语，零原生表单/按钮标签，零 `Drawer`，零紫色）：
  - `ScrmPage.tsx`：页头（单店自动折叠门店筛选器）+ 4 项白底细线 KPI 条 + 应急透支 `COPY-05` 暖橙提醒条 + 三 Tab 导航（`TRIAL` 租户渲染 `ScrmTrialSandbox.tsx`）；
  - `ScrmHostingTab.tsx`：左栏会话列表（含「好友欢迎语」只读筛选，待人工置顶，客户可读昵称为主行）+ 中栏对话流（次行等宽小字展示外部标识、AI 引用/同步微胶囊、`COPY-02` 静音倒计时、`COPY-04` 5 条上限提示、好友欢迎语只读回执）+ 右栏只读上下文（944 深链「在线索中心查看」、窗口余量、1 条建议回复一键复制）；
  - `ScrmChannelCodesTab.tsx`：配额占用条 + 白色表头表格（右侧操作列 `sticky: 'right'`）+ `ScrmChannelCodeModal.tsx`（居中 `Modal` 新建/编辑，停用经 `AlertDialog` 二次确认）；
  - `ScrmSettingsTab.tsx`：企微连接状态卡（主推自建应用 + `ScrmConnectModal.tsx` 居中分步配置与分项探测，代开发扫码占位卡）、0 积分欢迎语模板配置（按活码预览与快捷编辑福利，保存时 980 校验）、企业授权、AI 多标签预览和可选固定规则、三层转人工词库（L0 只读开启 + 自定义词行内增删、无副作用试测）；
  - `ScrmTrialSandbox.tsx`：`COPY-01` 顶部横幅 + 3 步可交互模拟客户咨询演练。

### 2.3.7 接待设置与自动打标（v1.4，AC-09 / AC-10）

#### 写入、预览与欢迎语

- 930 入口 `promised_offer` 是福利唯一维护源，944 的 `defaultPromisedOffer` 为归因副本。两个编辑入口共用 PATCH，仅提交变更字段、`expectedVersion` 与 `idempotencyKey`。未传保持不变，显式 null 或空白清空，去首尾空白后上限 120 字。编辑先校验现有及目标门店、启用状态、连接和角色，快捷入口只读本店启用的 CONTACT_WAY，不能借编辑福利提交模板。非企微调用方缺字段时不改其归因副本。
- 服务端批量读取受影响的入口、门店名和来源意图，模板修改按主键游标每批 100 条做 980 合规校验，入口修改只重检相关组合。包含模板无福利变体、福利单项及拼接结果，禁止只检模板。保存前校验在事务外完成；写事务锁定连接行，复核配置版本、门店资料版本和权限，任一变化返回 409 并保留草稿。入口、模板、标签库、规则及关键词的所有写路径统一递增连接 `config_version`。在同一 TenantTx 经 `LeadAttributionRuleSyncPort` 更新归因规则，失败整笔回滚。无暗号且无归因规则时不得伪造暗号，直接入池仍传快照福利。只改福利不重建二维码、不重调建码接口。
- 模板仅识别 `customerName/sourceIntent/promisedOffer/storeName`，显示中文变量。`@lingshu/shared` 导出共用纯函数，按中文句末标点、换行分句，福利独立成句，保存时拒绝未知变量及福利与其他变量混句，旧模板缺值时舍弃含缺值的句子。单次替换，不递归解析用户内容。无结果、未知来源或审核版本失效使用预审通用问候。运行时对昵称等动态值做本地安全过滤，异常改为通用称呼，绝不在 20 秒内调用模型。预览用示例客户、真实可见活码配置及未保存模板，零业务写入。
- 加好友验签后按租户、连接和 state 只读当前启用好友码。以首次成功受理事务的一致快照为准，保存模板版本、入口版本、来源、福利、实际待发正文和原始到期时间；无匹配不带福利。先持久化再确认回调。相同事件冲突取原记录，禁止重读新福利。`welcome_code` 仅短期密文保存，队列只带任务 ID，发送后或过期清除密文。优先投递实时队列，发送前复核连接、剩余有效期和业务幂等键。发送超时未知不盲重发，过期只记回执，确定送达才显示成功。无论欢迎语成功与否都独立继续身份收敛和 944 入池，使用同一福利快照，不用当前规则覆盖显式空值。回执读取不可变快照，不用现行模板重算。

#### 关键词试测

- `@lingshu/shared` 提供可在浏览器使用的系统词目录与 `matchHandoffTerms`，真实 FR-07 在 L0 阶段复用，系统词优先，自定义词其次。同层按配置顺序返回所有命中项。统一 NFKC、去首尾空格、转小写、字面子串匹配，不接受正则。保存时规范化去重、检验配额和版本，删除不受满额限制。
- 商家端用只读配置快照本地试测，版本变化提示刷新，不注册外发 API，不挂载会话控制器，不将输入写入日志、埋点、URL 或缓存。关窗清空。试测仅显示命中项和预计动作，不代表语义、合规、余额或真实转接结果。保持 FR-07 的 2 小时顺延与 15 分钟提醒。

#### 标签策略与异步执行

1. 企业授权组 ID 集合初始为空，可指定一个已授权互斥组。同步全库须取完整分页后按版本原子发布，失败保留旧配置并暂停不确定范围。按稳定 ID 关联，重命名不丢规则。撤销组同步删除失效映射项，保留空覆盖；新组不自动授权。门店只能读取企业授权、当前连接、门店及成员可见范围的交集。可见性无法验证则禁止外写。解绑失效旧策略，新连接从空开始。企业授权与固定规则写入都在同一连接锁与版本事务内检查变更后的全部受影响范围。一个条件在互斥组中多选则拒绝整笔，返回冲突条件、保留原值和草稿。跨条件冲突只在运行期跳过对应组。旧单映射迁移为禁用草稿，删除旧唯一键后建立含连接、作用域及标签的新键，确认授权前禁写。
2. 当前余额大于零时在既有意向抽取中附带有效标签 ID 和名称，按已有上下文预算裁剪，超限先保留意向任务和固定规则，禁止为标签独立发起推理。结构化结果校验候选 ID，拒绝模型自造名称、个人标签和跨域 ID。按最终有效意向与已完成转人工事件分别触发。FR-07 本地交接状态提交时同事务记录事件，不等客服回复、官方重试或模型，静音顺延不重复触发。余额不足不产生新的打标推理或外写。
3. 固定规则以门店显式覆盖优先，否则继承企业默认。固定结果优先合并，AI 只补充不冲突标签。互斥组有多条冲突固定结果时整组跳过并提示。读取成员与客户关系的现有标签，按 ID 去重。首期仅追加，无法证明纯系统来源时不删除、不替换，已有不同互斥标签时跳过并提示人工核对。超过 100 个时不写本批，提示清理，禁止自行删标签。
4. 以租户、连接、稳定线索、门店和跟进关系隔离待执行结果。尚未加好友先存候选与源事件版本，好友合并后再唤醒。拒绝不确定匹配，重试前重读最新身份与有效意向。按关系串行，写前重新校验连接、授权版本、门店、成员、余额、最新事件序号与现有标签。过时任务作废，撤权与同步使用同一连接级写入协调锁，失锁不得发起新请求。已在途外调结果如实记录，不宣称可撤回。一次关系一次批量 `mark_tag`，无差集不请求。失败不回滚 944，区分待好友、未命中、已跳过、已同步、失败，未知结果先对账再决定是否重试。
5. 新增 `wecom_action_jobs` 作为持久任务记录，含 tenant_id、connection_id、store_id、subject_id、kind、source_seq、idempotency_key、status、snapshot_cipher、expires_at、next_run_at、lease_until、lease_token、attempts、last_error_code、created_at、updated_at。唯一键 (tenant_id, connection_id, kind, idempotency_key)，按租户索引连接、门店、主体及状态与到期时间。WELCOME 按企业、事件、成员、客户、创建时间及官方欢迎码摘要去重，TAG 按源事件与跟进关系去重。独立 INGEST 以同一来源键保障归因继续。每次受理原子写欢迎及归因任务，TAG 在 944 成功提交或交接提交时登记。配置请求去重也复用该表的 CONFIG_RECEIPT 类型，主体为操作人，含请求摘要与返回版本，唯一键包括操作者和请求键。所有表与字段中文注释、逻辑外键索引、RLS、显式 TenantId 与租户 SQL 守卫同第 2.1.1 节。
6. 事务提交后投递，漏投由 PlatformTx 最小列扫描到期任务（每秒每池最多 100 条，欢迎语按 expires_at 升序使用独立扫描与预留消费槽，超窗告警），租户内 CAS 领取、租约和完成确认。WELCOME 一旦进入 SENDING 不自动重发，失联转 UNKNOWN。INGEST 与 TAG 在常规队列按幂等键执行，租约到期恢复，失败指数退避 3 次后告警。标签重试使用已有结果，零重复推理。日志仅记录 traceId、tenantId、任务 ID、耗时与错误码，禁止原文和令牌。停用新策略时保留历史回执，关闭标签调度，不影响接待与欢迎语。

#### 并发、计费与恢复补充

- **ENRICH**。主文本确认发出时，与出站消息同事务创建 WAIT_SETTLE，唯一键为租户、连接、会话和 debounceSeq。回复结算成功才转 READY，漏通知由扫描核对结算流水。入队仅传 tenantId 与任务 ID。消费者 CAS 领取后，复核最新轮次与订阅状态，按同一业务键执行独立 `wecom.lead_enrich` 预冻结（目录、seed 与 shared 同步登记，allowOverdraft=false，额度下界 0），余额不足转 SKIPPED。预留覆盖输入与输出上限。持久化 INVOKING 后只发一次请求，结果与用量加密落库，再同键幂等结算，结算成功才向 944 写入并登记 TAG。已知未调用释放冻结，调用结果不明转 UNKNOWN 按流水对账，禁止盲推理，结果已存只续结算与回写。独立任务不复用客服透支。抽取完成前有新轮次则照实结算，旧结果不覆盖新版。
- **关系收敛**。全部身份、客服、成员查询显式带 tenantId 与 connectionId。follow_wecom_userid 仅作展示，写前经 GatewayPort 实时读取客户的跟进成员集合，与本店有效成员取交集，按实际负责关系逐个确认，缺证据跳过。待友候选用稳定来源事件与原始身份键去重，持久记录指向当前归并身份；同租户同连接内按身份 ID 顺序加锁，合并时迁移未决关联。登记时检查已有关系，INGEST 提交后唤醒，定时补扫 WAIT_FRIEND。确认身份后以来源事件、连接、客户、成员、门店唯一派生 TAG，旧连接任务不得唤醒。好友先到、后到和合并改 ID 均走同一路径。
- **验证**。阻塞所有客服回复槽仍须在独立欢迎池完成 20 秒窗测试。分别在投递前、冻结后、调用未知、结果持久化后、结算后、身份合并时注入崩溃，断言一次推理与结算上界、未决冻结可对账、没有重复外写。以同名不同 ID、跨连接同客户、多跟进成员和两类互斥写入作为隔离反例。

商家端使用 `@lingshu/ui` 语义容器、标签、多选、输入框和居中 Modal，固定规则默认折叠。窄屏单列，错误关联字段，键盘可操作，关闭返回触发点。保存按版本提交，失败保留草稿，切店清除不可见草稿。

### 2.4 供评审的代码设计（for review check）

由于 Feature 930 涉及跨 12 个子系统的核心状态机、并发防抖、`-50` 透支封顶与 944 跨领域端口，完整的代码骨架（Drizzle 表定义、Ports 接口、3 秒防抖与多模态转码、`-50` 透支尾差封顶、944 `LeadEnrichmentPort` 保护逻辑及 `sys_wecom` A2UI 卡片契约）已独立整理至代码设计附录 **[CODE_DESIGN.md](./CODE_DESIGN.md)**，供方案评审逐行核查：

| 评审模块 | 核心评审重点 | 附录位置 |
|---|---|---|
| 数据模型与多租户隔离 | 10 表逻辑外键索引、激活 `corpId` 部分唯一索引、`mute_version` 乐观锁、`wecom_msg_id` 唯一去重 | [CODE_DESIGN.md §1](./CODE_DESIGN.md#1-核心数据表-schema-与索引设计) |
| 944 跨域端口扩展（CHG-04） | `LeadEnrichmentPort` 终态与人工更高意向防覆写逻辑、`autoHandoff: false` 防重复派发 | [CODE_DESIGN.md §2](./CODE_DESIGN.md#2-944-线索域端口扩展chg-04) |
| 双通道回调、防抖与静音状态机 | `sync_msg` 短锁与 `origin=3/4/5` 分流、`debounceSeq` 防抢话、`.amr` `ffmpeg` 沙箱清理、`service_state/trans` 双向同步 | [CODE_DESIGN.md §3](./CODE_DESIGN.md#3-双通道回调3-秒防抖与静音状态机骨架) |
| `-50` 应急透支封顶与 980 合规 | `credit-commit.service.ts` `capOverdraftAtLimit` 尾差平台吸收、980 两类 `WARN` 精确分流 | [CODE_DESIGN.md §4](./CODE_DESIGN.md#4--50-应急透支尾差封顶与-980-合规分流) |
| `sys_wecom` A2UI 契约与权限 | 3 张业务卡 Zod `.strict()` Schema、五类 `LiquidActionKind` 约束、多店高危权限校验 | [CODE_DESIGN.md §5](./CODE_DESIGN.md#5-sys_wecom-a2ui-契约与权限守卫) |

---

## 3. 风险评估与不变量验证矩阵

### 3.1 不可破坏业务不变量（INV-01 ~ INV-06）验证映射

| 不变量 ID | 保证机制（代码级） | 责任模块 | 自动化验证方式 |
|---|---|---|---|
| **INV-01**（不丢单 & 防重复派发） | `origin=3/4` 处理前、`add_external_contact` 受理后独立由 INGEST 调 `LeadIngestPort.ingestLead({ autoHandoff: false })`（0 积分），再进入 AI/余额链 | `wecom-identity.service.ts` | 真机 PG+Redis 集成测试（余额 `-50` 新客入池 + 断言未产生 944 后台 Handoff 记录） |
| **INV-02**（静音防抢话 & 原生可达） | `origin=5` 立刻顺延 `muted_until` 且绝不入防抖队列；防抖到期前行锁复核静音态；转人工必调 `kf/service_state/trans(2/3)`（失败补偿） | `wecom-handoff-mute.service.ts`、`wecom-session-host.service.ts` | 真机集成测试（防抖窗内注入 `origin=5` + 断言 `trans` 调用参数与 0 AI 回复） |
| **INV-03**（回调隔离 & 游标幂等） | 先验签解密再由唯一激活 `corpId` 查 `tenantId`；`withLock` 客服短锁 + `sync_cursor` 单调推进 + `wecom_msg_id` 唯一索引 | `wecom-webhook.routes.ts`、`wecom-kf-sync.handler.ts` | 双租户并发回调集成测试（伪造签名/解绑 `corpId`/并发重复 `msgid`） |
| **INV-04**（`-50` 双轨防穿仓） | Redis Lua `tryHold(minAllowedBalance=-50)` + PG 行锁双轨拦截；Commit `capOverdraftAtLimit` 封顶；余额 `≤0` 跳过意向抽取 | `credit-hold.service.ts`、`credit-commit.service.ts`、`wecom-session-host.service.ts` | 余额 `-40` 3 并发 Hold + 非私域拦截 + 充值抵扣真实 PG+Redis 并发测试 |
| **INV-05**（外发合规 & 夜间放行） | 外发必经 `ComplianceGuardService.checkFields({ channel: 'WECHAT_PRIVATE', scene: 'private_assist' })` 不传 `scheduledAt`；区分 DFA `WARN` 与 `aiDisclosureCheck` `WARN` | `wecom-session-host.service.ts` | 凌晨 02:00 放行、`BLOCK` 禁发转人工、DFA `WARN` 改写复检、首轮披露防误转人工单测/集成测 |
| **INV-06**（跨域端口单向隔离） | 930 全域不导入 `leads` / `lead_attribution_rules` 表，仅依赖 `LeadIngestPort` / `LeadAttributionRuleSyncPort` / `LeadEnrichmentPort` | `packages/core-domains/src/wecom/` | `pnpm check:constraints` 静态门禁 + 集成测试 |

### 3.2 关键风险与缓解

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| **企业微信回调 5 秒超时重推** | 触发企微 3 次重试甚至回调熔断 | Webhook 仅验签解密入队，严格 `< 3s` 返回 `success`；消费端全链路幂等 | API 响应耗时断言 + 重放集成测试 |
| **两套 SCRM 同时开启「API 管理微信客服」** | 企微拒绝 `sync_msg`（错误码 `95017`/`95018`），客户消息收不到 | 保存前分项连通探测主动检测互斥占用并给出企微后台关闭旧应用指引 | `mock` 故障注入集成测试（AC-01） |
| **高并发下 `.amr` 语音 `ffmpeg` 拖垮 worker** | 占满 CPU 或磁盘临时文件打满 | 严格准入（≤2MB / ≤60s）、单次 `ffmpeg` 超时 ≤10s、`finally` 必清临时目录、队列有界并发；异常优雅降级 `COPY-06` | 边界单测 + `ffmpeg` 集成测试（AC-04） |
| **931 追爆违规附带微信二维码/外链** | 触发抖音/小红书公域封号或 980 反导流拦截 | 931 挂载点仅开放 930 `SECRET_CODE` 暗号规则，API 与 UI 双重禁止写入二维码/外链 | 931 绑定单测 + 980 反导流断言（AC-02） |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| 944 `LeadAttributionRuleSyncPort` 存量调用方（934/931） | 完全向后兼容（`promisedOffer` 为可选参数，仅扩展联合类型新增 `WECOM_PRIVATE`） | 无 breaking change | 同仓同步发版 |
| `packages/core-domains/src/credit` 存量 `commitHold` 调用方 | 完全向后兼容（`capOverdraftAtLimit` 默认 `false`） | 无 breaking change | 同仓同步发版 |
| 934 GEO 托管页历史已发布页面 | 完全向后兼容（`conversionConfigJson` 新增可选 `wecomChannelEntryId`/`wecomKfUrl`，保留原 `wecomQrUrl` 渲染） | 旧页面继续正常展示原静态二维码 | 数据库迁移 → 后端 API/Worker → 前端 |
| 存量 `TRIAL` 租户访问 `/scrm` | 兼容（直接进入 3 步模拟沙箱，后端真实绑定与外发接口返回明确套餐升级错误码） | 无破坏 | 同步发版 |

---

## 5. 任务分解

> 严格遵循项目开发铁律：每项后端/数据库任务完成后必须直连本地真机 PG 16 + Redis 7 运行集成测试并在 `afterAll` 零残留清理；前端任务须过 `pnpm check:constraints`（U1–U5, U7, U8, T1–T4）与 `web-design-guidelines` 离线逐行审计。

| 任务 | 关联模块/决策 | 变更文件（新增/修改） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T1：SSOT 契约、凭证加密下沉与四档套餐权益** | CHG-01, CHG-05, P0-2, P1-2, P1-3, P2-1, R2-P1-3 | **新增** `packages/shared/src/wecom.ts`, `packages/shared/src/security/credential-cipher.ts`<br>**修改** `packages/shared/package.json`（仅暴露 `"./credential-cipher"` subpath，禁入 `index.ts`）, `packages/shared/src/{ids,a2ui-actions,a2ui-catalog,system-capability-pack,jobs,viral,errors,index}.ts`; `packages/capability-hub/src/security/credential-cipher.ts` (re-export); `packages/billing/src/domain/plans.ts` | 无 | 新增枚举/ID/DTO/A2UI Schema（含 HITL 终态）/深链默认 `tab`/`wecom_realtime` 队列/`PLAN_CATALOG.wecom`/加密工具 subpath 下沉且不污染前端打包；单测与 `pnpm check:constraints` 通过 |
| **T2：PG 10 表 Schema、迁移与 T1/T2 仓储层** | §2.1.1, D-04, P0-7, P1-2, P1-5, P1-7 | **新增** `packages/db/src/schema/wecom.ts`, Drizzle SQL 迁移文件（含中文 `COMMENT` 与 RLS）, `packages/db/src/repositories/wecom-{connection,channel-entry,identity,session,message}.repository.ts`<br>**修改** `packages/db/src/schema/index.ts`, `packages/db/src/repositories/index.ts`, `packages/db/src/index.ts` | T1 | 零物理外键、单租户单活 + 激活 `corpId` 唯一索引、`wecom_contact_identities` 外键部分唯一索引、静音扫表 `(muted_until, id)` 与未回复部分索引；全部仓储过 T1/T2 静态门禁；本地真机 PG 迁移成功 |
| **T3：944 端口扩展与计费 978/995 尾差封顶** | CHG-04, D-03, P0-1, P0-7, P1-4 | **新增** `packages/core-domains/src/lead/lead-enrichment.service.ts`<br>**修改** `packages/core-domains/src/lead/ports.ts`, `lead-attribution-rule-sync.service.ts`, `index.ts`; `packages/core-domains/src/catalog-pricing/{domain/catalog-pricing.types.ts,metering.service.ts}`（含 `wecom.kf_reply` meter 注册）; `packages/core-domains/src/credit/{domain/credit.types.ts,credit-commit.service.ts}` | T1 | `LeadEnrichmentPort` 复用 `leadRepository` 零引 `drizzle-orm`、单调只升不降保护终态；`WECOM_PRIVATE` 归因冲突抛 409；`capOverdraftAtLimit` 经 978 透传且严格守恒第三会计恒等式；真机 PG+Redis 并发与对账测试通过（AC-06/AC-07） |
| **T4：企微 `WecomGatewayPort`、窄 Port 与 `prod`/`mock` 适配器** | FR-01, D-06, P0-2, P1-5, P1-7 | **新增** `packages/core-domains/src/wecom/ports.ts`（含 `WecomKbSearchPort` / `WecomModelPort` / `WecomAssetSearchPort`）, `crypto/wecom-xml-cipher.ts`, `adapters/wecom-prod.gateway.ts`, `adapters/wecom-mock.gateway.ts` | T1 | XML 加解密验签、`access_token` 单飞缓存与解绑清理、图片 `5MB` 上限、分项权限与互斥探测、全部官方 OpenAPI 适配及可编程 `mock` 故障注入；单测通过 |
| **T5：企微连接、活码工坊与跨通道身份收敛服务** | FR-01, FR-02, FR-03, P1-2, P1-5, P1-6 | **新增** `packages/core-domains/src/wecom/services/{wecom-connection.service.ts,wecom-channel-entry.service.ts,wecom-identity.service.ts}` | T2, T3, T4 | `@lingshu/shared` AES-256-GCM 密文托管、`withSavepoint` 捕获 `23505`、多店租户级配置权限收口、`ON CONFLICT DO UPDATE` 身份收敛入池 944（`autoHandoff: false`）；真机 PG+Redis 集成测试通过（AC-01/02/03） |
| **T6：微信客服 AI 托管、3 秒防抖、`.amr` 沙箱转码与静音状态机** | FR-04 ~ FR-07, P0-3 ~ P0-6, P1-1, P1-7, P1-8 | **新增** `packages/core-domains/src/wecom/services/{wecom-session-host.service.ts,wecom-handoff-mute.service.ts,wecom-welcome.service.ts,wecom-audio-transcoder.ts,wecom-compliance.helper.ts}` | T3, T5 | 3s 防抖（`attempts: 1` + 逐条外发短事务复核）、`.amr` 全沙箱 `ffmpeg` 转码、首次调 956 前父 `estimateAndHold` + `AGGREGATE_TO_PARENT`、980 严格 `rewritten.decision === 'PASS'` 与纯披露 `WARN` 分流、系统锁 + `LIMIT 100` + 单会话短锁 + 冲突反向补偿静音扫描、`pushLeadBroadcastAlertsInTx`、先发 20s 欢迎语后收敛；真机集成测试通过（AC-04/05/06/07） |
| **T7：`apps/api` Webhook + `/api/v1/scrm/*` 路由与 `apps/job-worker` 处理器** | FR-01 ~ FR-08, D-01, P0-2, P1-2, P1-6, P1-8 | **新增** `apps/api/src/modules/wecom/{wecom-webhook.routes.ts,wecom.routes.ts,index.ts}`, `apps/job-worker/src/handlers/wecom-*.handler.ts`<br>**修改** `packages/core-domains/src/assets/distribution.ts`（新增 `searchAssetsForSystem` 只读口）, `apps/api/src/app.ts`, `apps/job-worker/src/worker-app.ts`（注册 `wecom_realtime` 队列 `concurrency: 10` 及窄 Port 装配） | T5, T6 | Webhook `< 3s` 验签入队、`sync_msg` `acquire(autoRenew: true)` + Redis 脏标记放锁后复检防 Lost Wakeup + `origin` 排序分流、多店 `tenant_owner` 权限收口与门店归属校验、`TRIAL` 拦截；真机 PG+Redis 端到端集成测试（AC-01 ~ AC-07 全绿且零数据残留） |
| **T8：934 GEO & 931 追爆合规挂载改造** | CHG-02, P1-3 | **修改** `packages/core-domains/src/geo/services/geo-anchor.service.ts`, `packages/core-domains/src/viral/services/{viral-draft.service.ts,viral-publish.service.ts}`, `apps/web-merchant/src/pages/growth/GeoAnchor.tsx`, `apps/web-merchant/src/pages/viral/ViralCenterPage.tsx` | T7 | 934 校验 `https://work.weixin.qq.com/` 白名单并挂载活码/客服链接；931 绑定 930 暗号发布时复用既有规则无 409 冲突（公域零二维码/外链）；单测与集成测通过（AC-02） |
| **T9：总管家 `sys_wecom` 能力包与 3 张 A2UI 业务卡（HITL 治理）** | FR-09, UI-02, CHG-05, P0-8 方案 A | **新增** `apps/agent-worker/src/system-packs/sys-wecom.pack.ts`<br>**修改** `apps/agent-worker/src/system-packs/index.ts`, `apps/agent-worker/src/worker-app.ts`, `packages/agent-runtime/src/core/system-pack-governance.ts`, `packages/ui/src/ai/a2ui-business-cards.tsx`, `apps/web-admin/src/gallery/registry.ts` | T7 | 3 个写工具统一接入 `system-pack-governance.ts` `HITL_DECISION` 4 态审批防刷新复活，3 张业务卡登记画廊，工作台零 `Drawer`；单测与 U5/U7/U8 门禁通过（AC-08） |
| **T10：商家端「私域中心」（`/scrm`）三 Tab 与 `TRIAL` 沙箱** | FR-08, FR-10, CHG-03, UI-01 | **新增** `apps/web-merchant/src/pages/scrm/{ScrmPage.tsx,ScrmHostingTab.tsx,ScrmChannelCodesTab.tsx,ScrmChannelCodeModal.tsx,ScrmSettingsTab.tsx,ScrmConnectModal.tsx,ScrmTrialSandbox.tsx,scrm.api.ts}`<br>**修改** `apps/web-merchant/src/router/routes.tsx`, `apps/web-merchant/src/App.tsx` | T7 | 严格对照 V4 设计稿与原型，零紫色、零 `Drawer`、零原生控件、零裸 ID 主展示；单店折叠门店筛选；前端组件单测通过（AC-08） |
| **T10a：接待配置与标签任务** | BR-09/10、AC-09/10 | 共享渲染与匹配、福利 CAS、授权与多选、任务补偿、原型一致性 | T2、T3、T6、T7、T10 | 验证撤权、重放、福利清空、试测零副作用 |
| **T11：双 UI 门禁、离线逐行审计与全仓约束验证** | NFR-03, AC-08 | 无业务变更（视审计修复 UI 细节） | T8, T9, T10, T10a | `pnpm check:constraints` 全绿；完成 `web-design-guidelines`（`.agents/skills/web-design-guidelines/references/command.md`）离线逐行审计并清零 P0/P1；补齐业务验收缺口至 `TEST_PLAN.md` |

---

## 业务测试缺口提示（供编排者安排 `my-create-test-plan`）

本次设计新增了免登录双通道 Webhook、3 秒并发防抖、`.amr` 语音转码降级、`-50` 应急透支并发 Hold/尾差封顶、企微 `service_state` 双向同步与 `/scrm` 三 Tab + `TRIAL` 沙箱页面，需在测试计划阶段补齐：
1. **自动化真机集成测试缺口**：AC-01 ~ AC-07 及 AC-09/10 对应的本地真实 PG 16 + Redis 7 + `ffmpeg` 集成测试（均须包含 `afterAll` 零残留清理断言），并显式覆盖 L4 评审指出的 4 项高危反例：
   - 尾差封顶 + 会计恒等式对账（余额 `-46` 预估 4 实耗 10 后 `creditService.reconcileAccount` `invariantsOk === true`、`overdraftPoints === 50`，充值 100 后可用余额精确为 `50`）；
   - 透支态多模态闭环（余额 `-10` 收图片/`.amr` 经父 `estimateAndHold` + `AGGREGATE_TO_PARENT` + `settleAggregatedCommit` 正常回复不误转人工）；
   - 静音到期扫描并发 `origin=5` 顺延静音触发反向补偿切回 `3/2`，以及 `LIMIT 100` 分页与单条外部失败隔离；
   - `job-worker` 无人值守 932 系统只读检索（无 403）与 980 改写后残留 `WARN` 词严格拦截转人工。
2. **人工真机验收清单**：真实企业微信自建应用外网回调域名验签、扫码加好友 20 秒内收到模板欢迎语、手机企微原生「微信客服」接管与 `message/send` 应用消息弹窗（无法在无公网企微凭据的 CI 中替代）。
