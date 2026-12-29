# AI 法务官深度重构与中小企业法务合规工作台（一期）技术方案

> Feature：905 | 有效需求来源：[PRD.md](../spec/PRD.md)（v3.1）& [交互原型](../spec/prototype/index.html) | Profile：standard | 模板：[TECH_DESIGN.tmpl.md](../../_templates/TECH_DESIGN.tmpl.md) | 代码基线：`main` @ `23ca70bd` | 状态：修订版 v1.1（已响应设计评审并确认 `jszip`/`diff` 依赖）

[返回需求简报](../BRIEF.md) · [产品需求规格](../spec/PRD.md) · [供评审代码设计附录](CODE_DESIGN.md) · [审阅版 HTML](TECH_DESIGN.html)

---

## 需求依据与验收

- **有效需求真源**：[PRD.md](../spec/PRD.md)（v3.1 全闭环精修版）与 [spec/prototype/index.html](../spec/prototype/index.html)（12 业务态 + 6 居中弹窗静态原型）。
- **验收标准索引**：完整覆盖 PRD 第 9 节 `AC-01` ~ `AC-10`（含 `FR-01` ~ `FR-15`、`FR-C01` ~ `FR-C03`、`UI-01` ~ `UI-04`、`BR-01` ~ `BR-10`、`NFR-01` ~ `NFR-05`）。
- **分期红线**：本方案严格收口 905 一期闭环；合同台账到期主动预警、15 套模板问答起草、企业法务底线记忆（Playbook）与 927 企微侧边栏客诉直通归属二期 [903](../../903-legal-ledger-templates-and-proactive-alerts/BRIEF.md)，仅在 905 提前落库可人工修正的结构化 `core_elements` JSONB 以平滑衔接。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **MVP 复用优先，绝不造平行轮子**：
   - **平台内置连接器（`SYSTEM_INTERNAL`）**：直接复用既有 `connectors` / `connector_credentials` / `connector_invocation_audits` 表与 `packages/capability-hub` 的 `ResilienceExecutor` / `callMcpTool` / `executeHttpBridgeTool` / `createSsrfSafeFetch` / 凭证加解密体系，仅扩展 `visibility` 与审计观测列、新增轻量服务端通道 `PlatformConnectorInvoker`，不另起炉灶。
   - **计费与配额**：复用 `packages/billing` 的 `FLAT_UNIT` + `createMeteringService`（`estimateAndHold` / `settleCommit` / `settleAggregatedCommit` / `releaseHold`），补齐 `legal_trial_quotas` 一次性生命周期体验表与「运行中取消按折后阶段实耗结算」机制。
   - **异步队列与通知**：复用 `apps/job-worker` 既有 `JOB_QUEUES.ASYNC_WORKLOAD` 队列，扩展 `legal.contract_review`、`legal.contract_diff`、`legal.file_purge` 三个处理器；离页完成通知复用 `proactive_broadcast_items`。
   - **合规底座**：复用 980 `createComplianceGuardService`（DFA 词库初筛与 0 积分复检）和 `createComplianceMerchantService`（原子高危短词批量反哺），以及 906 官方合规知识库（`OFFICIAL_KB_IDS.COMPLIANCE_REDLINES`）作为北大法宝不可用时的降级真源。
2. **数据与安全硬约束**：
   - **四重多租户隔离**：所有新表强制 `tenant_id` + `FORCE ROW LEVEL SECURITY`，零物理外键（逻辑外键全建 `(tenant_id, ...)` 复合索引），所有表与字段带中文 `COMMENT`；仓储方法强制显式传入 `tenantId: TenantId` 并使用 `createTenantScope(tx, tenantId)`，过 `pnpm check:constraints`（T1/T2）。
   - **绝对无状态**：任务进度、24h 上游缓存、熔断状态、快扫日频限流全部外置 PG / Redis / COS，进程内存零状态；导出 `.docx` 全程内存流式生成后直传 COS 签名下载，零容器磁盘残留。
   - **零幻觉防残句**：LLM 输出采用「白话解释 `explanation`」与「法源引用键 `citationKeys`」结构化分离，后端与北大法宝现行有效核验集取交集过滤，未命中强制法条自动标注「实务谈判建议」。
3. **专业、轻盈、有科技感的 V4 UI 体验原则**：
   - 严格对齐 [`docs/design/lingshu-design-v4.html`](../../../docs/design/lingshu-design-v4.html)、[`packages/ui/src/tokens.css`](../../../packages/ui/src/tokens.css) 与 `.agents/skills/lingshu-ui-ux/SKILL.md`：以「白底画布 + `1px hairline` 冷调细线 + 明亮科技蓝 `#0073EB`/`#0085FF` + 青绿微光 `#00D6B9`」塑造**轻盈通透、秩序严谨、有科技呼吸感**的法务专业工作台；**彻底零紫色、全站 AI 按钮纯明亮科技蓝（禁蓝青渐变）、单层聚焦环、零抽屉（`Drawer`）、零叠层弹窗、零原生表单控件、业务层零颜色/圆角/阴影类（U1–U8 全绿）**。
   - 新增法务专用视觉层封装在 `packages/ui/src/legal-stage.css` 与 `@lingshu/ui` 组件并全量登记画廊（U5）；交付前强制执行 `web-design-guidelines` 离线逐行审计（0 P0/P1）。

### 1.2 整体架构

```mermaid
flowchart TB
  subgraph Client["前端与交互层（严格复用 @lingshu/ui · 零原生控件）"]
    WM["商家端 /legal（3 Tab 工作台）<br/>合同档案 · 3s快扫 · Redline审阅 · 防篡改 · 背调 · 营销留痕 · 词库"]
    W931["931 ViralStoryboardModal / 934 GeoVariantReviewPane<br/>原弹窗内联步进切换（零叠层弹窗）"]
    WWB["总管家工作台 A2UI<br/>3 张业务卡 + 4 类句内法源泡泡 + 轻快选表单"]
    WA["管理端 /connectors<br/>SYSTEM_INTERNAL 筛选 + 近7天成本/缓存观测 + 熔断"]
  end

  subgraph Edge["接入层（三域物理隔离 · RBAC + TenantContext）"]
    API_M["apps/api: /api/v1/merchant/legal/*<br/>+ /compliance/* 只读放行"]
    API_A["apps/api: /api/v1/admin/connectors/*<br/>+ 7d 指标聚合"]
    AW["apps/agent-worker: sys_legal 能力包<br/>AI 法务官 6 段提示词 + 8 大实战技能"]
  end

  subgraph Domain["核心业务域（packages/core-domains/src/legal/）"]
    LS_C["ContractReviewService<br/>3s快扫 · 章节切片 · 纸面外防坑 · Redline · 追问"]
    LS_D["ContractDiffService<br/>版式去噪 · 条款对齐 · 语义定级"]
    LS_M["MarketingAuditService<br/>980 DFA + 多图OCR + 法条罚单 + 原子词反哺"]
    LS_X["DocxRedlineExporter<br/>OOXML 原位修订/净稿 + 签前3步自查 + 律师交底包"]
    LS_A["LegalAuthorityService<br/>北大法宝适配 · 正文/法源分离 · 白名单核验 · 906降级"]
    LS_Q["CounterpartyRiskService<br/>企查查适配 · 防小微误杀 · 简称候选 · 按需商标3维核验"]
    PORT["PlatformConnectorInvokerPort<br/>（core-domains 六边形出站端口，零反向依赖）"]
  end

  subgraph Infra["平台底座与异步执行"]
    PCI["packages/capability-hub<br/>PlatformConnectorInvoker（复用ResilienceExecutor·24h缓存·SSRF·审计）"]
    JW["apps/job-worker（async_workload）<br/>合同深审 · 防篡改 · COS物理销毁"]
    BIL["packages/billing & MeteringService<br/>985 预检/冻结/聚合分阶段实耗结算 + TRIAL 生命周期配额"]
    DB[("PostgreSQL 16 (RLS)<br/>6 张法务新表 + connectors.visibility + 审计观测列")]
    RD[("Redis 7<br/>24h缓存 · 熔断滑窗 · 日频限流 · 解析缓存")]
    COS[("腾讯云 COS<br/>私有合同原件 & 短期签名导出")]
  end

  WM & W931 --> API_M
  WWB --> AW
  WA --> API_A
  API_M & AW --> LS_C & LS_D & LS_M & LS_Q & LS_A
  API_M --> LS_X
  LS_C & LS_D --> JW
  JW --> LS_A & LS_Q & BIL & COS
  LS_A & LS_Q --> PORT
  API_M & AW & JW -. 顶层装配注入实现 .-> PCI
  PCI -. 实现端口 .-> PORT
  PCI --> RD & DB
  LS_C & LS_D & LS_M & LS_Q --> DB & RD & BIL
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
| --- | --- | --- | --- | --- |
| D1：`SYSTEM_INTERNAL` 连接器扩展与解耦 | 在既有 `connectors` 表新增 `visibility` 列、在 `connector_invocation_audits` 增补 `cache_hit` / `estimated_cost_micros` 列，在 `capability-hub` 新增 `PlatformConnectorInvoker`（复用既有 `ResilienceExecutor` + MCP/HTTP 适配器），并在 `core-domains/src/legal/ports.ts` 定义 `PlatformConnectorInvokerPort` 由顶层应用装配注入，彻底规避 `core-domains ↔ capability-hub` 循环依赖。 | 备选：独立新建付费数据源表与调用框架。复用方案减少 60% 重复代码，管理端无缝纳管。 | 已与 PRD FR-01 及评审 P0-2/P0-3 对齐 | §2.3.1 |
| D2：取消任务的折后阶段实耗计费 | 在 `legal_contract_reviews` 落库 `held_points`（真实折后预冻结积分）与 `qcc_stage_points`（同折扣率锁定的企查查阶段上限，≤ `held_points`），维护单调递增 `billing_stage`（`NONE → QCC_DONE → REVIEW_STARTED`）；排队中取消调 `releaseHold(ctx, { holdId, failureReason, forceCancel: true })` 100% 释放；进入执行后取消统一走 `settleAggregatedCommit` 按真实折后上限结算并退还差额（绝不击穿套餐折扣上限），`TRIAL` 进入执行后取消不回滚。 | 备选：取消一律全退（易被白嫖企查查与 LLM 成本）或一律全扣（排队取消体验差）。需在 Worker 每阶段前加行锁原子检查 `cancel_requested_at`。 | 已与 PRD v3.1 BR-05 及评审 P0-1 对齐 | §2.1.2, §2.3.3 |
| D3：`.docx` 原件 OOXML 原位修订与新增依赖 | 引入轻量成熟库 `jszip`（内存解包/重打包 OOXML，零磁盘临时文件）与 `diff`（行/句级对齐，供防篡改与 Redline 定位），并在 `packages/core-domains/package.json` 复用仓内同版本 `mammoth`（`^1.13.1`）与 `pdfjs-dist`（`^6.5.438`）。原 `.docx` 优先原位注入 `<w:del>`/`<w:ins>`/`<w:comment>`，未匹配锚点安全降级至文末批注表。 | 备选：使用 `mammoth` 重建纯文本 Word（会彻底破坏原合同表格、编号与签字栏）。 | **已获用户确认新增 `jszip`、`diff` 依赖（2026-12-29）** | §2.3.4 |
| D4：正文与法源结构化分离防幻觉 | LLM 强制 JSON Schema 输出 `{ explanation, citationKeys }`，严禁正文内嵌 `[法:N]` 强耦合句式；后端仅保留与北大法宝 `EFFECTIVE` 核验集的交集，句末统一附带渲染泡泡；法定强制断言无有效法条时自动降级标注 `PRACTICE_SUGGESTION`。 | 备选：在 Markdown 正文里用正则删除未命中 `[法:N]`（极易留下“根据 ，该条款无效”等残句）。结构化分离彻底根治残句。 | 已与 PRD FR-02 对齐 | §2.3.2 |
| D5：法务页面专业轻盈科技感 UI 架构 | 遵循 V4 架构，在 `packages/ui/src/legal-stage.css`（零字面量色值，全用 `var(--color-*)`/`var(--ref-*)`）沉淀法务视觉层；扩展既有 `InlineSource` 支持 4 类法务溯源泡泡，新增 7 个 `@lingshu/ui` 语义与业务卡组件（全量登记画廊 U5）；升级原型中的重边框盒子与裸表格为 `Surface hairline` + `LightTable`/`DataTable` + `StepRail` + 渐进披露卡片。 | 备选：直接在 `apps/web-merchant` 照搬原型 HTML/CSS（违反门禁 U1–U5，且卡片视觉偏厚重）或另造平行引用气泡组件。下沉并复用 `@lingshu/ui` 一次建设，多端与工作台共享。 | 已与评审 P1-2/P2-1 对齐 | §2.3.5 |
| D6：931/934 原弹窗内联步进切换 | 复用 `ViralStoryboardModal` 既有 `view` 状态机（扩展为 `'edit' \| 'legal_audit' \| 'publish'`）与 `GeoVariantReviewPane` 既有内联面板替换模式（新增 `'legal_audit'` 子态），在同一个 `Modal size="xl" viewport="stable" scroll="pane"` 内完成体检与回填。 | 备选：点击「法务深度体检」再弹一个居中 `Modal`（违反零叠层弹窗红线）。内联步进零跳出、外壳高度锁定不抖动。 | 已与 PRD FR-C03 对齐 | §2.3.5 |
| D7：4 步进度条件短轮询（减法优化） | 异步审查与防篡改采用前端每 2 秒条件轮询 `GET /contracts/:id`（/ `GET /diffs/:id`）读取 `current_step` 与 `status`，达终态或离页立即停止，离页后由 `proactive_broadcast_items` 站内通知接棒。 | 备选：新增专用 SSE 接口与 Redis Pub/Sub 通道（增加长连接断线补帧与通道维护成本）。短轮询在 P95 ≤ 45s 场景下体验无损且架构更简洁。 | 已采纳评审 P2-2 简化建议 | §2.1.2, §2.1.3 |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

迁移文件：`packages/db/migrations/0070_legal_compliance_workbench.sql`（紧接最新 `0069`）；Schema 文件：`packages/db/src/schema/legal.ts` 与 `packages/db/src/schema/capability.ts`。
**铁律核对**：全表零 `FOREIGN KEY` / `REFERENCES`；逻辑外键全建 `(tenant_id, ...)` 索引；全表与全业务字段带中文 `COMMENT`；全部租户表开启 `ENABLE/FORCE ROW LEVEL SECURITY`。

```mermaid
erDiagram
  connectors {
    text id PK "连接器ID (conn_)"
    text owner_scope "PLATFORM/TENANT/USER"
    text auth_scope "NONE/PLATFORM_SHARED/..."
    varchar visibility "新增：MARKETPLACE/SYSTEM_INTERNAL"
    text status "ACTIVE/DISABLED/SUSPENDED_BY_PLATFORM"
  }

  connector_invocation_audits {
    text id PK "审计ID (cia_)"
    text connector_id "连接器ID（逻辑关联）"
    text status "SUCCESS/FAILED/TIMEOUT/CIRCUIT_OPEN/..."
    boolean cache_hit "新增：是否命中24h平台缓存"
    integer estimated_cost_micros "新增：预估上游采购成本(微元)"
    timestamptz created_at "调用时间"
  }

  legal_contract_reviews {
    text id PK "合同审查ID (lcr_)"
    text tenant_id "租户ID（RLS隔离）"
    text store_id "归属门店ID（可空=总部）"
    text created_by "发起人userId"
    varchar source_channel "LEGAL_PAGE/WORKBENCH"
    varchar file_format "DOCX/PDF/IMAGE_SET"
    jsonb source_file_ids "COS原件FileId列表（含顺序/旋转）"
    varchar title "合同名称"
    varchar contract_type "合同类型枚举"
    varchar my_party_role "我方立场/主体名"
    varchar counterparty_name "签约相对方名称"
    varchar strictness "BALANCED/STRICT"
    varchar status "QUICK_SCANNED/QUEUED/RUNNING/AWAITING_COUNTERPARTY_CONFIRM/COMPLETED/FAILED/CANCELLED"
    integer current_step "当前进度步(1~4，供2s条件轮询StepRail)"
    varchar deal_status "REVIEWED/NEGOTIATING/FINALIZED"
    varchar billing_stage "NONE/QCC_DONE/REVIEW_STARTED"
    text billing_hold_id "985预冻结HoldId"
    integer held_points "预冻结时的真实折后积分（取消实耗结算上限）"
    integer qcc_stage_points "同折扣率锁定的企查查阶段实耗上限(≤held_points)"
    integer charged_points "实际结算积分"
    boolean is_trial_free "是否消耗TRIAL免费体验"
    boolean authority_degraded "北大法宝是否降级906"
    text company_check_id "关联背调ID (lcc_)"
    jsonb counterparty_candidates "简称未命中时企查查前3候选企业"
    timestamptz awaiting_confirm_until "暂挂确认截止时间(默认30min后自动释放)"
    jsonb core_elements "可修正6项核心交易要素（衔903）"
    jsonb off_paper_pitfalls "纸面外3类防坑检出"
    jsonb clauses "解析后的结构化条款列表"
    jsonb findings "风险批注+采纳状态+微调文本+追问记录"
    jsonb citations "经白名单核验的法源数组"
    integer followup_used_count "已用单条追问次数（上限5）"
    integer retry_company_count "名称未命中免费重试次数（上限1）"
    timestamptz cancel_requested_at "用户请求取消时间"
    timestamptz deleted_at "软删除时间（同步物理销毁COS）"
  }

  legal_contract_diffs {
    text id PK "防篡改比对ID (lcd_)"
    text tenant_id "租户ID（RLS隔离）"
    text store_id "归属门店ID"
    text created_by "发起人userId"
    text v1_source_review_id "预置来源审查ID（可空）"
    varchar v1_source_mode "UPLOAD/CLEAN_SNAPSHOT/ORIGINAL"
    jsonb v1_file_ids "基准稿V1文件ID"
    jsonb v1_text_snapshot "V1提取文本快照（原件销毁后比对仍可完整查阅）"
    jsonb v2_file_ids "待签稿V2文件ID"
    varchar status "QUEUED/RUNNING/COMPLETED/FAILED"
    boolean is_substantively_same "是否实质完全一致"
    integer high_risk_count "高危实质篡改数"
    jsonb diff_items "结构化条款差异与影响解读"
    text billing_hold_id "985预冻结HoldId"
    timestamptz deleted_at "软删除时间"
  }

  legal_company_checks {
    text id PK "合作方背调ID (lcc_)"
    text tenant_id "租户ID（RLS隔离）"
    text store_id "归属门店ID"
    text created_by "发起人userId"
    varchar company_name "企业全称"
    varchar credit_code "统一社会信用代码"
    boolean is_natural_person "是否自然人（跳过企查查）"
    varchar risk_level "RED/YELLOW/GREEN/UNVERIFIED"
    boolean trademark_checked "是否触发加盟商标3维核验"
    jsonb trademark_summary "商标状态/类别/权利人一致核验"
    jsonb risk_snapshot "工商+司法风险摘要"
    jsonb suggested_terms "建议付款与账期底线"
    timestamptz checked_at "核验时间"
    timestamptz cache_free_until "同租户24h免费回看截止时间"
    timestamptz deleted_at "软删除时间"
  }

  legal_marketing_audits {
    text id PK "营销深审留痕ID (lma_)"
    text tenant_id "租户ID（RLS隔离）"
    text created_by "送审人userId"
    varchar source_channel "LEGAL_PAGE/VIRAL/GEO/WORKBENCH"
    text source_ref_id "来源业务草稿ID"
    varchar platform "DOUYIN/XHS/MEITUAN/WECHAT/OFFLINE"
    text input_text "送审文案/活动规则"
    jsonb image_file_ids "最多5张海报菜单FileId"
    varchar verdict "PASS/WARN/BLOCK"
    jsonb dfa_hits "980 DFA初筛命中"
    jsonb semantic_findings "AI语义违规与高亮区间"
    jsonb rewrites "safe稳妥版与engaging种草版"
    text promo_rules "配套合规活动细则"
    jsonb extracted_atomic_words "AI提炼原子高危短词"
    jsonb pushed_words "已反哺980的词条记录"
    jsonb citations "核验后的法条与真实市监罚单"
    timestamptz deleted_at "软删除时间"
  }

  legal_dispute_cases {
    text id PK "研判与文书档案ID (ldc_)"
    text tenant_id "租户ID（RLS隔离）"
    text created_by "发起人userId"
    varchar case_type "LABOR_DISMISS/LABOR_DAILY/COMPLAINT_12315/DEBT/IPR_LETTER"
    varchar city "门店所属省市"
    jsonb facts "快选补齐的关键事实"
    jsonb playbook_payload "定性/赔付区间/禁说雷区/安全话术/取证清单/文书草稿"
    jsonb citations "核验后的地方法规与类案"
    timestamptz deleted_at "软删除时间"
  }

  legal_trial_quotas {
    text id PK "体验配额ID (ltq_)"
    text tenant_id "租户ID（RLS隔离）"
    varchar meter_key "legal.contract_review等4项"
    integer max_count "生命周期上限（1/1/2/3）"
    integer used_count "已消耗次数（进入执行即计入）"
  }

  legal_contract_reviews }o--|| legal_company_checks : "company_check_id（逻辑关联）"
  legal_contract_diffs }o--o| legal_contract_reviews : "v1_source_review_id（逻辑关联）"
```

**关键索引与约束**：
- `connectors`：`idx_connectors_visibility_status (owner_scope, visibility, status)`；CHECK 约束确保 `visibility = 'SYSTEM_INTERNAL'` 时 `owner_scope = 'PLATFORM'` 且 `auth_scope IN ('NONE', 'PLATFORM_SHARED')`。
- `connector_invocation_audits`：在 `0070` 迁移增补 `cache_hit boolean NOT NULL DEFAULT false`、`estimated_cost_micros integer NOT NULL DEFAULT 0`（均带中文 `COMMENT`）与复合索引 `idx_cia_connector_created (connector_id, created_at DESC)`，支撑管理端近 7 天调用量、缓存命中率与上游成本统计。
- `legal_contract_reviews`：`idx_lcr_tenant_store_created (tenant_id, store_id, created_at DESC)`、`idx_lcr_tenant_creator (tenant_id, created_by, created_at DESC)`、`idx_lcr_awaiting_confirm (status, awaiting_confirm_until)`（支撑暂挂超时回收扫描）。
- `legal_company_checks`：`idx_lcc_tenant_company_checked (tenant_id, company_name, checked_at DESC)`（支撑同租户 24h 免费回看判定）。
- `legal_marketing_audits`：`idx_lma_tenant_created (tenant_id, created_at DESC)`、`idx_lma_tenant_source (tenant_id, source_channel, source_ref_id)`。
- `legal_trial_quotas`：部分/唯一索引 `uq_ltq_tenant_meter (tenant_id, meter_key)`。
- **Branded ID 扩展**（`packages/shared/src/ids.ts`）：新增 `LegalContractReviewId ('lcr_')`、`LegalContractDiffId ('lcd_')`、`LegalCompanyCheckId ('lcc_')`、`LegalMarketingAuditId ('lma_')`、`LegalDisputeCaseId ('ldc_')`。
- **Redis Key 规范**（`packages/shared/src/tenant.ts`）：
  - 平台级 24h 上游缓存：`ls:sys:legal_conn_cache:{slug}:{tool}:{sha256(normalizedArgs)}`
  - 平台连接器熔断键：直接复用既有 `RedisKeys.capabilityCircuitBreaker(PLATFORM_TENANT_ID, connectorId)`（由 `ResilienceExecutor` 统一管理 `${cbKey}:open`）
  - 快扫日频防刷计数：`ls:{tenantId}:legal:quick_scan_daily:{YYYYMMDD}`（TTL 48h，`TRIAL` ≤ 5 次/日、付费版 ≤ 30 次/日）
  - 合同解析原文缓存：`ls:{tenantId}:legal:parsed_doc:{reviewId}`（TTL 24h，删除记录时同步 `DEL`）。

#### 2.1.2 数据流设计

**核心主链路 1：合同 3 秒快扫 → 异步双核深审 → 阶段实耗取消结算**

```mermaid
sequenceDiagram
  autonumber
  participant U as 商家前端 (/legal)
  participant API as apps/api (LegalModule)
  participant BIL as MeteringService (985)
  participant RD as Redis 7
  participant JW as apps/job-worker (async_workload)
  participant QCC as CounterpartyRiskService (企查查)
  participant PKU as LegalAuthorityService (北大法宝)

  U->>API: POST /contracts/quick-scan (COS fileIds, 0积分)
  API->>RD: INCR quick_scan_daily (TRIAL≤5 / Paid≤30)
  API->>API: 解析文本/Vision OCR + 轻量抽取主体/空白项/缺附件 (禁调付费MCP)
  API-->>U: 返回 reviewId(QUICK_SCANNED) + 拍照质量/主体候选/默认清单

  U->>API: POST /contracts/:id/start-review (立场/门店/严格度/勾选清单)
  API->>BIL: 最前置只读预检 (TRIAL一次性配额 或 余额≥折后积分)
  alt 余额不足 / 体验耗尽
    API-->>U: 402 COPY-10 原位拦截 (0耗时 0扣费)
  else 预检通过
    API->>BIL: estimateAndHold(legal.contract_review) 记录 held_points 与 qcc_stage_points
    API->>JW: 入队 legal.contract_review (status=QUEUED, current_step=1)
    API-->>U: 202 { reviewId, jobId }
  end

  JW->>JW: 阶段1 启动前加行锁检 cancel_requested_at → 转 RUNNING (current_step=1)
  Note over U,API: 前端每 2s 条件轮询 GET /contracts/:id 读取 current_step 与 status（达终态或离页即停）
  alt 勾选背调且非自然人
    JW->>QCC: 核验相对方 (+ 加盟场景按需 qcc-ipr)
    alt 简称未命中且有候选企业
      JW->>JW: 暂挂 AWAITING_COUNTERPARTY_CONFIRM + 写 counterparty_candidates + 30min 截止时间
      Note over U,API: 用户通过 POST /contracts/:id/confirm-counterparty 3选1续跑；超30min自动取消释放
    else 命中或降级
      JW->>JW: 落库 company_check_id + billing_stage = QCC_DONE + current_step=2
    end
  end
  JW->>JW: 阶段2 启动前加行锁复检 cancel_requested_at
  alt 用户已请求取消
    JW->>BIL: settleAggregatedCommit(ctx, { holdId, actualPoints: min(heldPoints, qccStagePoints), costCnyMicros, breakdown })
    JW->>JW: 标记 CANCELLED + 保留背调档案
  else 继续执行
    JW->>JW: 标记 billing_stage = REVIEW_STARTED + current_step=3
    JW->>JW: 超长合同(>12000字/>15页)章节切片并行审查 + 纸面外3项防坑
    JW->>PKU: 批量法规/类案核验 + 正文/法源结构化分离过滤 (current_step=4)
    JW->>BIL: settleCommit(ctx, { holdId, actualUsage: { unitCount: 1 } })
    JW->>JW: 落库 COMPLETED + 写入离页完成通知 (proactive_broadcast_items)
  end
```

**失败与异常恢复路径**：
- **系统异常/LLM 超时（`FAILED`）**：`JW` 在 `catch` 中调用 `meteringService.releaseHold(ctx, { holdId, failureReason: 'SYSTEM_ERROR' })`（`freeOnFailure: true` 100% 退还）并回滚 `TRIAL` 体验次数（`used_count - 1`）。
- **公司简称未命中与暂挂超时兜底**：阶段 2 调企查查返回候选列表（前 3 全称）时，任务暂挂为 `AWAITING_COUNTERPARTY_CONFIRM`（写入 `counterparty_candidates` 与 `awaiting_confirm_until = now() + 30min`，不重复扣费），前端弹出简称 3 选 1 卡片，用户经 `POST /contracts/:id/confirm-counterparty` 确认后直接续跑（限 1 次免费重试）；若超过 30 分钟仍未确认，由延迟任务/回收扫描自动转 `CANCELLED` 并按 `NONE` 阶段调用 `releaseHold(ctx, { holdId, failureReason: 'COUNTERPARTY_CONFIRM_TIMEOUT', forceCancel: true })` 释放预冻结 Hold（`TRIAL` 同步回滚），彻底杜绝 Hold 长期悬空。
- **上游 MCP 熔断/超时（>10s）**：`PlatformConnectorInvoker` 经 `ResilienceExecutor` 熔断写审计（状态 `'TIMEOUT'` / `'FAILED'` / `'CIRCUIT_OPEN'`）并触发 `degraded`，北大法宝无缝回退 906 官方合规库（`authorityDegraded = true`，前端展示 `COPY-07`），企查查返回 `UNVERIFIED`（前端展示 `COPY-08` 与「重试核验」按钮），主流程 100% 可用。

#### 2.1.3 接口设计

**商家端接口（`apps/api/src/modules/legal/merchant-legal.routes.ts`，前缀 `/api/v1/merchant/legal`）**

> **行级防越权（IDOR）铁律**：所有单记录读/写/导出/删除接口（含 `/contracts/:id*`、`/diffs/:id*`、`/company-checks/:id*`、`/cases/:caseId/export`）在业务逻辑执行前**强制调用** `packages/core-domains/src/legal/domain/access-guard.ts` 提供的统一守卫 `assertLegalRecordAccess(ctx, record, action: 'READ' | 'WRITE' | 'DELETE')`：`tenant_owner` 全租户放行；`store_manager` 校验 `record.storeId` 归属 `ctx.storeIds`（无归属门店仅本人可访问），且 `DELETE` 额外强制校验 `record.createdBy === ctx.userId`；未通过返回 403/404 严防跨店越权。

| 方法与路径 | 权限码 | 核心入参 / 出参 | 幂等与计费约束 |
| --- | --- | --- | --- |
| `GET /contracts` | `legal.contract.review` | `storeId?, dealStatus?, keyword?, page, pageSize` → 分页合同档案列表（店长自动收敛至本人/本门店） | 只读，含 `storeName` 人类可读名 |
| `POST /contracts/quick-scan` | `legal.contract.review` | `{ fileIds, fileFormat, pageMeta?: [{fileId, order, rotation}] }` → `{ reviewId, contractType, parties, photoIssues, preliminaryPitfalls, defaultChecklist, dailyQuotaRemaining }` | 0 积分；Redis 日频限流；严禁调付费 MCP |
| `POST /contracts/:id/start-review` | `legal.contract.review` | `{ myPartyRole, counterpartyName, isNaturalPerson, storeId?, strictness, enabledChecklist, customFocus?, enableCompanyCheck, idempotencyKey }` → `202 { reviewId, jobId }` | 最前置预检 + `idempotencyKey` 幂等 + 预冻结 `legal.contract_review`（落库 `held_points` / `qcc_stage_points`） |
| `GET /contracts/:id` | `legal.contract.review` | 返回完整审查详情（含 `currentStep`, `counterpartyCandidates`, `coreElements`, `offPaperPitfalls`, `clauses`, `findings`, `citations`, `companyCheck`, `followupRemaining`）；兼作 2s 条件轮询进度端点 | `assertLegalRecordAccess(READ)`；`RUNNING` 期间不返回 `companyCheck.riskSnapshot`（防结算前剧透） |
| `POST /contracts/:id/confirm-counterparty` | `legal.contract.review` | `{ companyName, creditCode?, isNaturalPerson? }` → `202 { reviewId, jobId }`（校验 `status === 'AWAITING_COUNTERPARTY_CONFIRM'` 且 `retry_company_count < 1`，更新相对方、递增计数并重新入队续跑） | `assertLegalRecordAccess(WRITE)`；0 重复扣费 |
| `POST /contracts/:id/cancel` | `legal.contract.review` | `{ idempotencyKey }` → `{ status: 'CANCELLED', settledPoints, refundedPoints, preservedCompanyCheckId? }` | `assertLegalRecordAccess(WRITE)`；排队取消调 `releaseHold` 0 扣分；运行中按 `billing_stage` 走 `settleAggregatedCommit` 实耗结算 |
| `PATCH /contracts/:id/elements` | `legal.contract.review` | `{ coreElements, dealStatus? }` → 更新后的核心要素 | `assertLegalRecordAccess(WRITE)`；0 积分，无缝衔接 903 台账 |
| `PATCH /contracts/:id/findings/:findingId` | `legal.contract.review` | `{ action: 'ACCEPT' \| 'UNDO' \| 'EDIT' \| 'IGNORE', editedText? }` 或批量 `POST /contracts/:id/findings/accept-redlines` | `assertLegalRecordAccess(WRITE)`；0 积分，实时落库 |
| `POST /contracts/:id/findings/:findingId/followup` | `legal.contract.review` | `{ question, quickPromptKey? }` → `{ candidateText, diffSummary, followupRemaining }`（再经 `EDIT` 应用） | `assertLegalRecordAccess(WRITE)`；免费上限 5 次（DB 持久化），失败不扣次 |
| `POST /contracts/:id/wechat-script` | `legal.contract.review` | `{ selectedFindingIds? }` → `{ scriptText }`（确定性模板拼装，0 LLM） | `assertLegalRecordAccess(READ)`；0 积分 |
| `POST /contracts/:id/export` | `legal.contract.review` | `{ format: 'DOCX_REDLINE' \| 'DOCX_CLEAN' \| 'REPORT_DOCX' \| 'LAWYER_PACK' }` → `{ downloadUrl, preSignChecklist, degradedAnchorsCount }` | `assertLegalRecordAccess(READ)`；0 积分，COS 短期签名 URL |
| `DELETE /contracts/:id` | `legal.contract.review` / `legal.sensitive.manage` | 软删 DB + 入队 `legal.file_purge` 异步物理销毁 COS 原件与 Redis 解析缓存；销毁前检查 `legal_contract_diffs` 活跃引用，避免破坏在途比对（已落库比对依赖 `v1_text_snapshot` 不受原件销毁影响） | `assertLegalRecordAccess(DELETE)`：老板可删全租户；店长仅可删本人发起的本门店记录 |
| `GET /diffs` & `POST /diffs` & `GET /diffs/:id` & `POST /diffs/:id/export` | `legal.contract.review` | 支持 `v1SourceReviewId + v1SourceMode ('CLEAN_SNAPSHOT' \| 'ORIGINAL')` 一键预置 V1（创建时同步固化 `v1_text_snapshot`）+ 上传 V2 | 单记录强制 `assertLegalRecordAccess`；计费 `legal.contract_diff`（15 积分），导出 0 积分 |
| `GET /company-checks` & `POST /company-checks` & `POST /company-checks/:id/refresh` | `legal.contract.review` | `{ companyName, creditCode?, enableTrademarkCheck?, forceRefresh?, idempotencyKey }` | 列表按门店过滤、单记录强制 `assertLegalRecordAccess`；同租户 24h 回看 0 积分；首次/强刷 `legal.company_risk_check`（10 积分） |
| `GET /marketing-audits` & `POST /marketing-audits` | `legal.marketing.audit` | `{ text, imageFileIds? (≤5), platform, sourceChannel, sourceRefId?, idempotencyKey }` | 文本+≤5图打包 1 次 `legal.marketing_audit`（5 积分） |
| `POST /marketing-audits/:id/dfa-recheck` | `legal.marketing.audit` | `{ editedText, platform }` → 980 DFA 实时校验结果 | 0 积分 |
| `POST /marketing-audits/:id/push-words` | `compliance.manage` | `{ words: string[] }` → 调用 `complianceMerchantService.batchCreateBlacklistEntries`（自动跳过已有词） | 0 积分，校验原子短词长度 ≤ 24 字 |
| `POST /cases/:caseId/export` | `legal.contract.review` / `legal.marketing.audit` | `{ format: 'DOCX_DRAFT' \| 'LAWYER_PACK' }` → 导出纠纷研判落袋文书（供 A2UI `DIRECT_API` 调用） | `assertLegalRecordAccess(READ)`；0 积分，校验 `caseId` 归属当前租户与角色权限 |

**既有接口增量变更**：
- `apps/api/src/modules/compliance/merchant-compliance.routes.ts`：由于 `POST /compliance/check` 与 `POST /compliance/rewrite` 现状已对 `['workspace.chat', 'content.generate']` 放行（`store_operator` 已具备），本次仅需将 `GET /compliance/entries` 与 `GET /compliance/whitelistable-words` 两个只读词库接口放行给 `hasAnyPermission(role, ['compliance.manage', 'legal.marketing.audit'])`，使运营角色可在 `/legal?tab=rules` 只读查看企业词库与试跑（写接口仍严格锁定 `compliance.manage`）。
- `apps/api/src/modules/capability/admin-capability.routes.ts`：`GET /connectors` 支持 `visibility` 筛选；`POST/PATCH /connectors` 支持 `visibility` 字段与校验；新增 `GET /connectors/:id/metrics?days=7` 聚合 `connector_invocation_audits`（基于新增 `cache_hit` 与 `estimated_cost_micros` 列）返回近 7 天调用量、缓存命中率、平均延迟、失败率与预估上游成本。

### 2.2 配置变更

| 配置项 | 当前用途与来源 | 默认值/缺失行为 | 生效时机 |
| --- | --- | --- | --- |
| `connectors` 预置记录 `pkulaw_mcp`、`qcc_mcp` | `packages/db/src/seeds/capability-connectors.seed.ts` 幂等种子（`visibility='SYSTEM_INTERNAL'`, `authScope='PLATFORM_SHARED'`） | 默认 `status='DISABLED'`；管理端配置加密凭证并测通后一键启用；未配置时自动触发优雅降级（`COPY-07`/`COPY-08`） | 种子初始化 / 管理端动态热更新 |
| `DEFAULT_PRICING_METERS` 新增 4 项 | `packages/billing/src/domain/catalog-seed-data.ts`（`legal.contract_review` 30、`legal.contract_diff` 15、`legal.company_risk_check` 10、`legal.marketing_audit` 5，均为 `FLAT_UNIT` + `freeOnFailure: true`） | 基准积分可由管理端 985 定价中心动态调整 | 种子初始化 / 计费缓存刷新 |
| `LEGAL_QUICK_SCAN_DAILY_LIMIT` | 模块常量（`TRIAL: 5`, `PAID: 30`），防止 0 积分快扫被刷 Vision OCR 成本 | 硬编码合理常量，无需新增配置中心 | 启动生效 |

### 2.3 分模块详细设计

#### 2.3.1 平台内置付费连接器底座（`packages/capability-hub`）

- **全路径可见性隔离**：在 `capabilityConnectorRepository` 的 `listVisibleInTenant` 及所有租户侧 `findById` / `findBySlug` 查询路径，以及 `apps/agent-worker/src/system-packs/sys-agent-ops.pack.ts`（`sys_connector_list`）与 `connector_load` 内置工具中，统一强制追加 `eq(connectors.visibility, 'MARKETPLACE')`，防止租户通过列表或已知 `connectorId` 越权探测 `SYSTEM_INTERNAL` 配置；同步在 `capabilityConnectorRepository` 新增 `findSystemInternalBySlugPlatform(tx: PlatformTx, slug)` 专供平台内部服务端通道使用。
- **六边形端口解耦（零循环依赖）**：因 `packages/capability-hub` 已依赖 `@lingshu/core-domains`，`packages/core-domains/src/legal/` 严禁反向 `import @lingshu/capability-hub`；统一在 `packages/core-domains/src/legal/ports.ts` 定义 `PlatformConnectorInvokerPort`（仅声明 `invoke<T>(input)` 契约），由顶层装配层（`apps/api`、`apps/job-worker`、`apps/agent-worker`）注入 `PlatformConnectorInvoker` 实例。
- **`PlatformConnectorInvoker`**：位于 `packages/capability-hub/src/services/platform-connector-invoker.service.ts`，实现 `PlatformConnectorInvokerPort`：
  1. **标准化缓存键**：对参数递归排序键名 + 去空白后计算 SHA-256，命中 `ls:sys:legal_conn_cache:{slug}:{tool}:{hash}` 直接返回，并写入 `connector_invocation_audits`（标记 `cacheHit: true`、`estimatedCostMicros: 0`、`durationMs`、`chargedPoints: 0`）。
  2. **复用既有 `ResilienceExecutor`**：直接注入并调用 `createResilienceExecutor(redis)`（传 `tenantId: PLATFORM_TENANT_ID, connectorId: connector.id, timeoutMs: 10_000`），与管理端熔断机制共用 `${RedisKeys.capabilityCircuitBreaker(PLATFORM_TENANT_ID, connector.id)}:open` 键，严禁另行手写熔断状态；审计错误态严格遵循 `CONNECTOR_AUDIT_STATUSES`（`'SUCCESS' | 'FAILED' | 'TIMEOUT' | 'CIRCUIT_OPEN'`）。
  3. **复用安全通道**：解密 `PLATFORM_SHARED` 凭证后，在数据库事务外经既有 `callMcpTool`（`MCP_STREAMABLE_HTTP`）或 `executeHttpBridgeTool`（`HTTP_BRIDGE` + `createSsrfSafeFetch`）调用。
  4. **防重复扣费**：支持 `billingMode: 'SKIP_BY_PARENT' | 'INDEPENDENT'`；合同深审等聚合业务传 `SKIP_BY_PARENT` 由父计费项统一扣分，仅落上游成本审计（`estimatedCostMicros`）。

#### 2.3.2 双核外部数据适配层（`packages/core-domains/src/legal/`）

1. **`LegalAuthorityService`（北大法宝 MCP 适配与零幻觉防残句引擎）**：
   - 封装 5 个内部方法：`searchLaws`、`getLawArticle`、`searchCases`、`searchAdminPenalties`、`verifyEffectiveLaws`。
   - **正文/法源分离校验器（`domain/citation-sanitizer.ts`，纯函数零 I/O）**：
     - 接收 LLM 结构化输出 `{ explanation, citationKeys, assertsStatutoryRule }` 与本次核验通过的 `verifiedRegistry: Map<string, VerifiedLegalCitation>`；
     - 剔除任何非法/已废止的 `citationKeys`（若 LLM 偶发在 `explanation` 中夹带裸 `[法:N]` 标记亦做正则清洗，绝不留残句）；
     - 若 `assertsStatutoryRule === true` 且过滤后 `verifiedCitations.length === 0`，自动标记 `evidenceLevel = 'PRACTICE_SUGGESTION'`。
   - **降级链路**：`PlatformConnectorInvoker` 返回 `DEGRADED` 时，自动调用 906 官方合规知识库（`OFFICIAL_KB_IDS.COMPLIANCE_REDLINES`）检索并返回 `authorityDegraded: true`。
2. **`CounterpartyRiskService`（企查查 MCP 适配与防误杀引擎）**：
   - **自然人判定（纯函数 `domain/entity-classifier.ts`）**：正则与启发式识别自然人姓名（2–4 字中文姓名、无企业后缀如公司/厂/店/中心/合作社/合伙企业等），直接跳过企查查并返回《自然人签约核对清单》（身份证原件核验 + 产权/授权证明核验）。
   - **防小微误杀组合评级（纯函数 `domain/company-risk-scorer.ts`）**：
     - `RED`：吊销/注销、严重违法失信、失信被执行人、限制高消费、大额被执行、近 1 年同类违约高频被告；
     - `YELLOW`：实缴 0 万 **且** 同时满足（成立不足 1 年 **或** 参保人数 0 **或** 存在经营异常/涉诉）的空壳组合特征，或股权冻结/质押、近半年频繁变更法人；**单独实缴为 0 的存续多年正常小微/个体户判 `GREEN`**。
   - **按需商标 3 维深核**：仅当 `contractType ∈ {'FRANCHISE', 'BRAND_LICENSE'}` 或 `enableTrademarkCheck === true` 时触发 `qcc-ipr`，核验：① 法律状态（核准注册 vs 申请中/驳回/无效）；② 核定类别与租户行业匹配度；③ 商标权利人与签约主体一致性（不一致自动注入“补充品牌方书面授权链”风险项）。

#### 2.3.3 AI 法务官（`legal`）重塑与 `sys_legal` 能力包

- **种子增量升级（遵循 907 Zero-Overwrite）**：
  - `packages/db/src/seeds/agent-presets.seed.ts`：升级 `legal` 为 6 段式生产提示词（角色定位 / 行业与门店城市感知 / 双核检索与正文法源分离原则 / 关键事实缺失先出 ≤3 题 `lingshu.basic` 快选表单 / 输出结构与移交 / 非执业律师免责红线），绑定 `systemPackBindings: [{ packCode: 'sys_legal', access: 'FULL', preload: true }, { packCode: 'sys_compliance', access: 'FULL', preload: true }, { packCode: 'sys_nav', access: 'FULL', preload: true }]`。
  - `packages/db/src/seeds/agent-skills.seed.ts`：扩展为 PRD §8.2(5) 定义的 8 大实战技能（`legal_contract_review`、`legal_contract_diff`、`legal_company_risk_check`、`legal_copy_audit`、`legal_safe_rewrite`、`legal_labor_advisor`、`legal_dispute_emergency`、`legal_debt_and_ipr_defense`）。
- **`sys_legal` 能力包（`apps/agent-worker/src/system-packs/sys-legal.pack.ts`）**：
  - **只读工具**：`legal_search_authority`（查法条/类案/罚单）、`legal_check_company`（调 `CounterpartyRiskService`，**严格走与 `/legal` 相同的最前置预检与 `legal.company_risk_check` 计费**，防对话流套利）、`legal_list_archives`（查历史合同/背调/研判档案）。
  - **受控产出工具**：`legal_start_contract_review`（与 `/legal` 同价计费并输出 `legal_contract_review_card`）、`legal_audit_marketing`（同价计费并自动落库留痕）、`legal_save_dispute_playbook`（落库 `legal_dispute_cases` 返回 `caseId` 并输出 `legal_dispute_playbook_card`）。
  - **权限硬拦截**：工具执行前按 `ctx.role` 校验 `legal.contract.review` / `legal.sensitive.manage`（例如 `store_manager` 调辞退测算或 `store_operator` 调合同/背调工具时直接返回结构化拒绝消息 `COPY-11`）。
  - **单轮外部 MCP 调用硬上限**：在 `AgentRunContext` 维度通过 Redis 计数限制单轮对话外部 MCP 调用 ≤ 6 次（`BR-02`）。

#### 2.3.4 文档解析、防篡改 Diff 与高保真双版 OOXML 导出

- **多格式解析与拍照质检（`packages/core-domains/src/legal/services/document-parser.service.ts`）**：
  - `.docx`：复用 `mammoth` 提取段落文本，同时保留段落索引映射（`paragraphIndex`）供 OOXML 原位锚定；
  - `.pdf`：复用 `pdfjs-dist` 提取文字层；若单页有效汉字 < 30（扫描件），自动转 Vision LLM OCR；
  - 多页合同拍照（≤20 张，单张 ≤10MB）：按用户调整后的 `order` 与 `rotation` 经 Vision LLM 并发（有界并发 `concurrency = 4`）识别，并输出每页清晰度评分与疑似漏页标记。
  - **纸面外 3 项防坑检出**：纯规则正则（连续下划线 `___` / 空括号 `（ ）` / “见附件X”引用核对 / 大写小写金额一致性）+ LLM 语义提取收款账户（账户名、开户行、账号）并与签约主体比对（签约方为企业法人时指向个人/异名触发红标；签约方为自然人时比对收款人与签约自然人姓名，防误报）。
- **OOXML 双版高保真导出（`packages/core-domains/src/legal/services/docx-redline-exporter.service.ts`）**：
  - **原件为 `.docx`**：用 `JSZip` 内存解包 `word/document.xml`，按 `clauseId` 对应的 `paragraphIndex` 与文本锚点定位 `<w:p>`：
    - `DOCX_REDLINE`（修订留痕版）：注入标准 OOXML `<w:del w:author="畅营家 AI 法务官">` 与 `<w:ins>` 修订节点，同时写入 `word/comments.xml` 关联风险理由与法规依据；
    - `DOCX_CLEAN`（采纳净稿版）：直接替换为采纳/微调后的干净文本，无批注杂痕；
    - 锚点匹配失败项 100% 归集至文末「补充修订汇总表」不丢失，并在接口返回 `degradedAnchorsCount`。
  - **原件为 `.pdf` / 图片**：使用内置轻量 OOXML 模板生成结构化对照 `.docx`。
  - **动态《签字盖章前 3 步防坑自查》**：纯函数 `buildPreSignChecklist(contractType, offPaperPitfalls, companyCheck)` 根据合同类型与检出结果生成 3 条必查实操项，固定附于导出确认弹窗与 Word 末尾，并追加 `COPY-06` 免责声明。

---

#### 2.3.5 专业 UI/UX 视觉与交互架构设计（轻盈 · 专业 · 科技感 · V4 校准）

> 本节严格对照 [`docs/design/lingshu-design-v4.html`](../../../docs/design/lingshu-design-v4.html)、[`packages/ui/src/tokens.css`](../../../packages/ui/src/tokens.css) 与 `.agents/skills/lingshu-ui-ux/SKILL.md`，将静态原型 [`spec/prototype/index.html`](../spec/prototype/index.html) 升维为**轻盈通透、秩序严谨、有科技呼吸感**的生产级前端体系。

##### 一、视觉美学基调与从原型到生产 V4 的 6 项质感升维

1. **轻盈通透的画布层次（去 ERP 盒子感）**：
   - 摒弃传统法务软件沉重的深灰边栏与多层实线嵌套；整页落在纯白画布（`bg-surface`）上，仅用 `1px hairline`（`#E1E9F3`）水平细线、字重差（`600` vs `400`）与 `16px / 24px` 留白建立清晰分组；局部仅对正在交互的审阅条款、选中卡片与预览区使用极淡冷蓝底（`bg-workspace` `#F5F9FE` / `bg-surface-selected` `#E5F4FF`）。
   - 升级原型中裸 HTML `<table>` 与厚重 `1px outline` 盒子为 `@lingshu/ui` 的 `LightTable` / `DataTable`（白底表头 + `sticky: 'right'` 永久固定操作列 + 行内纯蓝 `variant="text"` 轻操作按钮，零灰扑扑的方框堆砌）与 `Surface`（`--shadow-liquid-card` 极轻悬浮感）。
2. **克制的科技感点缀（零紫色 · 纯蓝主操作）**：
   - 严格使用 V4 明亮科技蓝（`--brand: #0073EB` / `--signal: #0085FF`）作为主行动与 AI 触发按钮唯一色相（`Button variant="ai"` 与 `variant="primary"` 同为纯明亮科技蓝 + `Sparkles` 14px 细描边图标，**严禁蓝青渐变按钮与任何紫粉系色值**）。
   - 科技感体现在微交互细节：**4 步异步审查采用 `@lingshu/ui` `StepRail`**（左侧 `1px hairline` 竖向引导轨 + 进行中节点轻呼吸蓝光 + 完成节点 `step-check` 200ms 弹性勾）；**左栏 Redline 原位实时生长**（点击采纳时 `200ms cubic-bezier(0.22, 1, 0.36, 1)` 平滑展开删除线与明亮科技蓝替换文本）；所有积分、金额、页码与日期强制 `font-mono tabular-nums` 等宽对齐。
3. **法务专业秩序感与认知减负（渐进披露）**：
   - 原型中每张风险卡同时裸铺 4 按钮 + 改写框 + 话术框 + 追问框，信息密度偏高。生产版采用**「核心判断常驻 + 次级协作原位展开」**：卡片默认清爽呈现「风险级别色点 + 简明结论 + 18px 句末法源泡泡 + 建议改写预览 + 精简 4 动作栏（`采纳修改` / `微调` / `追问这条` / `忽略`）」；高情商单句谈判话术以轻量可折叠条收纳，点击「追问这条」才在卡内平滑展开 2 个场景快问芯片 + 单层聚焦环自定义输入框，生成后呈现「原建议 vs 新建议」清晰对比确认防误覆盖。
4. **单层聚焦环 & 零抽屉 & 零叠层弹窗**：
   - 全站输入框、多行文本框与下拉选择器严格 `outline: none` 单层品牌蓝边框 + 3px 柔和微光；
   - 全站法务详情（企查查完整背调、法条/类案/罚单溯源、微信协商话术、双版导出+签前自查、原子词反哺 980）一律使用**居中单层 `Modal`**（`size="md" | "lg" | "xl"`，`viewport="stable"` 锁外壳高度），删除销毁与运行中取消结算使用 `AlertDialog`，**全链路零 `Drawer`、零弹窗套弹窗**。
5. **句内法源溯源双层体验（轻预览 + 深查证）**：
   - 悬停或聚焦 18px 轻量徽章（`[法:1]` / `[案:1]` / `[罚:1]` / `[企:1]`）先弹出 Radix `Popover`（展示法条名 + 「现行有效 ✓」绿标 + 首句摘要，不打断阅读），点击才打开居中 `Modal` 查看完整条文原文/裁判要旨/处罚决定。
6. **严禁裸 ID 与研发黑话**：
   - 合同档案列表、背调档案列表与营销留痕表一律以**人类可读名称**（合同名称、企业全称、归属门店名称、送审人姓名）为主展示，绝不裸露 `lcr_xxx` / `store_xxx` / 英文状态枚举。

##### 二、新增 `@lingshu/ui` 法务组件与专属样式层（过门禁 U4 / U5）

为确保 `apps/web-merchant` 业务代码 100% 仅写布局类（门禁 U4）且无硬编码色值（门禁 U1–U3），在 `packages/ui/src/` 新增 `legal-stage.css`（在 `tokens.css` 顶栏统一 `@import "./legal-stage.css"`；**因 `U1-hex` 仅豁免 `tokens.css`，`legal-stage.css` 严禁出现任何 `#hex`/`rgb()`/`hsl()` 字面量，全部通过 `var(--color-*)`、`var(--ref-*)` 或 `color-mix()` 表达**）。同时**直接扩展既有 `InlineSource`（`packages/ui/src/ai/inline-source.tsx`）而非另造平行气泡组件**，并沉淀 7 个法务语义与业务卡组件（全部登记 `apps/web-admin/src/gallery/registry.ts`）：

| 组件名（`@lingshu/ui`） | 归属文件 | 职责与视觉规范 | 画廊状态矩阵 |
| --- | --- | --- | --- |
| `InlineSource`（复用扩展） | `packages/ui/src/ai/inline-source.tsx`、`ai-markdown.tsx` | 扩展 `InlineCitationEntry['kind']` 支持 `'law' \| 'case' \| 'penalty' \| 'company'`（与既有 `'kb' \| 'web'` 统一），增补 `verifiedEffective?: boolean` 现行有效绿标；工作台对话流与 `/legal` 审阅台均直接复用 `<SourceScope inspect={...}>` + `<InlineSource>`，统一 Radix `Popover` 防抖与键盘无障碍行为 | 4 类法务泡泡 × 悬停预览 / 键盘聚焦 |
| `ContractRedlineClause` | `packages/ui/src/legal/contract-redline-clause.tsx` | 左栏合同条款渲染器：默认纯白干净排版；命中风险时左侧 `2px` 语义竖条 + 极淡高亮；采纳后原位渲染柔和删除线 + 科技蓝替换文；缺失条款渲染浅绿虚线插入块；支持双向滚动锚定微光提示 | 正常 / 高危选中 / Redline 已采纳 / 缺失条款插入 |
| `LegalFindingCard` | `packages/ui/src/legal/legal-finding-card.tsx` | 右栏风险批注与协同改稿卡：顶部红线必改/可谈筹码/缺失条款 `StatusBadge` + 证据等级弱标（「实务谈判建议」）；统一 4 动作栏（含 `追问这条` 快问芯片 + 自由输入 + 新旧对比确认）；忽略态柔和折叠 | 待决策 / 已采纳 / 行内微调 / 追问对比 / 已忽略 |
| `LegalElementStrip` | `packages/ui/src/legal/legal-element-strip.tsx` | 顶部可折叠 6 格核心交易要素速览条（标的额、租期/履行期、付款方式、违约金、管辖、到期日），等宽数字 + 点击原位行内编辑保存（0 积分），无缝衔接 903 | 展开态 / 折叠态 / 行内编辑态 |
| `OffPaperPitfallStrip` | `packages/ui/src/legal/off-paper-pitfall-strip.tsx` | 纸面外三大防坑紧凑警示条（空白待填项、缺失附件、收款私户/异名预警），仅当检出问题时出现，单行摘要 + 点击展开核对明细 | 检出私户高危 / 检出留白缺件 / 折叠明细 |
| `LegalContractReviewCard` | `packages/ui/src/ai/legal-contract-review-card.tsx` | 工作台 A2UI 业务卡，包裹 `<LiquidSurfaceFrame>` + `<LiquidActionButton>`，动作锁定 `INSPECT_NAV` / `DIRECT_API` / `AGENT_CONTINUE` | 4 态（skeleton/streaming/interactive/converged） |
| `LegalCompanyRiskCard` | `packages/ui/src/ai/legal-company-risk-card.tsx` | 合作方风控体检 A2UI 业务卡，红/黄/绿灯评级 + 按需商标 3 维核验摘要 + 建议账期，动作锁定 `LOCAL_UI` / `INSPECT_NAV` / `DIRECT_API` / `AGENT_CONTINUE` | 红灯 / 黄灯 / 绿灯 / 降级态 |
| `LegalDisputePlaybookCard` | `packages/ui/src/ai/legal-dispute-playbook-card.tsx` | 纠纷与用工实战研判 A2UI 业务卡，内建 `LOCAL_UI` Tab 切换（安全话术/取证清单/微信禁说雷区）+ `DIRECT_API` 导出文书与律师交底包 | 用工辞退 / 12315 客诉 / 催收律师函 |

##### 三、核心页面空间层级与多断点布局设计

1. **导航与页面壳层（`apps/web-merchant`）**：
   - 侧栏 `tools`（「经营工具」）分组末尾新增一级菜单「法务合规」（`/legal`，图标 `Scale` 18px 细描边，权限 `['legal.marketing.audit', 'legal.contract.review']`）；
   - `/settings/compliance` 路由保留并自动 `<Navigate to="/legal?tab=rules" replace />`，`MERCHANT_SETTINGS_ROUTES` 移除重复项；
   - 页面顶栏：`PageContainer` + 主标题「法务合规」+ `UnderlineTabs`（`合同审查与比对` / `营销合规留痕` / `词库与红线`，`store_operator` 自动隐藏首项并默认落入 `营销合规留痕`）。
2. **Tab 1「合同审查与比对」——4 个流畅阶段视图**：
   - **默认视图（合同档案列表）**：顶部 `SegmentedControl`（`合同深度审查 | 防篡改比对 | 合作方背调`）+ 紧凑虚线拖放上传条（单行 64px 轻盈高度，底附细灰隐私安心承诺 `COPY-13`，不占半屏）+ 全端同源 `LightTable` 合同档案表（状态筛选芯片 + 右侧固定操作列：`打开审阅` / `终版比对` / `删除销毁`）。首次无数据时切换为极简空态 + 3 张行业高频场景引导卡。
   - **3 秒快扫确认视图（居中阅读流 `max-w-3xl`）**：面包屑返列表 + 多页拍照紧凑缩略条（拖拽调序/旋转/标黄模糊页单页替换）+ 签约主体选择网格（直接点选「我是哪一方」，行内修改公司名，自然人自动置灰背调并展开身份证核对提示）+ 多店归属选择器（单店折叠）+ 严格度 `SegmentedControl` + 可点击勾选的默认审查清单芯片 + 最前置余额不足原位 `InlineCallout` 拦截态 + 纯明亮科技蓝主按钮 `开始深度审查（预计 30 积分）`。
   - **异步 4 步进度态（居中呼吸卡片 `max-w-xl`）**：顶部温和科技蓝脉动状态标 + `StepRail` 竖向 4 步轨（结算完成前严格不剧透企查查风险明细）+ 底部双轻动作：「先去处理其他工作（完成后通知我）」与「终止审查」（唤起 `AlertDialog` 明确告知按已消耗阶段结算）。
   - **交互式左右对照审阅台（1440px 宽画布 52% / 48% 分栏，`< 1024px` 自动切顶部 `SegmentedControl` 单栏切换）**：
     - 顶部紧凑信息带：面包屑 + 合同跟进状态 `SelectInput` + `对方发回新版？发起防篡改比对` 快捷入口；下方按需叠放单行企查查风控条、`OffPaperPitfallStrip` 与可折叠 `LegalElementStrip`。
     - 左栏（独立细滚动条）：纯白纸张感合同原文，逐条渲染 `ContractRedlineClause`，点击条款平滑滚动对齐右栏对应卡片。
     - 右栏（独立细滚动条）：顶部筛选芯片（`全部 / 红线必改 / 可谈筹码 / 缺失条款`）+ `一键采纳全部红线必改` + 剩余免费追问等宽计数器；下方流畅渲染 `LegalFindingCard` 列表。
     - 吸底精简操作栏（`border-t border-hairline bg-surface`）：左置不可关闭免责 `COPY-06`，右置已采纳计数 + `生成微信协商话术`（`secondary`）+ `更多导出 ▾`（`DropdownMenu`）+ `导出修订版 Word`（`primary`）。
3. **Tab 2「营销合规留痕」& 931/934 原弹窗内联步进切换**：
   - Tab 2 上半区采用轻盈双栏（左：文案/规则输入框 + 最多 5 张海报缩略图拖放区 + 渠道选择 + 主按钮「开始合规深审」；右：合规结论、法条/真实市监罚单泡泡、`种草版 | 稳妥版` `SegmentedControl`、手改 0 积分 DFA 复检与「一键加入企业禁用词库」），下半区为全来源 `LightTable` 留痕档案。
   - **931 `ViralStoryboardModal` 与 934 `GeoVariantReviewPane` 零叠层融合**：复用既有居中 `Modal size="xl" viewport="stable" scroll="pane"`，点击「法务深度体检」平滑切入内联 `LegalAuditInlinePane`（顶部单行返回条「← 返回草稿编辑」+ 左右对照体检结果 + 「采纳改写并回填草稿」主按钮），点击回填立即切回编辑态并用 1.5s 极淡科技蓝底高亮已更新字段。
4. **管理端 `/connectors` 增量观测 UI**：
   - 列表筛选新增 `SegmentedControl`（`全部 | 商家市场 | 平台内部底座`），`SYSTEM_INTERNAL` 行带中性 `Tag`；
   - 详情 `Modal size="lg"` 顶部新增 4 联轻量 `StatCard`（近 7 天调用量、缓存命中率、平均延迟 ms、失败率与预估上游成本，等宽数字）+ 右上角一键熔断 `Switch`（配 `AlertDialog` 确认）。

### 2.4 供评审的代码设计（for review check）

因 Feature 905 跨越连接器底座、双核外部适配、阶段实耗计费、OOXML 原位导出与 `@lingshu/ui` 组件库 5 个核心模块，详细类型契约、纯函数领域模型、状态机骨架与关键分支已单独拆分至同目录代码附录 **[CODE_DESIGN.md](CODE_DESIGN.md)**，主文仅保留评审重点索引：

| 模块 | 附录位置 | 核心评审问题 |
| --- | --- | --- |
| 1. 共享契约（权限、A2UI 五类动作、Branded ID） | [CODE_DESIGN.md §1](CODE_DESIGN.md#1-共享契约与权限-packagesshared) | 核对 3 个新权限码对三角色的边界、4 个新 ModalKind 与 5 个 DirectApiKey 是否 100% 闭环 |
| 2. `PlatformConnectorInvoker` 与端口解耦 | [CODE_DESIGN.md §2](CODE_DESIGN.md#2-平台内置连接器调度器与端口解耦) | 核对 `PlatformConnectorInvokerPort` 消除循环依赖、复用 `ResilienceExecutor`、`SYSTEM_INTERNAL` 全路径隔离与审计 `'FAILED'` 状态 |
| 3. 零幻觉法源分离与企查查防误杀纯函数 | [CODE_DESIGN.md §3](CODE_DESIGN.md#3-双核适配纯领域逻辑-packagescore-domains) | 核对正文残句零泄漏、正常小微实缴为 0 不误打黄灯、自然人跳过与加盟商标 3 维核验触发条件 |
| 4. 异步审查 Worker 与折后阶段实耗结算 | [CODE_DESIGN.md §4](CODE_DESIGN.md#4-合同深审异步状态机与取消按阶段实耗结算) | 核对 `QUEUED` 取消走 `releaseHold` 0 扣分、`RUNNING` 取消走 `settleAggregatedCommit` + `held_points` 折后封顶、`TRIAL` 取消不回滚、系统失败 100% 退还 |
| 5. OOXML 原位修订与 `InlineSource` 复用骨架 | [CODE_DESIGN.md §5](CODE_DESIGN.md#5-ooxml-原位导出与-ui-组件契约骨架) | 核对零磁盘残留、未匹配锚点文末降级不丢失，以及 `InlineSource` 4 类法务泡泡扩展与 `LiquidSurfaceFrame` 严守 U1–U8 |

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
| --- | --- | --- | --- |
| 北大法宝 / 企查查 MCP 尚未申请正式生产 Token 或上游限流超时 | 审查卡死或阻塞开发验收 | `PlatformConnectorInvoker` 内置 10s 超时 + 熔断 + 24h Redis 缓存；北大法宝自动降级 906 官方合规库（`COPY-07`），企查查降级 `UNVERIFIED`（`COPY-08`）；提供 `mock` 适配供本地/CI 跑通全链路 | 故障注入单元测试 + 真机集成测试（AC-01, AC-02） |
| 复杂排版 `.docx`（跨 `<w:r>` 拆分文字、合并单元格）锚点定位失败 | 原位注入修订损坏 Word XML 导致无法打开 | 先按段落合并纯文本匹配；若跨 Run 复杂结构无法安全注入或锚点未命中，自动降级至文末「补充修订汇总表」并在响应返回 `degradedAnchorsCount`，保证生成 `.docx` 100% 合法可打开 | 复杂样例 `.docx` 单测 + Word/WPS 实测打开（AC-05） |
| 用户中途取消审查产生竞态（Worker 刚进入 `RUNNING` 同时收到取消） | 多扣积分或已消费外部 MCP 却 0 扣分白嫖 | 数据库行锁 `SELECT ... FOR UPDATE` 原子读写 `(status, billing_stage, cancel_requested_at)`；Worker 在每个计费阶段跃迁前原子检锁，结算与释放严格走幂等 `holdId` | 并发取消真机 PG + Redis 集成测试（AC-09） |
| 超长合同（>15 页）或 20 张高清拍照超时/OOM | Worker 阻塞或截断漏检条款 | 文件入口硬拦截（单文件 ≤20MB / ≤80,000 字 / ≤20 图）；Vision OCR 有界并发 4；>12,000 字按章节切片并行审查 + 跨条款总检 | 超长合同压力用例与切片单测（NFR-01） |
| 新页面引入裸色值/原生控件/叠层弹窗导致 UI 风格退化 | 违反 V4 极简轻盈规范与静态门禁失败 | 视觉层全量收口 `packages/ui/src/legal-stage.css`（零字面量色值）与 7 个新增 `@lingshu/ui` 组件 + 复用扩展 `InlineSource`；931/934 强制内联步进切换；提交前跑 `pnpm check:constraints` + `web-design-guidelines` 离线逐行审计 | `pnpm check:constraints`（U1–U8）+ 离线审计报告（AC-10） |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
| --- | --- | --- | --- |
| 商家端旧书签与通知深链 `/settings/compliance` | 100% 兼容 | 无破坏；路由自动重定向至 `/legal?tab=rules`，`sys_nav_open(pageKey="settings_compliance")` 同步映射 `/legal?tab=rules` | 随前端一次发布 |
| 既有 `/api/v1/merchant/compliance/*` 接口 | 100% 向后兼容 | 无破坏；仅对只读词库与试跑接口增补 `legal.marketing.audit` 权限放行 | 先发 DB 迁移 `0070` → 后端 API & Workers → 前端 |
| 既有 `connectors` 表与管理端 `/connectors` | 100% 向后兼容 | `visibility` 列默认 `'MARKETPLACE'`，存量连接器行为零变化 | DB 迁移幂等在线执行 |
| 既有 AI 法务官（`legal`）租户自定义配置 | 100% 兼容 | 严格遵循 907 Zero-Overwrite 保护，不覆写商家已修改的自定义提示词/技能 | 种子脚本幂等更新 |

---

## 5. 任务分解

> **依赖声明确认**：已获用户确认（2026-12-29）在 `packages/core-domains/package.json` 新增 `jszip` 与 `diff` 两个 npm 依赖，并同步声明复用仓内既有同版本 `mammoth`（`^1.13.1`）与 `pdfjs-dist`（`^6.5.438`）。

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
| --- | --- | --- | --- | --- |
| T1：共享契约、权限、深链与计费目录 | D1, D2 | 修改：`packages/shared/src/permissions.ts`, `ids.ts`, `tenant.ts`, `a2ui-actions.ts`, `a2ui-catalog.ts`, `capability.ts`, `jobs.ts`, `system-capability-pack.ts`（将 `settings_compliance` 指向 `/legal?tab=rules` 并登记 `/legal` 深链）；`packages/billing/src/domain/catalog-seed-data.ts`, `plans.ts` | 无 | 新增 3 权限码、5 个 Branded ID、A2UI 路由/弹窗/直调键与 3 业务卡 Schema、4 个 985 计费项、更新深链映射；单测通过 |
| T2：数据库 Schema、迁移与租户仓储 | §2.1.1 | 新增：`packages/db/src/schema/legal.ts`, `packages/db/migrations/0070_legal_compliance_workbench.sql`, `packages/db/src/repositories/legal-*.repo.ts`；修改：`packages/db/src/schema/capability.ts`（含 `connector_invocation_audits.cache_hit` / `estimated_cost_micros`）, `repositories/capability-connector.repo.ts`（`listVisibleInTenant` 及租户侧 `findById`/`findBySlug` 强制 `MARKETPLACE` + 新增 `findSystemInternalBySlugPlatform`）, `repositories/capability-audit.repo.ts` | T1 | 6 张新表 + `connectors.visibility` + 审计观测列与索引（零物理外键、全中文 COMMENT、强制 RLS）；真机 PG 迁移与 `pnpm check:constraints`（T1/T2）全绿 |
| T3：平台内置连接器底座与管理端观测 | D1, FR-01, FR-C02 | 新增：`packages/capability-hub/src/services/platform-connector-invoker.service.ts`, `packages/db/src/seeds/capability-connectors.seed.ts`；修改：`apps/api/src/modules/capability/admin-capability.routes.ts`, `apps/agent-worker/src/system-packs/sys-agent-ops.pack.ts` | T2 | `SYSTEM_INTERNAL` 商家端全路径隔离；复用 `ResilienceExecutor` + 24h Redis 缓存 + 7 天成本/命中率观测接口；通过 AC-01 真机集成测试 |
| T4：法务核心业务域与 OOXML 双版导出 | D2, D3, D4 | 修改：`packages/core-domains/package.json`（新增 `jszip`、`diff`，复用仓内 `mammoth@^1.13.1`、`pdfjs-dist@^6.5.438`）；新增：`packages/core-domains/src/legal/`（`ports.ts`、`domain/*` 纯函数含 `access-guard.ts`、`services/legal-authority.service.ts`, `counterparty-risk.service.ts`, `document-parser.service.ts`, `contract-review.service.ts`, `contract-diff.service.ts`, `marketing-audit.service.ts`, `docx-redline-exporter.service.ts`） | T2, T3 | `PlatformConnectorInvokerPort` 零循环依赖；零幻觉法源分离、防小微误杀与商标 3 维核验、纸面外 3 项防坑、OOXML 双版导出与签前自查、统一 `assertLegalRecordAccess` 守卫；通过 AC-02/03/05/06 单测与真机集成测试 |
| T5：异步 Worker 处理器与商家端 API | D2, D7, FR-06~14 | 新增：`apps/job-worker/src/handlers/legal-*.handler.ts`, `apps/api/src/modules/legal/merchant-legal.routes.ts`；修改：`apps/job-worker/src/worker-app.ts`, `apps/api/src/app.ts`, `apps/api/src/modules/compliance/merchant-compliance.routes.ts`（仅放行 `GET /entries` 与 `GET /whitelistable-words`） | T4 | 完整 3s 快扫、折后阶段实耗取消结算（`settleAggregatedCommit`）、`AWAITING_COUNTERPARTY_CONFIRM` 续跑与 30min 超时释放、2s 条件轮询、离页通知、COS 安全物理销毁（含 `v1_text_snapshot` 保护）与单记录行级门店防越权；通过 AC-04/07/09 真机测试 |
| T6：AI 法务官重塑与 `sys_legal` 能力包 | FR-04, FR-05, FR-11 | 新增：`apps/agent-worker/src/system-packs/sys-legal.pack.ts`；修改：`apps/agent-worker/src/system-packs/index.ts`, `packages/db/src/seeds/agent-presets.seed.ts`, `agent-skills.seed.ts` | T4, T5 | 6 段提示词、8 大实战技能、A2UI 轻快选反问、纠纷落库与全端同价计费；通过 AC-08 集成测试 |
| T7：`@lingshu/ui` 法务组件层与画廊登记 | D5, §2.3.5 | 新增：`packages/ui/src/legal-stage.css`（零字面量色值）, `packages/ui/src/legal/*`（4 组件）, `packages/ui/src/ai/legal-*.tsx`（3 张 A2UI 业务卡）；修改：`packages/ui/src/ai/ai-markdown.tsx`, `packages/ui/src/ai/inline-source.tsx`（扩展 4 类法务溯源泡泡）, `packages/ui/src/tokens.css`, `index.tsx`, `ai/a2ui-business-cards.tsx`, `apps/web-admin/src/gallery/registry.ts` | T1 | 轻盈科技感 V4 视觉层落地，7 新增组件 + 扩展 `InlineSource` 全量登记画廊并含状态矩阵与键盘测试；`pnpm check:constraints`（U1–U8）全绿 |
| T8：商家端 `/legal`、931/934 内联体检与管理端 UI | D5, D6, D7, UI-01~04 | 新增：`apps/web-merchant/src/pages/legal/*`, `api/legal-api.ts`；修改：`router/routes.tsx`, `App.tsx`, `pages/viral/ViralStoryboardModal.tsx`, `pages/growth/GeoVariantReviewPane.tsx`, `pages/WorkbenchPage.tsx`, `pages/workbench/useWorkbenchController.ts`, `apps/web-admin/src/pages/connectors/*` | T5, T6, T7 | 完整 3 Tab 工作台、2s 条件轮询 4 步进度、左右 Redline 改稿、931/934 零叠层内联步进、工作台 A2UI 卡片与管理端 7 天观测落地；通过 AC-04/07/08/10 |
| T9：可访问性逐行审计与全链路真机验收 | NFR-04, AC-10 | 离线直读 `.agents/skills/web-design-guidelines/references/command.md` 逐行审计全部新增 UI 文件并修复；跑全量真机 PG+Redis 集成测试并清理临时数据 | T8 | `web-design-guidelines` 0 P0/P1；1440px/1024px 多断点走查通过；`pnpm check:constraints` 全绿 |
