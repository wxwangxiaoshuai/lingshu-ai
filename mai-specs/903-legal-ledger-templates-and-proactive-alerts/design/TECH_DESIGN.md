# 903：法务合同台账主动预警、高频模板引导起草与企微客诉直通 技术方案

> Feature：903 | 有效需求来源：[PRD.md](../spec/PRD.md)（AC-01 ~ AC-08） | Profile：standard | 模板：[TECH_DESIGN.tmpl.md](../../_templates/TECH_DESIGN.tmpl.md) | 代码基线：`main` @ `7bf5bef9` | 状态：已按首轮评审修订（待复评）

[返回需求简报](../BRIEF.md) · [产品需求规格（PRD）](../spec/PRD.md) · [供评审代码设计附录](CODE_DESIGN.md) · [HTML 图解审阅版](TECH_DESIGN.html)

---

## 需求依据与验收

本方案唯一有效需求与验收标准维护源为 [PRD.md](../spec/PRD.md)：

- **新增功能**：`FR-01`（`/legal` 4 Tab 升级与角色裁剪）、`FR-02`（合同履约台账 4 路径入账与 4 类节点）、`FR-03`（30/15/7 天幂等主动预警联动 946 按人隔离投递）、`FR-04`（5 大类 × 15 套高频模板库与行业推荐）、`FR-05`（居中双栏问答起草、法定硬红线校验、0 分标准版 & AI 定制版与微调重导）、`FR-06`（8 预置 + 最多 12 自定义 = 20 条上限企业法务底线）、`FR-07`（Playbook 注入 905 审查与 903 起草）、`FR-08`（927 企微侧边栏 340px 单聊「客诉急救」模式）、`FR-09`（一键上报老板入档 + 946/908 联动 + PC 端客诉详情弹窗）、`FR-10`（`sys_legal` 能力包新增 3 个受控工具）。
- **既有改造**：`FR-C01`（905/903 全站统一按量计费收口，彻底移除 4 个孤立 `legal.*` 固定价、`legal_trial_quotas`、5 次免费追问计数与 `cacheFreeUntil` 重查跳过，打通 `PlatformConnectorInvoker` MCP 工具 `meterKey` 计费）、`FR-C02`（908 经营驾驶舱新增 `LEGAL_CONTRACT_EXPIRING` 与 `LEGAL_COMPLAINT_ESCALATED` 探针）、`FR-C03`（905 审阅台「转入履约台账」与「记住为公司底线」双向衔接）。
- **业务规则与非功能红线**：`BR-01` ~ `BR-06`、`NFR-01` ~ `NFR-05`、`UI-01` ~ `UI-04`、`COPY-01` ~ `COPY-15`。
- **验收标准**：完整覆盖 `AC-01` ~ `AC-08`（含真机 PG + Redis 集成测试零残留、`pnpm check:constraints` T1/T2 & U1–U8、`web-design-guidelines` 离线逐行审计 0 P0/P1）。
- **明确不做**：第三方电子签章、企业私有模板自定义上传与可视化编排器、多级 OA 用印审批流、财务应收应付总账、企微客户群侧边栏客诉急救。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **反 ERP 轻量化与复用优先**：最大化复用 905 已落地的 `legal` 域基础设施（`document-parser.service.ts`、`docx-redline-exporter.service.ts`、`LegalFileStoragePort`、`LEGAL_FILE_PURGE`、`legal_dispute_cases`）、946 `proactive_broadcast_items`、908 `dashboardAlertsRepository`、927 `WecomSidebarCopilotService` 零透支引擎与 985 `MeteringService`。
2. **全站计费零特例与事务外 I/O**：彻底消灭 905 遗留的孤立打包固定价与 `legal_trial_quotas` 特例；所有 LLM 调用统一走 `packages/model-runtime` 按 `LLM_TOKEN` 实耗扣分，所有北大法宝/企查查 MCP 工具统一在 `PlatformConnectorInvoker` 按工具快照 `meterKey` 走 `Hold -> Execute/Cache -> Commit/Release`（命中 24h 平台缓存仍正常扣分，仅降级/失败 0 扣分）；所有计费前均执行**最前置只读积分余额预检**，数据库事务内严禁任何外部 HTTP/MCP/LLM/COS I/O。
3. **四重多租户与三角色 × 多门店物理隔离**：所有新增表无物理外键、全逻辑外键索引、全中文 `COMMENT`、启用 `FORCE RLS`；所有仓储方法强制显式 `tenantId: TenantId` 并使用 `createTenantScope`；总部级合同（`store_id IS NULL`）严格仅限 `tenant_owner`，门店级合同限定 `tenant_owner` + 该门店有效 `store_manager`，`store_operator` 在 PC 端后端 API 显式 403、946 零投递、908 物理不查表，仅在 927 企微侧边栏享有客诉急救与上报权限。
4. **V4 视觉与零原生控件铁律**：严格对照 `lingshu-ui-ux/SKILL.md` 与 `docs/design/lingshu-design-v4.html`——三层 Token（零硬编码 Hex、零紫色）、全站 AI 按钮纯明亮科技蓝（`bg-brand` + `Sparkles`）、严禁抽屉（全部采用居中 `Modal`）、业务层零原生 `<button>/<input>/<select>/<textarea>`、列表主行仅展示可读名称（禁裸 ID）。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph FE["前端与多端入口"]
        WM["web-merchant /legal (4 Tab)<br/>台账 · 15套模板 · 底线 · 客诉弹窗"]
        WS["web-merchant 927 企微侧边栏 (340px)<br/>单聊副驾第3模式：客诉急救"]
        WD["web-merchant 908 经营驾驶舱<br/>异常雷达新增 2 法务探针"]
        WA["web-admin 计价配置中心<br/>6 个法务 MCP 工具独立 meterKey"]
    end

    subgraph API["apps/api（物理分域路由）"]
        MR["/api/v1/merchant/legal/*<br/>台账/模板/底线/客诉研判"]
        SR["/api/v1/wecom-sidebar/single-chat/*<br/>complaint-first-aid / escalate"]
        DR["/api/v1/merchant/dashboard/snapshot<br/>908 驾驶舱聚合服务"]
    end

    subgraph CORE["packages/core-domains & capability-hub"]
        LS["legal 域服务（扩展）<br/>ContractLedgerService · TemplateDraftService<br/>PlaybookService · 905服务计费收口"]
        WCS["wecom 域服务（扩展）<br/>WecomSidebarCopilotService 客诉急救+上报"]
        PCI["PlatformConnectorInvoker（改造）<br/>读取 toolsSnapshot.meterKey 真实预冻结结算"]
    end

    subgraph ASYNC["apps/job-worker & apps/agent-worker"]
        CRON["maintenance: legal.ledger-alert-sweep<br/>每日 08:30 CST 30/15/7 天幂等巡检"]
        PACK["agent-worker: sys_legal（扩展）<br/>+3 受控工具（台账/模板/底线）"]
    end

    subgraph DATA["packages/db（PG 16 + Redis + COS）"]
        PG[("新增 4 表 + 扩展 legal_dispute_cases<br/>移除 legal_trial_quotas")]
        RD[("Redis：24h MCP 缓存 / 10m 防重报<br/>模板标准版日频控 / 908 60s 快照")]
    end

    WM --> MR --> LS --> PG
    WS --> SR --> WCS --> PG
    WD --> DR --> PG
    LS --> PCI --> RD
    CRON --> LS
    CRON --> PG
    PACK --> LS
    WA -.管理配置.-> PCI
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
| --- | --- | --- | --- | --- |
| **D1：15 套模板元数据存储方式** | **代码静态常量 Registry**（`template-registry.ts`），仅将用户起草实例落库 `legal_template_drafts` | 备选：新建 `legal_templates` 表 + 管理端 CRUD。PRD 明确不做私有模板编排器，静态 Registry 零迁移维护成本、变量 Schema 与法定硬红线校验 100% 类型安全；未来开放私有模板时再按需落表。 | 已确认（MVP 减法） | §2.3.2 & `CODE_DESIGN.md` §3 |
| **D2：30/15/7 天预警幂等存储** | **内嵌 3 列时间戳**（`alert_d30_sent_at` / `alert_d15_sent_at` / `alert_d7_sent_at`）于 `legal_ledger_nodes`，用条件原子 `UPDATE ... WHERE alert_dXX_sent_at IS NULL RETURNING` 保证终身 1 次幂等 | 备选：新建 `legal_ledger_alert_logs` 独立日志表。内嵌列省去跨表 JOIN 与额外索引维护，且 946 `proactive_broadcast_items` 已有完整播报历史可审计。 | 已确认 | §2.1.1 & `CODE_DESIGN.md` §1, §4 |
| **D3：905/903 计费收口与 MCP 缓存扣费** | 彻底删除 4 个打包 `legal.*` 固定价与 `legal_trial_quotas`；在 `PlatformConnectorInvoker` 按工具 `meterKey` 统一 `Hold -> Commit/Release`，**24h 缓存命中仍正常 `Commit`**（审计记 `cacheHit=true, estimatedCostMicros=0`），仅降级/失败 `Release` 0 扣分 | 备选：保留 905 打包价并仅让 903 走新体系（会形成双轨计费债，违背 FR-C01 与架构 §5）。删除 `legal_trial_quotas` 仅需保留历史业务表记录只读回看。 | 已确认（对齐 PRD FR-C01） | §2.1.2 & `CODE_DESIGN.md` §2 |
| **D4：927 客诉急救路由与降级归属** | 独立挂在 `/api/v1/wecom-sidebar/single-chat/complaint-first-aid` 与 `complaint-escalate`，复用 `executeSidebarAiWithZeroOverdraft`（扩展 `kind: 'COMPLAINT_AID'`）；LLM 超时（8s）或失败时立即释冻 Hold 且返回本地确定性禁说雷区 + 2 条安全话术 | 备选：复用到 `ai-assist` 的 `mode` 参数里。独立路径可清晰区分返回结构（含 `forbiddenPhrases`、`evidenceTips`、`degraded`），不污染现有 `REPLY/POLISH` 契约与 10m 胶囊缓存。 | 已确认 | §2.3.4 & `CODE_DESIGN.md` §5 |
| **D5：908 驾驶舱法务探针与救火态边界** | 在 `dashboardAlertsRepository.probeAlerts` 新增 `includeLegalProbes` 参数（`store_operator` 传 `false` 物理不查表）；`LEGAL_CONTRACT_EXPIRING` 标红灯但不触发整屏 `FIREFIGHT` 救火态（仅 `LEGAL_COMPLAINT_ESCALATED` 超 24h 红灯及其他核心故障触发） | 备选：任意 `CRITICAL` 均触发整屏 `FIREFIGHT`。PRD `FR-C02` 明确要求合同到期预警不强制整屏切入救火态，避免提前 7 天导致驾驶舱持续一周处于救火态。 | 已确认（对齐 PRD FR-C02） | §2.3.5 & `CODE_DESIGN.md` §6 |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计（Migration `0071_legal_ledger_templates_playbook.sql`）

严格遵循 `02-database-rls.md`：**零物理外键（无 `FOREIGN KEY`/`REFERENCES`）、逻辑外键全建复合索引、全表与全字段中文 `COMMENT`、金额统一 `BIGINT` 分、所有新表启用 `FORCE ROW LEVEL SECURITY`**。完整 DDL 与 Drizzle Schema 见 [CODE_DESIGN.md](CODE_DESIGN.md#1-数据库-ddl-与-drizzle-schema)。

```mermaid
erDiagram
    legal_contract_ledgers ||--o{ legal_ledger_nodes : "1:N (上限12个, 逻辑外键 ledger_id)"
    legal_contract_reviews ||--o| legal_contract_ledgers : "0..1 (部分唯一索引 source_review_id)"
    legal_template_drafts ||--o| legal_contract_ledgers : "0..1 (部分唯一索引 source_draft_id)"
    legal_playbook_rules }o--|| tenants : "N:1 (8预置+最多12自定义<=20)"
    legal_dispute_cases }o--|| tenants : "扩展 status/source_channel/customer_name"

    legal_contract_ledgers {
        text id PK "lcl_xxx"
        text tenant_id "租户ID"
        text store_id "门店ID(空=总部级)"
        varchar source_type "REVIEW_905|TEMPLATE_903|UPLOAD_AI|MANUAL"
        text source_review_id "905来源ID(部分唯一)"
        text source_draft_id "903来源ID(部分唯一)"
        text renewed_from_ledger_id "续约前序台账ID"
        varchar title "合同名称"
        varchar contract_type "合同类型"
        varchar counterparty_name "相对方名称"
        bigint amount_cents "合同金额(分)"
        date effective_date "生效日期"
        date expiry_date "到期日期"
        boolean auto_renew "是否自动续约"
        int auto_renew_notice_days "提前解约通知天数"
        varchar status "ACTIVE|EXPIRING_SOON|PENDING_DATE|RENEWED|TERMINATED"
        timestamptz deleted_at "软删时间"
    }

    legal_ledger_nodes {
        text id PK "lln_xxx"
        text tenant_id "租户ID"
        text ledger_id "台账ID(逻辑外键)"
        varchar node_type "CONTRACT_EXPIRY|AUTO_RENEW_NOTICE|PAYMENT_DUE|WARRANTY_OR_PROBATION"
        varchar label "节点名称"
        date due_date "到期日(东八区自然日)"
        bigint amount_cents "节点收付款金额(分)"
        varchar status "PENDING|DONE|IGNORED"
        timestamptz alert_d30_sent_at "30天档幂等已发时间"
        timestamptz alert_d15_sent_at "15天档幂等已发时间"
        timestamptz alert_d7_sent_at "7天档幂等已发时间"
    }

    legal_template_drafts {
        text id PK "ltd_xxx"
        text tenant_id "租户ID"
        text store_id "门店ID"
        varchar template_code "15套模板编码"
        varchar title "文书标题"
        varchar mode "STANDARD|AI_CUSTOM"
        jsonb variables_json "5-8项问答变量"
        jsonb rendered_clauses_json "结构化条款(支持0分微调重导)"
        jsonb applied_playbook_ids "已命中底线ID快照"
        int charged_points "实耗积分(标准版0)"
        text linked_ledger_id "已转入台账ID"
    }

    legal_playbook_rules {
        text id PK "lpb_xxx"
        text tenant_id "租户ID"
        varchar preset_code "预置编码(部分唯一,自定义为NULL)"
        varchar title "底线标题"
        text rule_text "底线规则正文"
        varchar param_value "预置可调参数值"
        jsonb contract_types "适用合同类型(ALL或具体数组)"
        varchar source "PRESET|MANUAL|REVIEW_PROMOTED"
        boolean enabled "是否启用"
    }
```

**既有表变更与清理**：
- `legal_dispute_cases`：新增 `status`（`OPEN`/`RESOLVED`，默认 `OPEN`）、`source_channel`（`WORKBENCH`/`WECOM_SIDEBAR`/`LEGAL_PAGE`，默认 `WORKBENCH`）、`customer_name`、`external_user_id`、`resolved_at`、`resolved_by`（全列带中文 `COMMENT`）；新建索引 `(tenant_id, status, store_id)` 与 `(tenant_id, external_user_id, created_at DESC)`。
- `wecom_sidebar_ai_usage_monthly`：新增 `complaint_aid_count INTEGER NOT NULL DEFAULT 0`（带中文 `COMMENT`），同步扩展 `packages/db/src/schema/wecom-sidebar.ts` 与 `packages/db/src/repositories/wecom-sidebar.repository.ts` 的 `kind` 联合类型为 `'REPLY' | 'POLISH' | 'NOTE' | 'COMPLAINT_AID'`，保证 927 客诉急救计数与既有 `used_count` 统计契约一致。
- `catalog_pricing_meters`（存量数据清理）：在 `0071` 迁移与 `catalog-pricing.seed.ts` 中显式将旧 4 条打包固定价规则（`legal.contract.review`、`legal.contract.diff`、`legal.counterparty.check`、`legal.marketing.audit`）置为 `status = 'ARCHIVED'`（保留历史流水外键语义，不物理删除）并失效对应 Redis 缓存。
- `legal_trial_quotas`：`DROP TABLE IF EXISTS legal_trial_quotas;` 并删除 Drizzle Schema 与 `legal-trial-quota.repo.ts`。
- `legal_contract_reviews` / `legal_company_checks`：保留表结构以确保历史档案可完整回看导出（`NFR-03`），应用层彻底停用 `billingStage` 折算、`isTrialFree`、`followupUsedCount` 5 次上限与 `cacheFreeUntil` 重查跳过。

**新增 Branded ID（`packages/shared/src/ids.ts`）与 Redis Keys（`packages/shared/src/redis-keys.ts`）**：
- ID：`LegalContractLedgerId`（`lcl_`）、`LegalLedgerNodeId`（`lln_`）、`LegalTemplateDraftId`（`ltd_`）、`LegalPlaybookRuleId`（`lpb_`）。
- Redis Keys（均遵循 `ls:{tenantId}:legal:*`）：
  - `legalTemplateStandardDailyLimit(tenantId, dateCn)`：标准版 `.docx` 0 积分导出日频控（30 份/日，TTL 25h）；
  - `legalComplaintEscalateDedup(tenantId, externalUserId)`：927 客诉上报老板 10 分钟防重锁（`SET NX EX 600`）。

#### 2.1.2 数据流设计

##### 流 1：全站统一按量计费与 `PlatformConnectorInvoker` MCP 工具 `meterKey` 结算（FR-C01）

```mermaid
sequenceDiagram
    participant Biz as 法务业务服务 (905/903)
    participant CQ as CreditQueryPort
    participant MR as model-runtime (LLM_TOKEN)
    participant PCI as PlatformConnectorInvoker
    participant Meter as MeteringService (985)
    participant Redis as Redis 24h 缓存
    participant MCP as 北大法宝 / 企查查 MCP

    Biz->>CQ: 1. 最前置只读积分余额预检 (availablePoints >= 1)
    alt 余额不足
        CQ-->>Biz: 抛 CREDIT_INSUFFICIENT (原位拦截，0 扣分)
    end
    Biz->>MR: 2. LLM 推理 (审查/比对/追问/营销深审/模板AI定制/历史合同抽要素)
    MR-->>Biz: 按实际 Token 自动 Hold/Commit/Release
    Biz->>PCI: 3. 调度外部付费 MCP 工具 (pkulaw_mcp / qcc_mcp)
    PCI->>PCI: 读取 connector.toolsSnapshot 中该工具 meterKey
    PCI->>Redis: 查询 24h 平台脱敏缓存
    alt 缓存命中
        PCI->>Meter: estimateAndHold + settleCommit(qty=1) 正常扣分
        PCI-->>Biz: ok:true, cacheHit:true, estimatedCostMicros:0
    else 缓存未命中
        PCI->>PCI: 前置校验 credentialVault.resolveRuntimeAuth（未配凭证直接降级，0 Hold）
        PCI->>Meter: estimateAndHold(meterKey, FLAT_UNIT, qty=1)
        PCI->>MCP: 经 ResilienceExecutor 调用上游 (10s 超时)
        alt 上游成功
            PCI->>Redis: 回写 24h 脱敏缓存
            PCI->>Meter: settleCommit(holdId, qty=1) 正常扣分
            PCI-->>Biz: ok:true, cacheHit:false
        else 熔断 / 超时 / 失败（try/finally 兜底）
            PCI->>Meter: releaseHold(holdId) 100% 退还 (0 扣分)
            PCI-->>Biz: ok:false, degraded:true
        end
    end
```

##### 流 2：每日 08:30 CST 合同履约主动预警与按人隔离投递（FR-03）

```mermaid
flowchart LR
    A["BullMQ Cron 08:30 Asia/Shanghai<br/>legal.ledger-alert-sweep"] --> B["PlatformTx 分页扫描<br/>有 PENDING 节点且 due_date <= todayCN+30d 的租户"]
    B --> C["TenantTx 加载命中的节点 + 台账<br/>过滤台账状态 IN (ACTIVE, EXPIRING_SOON)"]
    C --> D["按 daysLeft 匹配档位<br/>D7(<=7) / D15(8..15) / D30(16..30)"]
    D --> E["条件原子 UPDATE<br/>WHERE alert_dXX_sent_at IS NULL RETURNING"]
    E -->|0 行更新| F["已发过该档位，静默幂等跳过"]
    E -->|更新成功| G["查询租户 ACTIVE 用户并按权限路由"]
    G --> H["store_id IS NULL -> 仅 tenant_owner<br/>store_id = X -> tenant_owner + 本门店 store_manager<br/>store_operator -> 物理排除"]
    H --> I["按 userId 合并同日多条<br/>批量写入 proactive_broadcast_items"]
```

##### 流 3：927 企微侧边栏（340px）客诉一键急救与超时降级（FR-08 / FR-09）

- **正常路径**：`requireSidebarAuth` → `assertAndResolveContactOwnership` → 复用 `executeSidebarAiWithZeroOverdraft(kind: 'COMPLAINT_AID')`（成员频控 10 次/分 + 余额 ≥ 2 点预检 + LITE 月额度预检 + Hold）→ 组装客户阶段/门店/近 6 条跟进 + 检索 976 退费售后政策（Top 2）→ 通过 `AbortController` 限时 8s 调用 `modelPort.generateComplaintFirstAid(..., { signal })`（`chat.fast`）→ **全部 `safeScripts` 强制过 980 合规闸门（`complianceGuard.checkFields` + 未通过自动 `rewriteFields`，仍未通过以本地安全话术兜底，严禁放回原文）** → 扣次（`wecom_sidebar_ai_usage_monthly.complaint_aid_count + 1`）并 `settleAggregatedCommit` → 返回 `{ forbiddenPhrases, safeScripts[2], evidenceTips, degraded: false }`。
- **超时/故障降级路径（`NFR-04`）**：若 LLM 超时（>8s，`ac.abort()` 立即中止底层请求防止孤儿成本）或抛非业务异常，`executeSidebarAiWithZeroOverdraft` 捕获后立即 `releaseHold`（0 扣分）并补偿不扣 LITE 次数，服务层捕获该降级信号后直接返回本地确定性 `COMPLAINT_FALLBACK_MATRIX[scene]`（含场景专属红字禁说雷区 + 2 条安全缓冲话术 + 取证要点，`degraded: true`，附 `COPY-11`），保证一线 100% 永不白屏。
- **升级上报路径**：Redis `SET ls:{tenantId}:legal:complaint-escalate:{externalUserId} 1 NX EX 600`（命中则返回已上报态不报错）→ `withTenantTransaction` 写入 `legal_dispute_cases`（`caseType='COMPLAINT_12315'`, `sourceChannel='WECOM_SIDEBAR'`, `status='OPEN'`）并按门店权限写入 946 `proactive_broadcast_items`（深链 `/legal?tab=ledger&disputeId=<id>`）→ 调用公共有界 helper `invalidateDashboardSnapshotCache(redis, tenantId)` 清理本租户 908 驾驶舱快照缓存。

#### 2.1.3 接口设计

严格遵守 `01-architecture.md` §4 三域物理隔离：商家端全部挂在 `/api/v1/merchant/legal/*`，企微侧边栏独立挂在 `/api/v1/wecom-sidebar/single-chat/*`。

| 路由 | 权限守卫 | 请求关键参数 | 响应与约束 |
| --- | --- | --- | --- |
| `GET /api/v1/merchant/legal/ledgers` | `legal.contract.review`（运营 403） | `status?, storeId?, expiringOnly?, keyword?, page, pageSize` | 分页台账列表 + 顶部 3 格汇总计数（`expiringSoonCount` / `activeCount` / `pendingDateCount`）；店长自动限定本门店且显式传他店 `storeId` 返回 403 |
| `GET /api/v1/merchant/legal/ledgers/:id` | `legal.contract.review` | `id: LegalContractLedgerId` | 台账详情 + 节点列表（按 `dueDate` 升序）+ 关联 905 审查/原件信息 |
| `POST /api/v1/merchant/legal/ledgers` | `legal.contract.review`（写） | `sourceType`, `sourceReviewId?`, `sourceDraftId?`, `renewedFromLedgerId?`, `title`, `contractType`, `counterpartyName`, `storeId?`, `amountCents?`, `amountText?`, `effectiveDate?`, `expiryDate?`, `autoRenew`, `autoRenewNoticeDays?`, `nodes[]`（≤12） | 创建台账（0 积分）；重复转入同一 `sourceReviewId`/`sourceDraftId` 返回 409 并附已有 `ledgerId`；自动计算初始 `status`（缺日期→`PENDING_DATE`，30 天内有未完成节点→`EXPIRING_SOON`，否则 `ACTIVE`） |
| `POST /api/v1/merchant/legal/ledgers/extract` | `legal.contract.review`（写） | `fileFormat`, `sourceFileIds[]`（≤20，单文件≤20MB）, `rawText?` | 历史合同 AI 抽要素（最前置积分预检 + `LLM_TOKEN` 实耗），仅返回预填结构供人工核对，不直接入账 |
| `PATCH /api/v1/merchant/legal/ledgers/:id` | `legal.contract.review`（写） | 可更新日期、金额、门店、状态（`RENEWED`/`TERMINATED`）及节点增改 | 标记 `RENEWED`/`TERMINATED` 时同步消警并失效 908 快照缓存；支持 `createRenewedCopy` 参数顺手创建新续约台账 |
| `POST /api/v1/merchant/legal/ledgers/:id/nodes/:nodeId/resolve` | `legal.contract.review`（写） | `action: 'DONE' \| 'IGNORED'` | 节点即时消警，自动重算台账 `status` 并失效 908 驾驶舱快照缓存 |
| `DELETE /api/v1/merchant/legal/ledgers/:id` | `legal.contract.review`（写） | `id` | 软删台账并入队 `LEGAL_FILE_PURGE` 异步物理销毁 COS 原件 |
| `GET /api/v1/merchant/legal/templates` | `legal.contract.review` | `category?, keyword?` | 返回 15 套模板元数据（按当前租户 `industry` 计算 `recommended: boolean` 并置顶排序） |
| `POST /api/v1/merchant/legal/templates/:code/drafts` | `legal.contract.review`（写） | `variables`, `mode: 'STANDARD'\|'AI_CUSTOM'`, `specialRequirement?`, `storeId?`, `idempotencyKey?` | 先执行法定硬红线校验（违法拦截 422）；`STANDARD` 走 0 积分日限 30 次渲染；`AI_CUSTOM` 走最前置预检 + 加载 Playbook + `LLM_TOKEN` 定制；返回草稿 ID 与结构化条款 |
| `PATCH /api/v1/merchant/legal/templates/drafts/:draftId` | `legal.contract.review`（写） | `clauses[]`（用户右侧微调后的条款文本） | 0 积分保存用户手调条款（不重跑 LLM） |
| `POST /api/v1/merchant/legal/templates/drafts/:draftId/export-docx` | `legal.contract.review`（写） | 无（按已保存条款渲染） | 0 积分调用 OOXML 内存引擎生成 `.docx` 并返回 30 分钟 COS 签名下载 URL |
| `GET /api/v1/merchant/legal/playbooks` | `legal.contract.review` | 无 | 返回 8 条预置（含当前启停与参数）+ 自定义底线列表 + `usedCount` / `maxCount(20)` + `canEdit`（仅老板为 `true`） |
| `POST /api/v1/merchant/legal/playbooks` | `legal.sensitive.manage`（老板独占，写） | `title`, `ruleText`, `contractTypes[]`, `source?`, `sourceReviewId?` | 校验自定义条数 < 12（总计 ≤ 20），超限返 400 `COPY-09` |
| `PATCH /api/v1/merchant/legal/playbooks/:id` | `legal.sensitive.manage`（老板独占，写） | `title?, ruleText?, paramValue?, contractTypes?, enabled?` | 预置底线支持改 `enabled` / `paramValue` / `contractTypes`，自定义底线支持全字段编辑；不回溯历史审查记录 |
| `DELETE /api/v1/merchant/legal/playbooks/:id` | `legal.sensitive.manage`（老板独占，写） | `id` | 预置底线禁止删除（400）；自定义底线软删除 |
| `GET /api/v1/merchant/legal/disputes/:id` | `legal.contract.review` | `id: LegalDisputeCaseId` | PC 端客诉急救与研判详情弹窗数据源（店长限本门店，运营 403） |
| `PATCH /api/v1/merchant/legal/disputes/:id/resolve` | `legal.contract.review`（写） | `resolutionNote?` | 将 `status` 置为 `RESOLVED`，同步失效 908 驾驶舱快照缓存退出高危客诉雷达 |
| `POST /api/v1/wecom-sidebar/single-chat/complaint-first-aid` | `requireSidebarAuth`（全角色含运营，写） | `externalUserId`, `storeId?`, `scene`, `customerMessage`, `idempotencyKey?` | 返回 `{ forbiddenPhrases, safeScripts, evidenceTips, degraded, disclaimer, quotaRemaining }` |
| `POST /api/v1/wecom-sidebar/single-chat/complaint-escalate` | `requireSidebarAuth`（全角色含运营，写） | `externalUserId`, `storeId?`, `scene`, `customerMessage`, `firstAidPayload` | 10 分钟防重复上报，落库 `legal_dispute_cases` + 按门店写 946 紧急播报 + 失效 908 缓存，返回 `{ caseId, deduplicated }` |

### 2.2 配置变更

| 配置项 | 当前用途与来源 | 默认值/缺失行为 | 生效时机 |
| --- | --- | --- | --- |
| `catalog_pricing_meters`（新增 6 条 MCP 工具计价项，归档 4 条旧 `legal.*`） | `packages/billing/src/domain/catalog-seed-data.ts` + `0071` 迁移 + `catalog-pricing.seed.ts` | 新增 `mcp.pkulaw.search_laws`(1)、`search_cases`(2)、`search_admin_penalties`(1)、`mcp.qcc.search_company`(1)、`get_company_risk`(5)、`mcp.qcc.qcc_ipr`(3)；旧 4 条 `legal.*` 在存量库置为 `ARCHIVED`（不删历史流水）；管理端可在线调价 | 迁移 / Seed / 启动初始化 |
| `DEFAULT_SYSTEM_INTERNAL_CONNECTORS`（`toolsSnapshot[].meterKey`） | `packages/db/src/seeds/capability-connectors.seed.ts` | 6 个工具分别绑定上述 `meterKey`（严格区分 `rawToolName: 'qcc-ipr'` 与 `meterKey: 'mcp.qcc.qcc_ipr'`）；存量已有记录执行**增量回填**（仅当 `meterKey === null` 时按 `rawToolName` 补写，不覆盖管理员已配单价、状态或凭证） | Seed / 启动初始化 |
| `MAINTENANCE_JOB_NAMES.LEGAL_LEDGER_ALERT_SWEEP` | `apps/job-worker/src/worker-app.ts` 定时调度注册 | Cron `30 8 * * *`（`Asia/Shanghai`）；可通过环境变量 `LEGAL_LEDGER_SWEEP_CRON` 覆盖测试 | job-worker 启动 |

### 2.3 分模块详细设计

#### 2.3.1 全站统一按量计费收口（`packages/billing` + `packages/capability-hub` + `packages/core-domains/src/legal` + 三进程装配）

- **计价配置中心种子与存量归档**：从 `catalog-seed-data.ts` 的 `DEFAULT_PRICING_METERS` 删除 4 个旧 `legal.*` 固定价定义，新增 6 个 `mcp.pkulaw.*` / `mcp.qcc.*` `FLAT_UNIT` 计价项（`freeOnFailure: true`），同步更新 `catalog-pricing.test.ts` 长度断言（`17 -> 19`）；在 `0071` 迁移与 `apps/api/src/modules/catalog-pricing/catalog-pricing.seed.ts` 中显式将存量库里的旧 4 条 `legal.*` 置为 `ARCHIVED` 并失效缓存；在 `packages/db/src/seeds/capability-connectors.seed.ts` 增加存量增量回填（仅补齐 `meterKey === null` 的工具项，严格匹配 `rawToolName: 'qcc-ipr'` → `meterKey: 'mcp.qcc.qcc_ipr'`）。
- **`PlatformConnectorInvoker` 改造与全仓 4 处生产装配**：
  - 在 `PlatformConnectorInvokerDeps` 注入 `meteringService?: MeteringService`（仅单测沙箱允许省略），**强制全仓全部 4 处生产装配点必传 `meteringService`**：`apps/api/src/modules/legal/legal.module.ts`、`apps/job-worker/src/worker-app.ts`（2 处）、`apps/agent-worker/src/worker-app.ts`；
  - **彻底废弃并删除 `billingMode: 'SKIP_BY_PARENT' | 'INDEPENDENT'`**（从 `PlatformConnectorInvokeInput` 与 `PlatformInvokeInput` 移除，全仓清理 `'SKIP_BY_PARENT'` 传参）；
  - 调用时按 `rawToolName === input.toolName` 读取 `meterKey`：命中 24h 平台缓存时先 `estimateAndHold` 再 `settleCommit` 正常扣分（审计 `cacheHit = true, estimatedCostMicros = 0`）；未命中缓存时**先执行 `credentialVault.resolveRuntimeAuth` 检查凭证就绪**（未配凭证直接返回 `NOT_CONFIGURED`，不建 Hold），凭证就绪后再 `estimateAndHold` → 调用上游 → 写缓存 → `settleCommit`，并通过 `try/finally` 确保任何非 `commitIfHeld` 出口 100% 触发 `releaseHold`（0 扣分、零 Hold 泄漏）。
- **905 服务清理与 `LegalLlmPort` / `creditQuery` 装配**：
  - 删除 `packages/core-domains/src/legal/domain/cancel-billing.ts` 与 `packages/db/src/repositories/legal-trial-quota.repo.ts`；
  - `contract-review.service.ts`、`contract-diff.service.ts`、`marketing-audit.service.ts`、`counterparty-risk.service.ts` 全部改为**最前置只读积分预检**（`creditQuery.getAccountSnapshot`，`availablePoints < 1` 抛 `CREDIT_INSUFFICIENT`），并在 `apps/api/src/modules/legal/legal.module.ts`、`apps/job-worker/src/worker-app.ts`、`apps/agent-worker/src/worker-app.ts` 三处补齐 `creditQuery: CreditQueryPort` 注入；
  - 彻底移除 `contract-review.service.ts` 中 `followupUsedCount >= 5` 的拦截与 `counterparty-risk.service.ts` 中 `findRecentFreeCache` 免费重查跳过；
  - **`LegalLlmPort` 异常透传与 `chargedPoints` 回传**：扩展 `LegalLlmPort` 提供 `generateJsonWithUsage<T>(input): Promise<{ readonly data: T; readonly chargedPoints: number } | null>`（同时保留可选 `modelProfileKey`），对齐 `modelRuntime.chat.invoke` 真实返回结构读取 `res.meta?.chargedPoints ?? 0` 回写业务表 `charged_points`；在 `createLegalLlmAdapter` 的 `catch` 中对 `AppError` 计费/风控错误（`CREDIT_INSUFFICIENT` / `QUOTA_EXCEEDED` / `COMPLIANCE_BLOCKED`）**显式 `rethrow`**，仅对超时/网络/JSON 解析失败降级返回 `null`。

#### 2.3.2 合同履约台账与 15 套模板起草引擎（`packages/core-domains/src/legal`）

- **`contract-ledger.service.ts`**：
  - 4 种入账路径统一收敛至 `createLedger(ctx, input)`：
    - `REVIEW_905`：校验 905 记录归属与权限，从 `coreElements` 自动预填并检查 `sourceReviewId` 未重复转入；
    - `TEMPLATE_903`：从 `legal_template_drafts.variablesJson` 预填并回写 `linkedLedgerId`；
    - `UPLOAD_AI`：`extractFromFiles(ctx, input)` 复用 `document-parser.service.ts` 提取正文 → 最前置只读积分预检 → `LegalLlmPort` 抽取结构化合同要素与建议节点列表，返回给前端核对后再调 `createLedger`；
    - `MANUAL`：直接落库（0 积分）。
  - **状态实时视图与巡检同步推进**：
    - `computeLedgerStatus(ledger, nodes, todayCn)` 用于入账、编辑与消警时计算落库 `status`（`RENEWED`/`TERMINATED` 保持终态；无 `PENDING` 节点且 `expiryDate == null` → `PENDING_DATE`；存在 `PENDING` 节点且 `min(daysLeft) <= 30` → `EXPIRING_SOON`；其余 → `ACTIVE`）；
    - **列表筛选与摘要计数实时计算**：`GET /ledgers` 的 `expiringOnly=true`（`filter=expiring`）与顶部「即将到期（30 天内）」汇总计数统一按 `legal_ledger_nodes` 实时条件（`status = 'PENDING' AND due_date <= todayCn + 30d` 且台账 `status IN ('ACTIVE', 'EXPIRING_SOON')`）动态查询，彻底消除跨日零点至 08:30 巡检之间的状态滞后；
    - **巡检顺手推进**：`sweepSingleTenant` 命中临期节点时同步将原 `status = 'ACTIVE'` 的台账批量更新为 `EXPIRING_SOON`，保持存储状态与实时视角一致。
  - **续约不断链与 908 缓存失效**：`ContractLedgerService` 依赖注入 `redis: Redis`；在 `updateLedger`（标记 `RENEWED`/`TERMINATED`）、`resolveNode`（节点消警）后统一调用公共有界 helper `invalidateDashboardSnapshotCache(redis, tenantId)` 失效 908 驾驶舱快照缓存。`updateLedger` 标记 `RENEWED` 时支持传入 `renewedCopy` 参数，在同一 `TenantTx` 内将原台账及未处理节点全部消警并创建新台账（`renewedFromLedgerId = oldId`）。
  - **软删销毁原件**：将 `LegalAsyncJobPort.enqueueFilePurge` 与 `LegalFilePurgeJobPayload` 中的 `reviewId` 泛化为 `entityId: string`（向后兼容存量在途消息中的 `reviewId`，`jobId` 为 `legal_purge_${entityId}`）；`softDeleteLedger` 软删后若有 `sourceFileIds`，直接复用该队列异步物理销毁 COS 原件。
- **`template-registry.ts` & `template-draft.service.ts`**：
  - `template-registry.ts` 静态定义 PRD §8.2 全部 **5 大类 × 15 套模板**（每套含 `code`、`category`、`name`、`pitfallSummary`、`recommendedIndustries`、`fields[5..8]`、`baseClauses[]`、`mandatoryClauses[]`）。
  - **确定性法定硬红线校验纯函数 `validateTemplateHardRules(templateCode, vars)`（0 积分，前后端同源导出于 `packages/shared`）**：
    - 日期合法性：`endDate < startDate` 阻断；免租期天数 > 总租期天数阻断；
    - 劳动合同试用期（《劳动合同法》第 19 条）：合同期 `< 3 个月` 不得约定试用期；`3 个月 ~ < 1 年` 试用期 `≤ 1 个月`；`1 年 ~ < 3 年` 试用期 `≤ 2 个月`；`≥ 3 年` 试用期 `≤ 6 个月`，超标直接拦截报错；
    - 违约金比例 `> 30%` 返回强预警提示（允许确认但标红说明司法酌减风险）。
  - **双模式生成与微调导出**：
    - `STANDARD`：检查 Redis 日频控（30 份/日）→ 纯函数变量插值生成 `renderedClauses` → 落库 `legal_template_drafts`（0 积分）；
    - `AI_CUSTOM`：最前置只读积分预检 → 加载本企业生效 Playbook（匹配 `contractType` 或 `ALL`）→ 调用 `LegalLlmPort` 将立场、特殊需求与企业底线编织进条款并做数字/日期一致性校验 → 落库 `legal_template_drafts`（记录 `appliedPlaybookIds` 与 `customSummary`）；
    - 微调与 `.docx` 导出：`patchDraftClauses` 0 积分更新 `renderedClausesJson`；`exportDraftDocx` 复用 `docx-redline-exporter.service.ts` 中的 `buildMinimalDocxBuffer`（抽公共 helper `buildStructuredDocxBuffer`）生成含标题、编号条款、签字盖章栏与 `COPY-06` 免责声明的规范 `.docx`，经 `fileStorage.uploadTempExportAndSign` 返回短时签名 URL。

#### 2.3.3 企业法务底线（Playbook）与双端注入（`packages/core-domains/src/legal`）

- **`playbook.service.ts`**：
  - 8 条预置底线定义在 `packages/shared/src/legal-playbook.ts`（PRD §8.3 完整清单）。
  - 查询 `listPlaybooks(ctx)` 时自动将 8 条预置与 DB 中 `legal_playbook_rules` 合并（若租户尚无对应 `preset_code` 行，返回默认启停态与默认参数；老板首次修改某条预置时 UPSERT 落库），保证老租户零脚本迁移即可开箱即用。
  - 新增自定义底线强制要求 `legal.sensitive.manage`（老板独占），事务内校验 `count(preset_code IS NULL AND deleted_at IS NULL) < 12`（合计 ≤ 20 条）。
  - **双端注入与历史不可变（`BR-03`）**：
    - 905 `contract-review.service.ts` 在 `executeReviewPipeline` 读取 `playbookService.listActiveForContractType(ctx, contractType)` 注入审查 Prompt，命中企业底线的 `finding` 标记 `severity = 'REDLINE'`、`playbookRuleId` 与 `playbookRuleTitle`（固化快照在 `findings` JSONB 中，后续停用或修改底线绝不回溯改写历史记录）；
    - 903 `template-draft.service.ts` 在 `AI_CUSTOM` 模式同源调用 `listActiveForContractType` 注入起草 Prompt。

#### 2.3.4 927 企微侧边栏（340px）客诉一键急救与上报（`packages/core-domains/src/wecom`）

- 在 `packages/core-domains/src/wecom/domain/complaint-first-aid.ts` 沉淀 4 大客诉场景（`REFUND_DEMAND`、`THREAT_12315`、`QUALITY_DOUBT`、`SUSPECTED_FRAUD`）的本地确定性「绝对禁说雷区 + 2 条安全降火话术 + 取证清单」兜底库（零 I/O，100% 单元测试）。
- `WecomSidebarCopilotService` 新增两个方法（同步扩展 `packages/core-domains/src/wecom/ports.ts` 的 `WecomModelPort.generateComplaintFirstAid` 签名支持 `signal?: AbortSignal`，并在 `apps/api/src/app.ts` 实现适配器）：
  - `runSingleChatComplaintFirstAid(principal, traceId, input)`：校验好友归属 → 组装客户上下文 + 检索 976 退费售后政策 → 走 `executeSidebarAiWithZeroOverdraft(kind: 'COMPLAINT_AID')`（使用 `AbortController` 限时 8s 调 `modelPort.generateComplaintFirstAid(..., { signal })`，超时立即 `ac.abort()` 中止底层上游请求）→ **全部 `safeScripts` 强制经 `deps.complianceGuard.checkFields` / `rewriteFields` 过 980 合规闸门（改写仍不通过则由本地安全话术兜底替换）** → 扣次（`wecom_sidebar_ai_usage_monthly.complaint_aid_count + 1`）并 `settleAggregatedCommit`；超时或模型故障自动释冻并降级返回本地兜底库（`degraded: true`）。
  - `escalateSingleChatComplaint(principal, traceId, input)`：10 分钟 Redis 防重 → 落库 `legal_dispute_cases`（`status='OPEN'`, `sourceChannel='WECOM_SIDEBAR'`, 带客户可读昵称与归属门店）→ 按门店隔离写 946 `proactive_broadcast_items` → 调用 `invalidateDashboardSnapshotCache(redis, tenantId)` 失效 908 驾驶舱快照缓存。

#### 2.3.5 908 经营驾驶舱探针与 `sys_legal` 能力包扩展

- **908 驾驶舱**：
  - `dashboardAlertsRepository.probeAlerts` 新增 `includeLegalProbes: boolean` 与 `isOwner: boolean` 参数；`store_operator` 传 `includeLegalProbes = false` 物理不查表返回 0；店长仅查 `inArray(storeId, storeList)`（严禁 `isNull(storeId)`），老板在全店视角下包含总部级 `isNull(storeId)`。
  - `buildAlertItems` 新增 `LEGAL_CONTRACT_EXPIRING`（`COPY-05`，直达 `/legal?tab=ledger&filter=expiring`）与 `LEGAL_COMPLAINT_ESCALATED`（`COPY-15`，直达 `/legal?tab=ledger&disputeId=<latestId>`）。
  - `dashboard-snapshot.service.ts` 判定 `hasCriticalAlert` 时排除 `code === 'LEGAL_CONTRACT_EXPIRING'`，满足「不强制整屏切入救火态」要求；同时在 `packages/redis` 下抽离并导出公共有界缓存失效函数 `invalidateDashboardSnapshotCache(redis, tenantId)`（`SCAN MATCH ls:{tenantId}:dashboard:snap:* COUNT 100` + `UNLINK`，迭代上限 20 轮），供 `ContractLedgerService`、`LegalDisputeService`、`WecomSidebarCopilotService` 与 `apps/api` 统一复用（避免 `packages/*` 反向依赖 `apps/api`）。
- **`sys_legal` 能力包（`apps/agent-worker/src/system-packs/sys-legal.pack.ts`）**：
  - 新增 `legal_ledger_query`、`legal_template_recommend`、`legal_playbook_list` 3 个只读/引导工具（均强制校验 `legal.contract.review` 权限与店长门店隔离）；
  - 更新 `usageGuide` 并将 `legal` 数字员工默认提示词增量补充台账与模板引导说明（遵循 907 Zero-Overwrite，不覆盖商家自定义提示词）。

#### 2.3.6 商家端 UI 改造与 V4 视觉合规（`apps/web-merchant`）

- **`MerchantLegalPage.tsx`**：升级为 4 Tab（`contracts` / `ledger` / `marketing` / `rules`），URL 支持 `tab`、`subTab`、`filter`、`ledgerId`、`disputeId`；运营直访 `ledger` 或 `contracts` 时拦截渲染无权限提示 `COPY-14` 并引导回 `marketing`。
- **新增业务组件（严禁抽屉、严禁原生表单控件、全部基于 `@lingshu/ui` 原语）**：
  - `ContractLedgerTab.tsx`：轻分段切换「履约台账」/「15 套模板起草」；3 格白底微边框摘要条（等宽数字）；筛选栏（单店折叠门店筛）；台账表（主行可读合同名+相对方名，倒计时等宽胶囊，操作列 `sticky: 'right'`）；
  - `LedgerEntryModal.tsx` & `LedgerDetailModal.tsx`：居中 `Modal` 支持上传历史合同 AI 抽要素核对入账、手工补录、4 类节点管理（≤12）、标记已续约顺手建新档与即时消警；
  - `DisputeDetailModal.tsx`：带 `disputeId` 时自动打开的居中「客诉急救与研判详情 Modal」，支持「套用《客诉一次性调解和解协议》」与「标记已妥善处理」；
  - `TemplateLibraryPanel.tsx` & `TemplateDraftModal.tsx`：5 大类胶囊 + 3 列白底卡片网格（行业推荐置顶）；居中大弹窗 `Modal (size="lg", viewport="stable")` 左 42% 问答表单 + 右 58% 纸感实时高亮预览 + 法定红线行内校验 + AI 定制纯明亮科技蓝按钮（`bg-brand` + `Sparkles`）+ 生成后右侧行内微调与 0 分重导 + 一键入台账；
  - `LegalPlaybookPanel.tsx`：集成进 Tab 4「词库与法务底线」分段，展示 8 预置快捷开关与行内改参 + 自定义底线列表（`used / 20` 等宽计数，店长清晰只读态）；
  - `ContractReviewWorkspace.tsx`：顶栏新增「转入履约台账 / 已在台账 · 查看」，风险卡采纳后对老板显示「记住为公司底线」并展示「触发企业底线」语义标签；
  - `SingleChatCopilotView.tsx`：AI 帮回区扩展为 3 模式紧凑胶囊（`帮回` / `改写` / `客诉急救`），340px 视口展示浅红禁说雷区块 + 2 条安全降火话术「一键填入输入框」（`sendWecomChatMessage`，物理不自动代发）+ 取证要点 + 「一键上报老板并留档」。

### 2.4 供评审的代码设计（for review check）

本次变更涉及跨包数据库 Schema、全站 MCP 计费主链路、定时巡检幂等与多角色投递隔离、企微侧边栏超时降级及 908 驾驶舱探针，完整代码骨架、SQL DDL、不变量逻辑与 Review 检查点已拆出至同目录代码附录：

- **[CODE_DESIGN.md](CODE_DESIGN.md)**
  - §1 数据库 DDL（`0071_legal_ledger_templates_playbook.sql`）与 Drizzle Schema 骨架
  - §2 `PlatformConnectorInvoker` MCP 工具 `meterKey` 统一计费改造（含缓存命中扣分 vs 降级释冻）
  - §3 15 套模板 Registry、法定硬红线纯函数校验与双模式起草服务骨架
  - §4 每日 08:30 CST 履约节点幂等巡检与 946 按人/多门店隔离投递算法
  - §5 927 企微侧边栏「客诉急救」8s 超时降级与 10m 防重上报服务骨架
  - §6 908 经营驾驶舱 2 类法务探针（运营物理屏蔽 & 非救火态边界）

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
| --- | --- | --- | --- |
| **905 计费收口回归破坏既有测试或历史档案** | 905 历史审查/比对/背调记录无法回看，或老单测因引用 `legalTrialQuotaRepository` / `LEGAL_METER_KEYS` 报错 | 保留 `legal_contract_reviews` 等历史表字段不删列；全仓 `grep` 清理 `legalTrialQuota` / `LEGAL_METER_KEYS` 引用并同步更新 905 单测与集成测试 | 运行 `legal-domain.test.ts`、`legal-workbench.pg-redis.integration.test.ts` 与 `legal-idor-and-cancel.pg-redis.integration.test.ts` |
| **946 播报按人隔离漏过滤导致店长看到总部合同或运营收到敏感预警** | 多门店/角色越权泄露企业机密合同或高危客诉 | 投递路由收口为纯函数 `resolveLegalAlertRecipients(users, storeId)`，明确 `storeId === null` 仅 `tenant_owner`、`storeId !== null` 仅 `tenant_owner + 本门店 ACTIVE store_manager`、`store_operator` 恒为空 | 单元测试覆盖 3 角色 × 总部/本店/他店组合 + 真机 PG 集成测试 |
| **定时巡检多实例并发重复推送** | 同一节点同档位重复写入多条 946 播报轰炸老板 | BullMQ 调度单任务 + PG 条件原子更新 `WHERE id = $1 AND alert_dXX_sent_at IS NULL RETURNING id`，双重幂等兜底 | 连续执行 2 次巡检集成测试断言零重复写入 |
| **企微侧边栏模型超时或断网导致客诉现场白屏** | 一线员工无法及时应对 12315 客诉，可能发错自认话术 | 后端 8s `AbortController` 超时即释冻并返回本地确定性 `COMPLAINT_FALLBACK_MATRIX`；前端网络异常同样回退本地禁说雷区 | 超时降级单元测试 + 前端断网态组件测试 |
| **908 驾驶舱 60s 缓存导致消警后红灯延迟消失** | 用户标记已处理/已续约后切回驾驶舱仍看到红灯 | 在台账消警/标记已续约/客诉标记已处理/客诉上报成功后，主动按租户前缀失效 `ls:{tenantId}:dashboard:snap:*` | 真机 PG + Redis 集成测试验证消警后即时刷新消失 |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
| --- | --- | --- | --- |
| **数据库迁移 `0071`** | 向后兼容历史数据；仅 `DROP TABLE legal_trial_quotas` | 移除 `legal_trial_quotas` 与 4 个旧 `legal.*` 计价种子（历史 `credit_ledger` 流水保留只读） | 先执行 DB 迁移与 Seed（刷新 6 个 MCP 工具 `meterKey`），再发布 `job-worker` / `agent-worker` / `api`，最后发布 `web-merchant` / `web-admin` |
| **905 既有 `/api/v1/merchant/legal/*` 接口** | 响应结构向后兼容 | 取消 5 次追问免费计数与 24h 重查免费跳过；价格文案统一改为按实耗 | `api` 与 `web-merchant` 同批次发版 |
| **927 企微侧边栏** | 纯增量新增 2 个端点，既有 `brief` / `ai-assist` 协议零破坏 | 无 | `api` 先于 `web-merchant` 上线即可 |
| **908 驾驶舱快照 DTO** | `DashboardAlertCode` 增量追加 2 个枚举值，前端按统一 `DashboardAlertItemDto` 渲染 | 无 | `shared` + `api` 与 `web-merchant` 同步构建 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
| --- | --- | --- | --- | --- |
| **T1：共享契约、ID 与静态规则下沉** | `packages/shared`（D1, D5） | 修改：`ids.ts`、`legal.ts`、`dashboard.ts`、`jobs.ts`、`redis-keys.ts`、`wecom-sidebar.ts`；新增：`legal-ledger.ts`、`legal-playbook.ts`、`legal-template-rules.ts` | 无 | 导出全部台账/模板/底线/客诉急救 Zod Schema、8 条预置底线、法定硬红线校验纯函数与 2 个新驾驶舱告警码；`pnpm --filter @lingshu/shared typecheck` 通过 |
| **T2：数据库迁移 `0071` 与仓储层** | `packages/db`（D2） | 新增：`migrations/0071_legal_ledger_templates_playbook.sql`、`repositories/legal-ledger.repo.ts`、`repositories/legal-template-draft.repo.ts`、`repositories/legal-playbook.repo.ts`；修改：`schema/legal.ts`、`schema/wecom-sidebar.ts`、`repositories/legal-dispute-case.repo.ts`、`repositories/wecom-sidebar.repository.ts`（扩展 `kind: 'COMPLAINT_AID'`）、`repositories/dashboard-alerts.repository.ts`、`seeds/capability-connectors.seed.ts`（存量 `meterKey === null` 增量回填，严格匹配 `qcc-ipr`）、`index.ts`；删除：`repositories/legal-trial-quota.repo.ts` | T1 | 4 新表 + 扩展 `legal_dispute_cases` & `wecom_sidebar_ai_usage_monthly.complaint_aid_count` + 归档旧 4 条 `legal.*` 计价规则 + 删除 `legal_trial_quotas`；零物理外键、**全表全字段**中文 `COMMENT`、全 `createTenantScope`；`pnpm check:constraints`（SQL + T1/T2）全绿 |
| **T3：全站统一按量计费收口（905/903 + MCP + 三进程装配）** | `packages/billing`、`packages/capability-hub`、`packages/core-domains/src/legal`、`apps/api`、`apps/job-worker`、`apps/agent-worker`（D3） | 修改：`packages/billing/src/domain/catalog-seed-data.ts`、`packages/billing/src/domain/catalog-pricing.test.ts`（长度断言 `17 -> 19`）、`apps/api/src/modules/catalog-pricing/catalog-pricing.seed.ts`（存量旧 4 条 `legal.*` 归档+失效缓存）、`packages/capability-hub/src/services/platform-connector-invoker.service.ts`（前置凭证检查+`try/finally` 防 Hold 泄漏+删除 `billingMode`）、`packages/core-domains/src/legal/ports.ts`（删除 `billingMode`+扩展 `generateJsonWithUsage`）、`packages/core-domains/src/legal/adapters.ts`（`CREDIT_INSUFFICIENT` 显式 rethrow+回传 `chargedPoints`）、`contract-review.service.ts`、`contract-diff.service.ts`、`counterparty-risk.service.ts`、`marketing-audit.service.ts`、`apps/api/src/modules/legal/legal.module.ts`、`apps/job-worker/src/worker-app.ts`（2 处 `meteringService` + `creditQuery`）、`apps/agent-worker/src/worker-app.ts`（`meteringService` + `creditQuery`）；删除：`legal/domain/cancel-billing.ts` | T1, T2 | 移除 4 个旧打包 `legal.*` 与 `legal_trial_quotas`；全仓 4 处生产装配必注 `meteringService`、3 处必注 `creditQuery`；6 个 MCP 工具 `meterKey` 真实按量结算；通过 `AC-07` 真机 PG+Redis 集成测试（含**凭证未配置/上游超时 Hold 100% 释放无泄漏**与**存量库升级 `0071`+Seed 回归**） |
| **T4：台账、15 套模板引擎与 Playbook 服务** | `packages/core-domains/src/legal`（D1, D2） | 新增：`domain/template-registry.ts`、`domain/ledger-status.ts`、`domain/alert-recipient-router.ts`、`services/contract-ledger.service.ts`（注入 `redis` 复用 908 缓存失效 helper）、`services/template-draft.service.ts`、`services/playbook.service.ts`；修改：`services/docx-redline-exporter.service.ts`、`services/contract-review.service.ts`（注入 Playbook）、`ports.ts`（`enqueueFilePurge` 泛化 `entityId`）、`index.ts` | T2, T3 | 4 路径入账、`filter=expiring` 与摘要计数按节点实时计算、15 套模板双模式生成与 0 分微调 `.docx` 导出、Playbook 20 条上限与双端注入；通过单测与 `AC-02`/`AC-04`/`AC-05` 真机集成测试 |
| **T5：927 企微客诉急救、908 探针、定时巡检与 `sys_legal`** | `packages/core-domains/src/wecom`、`apps/api`、`apps/job-worker`、`apps/agent-worker`（D4, D5） | 新增：`wecom/domain/complaint-first-aid.ts`、`job-worker/src/handlers/legal-ledger-alert-sweep.handler.ts`（命中节点同步推进 `EXPIRING_SOON`）、公共 `invalidateDashboardSnapshotCache` helper；修改：`packages/core-domains/src/wecom/ports.ts`（`generateComplaintFirstAid` 含 `signal?: AbortSignal`）、`apps/api/src/app.ts`（`WecomModelPort` 适配器实现）、`wecom-sidebar-copilot.service.ts`（980 合规闸门+8s `AbortController`）、`wecom-sidebar.routes.ts`、`legal.module.ts`、`merchant-legal.routes.ts`、`dashboard-snapshot.service.ts`、`dashboard.constants.ts`、`job-worker/src/handlers/legal-async.handlers.ts`（`entityId` 兼容 `reviewId`）、`worker-app.ts`、`sys-legal.pack.ts` | T3, T4 | 企微侧边栏客诉急救（过 980 合规闸门 + 8s `AbortSignal` 超时降级）+ 10m 防重上报；每日 08:30 CST 幂等巡检 + 按人隔离 946 投递；908 2 探针 + `sys_legal` +3 工具；通过 `AC-01`/`AC-03`/`AC-06`/`AC-08` 真机集成测试 |
| **T6：商家端 `/legal` 4 Tab 与 927 侧边栏 UI** | `apps/web-merchant`、`packages/ui`（UI-01~04） | 修改：`apps/web-merchant/src/pages/legal/MerchantLegalPage.tsx`、`ContractReviewWorkspace.tsx`、`ContractsWorkbenchTab.tsx`、`legal-api.ts`、`SingleChatCopilotView.tsx`、`wecom-sidebar.api.ts`；新增（均位于 `apps/web-merchant/src/pages/legal/` 与侧边栏既有目录）：`ContractLedgerTab.tsx`、`LedgerEntryModal.tsx`、`LedgerDetailModal.tsx`、`DisputeDetailModal.tsx`、`TemplateLibraryPanel.tsx`、`TemplateDraftModal.tsx`、`LegalPlaybookPanel.tsx`、`SidebarComplaintFirstAidPanel.tsx` | T5 | 严格遵循 `lingshu-ui-ux` 与 `lingshu-design-v4.html`（零紫色、零原生控件、零抽屉、纯蓝 AI 按钮、无裸 ID）；通过前端单测与 340px 视口测试 |
| **T7：全量门禁、真机验证与离线 UI 逐行审计** | 全仓收口 | 执行 `pnpm check:constraints`、真机 PG+Redis 集成测试（验证零脏数据残留）、`web-design-guidelines` 离线逐行审计（直读 `.agents/skills/web-design-guidelines/references/command.md` 输出 `file:line` 报告并清零 P0/P1） | T6 | `AC-01` ~ `AC-08` 全部绿灯，零 P0/P1 缺陷 |
