# Feature 934 供评审的代码设计附录（CODE_DESIGN）

> 关联主方案：[TECH_DESIGN.md](TECH_DESIGN.md) | 性质：**设计示意与审查骨架（未写入生产源码、未运行测试）** | 适用范围：L4 方案复评核心契约、DDL 与 `jsonb` 迁移、白名单防连坐门禁、单槽位串行接力与统一锁序账本、935 扫码刷新、944 扩展及 A2UI 契约核查

---

## 1. 数据库 Schema、`client.ts` 守卫注册与 `0051` 幂等迁移契约

**拟新增/修改文件**：`packages/db/src/schema/geo.ts`、`packages/db/src/client.ts`、`packages/db/src/index.ts`、`packages/db/migrations/0051_geo_sandwich_tables.sql`
**审查重点**：
1. 零物理外键 DDL、全逻辑外键带 `tenant_id` 前置索引、全表全列中文 `COMMENT`；
2. `geoSchema` 注册至 `packages/db/src/client.ts` 的 `schema` 对象，使 9 张租户表自动进入 `TENANT_TABLE_REGISTRY.strictTenantTables`（`geo_source_authority_graph` 无 `tenant_id` 列除外）；
3. `geo_tenant_states` 移除冗余 `expiry_grace_deadline_at`（直接读 `subscriptions.gracePeriodEnd` 真源）；
4. `geo_probe_runs` 增 `request_fingerprint`，`geo_probe_results` 增 `error_code` 与 `word_settled BOOLEAN NOT NULL DEFAULT FALSE`；
5. `geo_anchor_pages` 增 `city`、`industry_code`（支持 `/directory` 索引过滤）与 `snapshot_version`（乐观锁）；
6. `0051` 旧 Skill 迁移使用真实列 `agent_skills.enabled = FALSE` 与 `jsonb_array_elements_text` + `jsonb_agg` 重建 `jsonb` 列（`pinned_skill_codes` 严格保持 ≤ 2 席）。

```ts
// 设计示意：packages/db/src/client.ts（局部 diff — 纳入运行时 SQL 防串租守卫）
import * as geoSchema from './schema/geo.js';

export const schema = {
  // ... 既有 schema
  ...desktopSchema,
  ...geoSchema, // 新增：自动注册 9 张 GEO 租户表至 TENANT_TABLE_REGISTRY
};
```

```sql
-- 设计示意：packages/db/migrations/0051_geo_sandwich_tables.sql（核心片段）

CREATE TABLE IF NOT EXISTS geo_tenant_states (
  tenant_id TEXT PRIMARY KEY,
  trial_diagnosis_used INTEGER NOT NULL DEFAULT 0,
  trial_draft_used INTEGER NOT NULL DEFAULT 0,
  downgrade_grace_deadline_at TIMESTAMPTZ,
  downgrade_source_plan TEXT,
  downgrade_retained_store_id TEXT,
  -- 订阅到期宽限期直接读 subscriptions.grace_period_end 真源，此处绝不冗余落库
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
COMMENT ON TABLE geo_tenant_states IS 'GEO租户级生命周期与一次性体验计数状态表';
COMMENT ON COLUMN geo_tenant_states.tenant_id IS '租户ID（主键，逻辑关联tenants.id）';
COMMENT ON COLUMN geo_tenant_states.downgrade_grace_deadline_at IS 'PRO降级LITE多门店收敛7天宽限期截止时间';

CREATE TABLE IF NOT EXISTS geo_monthly_quotas (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  period_ym TEXT NOT NULL,
  desktop_probe_reserved INTEGER NOT NULL DEFAULT 0,
  desktop_probe_used INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX uq_geo_monthly_quotas_tenant_period
  ON geo_monthly_quotas (tenant_id, period_ym);

CREATE TABLE IF NOT EXISTS geo_probe_runs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  probe_mode TEXT NOT NULL,
  trigger_source TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'RUNNING',
  word_credits_reserved INTEGER NOT NULL DEFAULT 0,
  word_credits_charged INTEGER NOT NULL DEFAULT 0,
  word_credits_refunded INTEGER NOT NULL DEFAULT 0,
  idempotency_key TEXT NOT NULL,
  request_fingerprint TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX uq_geo_probe_runs_tenant_idem
  ON geo_probe_runs (tenant_id, idempotency_key);

CREATE TABLE IF NOT EXISTS geo_probe_results (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  probe_run_id TEXT NOT NULL,
  keyword_id TEXT NOT NULL,
  engine TEXT NOT NULL,
  desktop_execution_id TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING',
  error_code TEXT,
  word_settled BOOLEAN NOT NULL DEFAULT FALSE,
  brand_mentioned BOOLEAN,
  brand_rank INTEGER,
  answer_summary TEXT,
  cited_domains JSONB NOT NULL DEFAULT '[]'::jsonb,
  cited_urls_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  competitors_mentioned JSONB NOT NULL DEFAULT '[]'::jsonb,
  screenshot_cos_key TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_geo_probe_results_run_settled
  ON geo_probe_results (tenant_id, probe_run_id, word_settled);
CREATE INDEX idx_geo_probe_results_pending_queue
  ON geo_probe_results (tenant_id, status, created_at ASC)
  WHERE status = 'PENDING';
CREATE INDEX idx_geo_probe_results_desktop_exec
  ON geo_probe_results (desktop_execution_id)
  WHERE desktop_execution_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS geo_anchor_pages (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT,
  tenant_slug TEXT NOT NULL,
  store_slug TEXT,
  city TEXT,
  industry_code TEXT,
  template_code TEXT NOT NULL DEFAULT 'GENERAL',
  index_state TEXT NOT NULL DEFAULT 'PREVIEW_NOINDEX',
  compliance_state TEXT NOT NULL DEFAULT 'PENDING',
  facts_complete BOOLEAN NOT NULL DEFAULT FALSE,
  approved_for_publish BOOLEAN NOT NULL DEFAULT FALSE,
  admin_force_offline BOOLEAN NOT NULL DEFAULT FALSE,
  admin_offline_reason TEXT,
  auto_refresh_on_compliance_pass BOOLEAN NOT NULL DEFAULT FALSE,
  snapshot_version INTEGER NOT NULL DEFAULT 1,
  published_snapshot_json JSONB,
  draft_snapshot_json JSONB,
  pending_diff_json JSONB,
  conversion_config_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  crawler_hits_30d INTEGER NOT NULL DEFAULT 0,
  last_crawled_at TIMESTAMPTZ,
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);
-- 全局唯一路由防碰撞（无 /p/ 前缀）
CREATE UNIQUE INDEX uq_geo_anchor_pages_public_slug
  ON geo_anchor_pages (LOWER(tenant_slug), COALESCE(LOWER(store_slug), ''))
  WHERE deleted_at IS NULL;
CREATE INDEX idx_geo_anchor_pages_tenant_store
  ON geo_anchor_pages (tenant_id, store_id) WHERE deleted_at IS NULL;
-- 覆盖 /sitemap.xml 与 /directory?city=&industry= 公开查询
CREATE INDEX idx_geo_anchor_pages_directory
  ON geo_anchor_pages (index_state, city, industry_code, updated_at DESC)
  WHERE deleted_at IS NULL;

-- 寄生分发稿件表（存储知乎/百家号/公众号/手动包标题、正文、合规模态与发布状态）
CREATE TABLE IF NOT EXISTS geo_syndicate_contents (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  keyword_id TEXT NOT NULL,
  channel TEXT NOT NULL,
  publish_mode TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  body_markdown TEXT NOT NULL,
  cover_cos_key TEXT,
  soft_attribution_code TEXT,
  compliance_state TEXT NOT NULL DEFAULT 'PENDING',
  approval_id TEXT,
  desktop_execution_id TEXT,
  publish_status TEXT NOT NULL DEFAULT 'DRAFT',
  published_url TEXT,
  idempotency_key TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX uq_geo_syndicate_contents_tenant_idem
  ON geo_syndicate_contents (tenant_id, idempotency_key);
CREATE INDEX idx_geo_syndicate_contents_tenant_status
  ON geo_syndicate_contents (tenant_id, publish_status, created_at DESC)
  WHERE deleted_at IS NULL;
CREATE INDEX idx_geo_syndicate_contents_desktop_exec
  ON geo_syndicate_contents (desktop_execution_id)
  WHERE desktop_execution_id IS NOT NULL;
COMMENT ON TABLE geo_syndicate_contents IS 'GEO寄生分发合规稿件与系统内发布状态表';
COMMENT ON COLUMN geo_syndicate_contents.title IS '稿件标题';
COMMENT ON COLUMN geo_syndicate_contents.summary IS '稿件摘要（用于A2UI审批卡预览）';
COMMENT ON COLUMN geo_syndicate_contents.body_markdown IS '稿件Markdown正文内容';
COMMENT ON COLUMN geo_syndicate_contents.cover_cos_key IS '封面图租户隔离COS路径（可选）';
COMMENT ON COLUMN geo_syndicate_contents.soft_attribution_code IS '关联944软归因暗号或活码渠道标识（可选）';

-- 平台级脱敏信源权重图谱（物理无 tenant_id，严禁落租户私有字段）
CREATE TABLE IF NOT EXISTS geo_source_authority_graph (
  id TEXT PRIMARY KEY,
  industry_code TEXT NOT NULL,
  engine TEXT NOT NULL,
  cited_domain TEXT NOT NULL,
  content_form_tag TEXT NOT NULL,
  window_days INTEGER NOT NULL,
  citation_count INTEGER NOT NULL DEFAULT 0,
  weighted_rank_score BIGINT NOT NULL DEFAULT 0,
  last_aggregated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX uq_geo_source_graph_key
  ON geo_source_authority_graph (industry_code, engine, cited_domain, content_form_tag, window_days);

-- 所有 9 张租户表统一启用 FORCE RLS（geo_source_authority_graph 除外）
ALTER TABLE geo_anchor_pages ENABLE ROW LEVEL SECURITY;
ALTER TABLE geo_anchor_pages FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON geo_anchor_pages
  USING (current_setting('app.is_platform_admin', true) = 'true'
         OR tenant_id = current_setting('app.current_tenant_id', true))
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true'
              OR tenant_id = current_setting('app.current_tenant_id', true));

-- 935 desktop_executions 补齐短效验证二维码介质列（仅存 cosKey + 过期元信息，绝不存预签名 URL）
ALTER TABLE desktop_executions
  ADD COLUMN IF NOT EXISTS human_verify_media_json JSONB;
COMMENT ON COLUMN desktop_executions.human_verify_media_json IS 'NEED_HUMAN阶段短效验证介质元信息(仅含租户隔离cosKey，不含预签名URL)';

-- 旧 3 个占位 Skill 零残留禁用（agent_skills 无 status 列，保留 deleted_at IS NULL 供历史会话只读）
UPDATE agent_skills
  SET enabled = FALSE, updated_at = NOW()
  WHERE skill_code IN ('geo_keyword_layout', 'geo_local_qa', 'geo_exposure_audit')
    AND enabled = TRUE;

-- 存量 tenant_agent_bindings jsonb 数组幂等替换（不使用 array_remove，pinned 严守 ≤ 2 席上限）
UPDATE tenant_agent_bindings
SET
  assigned_skill_codes = COALESCE((
    SELECT jsonb_agg(DISTINCT code)
    FROM (
      SELECT elem AS code
      FROM jsonb_array_elements_text(COALESCE(assigned_skill_codes, '[]'::jsonb)) AS elem
      WHERE elem NOT IN ('geo_keyword_layout', 'geo_local_qa', 'geo_exposure_audit')
      UNION
      SELECT unnest(ARRAY[
        'geo_ai_diagnosis',
        'geo_anchor_page_architect',
        'geo_syndicate_content_writer',
        'geo_intent_keyword_strategy',
        'geo_poi_consistency_audit'
      ])
    ) s
  ), '[]'::jsonb),
  pinned_skill_codes = COALESCE((
    SELECT jsonb_agg(code ORDER BY ord)
    FROM (
      SELECT code, ROW_NUMBER() OVER () AS ord
      FROM (
        SELECT elem AS code
        FROM jsonb_array_elements_text(COALESCE(pinned_skill_codes, '[]'::jsonb)) AS elem
        WHERE elem NOT IN ('geo_keyword_layout', 'geo_local_qa', 'geo_exposure_audit')
      ) kept
      LIMIT 2
    ) capped
  ), '[]'::jsonb),
  updated_at = NOW()
WHERE agent_code = 'geo'
  AND (
    assigned_skill_codes ?| ARRAY['geo_keyword_layout', 'geo_local_qa', 'geo_exposure_audit']
    OR pinned_skill_codes ?| ARRAY['geo_keyword_layout', 'geo_local_qa', 'geo_exposure_audit']
  );
```

> 省略边界：其余 3 张租户表（`geo_intent_keywords`、`geo_anchor_slug_redirects`、`geo_poi_audits`）遵循同构的 `COMMENT ON` + 逻辑外键索引 + `FORCE RLS` 模板；`agent_preset_versions`（`bound_skill_codes`、`featured_skill_codes`）采用同构 `jsonb_array_elements_text` + `jsonb_agg` 替换（`featured_skill_codes` 保持官方推荐顺序）。

---

## 2. 公开只读 `*Platform` 隔离、白名单防连坐门禁与 Slug 防抢占

**拟新增文件**：`packages/db/src/repositories/geo.repository.ts`（公开只读 `*Platform` 方法）、`packages/core-domains/src/geo/domain/geo-anchor-gate.ts`、`geo-slug.ts`
**审查重点**：
1. 公开 SSR 与公开留资反查使用 `PlatformTx` + `*Platform` 命名，满足 `FORCE RLS` 与门禁 T2，且仅投影公开白名单列（严禁投影 `draft_snapshot_json`/`pending_diff_json`/`admin_offline_reason`）；
2. `evaluateAnchorIndexability` 直接复用 `@lingshu/shared` 的 7 态 `SubscriptionStatus` 实行**严格白名单放行**（阻断 `INACTIVE` 穿透），并输出 `servePublicBody: boolean`（`adminForceOffline=true` 时返回 `410 Gone`）；
3. JSON-LD 序列化转义 `<` → `\u003c` 防 XSS。

```ts
// 设计示意：packages/db/src/repositories/geo.repository.ts（公开只读 *Platform 白名单投影）
export interface PublicAnchorPageProjection {
  readonly id: GeoAnchorPageId;
  readonly tenantId: TenantId;
  readonly storeId: StoreId | null;
  readonly tenantSlug: string;
  readonly storeSlug: string | null;
  readonly city: string | null;
  readonly industryCode: string | null;
  readonly templateCode: GeoTemplateCode;
  readonly indexState: GeoIndexState;
  readonly adminForceOffline: boolean;
  readonly publishedSnapshotJson: PublicAnchorSnapshot | null;
  readonly conversionConfigJson: PublicConversionConfig;
  readonly updatedAt: Date;
}

// 仅投影公开白名单列，严禁返回 draft_snapshot_json / pending_diff_json / admin_offline_reason
export async function findPublicAnchorPageBySlugPlatform(
  tx: PlatformTx,
  tenantSlug: string,
  storeSlug: string | null,
): Promise<PublicAnchorPageProjection | null> {
  // WHERE LOWER(tenant_slug) = LOWER(tenantSlug) AND COALESCE(LOWER(store_slug), '') = COALESCE(LOWER(storeSlug), '') AND deleted_at IS NULL
  return queryPublicAnchorProjection(tx, { tenantSlug, storeSlug });
}

export async function listIndexableAnchorPagesPlatform(
  tx: PlatformTx,
  filter: { city?: string; industryCode?: string; offset: number; limit: number },
): Promise<readonly PublicAnchorPageProjection[]> {
  // /sitemap.xml 强制 Math.min(filter.limit, 50_000)；WHERE index_state = 'INDEXABLE' AND deleted_at IS NULL
  return queryIndexableAnchorProjections(tx, filter);
}
```

```ts
// 设计示意：packages/core-domains/src/geo/domain/geo-anchor-gate.ts
import type { PlanCode, SubscriptionStatus } from '@lingshu/shared';

export type GeoIndexState =
  | 'PREVIEW_NOINDEX'
  | 'INDEXABLE'
  | 'BLOCKED_NOINDEX'
  | 'DOWNGRADED_NOINDEX';

export interface AnchorGateInput {
  planCode: PlanCode;
  subscriptionStatus: SubscriptionStatus; // 完整复用 7 态枚举（含 INACTIVE / PENDING_DOWNGRADE）
  expiryGraceExpired: boolean;            // 直接由 subscriptions.gracePeriodEnd < now 计算
  isWithinStoreIndexQuota: boolean;
  complianceState: 'PENDING' | 'PASS' | 'REJECTED';
  factsComplete: boolean;
  approvedForPublish: boolean;
  adminForceOffline: boolean;
}

export function evaluateAnchorIndexability(input: AnchorGateInput): {
  indexState: GeoIndexState;
  robotsMeta: 'index,follow' | 'noindex,nofollow';
  includeInSitemapAndDirectory: boolean;
  servePublicBody: boolean; // false 时 SSR 与 llms.txt 均返回 410 Gone 安全占位
  blockReason?: string;
} {
  if (input.adminForceOffline) {
    return noindex('BLOCKED_NOINDEX', 'ADMIN_FORCE_OFFLINE', false);
  }
  if (input.complianceState !== 'PASS') {
    return noindex('BLOCKED_NOINDEX', 'COMPLIANCE_NOT_PASSED', true);
  }
  if (input.planCode === 'TRIAL' || input.subscriptionStatus === 'TRIAL') {
    return noindex('PREVIEW_NOINDEX', 'TRIAL_PREVIEW_ONLY', true);
  }

  // 严格白名单放行：仅 ACTIVE / PENDING_DOWNGRADE / 未过期 GRACE_PERIOD 允许继续；INACTIVE 等一律拦截
  const subscriptionEligible =
    input.subscriptionStatus === 'ACTIVE' ||
    input.subscriptionStatus === 'PENDING_DOWNGRADE' ||
    (input.subscriptionStatus === 'GRACE_PERIOD' && !input.expiryGraceExpired);

  if (!subscriptionEligible || !input.isWithinStoreIndexQuota) {
    return noindex('DOWNGRADED_NOINDEX', 'PLAN_OR_STORE_QUOTA_EXCEEDED', true);
  }
  if (!input.factsComplete || !input.approvedForPublish) {
    return noindex('PREVIEW_NOINDEX', 'FACTS_OR_APPROVAL_PENDING', true);
  }
  return {
    indexState: 'INDEXABLE',
    robotsMeta: 'index,follow',
    includeInSitemapAndDirectory: true,
    servePublicBody: true,
  };
}

function noindex(indexState: GeoIndexState, blockReason: string, servePublicBody: boolean) {
  return {
    indexState,
    robotsMeta: 'noindex,nofollow' as const,
    includeInSitemapAndDirectory: false,
    servePublicBody,
    blockReason,
  };
}

/** JSON-LD 防 XSS 序列化：转义 < > & 及行分隔符，阻断 </script> 逃逸 */
export function serializeSafeJsonLd(payload: Record<string, unknown>): string {
  return JSON.stringify(payload)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}
```

---

## 3. 桌面端真探针单槽位串行接力、统一锁序与全败退还

**拟新增文件**：`packages/core-domains/src/geo/services/geo-probe.service.ts`
**审查重点**：
1. 幂等校验含 `request_fingerprint`（同键异参返回 `409 IDEMPOTENCY_CONFLICT`）；
2. **全链路统一锁序：先锁 `geo_monthly_quotas`，再锁/写 `geo_probe_runs`**，消除 AB-BA 死锁；
3. 事务外仅派发队首 1 条（单槽位在途 ≤ 1，彻底避免撞 935 `409 DESKTOP_SLOT_BUSY` 与 `429 DESKTOP_QUEUE_FULL`），派发异常立即落 `FAILED(NOT_DISPATCHED)` 并触发结算；
4. 935 全部终态出口（`hands.result` / sweeper 超时过期 / 取消 / 解绑）入队 `geo.desktop-exec-settled`，按真实终态分类：`EXPIRED`/`CANCELLED`/`NOT_DISPATCHED` 可退还，`SUCCEEDED`/`FAILED_AFTER_DISPATCH`/`RECONCILE_REQUIRED` 保留扣减，并推进下一条 `PENDING` 接力。

```ts
// 设计示意：packages/core-domains/src/geo/services/geo-probe.service.ts
export const DESKTOP_PROBE_ENGINES = ['DOUBAO', 'DEEPSEEK', 'YUANBAO'] as const;

export type DesktopProbeTerminalClass =
  | 'SUCCEEDED'
  | 'FAILED_NOT_DISPATCHED'  // 含本地派发异常
  | 'EXPIRED'                // 935 离线24h超时未执行
  | 'CANCELLED'              // 人工取消或解绑未执行
  | 'FAILED_AFTER_DISPATCH'  // 已发出执行失败
  | 'RECONCILE_REQUIRED';    // 935 断联未知态（按已发出保留扣减）

const REFUNDABLE_TERMINAL_CODES = new Set<string>(['NOT_DISPATCHED', 'EXPIRED', 'CANCELLED']);

// 1) 发起桌面端真探针：统一锁序（先锁 geo_monthly_quotas → 再写 geo_probe_runs）
export async function reserveDesktopProbeRunInTx(
  tx: TenantTx,
  tenantId: TenantId,
  input: {
    idempotencyKey: string;
    requestFingerprint: string;
    planCode: PlanCode;
    keywordIds: readonly GeoKeywordId[];
    triggerSource: 'MANUAL' | 'PROACTIVE_ROUTINE';
  },
): Promise<{ probeRunId: GeoProbeRunId; deduped: boolean; reservedWords: number }> {
  const existing = await geoRepo.findProbeRunByIdempotencyKey(tx, tenantId, input.idempotencyKey);
  if (existing) {
    if (existing.requestFingerprint !== input.requestFingerprint) {
      throw new AppError('IDEMPOTENCY_CONFLICT', 409, '幂等键冲突：请求参数与首次提交不一致');
    }
    return { probeRunId: existing.id, deduped: true, reservedWords: existing.wordCreditsReserved };
  }

  const limit = getGeoPlanEntitlements(input.planCode).monthlyDesktopProbeWords;
  if (limit <= 0) {
    throw new AppError('GEO_DESKTOP_PROBE_PLAN_REQUIRED', 403, '当前套餐不支持桌面端真探针，请升级至轻量获客组');
  }

  const allowedKeywordIds = await geoRepo.filterActiveKeywordsWithinPlanWindow(
    tx, tenantId, input.keywordIds, getGeoPlanEntitlements(input.planCode).maxIntentKeywords,
  );
  const requestedWords = allowedKeywordIds.length;
  if (requestedWords === 0) {
    throw new AppError('GEO_NO_ELIGIBLE_KEYWORDS', 400, '无可探测的有效意图词');
  }

  // 统一锁序第 1 步：先锁 geo_monthly_quotas（拿锁后二次检查 idempotency_key 消除并发 23505 竞争窗口）
  const periodYm = formatShanghaiYearMonth(new Date());
  const quotaRow = await geoRepo.lockOrCreateMonthlyQuota(tx, tenantId, periodYm);
  const existingAfterLock = await geoRepo.findProbeRunByIdempotencyKey(tx, tenantId, input.idempotencyKey);
  if (existingAfterLock) {
    if (existingAfterLock.requestFingerprint !== input.requestFingerprint) {
      throw new AppError('IDEMPOTENCY_CONFLICT', 409, '幂等键冲突：请求参数与首次提交不一致');
    }
    return { probeRunId: existingAfterLock.id, deduped: true, reservedWords: existingAfterLock.wordCreditsReserved };
  }
  const usedOrReserved = quotaRow.desktopProbeReserved + quotaRow.desktopProbeUsed;
  if (usedOrReserved + requestedWords > limit) {
    throw new AppError('GEO_PROBE_QUOTA_EXCEEDED', 400, `本月桌面端真探针词次不足（${usedOrReserved}/${limit}）`, {
      used: usedOrReserved,
      limit,
    });
  }

  // 统一锁序第 2 步：更新预扣并写 geo_probe_runs + 3×K 条 PENDING（word_settled = false）
  await geoRepo.incrementReservedWords(tx, tenantId, periodYm, requestedWords);
  const run = await geoRepo.createProbeRunAndPendingResults(tx, tenantId, {
    idempotencyKey: input.idempotencyKey,
    requestFingerprint: input.requestFingerprint,
    probeMode: 'DESKTOP_REAL',
    triggerSource: input.triggerSource,
    keywordIds: allowedKeywordIds,
    engines: DESKTOP_PROBE_ENGINES,
    wordCreditsReserved: requestedWords,
  });

  return { probeRunId: run.id, deduped: false, reservedWords: requestedWords };
}

// 2) 事务外单槽位接力派发：claim 时原子推进中间态 DISPATCHING 防并发双 claim；
//    异常落 NOT_DISPATCHED 后入队 geo.desktop-exec-settled 异步结算接力（避免同步递归打穿整批）；
//    935 终态回调支持按 desktop_execution_id 主查 + args_json.probeResultId 兜底反查防崩溃漏绑。
export async function dispatchNextPendingProbeTask(tenantId: TenantId): Promise<void> {
  const nextTask = await withTenantTransaction(db, tenantId, (tx) =>
    geoRepo.claimNextPendingProbeResultIfSlotIdle(tx, tenantId), // 原子更新 PENDING -> DISPATCHING
  );
  if (!nextTask) return;

  try {
    const dispatched = await desktopHandsGateway.dispatchExecution(tenantId, {
      actionCode: mapEngineToActionCode(nextTask.engine),
      slotPurpose: 'GEO_PROBE',
      allowOfflineQueue: true,
      idempotencyKey: `geo_probe_res:${nextTask.id}`,
      payload: { keyword: nextTask.keyword, probeResultId: nextTask.id },
    });
    await withTenantTransaction(db, tenantId, (tx) =>
      geoRepo.bindDesktopExecutionId(tx, tenantId, nextTask.id, dispatched.executionId),
    );
  } catch (err) {
    // 异步入队结算与接力，避免瞬时网络抖动在单次调用内同步递归打穿整批
    await geoJobQueue.enqueueDesktopExecSettled({
      tenantId,
      probeResultId: nextTask.id,
      terminalClass: 'FAILED_NOT_DISPATCHED',
    });
  }
}

// 3) 935 全终态出口统一回调结算（由 geo.desktop-exec-settled 幂等任务调用）
export async function settleProbeEngineResultInTx(
  tx: TenantTx,
  tenantId: TenantId,
  input: {
    probeRunId: GeoProbeRunId;
    probeResultId: GeoProbeResultId;
    keywordId: GeoKeywordId;
    periodYm: string; // 由 run.createdAt 预先查得，确保先锁月度表
    terminalClass: DesktopProbeTerminalClass;
  },
): Promise<{ wordRefunded: boolean; allEnginesTerminal: boolean }> {
  // 统一锁序：先锁 geo_monthly_quotas，再锁 geo_probe_runs（与 reserve 完全一致，零 AB-BA 死锁）
  await geoRepo.lockOrCreateMonthlyQuota(tx, tenantId, input.periodYm);
  await geoRepo.lockProbeRun(tx, tenantId, input.probeRunId);

  await geoRepo.markProbeResultTerminal(tx, tenantId, input.probeResultId, input.terminalClass);
  const siblings = await geoRepo.listProbeResultsForKeyword(tx, tenantId, input.probeRunId, input.keywordId);

  const allTerminal = siblings.every(
    (r) => r.status === 'SUCCEEDED' || r.status === 'FAILED' || r.status === 'CANCELLED',
  );
  if (!allTerminal || siblings.some((r) => r.wordSettled)) {
    return { wordRefunded: false, allEnginesTerminal: allTerminal };
  }

  // 仅当 3 引擎全部属未发出失败（NOT_DISPATCHED / EXPIRED / CANCELLED）才原子退还 1 词次
  const allFailedWithoutDispatch = siblings.every(
    (r) => r.status === 'CANCELLED' || (r.status === 'FAILED' && REFUNDABLE_TERMINAL_CODES.has(r.errorCode ?? '')),
  );

  if (allFailedWithoutDispatch) {
    await geoRepo.releaseReservedWords(tx, tenantId, input.periodYm, 1);
    await geoRepo.markKeywordSettled(tx, tenantId, input.probeRunId, input.keywordId, { refunded: 1, charged: 0 });
    return { wordRefunded: true, allEnginesTerminal: true };
  }

  await geoRepo.commitReservedWords(tx, tenantId, input.periodYm, 1);
  await geoRepo.markKeywordSettled(tx, tenantId, input.probeRunId, input.keywordId, { refunded: 0, charged: 1 });
  return { wordRefunded: false, allEnginesTerminal: true };
}
```

---

## 4. 935 协议扩展、网关校验与公众号 `NEED_HUMAN` 原地刷新

**拟修改文件**：`packages/shared/src/agent-durable.ts`、`packages/db/src/schema/desktop.ts`、`packages/db/src/repositories/desktop.repo.ts`、`apps/api/src/modules/desktop/{desktop-wss.gateway,desktop-wss-handlers}.ts`、`apps/desktop-agent/src/main/wss-client.ts`
**审查重点**：
1. 网关 `HandsProgressPayloadSchema` 显式放行 `humanVerifyMedia`，校验 `cosKey` 必须以 `tenants/${tenantId}/desktop/verify/` 开头；
2. `agent_events` 仅持久化 `cosKey`，严禁落预签名 URL；API 推 SSE 时按 120s 实时签发；
3. `packages/db/src/repositories/desktop.repo.ts` 的 `markExecutionNeedHuman` 增加 `NEED_HUMAN` 原地刷新分支（按真实键 `(tenant_id, device_id, ledger_entry_id)` 匹配、`WHERE status IN ('RUNNING', 'NEED_HUMAN')`、置 `running_deadline_at = NULL`），刷新时**保留原 10m `humanDeadlineAt` 与 `agent_ledger` wait deadline 不续期**；
4. 新增 `hands.refresh_verify_media` 下行帧，15s Redis 节流防刷。

```ts
// 设计示意：packages/shared/src/agent-durable.ts + desktop-wss.gateway.ts（局部 diff）
export const HumanVerifyMediaSchema = z.object({
  kind: z.literal('QR_CODE_IMAGE'),
  cosKey: z.string().min(10).max(256), // 服务端强制校验前缀 tenants/${tenantId}/desktop/verify/
  expiresAtIso: z.string().datetime(),
  refreshable: z.boolean(),
});

// 服务端 → 桌面端下行帧（经 sendLocalRpc 下发，API 侧 15s Redis 节流）
export interface HandsRefreshVerifyMediaFrame {
  type: 'hands.refresh_verify_media';
  payload: { executionId: AgentLedgerEntryId; requestedAtIso: string };
}

// packages/db/src/repositories/desktop.repo.ts：支持 RUNNING → NEED_HUMAN 及 NEED_HUMAN 原地刷新二维码
export async function upsertExecutionNeedHumanMedia(
  tx: TenantTx,
  tenantId: TenantId,
  input: {
    deviceId: DesktopDeviceId;
    ledgerEntryId: AgentLedgerEntryId;
    humanReason: string;
    humanVerifyMedia?: HumanVerifyMediaPayload;
    defaultDeadlineAt: Date;
  },
) {
  // UPDATE desktop_executions
  // SET status = 'NEED_HUMAN',
  //     running_deadline_at = NULL,
  //     human_deadline_at = COALESCE(human_deadline_at, :defaultDeadlineAt), -- 首次设置 10m，原地刷新不续期
  //     human_verify_media_json = :humanVerifyMedia,
  //     updated_at = NOW()
  // WHERE tenant_id = :tenantId
  //   AND device_id = :deviceId
  //   AND ledger_entry_id = :ledgerEntryId
  //   AND status IN ('RUNNING', 'NEED_HUMAN')
}
```

---

## 5. 订阅降级、946 兼容与公开留资系统上下文

**拟新增/修改文件**：`packages/core-domains/src/geo/domain/geo-downgrade.ts`、`packages/shared/src/proactive-routine.ts`、`packages/core-domains/src/agent-ops/proactive-routine.executor.ts`
**审查重点**：
1. 946 `getRoutineKindByType('GEO_PERIODIC_PROBE') === 'SCHEDULED'`，降级暂停复用 `PAUSED_PERMISSION_REVOKED`，桌面模式跳过 50 积分门槛；
2. 公开留资经 `normalizeLeadPhone(phone)` + 停服/下线拦截 + 系统 `TenantContext` 调用 944 `LeadIngestPort`。

```ts
// 设计示意：packages/shared/src/proactive-routine.ts（局部 diff）
export function getRoutineKindByType(type: RoutineType): RoutineKind {
  return type === 'BUSINESS_BRIEF' || type === 'CUSTOM_ROUTINE' || type === 'GEO_PERIODIC_PROBE'
    ? 'SCHEDULED'
    : 'THRESHOLD';
}

// 设计示意：公开留资入口调用 944 LeadIngestPort（apps/api/src/modules/geo/public-geo.routes.ts）
const page = await withPlatformAdminTransaction(db, (ptx) =>
  geoRepo.findPublicAnchorRoutingByIdPlatform(ptx, body.anchorPageId),
);
if (!page || page.adminForceOffline || !isPublicLeadAllowedSubscription(page.subscriptionStatus)) {
  return reply.code(410).send({ error: 'GEO_ANCHOR_OFFLINE' });
}
const normalizedPhone = normalizeLeadPhone(body.phone);
const phoneHash = sha256Hex(normalizedPhone);
await assertPublicLeadRateLimits(redis, { ip, deviceFingerprint: body.deviceFingerprint, anchorPageId: page.id, phoneHash });

// 构造真实 TenantContext（packages/shared/src/tenant.ts:30-38 无 actorType 字段）
// 不包外层事务：944 LeadIngestPort.ingestLead(ctx, input) 内部自行先抢 Redis 短锁再开 withTenantTransaction
const systemCtx: TenantContext = {
  traceId: req.id,
  tenantId: page.tenantId,
  userId: SYSTEM_GEO_LEAD_USER_ID,
  role: 'tenant_owner',
  storeId: page.storeId ?? undefined,
};
const result = await leadIngestPort.ingestLead(systemCtx, {
  idempotencyKey: `geo_lead:${page.tenantId}:${page.id}:${phoneHash}:${tenMinBucket}`,
  sourceChannel: 'GEO_PAGE',
  storeId: page.storeId,
  customerName: body.customerName,
  phone: normalizedPhone,
  // ...
});
```

---

## 6. A2UI 三张业务卡 Props Schema 与注册签名（对齐 `a2ui-renderer.tsx`）

**拟修改/新增文件**：`packages/shared/src/a2ui-catalog.ts`、`packages/shared/src/a2ui-actions.ts`、`packages/ui/src/ai/a2ui-business-cards.tsx`、`packages/ui/src/ai/geo-*.tsx`
**审查重点**：严格对齐 `registerA2UIBusinessCard(name, { allowedActionKinds, render: (ctx) => ... })` 真实签名；3 张卡 Props 含 `canDecide`、`resolvedState`、`remainingMassSendQuota`；公众号「仅存草稿」走 `HITL_DECISION(APPROVED_WITH_EDITS)`；零 Drawer（U7）、零直调 `fetch`（U8）。

```ts
// 设计示意：packages/shared/src/a2ui-catalog.ts（3 张卡精简 Props Zod Schema）
export const GeoDiagnosisCardPropsSchema = z.object({
  diagnosisId: z.string(),
  mentionRatePct: z.number().int().min(0).max(100),
  probeMode: z.enum(['CLOUD_LIGHT', 'DESKTOP_REAL']),
  lostKeywords: z.array(z.object({ keyword: z.string(), topCompetitor: z.string().optional(), probeResultId: z.string() })).max(10),
  previewAnchorUrl: z.string().url().optional(),
  upgradeHint: z.string().optional(),
});

export const GeoAnchorSyncCardPropsSchema = z.object({
  anchorPageId: z.string(),
  storeName: z.string(),
  publicUrl: z.string().url(),
  diffFields: z.array(z.object({ fieldLabel: z.string(), before: z.string(), after: z.string() })).max(8),
  compliancePassed: z.boolean(),
  approvalId: z.string(),
  canDecide: z.boolean(),
  resolvedState: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'EXPIRED']).default('PENDING'),
});

export const GeoPublishApprovalCardPropsSchema = z.object({
  contentId: z.string(),
  channel: z.enum(['ZHIHU', 'BAIJIAHAO', 'WECHAT_MP', 'MANUAL_PACK']),
  title: z.string(),
  summaryPreview: z.string(),
  compliancePassed: z.boolean(),
  /** 公众号当日剩余群发次数（null 表示未知，UI 展示“以微信后台实扣为准”） */
  remainingMassSendQuota: z.number().int().min(0).nullable().optional(),
  approvalId: z.string(),
  executionId: z.string().optional(),
  /** 仅由 API 实时签发的短效 120s URL，不落 agent_events */
  verifyQrImageUrl: z.string().url().optional(),
  verifyQrExpiresAtIso: z.string().datetime().optional(),
  canDecide: z.boolean(),
  resolvedState: z.enum(['PENDING', 'APPROVED', 'APPROVED_WITH_EDITS', 'REJECTED', 'SUCCEEDED', 'FAILED', 'NEED_HUMAN']).default('PENDING'),
});

// 设计示意：packages/ui/src/ai/a2ui-business-cards.tsx（与 a2ui-renderer.tsx:29-32 签名一致）
registerA2UIBusinessCard('geo_diagnosis_card', {
  allowedActionKinds: ['INSPECT_NAV', 'AGENT_CONTINUE'],
  render: (ctx) => <GeoDiagnosisCard ctx={ctx} />,
});

registerA2UIBusinessCard('geo_anchor_sync_card', {
  allowedActionKinds: ['INSPECT_NAV', 'HITL_DECISION'],
  render: (ctx) => <GeoAnchorSyncCard ctx={ctx} />,
});

registerA2UIBusinessCard('geo_publish_approval_card', {
  allowedActionKinds: ['LOCAL_UI', 'HITL_DECISION', 'DIRECT_API', 'AGENT_CONTINUE'],
  render: (ctx) => <GeoPublishApprovalCard ctx={ctx} />,
});
// 注：GeoPublishApprovalCard 中「仅存草稿」触发 HITL_DECISION { decision: 'APPROVED_WITH_EDITS', edits: { publishMode: 'WECHAT_DRAFT_ONLY' } }
```

---

## 7. 944 `LeadAttributionQueryPort` 首末触修复与 `LeadAttributionRuleSyncPort`

**拟修改文件**：`packages/shared/src/lead.ts`、`packages/core-domains/src/lead/ports.ts`、`packages/db/src/repositories/lead.repository.ts`
**审查重点**：补导出 `LeadSourceChannelCode`；按 `attributionModel` 动态选择 `firstTouchChannel` / `lastTouchChannel`；新增 `LeadAttributionRuleSyncPort` 覆盖 `FR-08` 暗号/活码软归因（零直写 944 表）。

```ts
// 设计示意：packages/shared/src/lead.ts（补导出类型）
export type LeadSourceChannelCode = z.infer<typeof LeadSourceChannelCodeSchema>;

// 设计示意：packages/db/src/repositories/lead.repository.ts:409-423（局部 diff）
const isLast = filter.attributionModel === 'LAST_TOUCH';
const channelCol = isLast ? leads.lastTouchChannel : leads.firstTouchChannel;
if (filter.sourceChannels && filter.sourceChannels.length > 0) {
  baseConds.push(inArray(channelCol, [...filter.sourceChannels]));
}

// 设计示意：packages/core-domains/src/lead/ports.ts（新增 FR-08 软归因同步端口）
export interface LeadAttributionRuleSyncPort {
  upsertSoftAttributionRule(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      sourceChannel: 'GEO_PAGE' | 'GEO_CONTENT';
      sourceObjectId: string;
      keywordCode?: string; // 暗号口令
      wecomStateTag?: string; // 活码渠道标识
      intentTag?: string;
    },
  ): Promise<void>;
  disableSoftAttributionRule(tx: TenantTx, tenantId: TenantId, sourceObjectId: string): Promise<void>;
}
```
