# 903：供评审的代码设计附录（CODE_DESIGN）

> 所属方案：[TECH_DESIGN.md](TECH_DESIGN.md) | 需求来源：[PRD.md](../spec/PRD.md) | 状态：**设计示意（已按首轮评审修订，尚未写入生产源码，未运行编译/测试）**

本附录聚焦决定正确性的核心契约、DDL、计费状态机、并发幂等与多租户隔离边界，供架构与代码评审直接核查；外围样板代码（路由注册、React 表单状态绑定等）按项目既有规范实现，不在此赘述。

---

## 1. 数据库 DDL 与 Drizzle Schema

### 1.1 拟新增迁移 `packages/db/migrations/0071_legal_ledger_templates_playbook.sql`

> **审查要点**：零物理外键（无 `FOREIGN KEY`/`REFERENCES`）；全逻辑外键建复合索引；金额统一 `BIGINT` 分；每张表与业务字段带中文 `COMMENT`；全表开启 `ENABLE + FORCE ROW LEVEL SECURITY`；彻底 `DROP TABLE legal_trial_quotas` 消除计费特例债。

```sql
-- Feature 903：合同履约台账、15套高频模板起草、企业法务底线记忆与企微客诉上报闭环

-- 1. 合同履约台账主表
CREATE TABLE IF NOT EXISTS legal_contract_ledgers (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT,
  created_by TEXT NOT NULL,
  source_type VARCHAR(24) NOT NULL DEFAULT 'MANUAL',
  source_review_id TEXT,
  source_draft_id TEXT,
  renewed_from_ledger_id TEXT,
  title VARCHAR(200) NOT NULL,
  contract_type VARCHAR(32) NOT NULL DEFAULT 'OTHER',
  counterparty_name VARCHAR(200) NOT NULL,
  amount_cents BIGINT,
  amount_text VARCHAR(120),
  effective_date DATE,
  expiry_date DATE,
  auto_renew BOOLEAN NOT NULL DEFAULT FALSE,
  auto_renew_notice_days INTEGER,
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE',
  source_file_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);

COMMENT ON TABLE legal_contract_ledgers IS '合同履约台账主表（零物理外键，支持总部级 store_id IS NULL 与门店级隔离）';
COMMENT ON COLUMN legal_contract_ledgers.id IS '主键 Branded ID（lcl_xxx）';
COMMENT ON COLUMN legal_contract_ledgers.tenant_id IS '所属租户 ID（多租户强隔离键）';
COMMENT ON COLUMN legal_contract_ledgers.store_id IS '归属门店 ID（NULL 表示总部级合同，仅老板可见）';
COMMENT ON COLUMN legal_contract_ledgers.created_by IS '创建人用户 ID（逻辑外键）';
COMMENT ON COLUMN legal_contract_ledgers.source_type IS '入账来源：REVIEW_905-905审阅转入, TEMPLATE_903-模板起草转入, UPLOAD_AI-历史合同AI提取, MANUAL-手工补录';
COMMENT ON COLUMN legal_contract_ledgers.source_review_id IS '关联 905 审查记录 ID（逻辑外键，未删唯一防重复转入）';
COMMENT ON COLUMN legal_contract_ledgers.source_draft_id IS '关联 903 模板起草记录 ID（逻辑外键，未删唯一防重复转入）';
COMMENT ON COLUMN legal_contract_ledgers.renewed_from_ledger_id IS '续约前序台账 ID（逻辑外键，用于续约链溯源）';
COMMENT ON COLUMN legal_contract_ledgers.title IS '合同可读名称';
COMMENT ON COLUMN legal_contract_ledgers.contract_type IS '合同类型枚举（如 LEASE/LABOR/SUPPLY/FRANCHISE/OTHER）';
COMMENT ON COLUMN legal_contract_ledgers.counterparty_name IS '签约相对方名称';
COMMENT ON COLUMN legal_contract_ledgers.amount_cents IS '合同金额（整数分，严禁浮点）';
COMMENT ON COLUMN legal_contract_ledgers.amount_text IS '合同金额展示文案（如阶梯租金/按实结算）';
COMMENT ON COLUMN legal_contract_ledgers.effective_date IS '合同生效自然日';
COMMENT ON COLUMN legal_contract_ledgers.expiry_date IS '合同到期自然日';
COMMENT ON COLUMN legal_contract_ledgers.auto_renew IS '是否包含自动续约条款';
COMMENT ON COLUMN legal_contract_ledgers.auto_renew_notice_days IS '自动续约提前书面解约通知天数';
COMMENT ON COLUMN legal_contract_ledgers.status IS '履约状态：ACTIVE-履约中, EXPIRING_SOON-30天内临期, PENDING_DATE-待补充关键日期, RENEWED-已续约, TERMINATED-已终止结清';
COMMENT ON COLUMN legal_contract_ledgers.source_file_ids IS '关联原件文件 ID 列表（JSONB 数组，软删时入队 COS 销毁）';
COMMENT ON COLUMN legal_contract_ledgers.notes IS '补充备注';
COMMENT ON COLUMN legal_contract_ledgers.created_at IS '创建时间';
COMMENT ON COLUMN legal_contract_ledgers.updated_at IS '更新时间';
COMMENT ON COLUMN legal_contract_ledgers.deleted_at IS '软删除时间';

CREATE INDEX IF NOT EXISTS idx_legal_ledgers_tenant_store_status
  ON legal_contract_ledgers (tenant_id, store_id, status) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_legal_ledgers_tenant_source_review
  ON legal_contract_ledgers (tenant_id, source_review_id)
  WHERE deleted_at IS NULL AND source_review_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_legal_ledgers_tenant_source_draft
  ON legal_contract_ledgers (tenant_id, source_draft_id)
  WHERE deleted_at IS NULL AND source_draft_id IS NOT NULL;

ALTER TABLE legal_contract_ledgers ENABLE ROW LEVEL SECURITY;
ALTER TABLE legal_contract_ledgers FORCE ROW LEVEL SECURITY;
CREATE POLICY legal_contract_ledgers_tenant_isolation ON legal_contract_ledgers
  USING (tenant_id = current_setting('app.current_tenant_id', true));

-- 2. 合同履约关键期限节点表（单合同应用层硬上限 12 个；内嵌 3 档幂等时间戳）
CREATE TABLE IF NOT EXISTS legal_ledger_nodes (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  ledger_id TEXT NOT NULL,
  node_type VARCHAR(32) NOT NULL,
  label VARCHAR(120) NOT NULL,
  due_date DATE NOT NULL,
  amount_cents BIGINT,
  status VARCHAR(24) NOT NULL DEFAULT 'PENDING',
  alert_d30_sent_at TIMESTAMPTZ,
  alert_d15_sent_at TIMESTAMPTZ,
  alert_d7_sent_at TIMESTAMPTZ,
  resolved_at TIMESTAMPTZ,
  resolved_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE legal_ledger_nodes IS '合同履约关键期限节点表（4类核心期限 + 30/15/7天内嵌幂等已发戳）';
COMMENT ON COLUMN legal_ledger_nodes.id IS '主键 Branded ID（lln_xxx）';
COMMENT ON COLUMN legal_ledger_nodes.tenant_id IS '所属租户 ID（多租户强隔离键）';
COMMENT ON COLUMN legal_ledger_nodes.ledger_id IS '所属台账 ID（逻辑外键）';
COMMENT ON COLUMN legal_ledger_nodes.node_type IS '节点类型：CONTRACT_EXPIRY-合同到期, AUTO_RENEW_NOTICE-自动续约解约通知截止, PAYMENT_DUE-收付款节点, WARRANTY_OR_PROBATION-质保或试用期届满';
COMMENT ON COLUMN legal_ledger_nodes.label IS '节点可读名称';
COMMENT ON COLUMN legal_ledger_nodes.due_date IS '目标到期自然日（按 Asia/Shanghai 比较）';
COMMENT ON COLUMN legal_ledger_nodes.amount_cents IS '节点关联收付款金额（整数分，可选）';
COMMENT ON COLUMN legal_ledger_nodes.status IS '节点状态：PENDING-待提醒/处理, DONE-已处理, IGNORED-忽略本次';
COMMENT ON COLUMN legal_ledger_nodes.alert_d30_sent_at IS '提前 30 天档位已推送时间（原子幂等占位戳）';
COMMENT ON COLUMN legal_ledger_nodes.alert_d15_sent_at IS '提前 15 天档位已推送时间（原子幂等占位戳）';
COMMENT ON COLUMN legal_ledger_nodes.alert_d7_sent_at IS '提前 7 天档位已推送时间（原子幂等占位戳）';
COMMENT ON COLUMN legal_ledger_nodes.resolved_at IS '节点消警处理时间';
COMMENT ON COLUMN legal_ledger_nodes.resolved_by IS '节点消警操作人用户 ID';
COMMENT ON COLUMN legal_ledger_nodes.created_at IS '创建时间';
COMMENT ON COLUMN legal_ledger_nodes.updated_at IS '更新时间';

CREATE INDEX IF NOT EXISTS idx_legal_ledger_nodes_tenant_ledger
  ON legal_ledger_nodes (tenant_id, ledger_id);
CREATE INDEX IF NOT EXISTS idx_legal_ledger_nodes_sweep
  ON legal_ledger_nodes (tenant_id, status, due_date) WHERE status = 'PENDING';

ALTER TABLE legal_ledger_nodes ENABLE ROW LEVEL SECURITY;
ALTER TABLE legal_ledger_nodes FORCE ROW LEVEL SECURITY;
CREATE POLICY legal_ledger_nodes_tenant_isolation ON legal_ledger_nodes
  USING (tenant_id = current_setting('app.current_tenant_id', true));

-- 3. 15 套高频模板起草记录表
CREATE TABLE IF NOT EXISTS legal_template_drafts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT,
  created_by TEXT NOT NULL,
  template_code VARCHAR(64) NOT NULL,
  title VARCHAR(200) NOT NULL,
  contract_type VARCHAR(32) NOT NULL DEFAULT 'OTHER',
  mode VARCHAR(24) NOT NULL DEFAULT 'STANDARD',
  variables_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  special_requirement TEXT,
  rendered_clauses_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  applied_playbook_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  custom_summary TEXT,
  charged_points INTEGER NOT NULL DEFAULT 0,
  linked_ledger_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);

COMMENT ON TABLE legal_template_drafts IS '903 高频模板问答起草档案表（支持标准填表0分导出与AI定制后0分微调重导）';
COMMENT ON COLUMN legal_template_drafts.id IS '主键 Branded ID（ltd_xxx）';
COMMENT ON COLUMN legal_template_drafts.tenant_id IS '所属租户 ID（多租户强隔离键）';
COMMENT ON COLUMN legal_template_drafts.store_id IS '归属门店 ID（NULL 表示总部级文书）';
COMMENT ON COLUMN legal_template_drafts.created_by IS '起草人用户 ID（逻辑外键）';
COMMENT ON COLUMN legal_template_drafts.template_code IS '15 套静态模板编码';
COMMENT ON COLUMN legal_template_drafts.title IS '起草文书标题';
COMMENT ON COLUMN legal_template_drafts.contract_type IS '合同类型枚举';
COMMENT ON COLUMN legal_template_drafts.mode IS '生成模式：STANDARD-标准填表(0积分), AI_CUSTOM-AI立场定制融合底线(按LLM_TOKEN实耗)';
COMMENT ON COLUMN legal_template_drafts.variables_json IS '5-8 项问答变量快照（JSONB）';
COMMENT ON COLUMN legal_template_drafts.special_requirement IS 'AI 定制模式用户补充立场与特殊约定';
COMMENT ON COLUMN legal_template_drafts.rendered_clauses_json IS '结构化条款数组，支持生成后右侧行内微调并0积分重导.docx';
COMMENT ON COLUMN legal_template_drafts.applied_playbook_ids IS '本次起草命中的企业法务底线 ID 快照（JSONB 数组）';
COMMENT ON COLUMN legal_template_drafts.custom_summary IS 'AI 定制改动要点摘要';
COMMENT ON COLUMN legal_template_drafts.charged_points IS '本次生成实耗积分（标准填表恒为 0）';
COMMENT ON COLUMN legal_template_drafts.linked_ledger_id IS '已一键转入的履约台账 ID（逻辑外键）';
COMMENT ON COLUMN legal_template_drafts.created_at IS '创建时间';
COMMENT ON COLUMN legal_template_drafts.updated_at IS '更新时间';
COMMENT ON COLUMN legal_template_drafts.deleted_at IS '软删除时间';

CREATE INDEX IF NOT EXISTS idx_legal_template_drafts_tenant_created
  ON legal_template_drafts (tenant_id, created_at DESC) WHERE deleted_at IS NULL;

ALTER TABLE legal_template_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE legal_template_drafts FORCE ROW LEVEL SECURITY;
CREATE POLICY legal_template_drafts_tenant_isolation ON legal_template_drafts
  USING (tenant_id = current_setting('app.current_tenant_id', true));

-- 4. 企业法务底线记忆表（Playbook，8预置 + 最多12自定义 = 20条硬上限）
CREATE TABLE IF NOT EXISTS legal_playbook_rules (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  preset_code VARCHAR(64),
  title VARCHAR(120) NOT NULL,
  rule_text TEXT NOT NULL,
  param_value VARCHAR(120),
  contract_types JSONB NOT NULL DEFAULT '["ALL"]'::jsonb,
  source VARCHAR(24) NOT NULL DEFAULT 'MANUAL',
  source_review_id TEXT,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);

COMMENT ON TABLE legal_playbook_rules IS '企业法务底线记忆表（Playbook，8预置不可删+最多12自定义=总计上限20条）';
COMMENT ON COLUMN legal_playbook_rules.id IS '主键 Branded ID（lpb_xxx）';
COMMENT ON COLUMN legal_playbook_rules.tenant_id IS '所属租户 ID（多租户强隔离键）';
COMMENT ON COLUMN legal_playbook_rules.preset_code IS '预置底线编码（自定义条目为NULL，租户内部分唯一）';
COMMENT ON COLUMN legal_playbook_rules.title IS '底线标题';
COMMENT ON COLUMN legal_playbook_rules.rule_text IS '底线规则正文';
COMMENT ON COLUMN legal_playbook_rules.param_value IS '预置底线可调参数值（自定义为 NULL）';
COMMENT ON COLUMN legal_playbook_rules.contract_types IS '适用合同类型数组（ALL 或具体类型集合）';
COMMENT ON COLUMN legal_playbook_rules.source IS '来源：PRESET-系统预置, MANUAL-手动新增, REVIEW_PROMOTED-905审阅台沉淀';
COMMENT ON COLUMN legal_playbook_rules.source_review_id IS '沉淀来源 905 审查记录 ID（逻辑外键，可选）';
COMMENT ON COLUMN legal_playbook_rules.enabled IS '是否启用参与后续审查与起草';
COMMENT ON COLUMN legal_playbook_rules.created_by IS '创建人用户 ID（仅老板可维护）';
COMMENT ON COLUMN legal_playbook_rules.created_at IS '创建时间';
COMMENT ON COLUMN legal_playbook_rules.updated_at IS '更新时间';
COMMENT ON COLUMN legal_playbook_rules.deleted_at IS '软删除时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_legal_playbook_tenant_preset
  ON legal_playbook_rules (tenant_id, preset_code)
  WHERE deleted_at IS NULL AND preset_code IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_legal_playbook_tenant_enabled
  ON legal_playbook_rules (tenant_id, enabled) WHERE deleted_at IS NULL;

ALTER TABLE legal_playbook_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE legal_playbook_rules FORCE ROW LEVEL SECURITY;
CREATE POLICY legal_playbook_rules_tenant_isolation ON legal_playbook_rules
  USING (tenant_id = current_setting('app.current_tenant_id', true));

-- 5. 扩展既有 legal_dispute_cases 支撑 927 客诉上报与 PC 端弹窗闭环
ALTER TABLE legal_dispute_cases
  ADD COLUMN IF NOT EXISTS status VARCHAR(24) NOT NULL DEFAULT 'OPEN',
  ADD COLUMN IF NOT EXISTS source_channel VARCHAR(32) NOT NULL DEFAULT 'WORKBENCH',
  ADD COLUMN IF NOT EXISTS customer_name VARCHAR(120),
  ADD COLUMN IF NOT EXISTS external_user_id VARCHAR(128),
  ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS resolved_by TEXT;

COMMENT ON COLUMN legal_dispute_cases.status IS '处理状态：OPEN-待处理, RESOLVED-已妥善处理';
COMMENT ON COLUMN legal_dispute_cases.source_channel IS '来源渠道：WORKBENCH-工作台, WECOM_SIDEBAR-927企微侧边栏上报, LEGAL_PAGE-法务工作台';
COMMENT ON COLUMN legal_dispute_cases.customer_name IS '客户可读昵称/称呼（严禁裸ID展示）';
COMMENT ON COLUMN legal_dispute_cases.external_user_id IS '企微外部联系人 ID（仅用于防重与链路关联，前端严禁裸露展示）';
COMMENT ON COLUMN legal_dispute_cases.resolved_at IS '标记已妥善处理时间';
COMMENT ON COLUMN legal_dispute_cases.resolved_by IS '标记已妥善处理操作人用户 ID';

CREATE INDEX IF NOT EXISTS idx_legal_dispute_cases_open_radar
  ON legal_dispute_cases (tenant_id, status, store_id) WHERE deleted_at IS NULL AND status = 'OPEN';
CREATE INDEX IF NOT EXISTS idx_legal_dispute_cases_tenant_ext_created
  ON legal_dispute_cases (tenant_id, external_user_id, created_at DESC)
  WHERE deleted_at IS NULL AND external_user_id IS NOT NULL;

-- 6. 扩展 927 企微侧边栏月度 AI 计数表，支撑客诉急救 kind = 'COMPLAINT_AID'
ALTER TABLE wecom_sidebar_ai_usage_monthly
  ADD COLUMN IF NOT EXISTS complaint_aid_count INTEGER NOT NULL DEFAULT 0;
COMMENT ON COLUMN wecom_sidebar_ai_usage_monthly.complaint_aid_count IS '927 企微侧边栏单聊客诉急救本月调用次数';

-- 7. 存量库归档旧 4 条打包固定价法务计价规则（保留历史流水外键语义，不物理删除）
UPDATE catalog_pricing_meters
SET status = 'ARCHIVED', updated_at = NOW()
WHERE meter_key IN (
  'legal.contract.review',
  'legal.contract.diff',
  'legal.counterparty.check',
  'legal.marketing.audit'
) AND status <> 'ARCHIVED';

-- 8. 彻底清理 905 孤立体验次数特例表（FR-C01）
DROP TABLE IF EXISTS legal_trial_quotas;
```

---

## 2. `PlatformConnectorInvoker` MCP 工具 `meterKey` 统一计费与 `LegalLlmPort` 收口

### 2.1 `PlatformConnectorInvoker`（防 Hold 泄漏 + 废弃 `billingMode` + 存量 Seed 增量回填）

> **目标文件（修改）**：`packages/capability-hub/src/services/platform-connector-invoker.service.ts`、`packages/db/src/seeds/capability-connectors.seed.ts`、`packages/billing/src/domain/catalog-seed-data.ts`、`apps/api/src/modules/catalog-pricing/catalog-pricing.seed.ts`
> **生产装配必传 `meteringService`（全仓 4 处）**：`apps/api/src/modules/legal/legal.module.ts`、`apps/job-worker/src/worker-app.ts`（2 处）、`apps/agent-worker/src/worker-app.ts`。
> **审查要点**：① 彻底移除 `PlatformConnectorInvokeInput.billingMode` 及全仓 `'SKIP_BY_PARENT'` 传参；② 24h 缓存命中正常 `estimateAndHold + settleCommit`（审计 `cacheHit=true, estimatedCostMicros=0`）；③ 未命中缓存时**前置校验 `credentialVault.resolveRuntimeAuth`**（未配凭证直接返回 `NOT_CONFIGURED`，不建 Hold）并以 `try/finally` 确保任何非 `commitIfHeld` 出口 100% 触发 `releaseHold`（零泄漏）；④ 存量 Seed 按 `rawToolName` 增量回填 `meterKey === null`（严格匹配 `rawToolName: 'qcc-ipr'` → `'mcp.qcc.qcc_ipr'`）。

```ts
// 拟议改造：packages/capability-hub/src/services/platform-connector-invoker.service.ts
export interface PlatformConnectorInvokeInput {
  readonly tenantId: TenantId;
  readonly userId: UserId;
  readonly traceId: TraceId;
  readonly connectorSlug: string;
  readonly toolName: string;
  readonly args: Record<string, unknown>;
  readonly cacheTtlSeconds?: number;
  readonly timeoutMs?: number;
  // 已彻底删除旧字段：billingMode: 'SKIP_BY_PARENT' | 'INDEPENDENT'
}

export interface PlatformConnectorInvokerDeps {
  readonly db: LingShuDb;
  readonly redis: Redis;
  readonly credentialVault: CredentialVaultService;
  readonly resilienceExecutor: ResilienceExecutor;
  /** 生产 4 处装配点（api/job-worker*2/agent-worker）必传；仅单测离线沙箱允许省略 */
  readonly meteringService?: MeteringService;
  readonly fetchImpl: typeof fetch;
  readonly logger: Logger;
  readonly transportOverride?: (
    connector: ConnectorRow,
    toolName: string,
    args: Record<string, unknown>,
  ) => Promise<{ readonly text: string; readonly bytes: number }>;
}

// invoke() 核心计费与缓存分支（取代原硬编码 meterKey: null, chargedPoints: 0）
async function invokeWithToolMeter<T>(input: PlatformConnectorInvokeInput): Promise<PlatformConnectorInvokeResult<T>> {
  const startedAt = Date.now();
  const ttl = input.cacheTtlSeconds ?? 86_400;
  const cacheKey = buildCanonicalConnectorCacheKey(input.connectorSlug, input.toolName, input.args);

  const connector = await withPlatformAdminTransaction(deps.db, (tx) =>
    capabilityConnectorRepository.findSystemInternalBySlugPlatform(tx, input.connectorSlug),
  );
  if (!connector || connector.status !== 'ACTIVE') {
    return { ok: false, degraded: true, reason: 'NOT_CONFIGURED', message: `连接器 ${input.connectorSlug} 未启用` };
  }

  const toolSnap = connector.toolsSnapshot.find((t) => t.rawToolName === input.toolName);
  const meterKey = toolSnap?.meterKey ?? null;
  const meteringCtx: TenantContext = {
    tenantId: input.tenantId,
    userId: input.userId,
    role: 'tenant_owner',
    traceId: input.traceId,
  };
  const argsHash = createHash('sha256').update(cacheKey).digest('hex').slice(0, 12);

  let holdId: HoldId | null = null;
  const acquireHoldIfMetered = async (): Promise<void> => {
    if (!meterKey || !deps.meteringService) return;
    const hold = await deps.meteringService.estimateAndHold(meteringCtx, {
      meterKey,
      estimatedUsage: { mode: 'FLAT_UNIT', quantity: 1 },
      idempotencyKey: `mcp_tool:${input.traceId}:${input.connectorSlug}:${input.toolName}:${argsHash}`,
    });
    holdId = hold.holdId;
  };

  const commitIfHeld = async (): Promise<number> => {
    if (!holdId || !deps.meteringService) return 0;
    const currentHoldId = holdId;
    holdId = null;
    const settled = await deps.meteringService.settleCommit(meteringCtx, {
      holdId: currentHoldId,
      actualUsage: { mode: 'FLAT_UNIT', quantity: 1 },
    });
    return settled.actualPoints;
  };

  const releaseIfHeld = async (reason: string): Promise<void> => {
    if (!holdId || !deps.meteringService) return;
    const currentHoldId = holdId;
    holdId = null;
    await deps.meteringService.releaseHold(meteringCtx, { holdId: currentHoldId, failureReason: reason }).catch(() => undefined);
  };

  // 1. 命中 24h 平台缓存：仍正常 Hold + Commit 扣分（缓存仅降低平台采购成本并提速，FR-C01）
  if (ttl > 0) {
    const cached = await deps.redis.get(cacheKey).catch(() => null);
    if (cached) {
      await acquireHoldIfMetered();
      try {
        const chargedPoints = await commitIfHeld();
        await writeAuditSafe(connector, input, {
          status: 'SUCCESS',
          cacheHit: true,
          meterKey,
          chargedPoints,
          estimatedCostMicros: 0,
          durationMs: Date.now() - startedAt,
          responseBytes: Buffer.byteLength(cached, 'utf8'),
        });
        return { ok: true, data: parseJsonOrText<T>(cached), cacheHit: true, durationMs: Date.now() - startedAt, estimatedCostMicros: 0, chargedPoints };
      } finally {
        await releaseIfHeld('CACHE_COMMIT_ABORTED');
      }
    }
  }

  // 2. 未命中缓存：前置校验运行时凭证（未配凭证直接降级返回，绝不建 Hold 防泄漏）
  let authHeaders: Record<string, string> = {};
  let authQuery: Record<string, string> = {};
  if (connector.authScope === 'PLATFORM_SHARED' && connector.authType !== 'NONE' && !deps.transportOverride) {
    const resolved = await deps.credentialVault.resolveRuntimeAuth(
      { tenantId: PLATFORM_TENANT_ID, userId: input.userId, role: 'platform_admin', traceId: input.traceId },
      { connectorId: connector.id as ConnectorId, authScope: 'PLATFORM_SHARED', authType: connector.authType, authConfig: connector.authConfig },
    );
    if (!resolved) {
      return { ok: false, degraded: true, reason: 'NOT_CONFIGURED', message: `平台内置连接器 ${input.connectorSlug} 尚未配置 API 凭证` };
    }
    authHeaders = resolved.headers;
    authQuery = resolved.query;
  }

  // 3. 凭证就绪后再预冻结，并经 try/finally 保证任何非 Commit 路径 100% 释放 Hold
  await acquireHoldIfMetered();
  let releaseReason = 'UNEXPECTED_EXIT';
  try {
    const execRes = await executeUpstreamMcpOrHttp(connector, input, { authHeaders, authQuery });
    if (ttl > 0) {
      await deps.redis.set(cacheKey, execRes.text, 'EX', ttl).catch(() => undefined);
    }
    const chargedPoints = await commitIfHeld();
    const estimatedCostMicros = resolveToolCostMicros(connector.slug, input.toolName);
    await writeAuditSafe(connector, input, {
      status: 'SUCCESS',
      cacheHit: false,
      meterKey,
      chargedPoints,
      estimatedCostMicros,
      durationMs: Date.now() - startedAt,
      responseBytes: execRes.bytes,
    });
    return { ok: true, data: parseJsonOrText<T>(execRes.text), cacheHit: false, durationMs: Date.now() - startedAt, estimatedCostMicros, chargedPoints };
  } catch (err) {
    releaseReason = classifyDegradeReason(err);
    await releaseIfHeld(releaseReason);
    await writeAuditSafe(connector, input, {
      status: releaseReason === 'CIRCUIT_OPEN' ? 'CIRCUIT_OPEN' : releaseReason === 'TIMEOUT' ? 'TIMEOUT' : 'FAILED',
      cacheHit: false,
      meterKey,
      chargedPoints: 0,
      estimatedCostMicros: 0,
      durationMs: Date.now() - startedAt,
      errorCode: releaseReason,
    });
    return { ok: false, degraded: true, reason: releaseReason, message: '上游服务暂不可用，已自动降级（0 扣分）' };
  } finally {
    await releaseIfHeld(releaseReason);
  }
}

// 拟议改造：packages/db/src/seeds/capability-connectors.seed.ts（存量库增量回填 meterKey）
// 当 existing 存在时，仅回填 meterKey === null 的工具（严格匹配 rawToolName，含 'qcc-ipr' -> 'mcp.qcc.qcc_ipr'），不覆盖管理员已改配置
const defaultMeterByRawName = new Map(item.toolsSnapshot.map((t) => [t.rawToolName, t.meterKey]));
let mutated = false;
const patchedSnapshot = existing.toolsSnapshot.map((t) => {
  const defaultKey = defaultMeterByRawName.get(t.rawToolName) ?? null;
  if (t.meterKey === null && defaultKey !== null) {
    mutated = true;
    return { ...t, meterKey: defaultKey };
  }
  return t;
});
if (mutated) {
  await capabilityConnectorRepository.updateToolsSnapshotPlatform(tx, existing.id, patchedSnapshot);
}
```

### 2.2 `LegalLlmPort` 错误分类透传与 `chargedPoints` 回传（F-03）

> **目标文件（修改）**：`packages/core-domains/src/legal/ports.ts`、`packages/core-domains/src/legal/adapters.ts`
> **审查要点**：① `CREDIT_INSUFFICIENT` / `QUOTA_EXCEEDED` / `COMPLIANCE_BLOCKED` 等业务阻断错误必须显式 `rethrow`，严禁吞咽误降级；② 对齐 `modelRuntime.chat.invoke` 真实返回结构读取 `res.meta?.chargedPoints ?? 0` 回写业务表。

```ts
// 拟议改造：packages/core-domains/src/legal/ports.ts & adapters.ts
export interface LegalLlmJsonResult<T> {
  readonly data: T;
  readonly chargedPoints: number;
}

export interface LegalLlmPort {
  generateJson<T>(input: {
    readonly ctx: TenantContext;
    readonly systemPrompt: string;
    readonly userPrompt: string;
    readonly temperature?: number;
    readonly modelProfileKey?: string;
  }): Promise<T | null>;
  generateJsonWithUsage<T>(input: {
    readonly ctx: TenantContext;
    readonly systemPrompt: string;
    readonly userPrompt: string;
    readonly temperature?: number;
    readonly modelProfileKey?: string;
  }): Promise<LegalLlmJsonResult<T> | null>;
}

const NON_DEGRADABLE_APP_ERROR_CODES = new Set([
  'CREDIT_INSUFFICIENT',
  'QUOTA_EXCEEDED',
  'COMPLIANCE_BLOCKED',
]);

// createLegalLlmAdapter 核心逻辑
async function generateJsonWithUsage<T>(input: ...): Promise<LegalLlmJsonResult<T> | null> {
  try {
    const res = await deps.modelRuntime.chat.invoke(input.ctx, {
      target: { mode: 'profile', profileKey: input.modelProfileKey ?? profileKey },
      idempotencyKey: `legal_llm:${input.ctx.traceId}:${Date.now()}`,
      temperature: input.temperature ?? 0.2,
      messages: [
        { role: 'system', content: input.systemPrompt },
        { role: 'user', content: input.userPrompt },
      ],
    });
    const raw = (res.data?.text ?? res.text ?? '').trim();
    if (!raw) return null;
    const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const jsonText = (fenced ? fenced[1] : raw)?.trim() ?? '';
    return {
      data: JSON.parse(jsonText) as T,
      chargedPoints: res.meta?.chargedPoints ?? 0,
    };
  } catch (err) {
    if (err instanceof AppError && NON_DEGRADABLE_APP_ERROR_CODES.has(err.code)) {
      throw err; // 计费不足/风控拦截严禁吞咽降级
    }
    deps.logger.warn({ err, traceId: input.ctx.traceId }, '法务 LLM 结构化推理降级为确定性规则引擎');
    return null;
  }
}
```

---

## 3. 15 套模板法定硬红线校验与双模式起草骨架

> **目标文件（新增）**：`packages/shared/src/legal-template-rules.ts`、`packages/core-domains/src/legal/services/template-draft.service.ts`
> **审查要点**：① 法定硬红线（《劳动合同法》第 19 条试用期上限、日期倒挂、免租期超总租期）为前后端同源零 I/O 纯函数；② `STANDARD` 0 积分走 Redis 日限 30 次；③ `AI_CUSTOM` 最前置只读积分余额预检 + 加载生效 Playbook；④ 生成后微调与 `.docx` 导出 0 积分不重跑 LLM。

```ts
// 拟新增：packages/shared/src/legal-template-rules.ts（前后端同源零 I/O 纯函数）
export interface TemplateHardRuleIssue {
  readonly field: string;
  readonly severity: 'BLOCK' | 'WARN';
  readonly message: string;
}

export function validateTemplateHardRules(
  templateCode: string,
  vars: Record<string, string | number | boolean | undefined>,
): readonly TemplateHardRuleIssue[] {
  const issues: TemplateHardRuleIssue[] = [];

  // 1. 通用日期倒挂阻断
  const start = typeof vars.startDate === 'string' ? Date.parse(vars.startDate) : NaN;
  const end = typeof vars.endDate === 'string' ? Date.parse(vars.endDate) : NaN;
  if (!Number.isNaN(start) && !Number.isNaN(end) && end < start) {
    issues.push({ field: 'endDate', severity: 'BLOCK', message: '结束日期不能早于开始日期' });
  }

  // 2. 商铺租赁免租期不能超过总租期
  if (templateCode === 'tpl_shop_lease' && !Number.isNaN(start) && !Number.isNaN(end)) {
    const totalDays = Math.floor((end - start) / 86_400_000) + 1;
    const rentFreeDays = Number(vars.rentFreeDays ?? 0);
    if (rentFreeDays > totalDays) {
      issues.push({ field: 'rentFreeDays', severity: 'BLOCK', message: '免租装修期天数不能超过合同总租期' });
    }
  }

  // 3. 劳动合同试用期严格校验《劳动合同法》第 19 条法定上限
  if (templateCode === 'tpl_fulltime_labor') {
    const termMonths = Number(vars.contractTermMonths ?? 0);
    const probationMonths = Number(vars.probationMonths ?? 0);
    if (probationMonths > 0 && termMonths > 0) {
      const maxProbation = termMonths < 3 ? 0 : termMonths < 12 ? 1 : termMonths < 36 ? 2 : 6;
      if (probationMonths > maxProbation) {
        issues.push({
          field: 'probationMonths',
          severity: 'BLOCK',
          message:
            maxProbation === 0
              ? '依据《劳动合同法》第 19 条，合同期限不满 3 个月不得约定试用期'
              : `依据《劳动合同法》第 19 条，${termMonths} 个月期限合同试用期不得超过 ${maxProbation} 个月`,
        });
      }
    }
  }

  // 4. 违约金比例超过 30% 司法酌减强预警（不阻断但标红）
  const penaltyPct = Number(vars.penaltyPercent ?? 0);
  if (penaltyPct > 30) {
    issues.push({
      field: 'penaltyPercent',
      severity: 'WARN',
      message: '违约金超过合同总额 30% 易被法院认定过高予以酌减，建议控制在 20%–30% 内',
    });
  }

  return issues;
}
```

---

## 4. 每日 08:30 CST 履约节点幂等巡检与按人隔离投递

> **目标文件（新增）**：`packages/core-domains/src/legal/domain/alert-recipient-router.ts`、`apps/job-worker/src/handlers/legal-ledger-alert-sweep.handler.ts`
> **审查要点**：① `resolveLegalAlertRecipients` 严守 `store_id IS NULL` 仅投老板、`store_id = X` 仅投老板 + 本店 ACTIVE 店长、`store_operator` 物理 0 投递；② 条件原子更新 `alert_dXX_sent_at IS NULL RETURNING` 保证分布式 100% 幂等；③ 同人同日多条合并防刷屏。

```ts
// 拟新增：packages/core-domains/src/legal/domain/alert-recipient-router.ts
export interface ActiveTenantUser {
  readonly userId: UserId;
  readonly role: UserRole;
  readonly storeId: StoreId | null;
  readonly status: 'ACTIVE' | 'DISABLED';
}

/** 合同履约预警 & 企微高危客诉 946 播报收件人纯函数路由（零越权不变量） */
export function resolveLegalAlertRecipients(
  users: readonly ActiveTenantUser[],
  targetStoreId: StoreId | null,
): UserId[] {
  const recipients: UserId[] = [];
  for (const u of users) {
    if (u.status !== 'ACTIVE') continue;
    if (u.role === 'tenant_owner') {
      recipients.push(u.userId);
      continue;
    }
    // 总部级合同（targetStoreId === null）严禁投递给任何店长；运营全场景物理排除
    if (u.role === 'store_manager' && targetStoreId !== null && u.storeId === targetStoreId) {
      recipients.push(u.userId);
    }
  }
  return recipients;
}

/** 按东八区自然日计算节点命中的最高优先级提醒档位 */
export function resolveAlertTier(daysLeft: number): 'D7' | 'D15' | 'D30' | null {
  if (daysLeft <= 7) return 'D7';
  if (daysLeft <= 15) return 'D15';
  if (daysLeft <= 30) return 'D30';
  return null;
}
```

```ts
// 拟新增：apps/job-worker/src/handlers/legal-ledger-alert-sweep.handler.ts（核心单租户执行骨架）
async function sweepSingleTenant(db: LingShuDb, tenantId: TenantId, todayCn: string, now: Date) {
  await withTenantTransaction(db, tenantId, async (tx) => {
    // 1. 仅查询 ACTIVE/EXPIRING_SOON 台账下 due_date <= todayCn + 30d 的 PENDING 节点
    const candidates = await legalLedgerRepository.listDuePendingNodes(tx, tenantId, todayCn, 30);
    if (candidates.length === 0) return;

    const claimedItems: Array<{
      readonly ledgerId: LegalContractLedgerId;
      readonly storeId: StoreId | null;
      readonly title: string;
      readonly counterpartyName: string;
      readonly nodeLabel: string;
      readonly daysLeft: number;
      readonly tier: 'D7' | 'D15' | 'D30';
    }> = [];

    // 2. 逐条条件原子占位（WHERE alert_dXX_sent_at IS NULL RETURNING），并发重跑 100% 幂等
    const ledgerIdsToPromote = new Set<LegalContractLedgerId>();
    for (const row of candidates) {
      const tier = resolveAlertTier(row.daysLeft);
      if (!tier) continue;
      const claimed = await legalLedgerRepository.claimNodeAlertTierAtomic(tx, tenantId, row.nodeId, tier, now);
      if (!claimed) continue;
      claimedItems.push({ ...row, tier });
      ledgerIdsToPromote.add(row.ledgerId);
    }
    if (claimedItems.length === 0) return;

    // 2.5 同步将命中临期节点且原状态为 ACTIVE 的台账批量推进为 EXPIRING_SOON（与列表实时视图保持一致）
    await legalLedgerRepository.markActiveLedgersExpiringSoon(tx, tenantId, [...ledgerIdsToPromote], now);

    // 3. 按收件人精准分组（合并同日多条防刷屏）
    const activeUsers = await userRepository.listByTenant(tx, tenantId);
    const bucketByUser = new Map<UserId, typeof claimedItems>();
    for (const item of claimedItems) {
      const recipients = resolveLegalAlertRecipients(activeUsers, item.storeId);
      for (const uid of recipients) {
        const list = bucketByUser.get(uid) ?? [];
        list.push(item);
        bucketByUser.set(uid, list);
      }
    }

    // 4. 批量写入 946 proactive_broadcast_items
    const inserts: InsertBroadcastItemInput[] = [];
    for (const [userId, items] of bucketByUser.entries()) {
      const minDays = Math.min(...items.map((i) => i.daysLeft));
      const tone = minDays <= 7 ? 'danger' : minDays <= 15 ? 'warning' : 'brand';
      const first = items[0]!;
      const title =
        items.length === 1
          ? `合同履约提醒：${first.title} 距${first.nodeLabel}还有 ${Math.max(0, first.daysLeft)} 天`
          : `今日有 ${items.length} 份合同临近关键期限`;
      inserts.push({
        userId,
        broadcastKind: 'THRESHOLD_ALERT',
        title,
        cardPayload: {
          broadcastKind: 'THRESHOLD_ALERT',
          title,
          timestampLabel: '08:30 巡检',
          tone,
          summaryText: items
            .slice(0, 3)
            .map((i) => `「${i.title}」（${i.counterpartyName}）${i.daysLeft < 0 ? `已逾期 ${-i.daysLeft} 天` : `剩 ${i.daysLeft} 天`}`)
            .join('；'),
          primaryNavPath: items.length === 1 ? `/legal?tab=ledger&ledgerId=${first.ledgerId}` : '/legal?tab=ledger&filter=expiring',
          primaryNavLabel: '立即处理',
        },
      });
    }
    await proactiveBroadcastRepository.insertMany(tx, tenantId, inserts);
  });
}
```

---

## 5. 927 企微侧边栏（340px）客诉急救超时降级、980 合规闸门与防重上报

> **目标文件（修改/新增）**：`packages/core-domains/src/wecom/ports.ts`、`apps/api/src/app.ts`（`WecomModelPort` 适配器）、`packages/core-domains/src/wecom/services/wecom-sidebar-copilot.service.ts`、`packages/core-domains/src/wecom/domain/complaint-first-aid.ts`
> **审查要点**：① 复用 `executeSidebarAiWithZeroOverdraft(kind: 'COMPLAINT_AID')`（配套 `wecom_sidebar_ai_usage_monthly.complaint_aid_count`）；② 8 秒 `AbortController` 透传 `signal` 中止底层上游请求防孤儿成本，超时/异常自动释冻 Hold 并降级返回本地确定性禁说雷区（`NFR-04`）；③ 全部 `safeScripts` 强制过 980 合规闸门（`complianceGuard.checkFields` + `rewriteFields`，仍未通过以本地安全话术兜底）；④ 10 分钟 Redis 防重上报 + 按门店投递 946 + 调用 `invalidateDashboardSnapshotCache`。

```ts
// 拟新增方法：WecomSidebarCopilotService.runSingleChatComplaintFirstAid
async function runSingleChatComplaintFirstAid(
  principal: WecomSidebarPrincipal,
  traceId: TraceId,
  input: {
    readonly externalUserId: string;
    readonly storeId?: StoreId;
    readonly scene: 'REFUND_DEMAND' | 'THREAT_12315' | 'QUALITY_DOUBT' | 'SUSPECTED_FRAUD';
    readonly customerMessage: string;
    readonly idempotencyKey?: string;
  },
): Promise<SidebarComplaintFirstAidResultDto> {
  const ctx = buildSidebarTenantContext(principal, traceId);
  const brief = await this.getSingleChatBrief(principal, input.externalUserId);
  const fallback = getLocalComplaintFallback(input.scene);

  try {
    const exec = await executeSidebarAiWithZeroOverdraft(principal, ctx, {
      kind: 'COMPLAINT_AID',
      idempotencyKey: input.idempotencyKey ?? `sidebar:aid:${principal.tenantId}:${principal.wecomMemberId}:${Date.now()}`,
      runLlmAndCompliance: async (billingRef) => {
        // 融合 976 企业自有退费/售后政策
        const policySnippets = deps.kbSearchPort
          ? (await deps.kbSearchPort.search(ctx, { query: '退费 售后 客诉 退款政策', storeId: principal.storeScope.resolvedStoreId ?? undefined, topK: 2 }))
              .map((s) => `${s.title}：${s.content.slice(0, 200)}`)
          : [];

        // 8 秒硬超时保护：透传 AbortSignal 立即中止底层 LLM 请求，杜绝孤儿成本
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(new Error('COMPLAINT_AID_TIMEOUT')), 8_000);
        let generated;
        try {
          generated = await deps.modelPort.generateComplaintFirstAid!(ctx, {
            scene: input.scene,
            customerMessage: input.customerMessage,
            customerContext: `客户：${brief.contact.displayName}；门店：${brief.contact.storeName ?? '默认门店'}；阶段：${brief.stage ?? '未建档'}`,
            policySnippets,
            billingContext: billingRef,
            signal: ac.signal,
          });
        } finally {
          clearTimeout(timer);
        }

        // 全部生成话术 100% 过 980 合规闸门；改写仍未通过者以本地安全兜底话术替换，严禁放回原文
        const safeScripts: Array<{ readonly styleLabel: string; readonly text: string; readonly compliancePassed: boolean }> = [];
        for (const [idx, script] of generated.safeScripts.slice(0, 2).entries()) {
          const chk = await deps.complianceGuard.checkFields(ctx, {
            text: script.text,
            channel: 'WECHAT_PRIVATE',
            scene: 'private_assist',
            aiDisclosureIncluded: true,
          });
          if (chk.decision === 'PASS') {
            safeScripts.push({ styleLabel: script.styleLabel, text: script.text, compliancePassed: true });
          } else {
            const rw = await deps.complianceGuard.rewriteFields(ctx, {
              text: script.text,
              mode: 'auto',
              channel: 'WECHAT_PRIVATE',
            });
            const candidateText = rw.rewrittenText?.trim();
            const recheck = candidateText
              ? await deps.complianceGuard.checkFields(ctx, {
                  text: candidateText,
                  channel: 'WECHAT_PRIVATE',
                  scene: 'private_assist',
                  aiDisclosureIncluded: true,
                })
              : null;
            safeScripts.push(
              recheck?.decision === 'PASS' && candidateText
                ? { styleLabel: script.styleLabel, text: candidateText, compliancePassed: true }
                : { ...fallback.safeScripts[idx % fallback.safeScripts.length]!, compliancePassed: true },
            );
          }
        }

        return {
          result: {
            degraded: false,
            forbiddenPhrases: generated.forbiddenPhrases.slice(0, 3),
            safeScripts,
            evidenceTips: generated.evidenceTips.slice(0, 2),
            disclaimer: LEGAL_COPY.DISCLAIMER_INLINE,
          },
          actualPoints: generated.usage.points,
          costCnyMicros: generated.usage.costCnyMicros,
          breakdown: [generated.usage],
        };
      },
    });
    return { ...exec.data, quotaRemaining: exec.quotaRemaining };
  } catch (err) {
    // 业务显式拦截（额度耗尽/余额不足/频控）直接透出；仅超时或模型故障走本地降级防白屏
    if (err instanceof AppError && ['WECOM_SIDEBAR_AI_QUOTA_EXCEEDED', 'CREDIT_INSUFFICIENT'].includes(err.code)) {
      throw err;
    }
    deps.logger.warn({ err, traceId, tenantId: principal.tenantId }, '企微客诉急救模型超时/异常，已自动切换本地急救防线');
    return {
      degraded: true,
      degradedNotice: '网络波动，已为您切换本地急救防线，请先避开以下自认雷区并稳住顾客情绪。',
      forbiddenPhrases: fallback.forbiddenPhrases,
      safeScripts: fallback.safeScripts,
      evidenceTips: fallback.evidenceTips,
      disclaimer: LEGAL_COPY.DISCLAIMER_INLINE,
      quotaRemaining: brief.aiQuotaState.remaining,
    };
  }
}
```

---

## 6. 908 经营驾驶舱 2 类法务异常探针与非救火态边界

> **目标文件（修改）**：`packages/db/src/repositories/dashboard-alerts.repository.ts`、`apps/api/src/modules/dashboard/dashboard.constants.ts`、`apps/api/src/modules/dashboard/dashboard-snapshot.service.ts`
> **审查要点**：① `store_operator` 物理不查表（`includeLegalProbes = false`）；② 店长严禁查到 `store_id IS NULL` 总部合同；③ `LEGAL_CONTRACT_EXPIRING` 标 `CRITICAL` 红灯但不强制整屏切入 `FIREFIGHT` 救火态。

```ts
// 拟议扩展：packages/db/src/repositories/dashboard-alerts.repository.ts (probeAlerts 内部新增)
let legalExpiringTotal = 0;
let legalExpiringCritical = 0;
let legalEscalatedOpenCount = 0;
let legalEscalatedOver24hCount = 0;
let legalEscalatedLatestId: string | null = null;

if (opts.includeLegalProbes) {
  // 老板全店视角包含总部级(storeId IS NULL)，店长或单店筛选仅严格匹配 storeList
  const legalStoreFilter =
    opts.isOwner && !opts.isPartialStoreScope
      ? undefined
      : storeList.length > 0
        ? inArray(legalContractLedgers.storeId, storeList)
        : sql`FALSE`;

  const todayCn = formatShanghaiDateKey(now);
  const cutoff15d = addDaysDateKey(todayCn, 15);
  const cutoff7d = addDaysDateKey(todayCn, 7);

  const [expRow] = await tx
    .select({
      total: sql<number>`COUNT(DISTINCT ${legalContractLedgers.id})::int`,
      critical: sql<number>`COUNT(DISTINCT ${legalContractLedgers.id}) FILTER (WHERE ${legalLedgerNodes.dueDate} <= ${cutoff7d})::int`,
    })
    .from(legalLedgerNodes)
    .innerJoin(
      legalContractLedgers,
      and(eq(legalContractLedgers.tenantId, tenantId), eq(legalContractLedgers.id, legalLedgerNodes.ledgerId)),
    )
    .where(
      scope.where(
        legalLedgerNodes,
        eq(legalLedgerNodes.status, 'PENDING'),
        lte(legalLedgerNodes.dueDate, cutoff15d),
        isNull(legalContractLedgers.deletedAt),
        inArray(legalContractLedgers.status, ['ACTIVE', 'EXPIRING_SOON']),
        ...(legalStoreFilter ? [legalStoreFilter] : []),
      ),
    );
  legalExpiringTotal = Number(expRow?.total ?? 0);
  legalExpiringCritical = Number(expRow?.critical ?? 0);

  // 高危客诉探针（927 企微侧边栏上报且 status = 'OPEN'）
  const disputeStoreFilter =
    opts.isOwner && !opts.isPartialStoreScope
      ? undefined
      : storeList.length > 0
        ? inArray(legalDisputeCases.storeId, storeList)
        : sql`FALSE`;

  const [dispRow] = await tx
    .select({
      total: sql<number>`COUNT(*)::int`,
      over24h: sql<number>`COUNT(*) FILTER (WHERE ${legalDisputeCases.createdAt} < ${approval24hCutoff})::int`,
      latestId: sql<string | null>`(ARRAY_AGG(${legalDisputeCases.id} ORDER BY ${legalDisputeCases.createdAt} DESC))[1]`,
    })
    .from(legalDisputeCases)
    .where(
      scope.where(
        legalDisputeCases,
        isNull(legalDisputeCases.deletedAt),
        eq(legalDisputeCases.caseType, 'COMPLAINT_12315'),
        eq(legalDisputeCases.sourceChannel, 'WECOM_SIDEBAR'),
        eq(legalDisputeCases.status, 'OPEN'),
        ...(disputeStoreFilter ? [disputeStoreFilter] : []),
      ),
    );
  legalEscalatedOpenCount = Number(dispRow?.total ?? 0);
  legalEscalatedOver24hCount = Number(dispRow?.over24h ?? 0);
  legalEscalatedLatestId = dispRow?.latestId ?? null;
}

// apps/api/src/modules/dashboard/dashboard-snapshot.service.ts：
// 1. LEGAL_CONTRACT_EXPIRING 不强制整屏切入救火态（FR-C02）
const hasCriticalAlert = alerts.some(
  (a) => a.severity === 'CRITICAL' && a.code !== 'LEGAL_CONTRACT_EXPIRING',
);

// 2. 公共有界 908 驾驶舱快照缓存失效 Helper（置于 packages/redis，供 packages/core-domains 与 apps/api 统一复用，零反向依赖）
export async function invalidateDashboardSnapshotCache(redis: Redis, tenantId: TenantId): Promise<void> {
  const pattern = `ls:${tenantId}:dashboard:snap:*`;
  let cursor = '0';
  const MAX_SCAN_ROUNDS = 20;
  for (let round = 0; round < MAX_SCAN_ROUNDS; round++) {
    const [nextCursor, keys] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 100);
    if (keys.length > 0) {
      await redis.unlink(...keys).catch(() => undefined);
    }
    cursor = nextCursor;
    if (cursor === '0') break;
  }
}

// 3. LEGAL_FILE_PURGE 端口与队列 Payload 泛化（兼容台账软删与存量 reviewId 在途消息）
export interface LegalFilePurgeJobPayload {
  readonly tenantId: TenantId;
  readonly traceId: TraceId;
  readonly entityId?: string; // 903 泛化主键（可为 LegalContractReviewId 或 LegalContractLedgerId）
  readonly reviewId?: LegalContractReviewId; // 向后兼容存量在途消息
  readonly fileIds: readonly FileId[];
}
// 入队 jobId = `legal_purge_${input.entityId}`；消费端读取 `payload.entityId ?? payload.reviewId`
```
