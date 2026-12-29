# 908 液态经营驾驶舱 — 供评审的代码设计附录

> 所属方案：[TECH_DESIGN.md](TECH_DESIGN.md) | 状态：设计示意（非生产实现，未写入业务源码）

[返回技术方案主文](TECH_DESIGN.md)

本附录提供 908 核心数据契约、数据库迁移与 RLS、聚合脱敏不变量、受控问数白名单与 0 积分 Pin 执行器、以及 `@lingshu/ui` 轻盈科技感视觉组件的关键骨架代码，用于实现前评审核验架构与正确性边界。

---

## 1. 数据模型与 RLS 迁移（`packages/db` & `packages/shared`）

### 1.1 共享契约（拟新增 `packages/shared/src/dashboard.ts`）

```ts
import { z } from 'zod';

/** 1. Pin 固定视角主键（dpv_前缀） */
export const DashboardPinIdSchema = z
  .string()
  .regex(/^dpv_[a-zA-Z0-9_-]{8,40}$/, '非法驾驶舱固定视角 ID')
  .brand<'DashboardPinId'>();
export type DashboardPinId = z.infer<typeof DashboardPinIdSchema>;

export const DASHBOARD_RANGES = ['TODAY', '7D', '30D'] as const;
export type DashboardRange = (typeof DASHBOARD_RANGES)[number];

export const DASHBOARD_VIEW_MODES = ['COLD_START', 'FIREFIGHT', 'NORMAL'] as const;
export type DashboardViewMode = (typeof DASHBOARD_VIEW_MODES)[number];

/** 2. 受控只读经营查询工具白名单（严禁自由 SQL） */
export const DASHBOARD_METRIC_TOOLS = [
  'query_lead_funnel',
  'query_channel_trend',
  'query_channel_ranking',
  'query_store_comparison', // 仅 ENTERPRISE + tenant_owner
  'query_ai_roi_breakdown',
  'query_exception_summary',
] as const;
export type DashboardMetricToolId = (typeof DASHBOARD_METRIC_TOOLS)[number];

export const DASHBOARD_CHART_TYPES = ['TREND', 'DISTRIBUTION', 'DONUT', 'TABLE', 'KPI'] as const;
export type DashboardChartType = (typeof DASHBOARD_CHART_TYPES)[number];

export const DashboardQuerySpecSchema = z.object({
  specVersion: z.literal(1).default(1),
  toolId: z.enum(DASHBOARD_METRIC_TOOLS),
  range: z.enum(DASHBOARD_RANGES).default('7D'),
  chartType: z.enum(DASHBOARD_CHART_TYPES),
  /** 可选受控维度过滤（绝不接受任意表达式） */
  channelFilter: z.string().trim().min(1).max(32).optional(),
  limit: z.number().int().min(1).max(20).optional(),
});
export type DashboardQuerySpec = z.infer<typeof DashboardQuerySpecSchema>;

/** 3. 问数与 Pin 强类型指标载荷契约（后端返回强类型数据 → 前端以 LiquidSurfaceFrame 包裹 @lingshu/ui 图表渲染，不拼装 A2UI 树） */
export const DashboardDetailColumnSchema = z.object({
  key: z.string(),
  label: z.string(),
  align: z.enum(['left', 'right']).default('left'),
});
export type DashboardDetailColumn = z.infer<typeof DashboardDetailColumnSchema>;

export const DashboardDetailRowSchema = z.record(z.string(), z.union([z.string(), z.number(), z.null()]));
export type DashboardDetailRow = z.infer<typeof DashboardDetailRowSchema>;

export const DashboardToolPayloadSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('TREND'),
    unit: z.enum(['COUNT', 'CNY_CENTS', 'HOURS', 'POINTS', 'PERCENT']),
    xAxis: z.array(z.string()),
    series: z.array(z.object({ name: z.string(), data: z.array(z.number()) })),
    detailColumns: z.array(DashboardDetailColumnSchema).optional(),
    detailRows: z.array(DashboardDetailRowSchema).optional(),
  }),
  z.object({
    kind: z.literal('DISTRIBUTION'),
    unit: z.enum(['COUNT', 'CNY_CENTS', 'HOURS', 'POINTS', 'PERCENT']),
    items: z.array(
      z.object({
        label: z.string(),
        value: z.number(),
        sharePct: z.number().optional(),
        secondaryText: z.string().optional(),
      }),
    ),
    detailColumns: z.array(DashboardDetailColumnSchema).optional(),
    detailRows: z.array(DashboardDetailRowSchema).optional(),
  }),
  z.object({
    kind: z.literal('DONUT'),
    unit: z.enum(['COUNT', 'CNY_CENTS', 'HOURS', 'POINTS', 'PERCENT']),
    items: z.array(z.object({ label: z.string(), value: z.number(), sharePct: z.number() })),
    detailColumns: z.array(DashboardDetailColumnSchema).optional(),
    detailRows: z.array(DashboardDetailRowSchema).optional(),
  }),
  z.object({
    kind: z.literal('TABLE'),
    columns: z.array(DashboardDetailColumnSchema),
    rows: z.array(DashboardDetailRowSchema),
  }),
  z.object({
    kind: z.literal('KPI'),
    metrics: z.array(
      z.object({
        key: z.string(),
        label: z.string(),
        value: z.number(),
        unit: z.enum(['COUNT', 'CNY_CENTS', 'HOURS', 'POINTS', 'PERCENT']),
        deltaPct: z.number().nullable().optional(),
      }),
    ),
    detailColumns: z.array(DashboardDetailColumnSchema).optional(),
    detailRows: z.array(DashboardDetailRowSchema).optional(),
  }),
]);
export type DashboardToolPayloadDto = z.infer<typeof DashboardToolPayloadSchema>;

/** 4. AI 省人 ROI 保守工时换算基准（分钟，BR-01 唯一真源） */
export const AI_ROI_MINUTES_PER_ACTION = {
  wecomAutoReply: 2,
  contentGenerated: 25,
  matrixPublished: 8,
  publicLeadMined: 5,
  nurtureTriggered: 3,
} as const;

export const DASHBOARD_PIN_MAX_COUNT = 3;

// 同步登记至既有 SSOT 文件：
// - packages/shared/src/ids.ts (IdFactory): dashboardPin: () => createPrefixedId<DashboardPinId>('dpv')
// - packages/shared/src/errors.ts (ErrorCode): 'DASHBOARD_PIN_LIMIT_REACHED'
// - packages/shared/src/tenant.ts (RedisKeys):
//   dashboardSnapshot(tenantId: TenantId, scopeHash: string, range: DashboardRange, roleBucket: string): string {
//     return RedisKeys.tenant(tenantId, 'dashboard', `snap:${scopeHash}:${range}:${roleBucket}`);
//   }
```

### 1.2 Drizzle 表定义与 RLS SQL（拟新增 `packages/db/src/schema/dashboard.ts` & `0068_merchant_cockpit_pins.sql`）

```ts
// packages/db/src/schema/dashboard.ts（设计示意）
import { sql } from 'drizzle-orm';
import { index, integer, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import type {
  DashboardChartType,
  DashboardMetricToolId,
  DashboardPinId,
  DashboardQuerySpec,
  DashboardRange,
  TenantId,
  UserId,
} from '@lingshu/shared';

/** 商家经营驾驶舱个人 Pin 固定液态视角表（零物理外键、按 tenant_id + user_id 隔离） */
export const dashboardPinnedViews = pgTable(
  'dashboard_pinned_views',
  {
    id: text('id').$type<DashboardPinId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    userId: text('user_id').$type<UserId>().notNull(),
    title: text('title').notNull(),
    toolId: text('tool_id').$type<DashboardMetricToolId>().notNull(),
    chartType: text('chart_type').$type<DashboardChartType>().notNull(),
    defaultRange: text('default_range').$type<DashboardRange>().notNull().default('7D'),
    specVersion: integer('spec_version').notNull().default(1),
    querySpecJson: jsonb('query_spec_json').$type<DashboardQuerySpec>().notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    index('idx_dpv_tenant_user_active')
      .on(t.tenantId, t.userId, t.sortOrder)
      .where(sql`${t.deletedAt} IS NULL`),
  ],
);
```

```sql
-- packages/db/migrations/0068_merchant_cockpit_pins.sql（设计示意，无物理外键）
CREATE TABLE IF NOT EXISTS dashboard_pinned_views (
  id              TEXT PRIMARY KEY,
  tenant_id       TEXT NOT NULL,
  user_id         TEXT NOT NULL,
  title           TEXT NOT NULL,
  tool_id         TEXT NOT NULL,
  chart_type      TEXT NOT NULL,
  default_range   TEXT NOT NULL DEFAULT '7D',
  spec_version    INTEGER NOT NULL DEFAULT 1,
  query_spec_json JSONB NOT NULL,
  sort_order      INTEGER NOT NULL DEFAULT 0,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at      TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_dpv_tenant_user_active
  ON dashboard_pinned_views (tenant_id, user_id, sort_order)
  WHERE deleted_at IS NULL;

COMMENT ON TABLE dashboard_pinned_views IS '商家经营驾驶舱个人固定液态视角表（按租户与用户隔离，单人上限3张，0积分实时刷新）';
COMMENT ON COLUMN dashboard_pinned_views.id IS '固定视角主键（dpv_前缀）';
COMMENT ON COLUMN dashboard_pinned_views.tenant_id IS '所属租户 ID（逻辑外键，RLS 隔离键）';
COMMENT ON COLUMN dashboard_pinned_views.user_id IS '所属操作人用户 ID（逻辑外键，个人维度隔离）';
COMMENT ON COLUMN dashboard_pinned_views.title IS '卡片标题（支持用户重命名）';
COMMENT ON COLUMN dashboard_pinned_views.tool_id IS '受控只读经营查询工具白名单标识';
COMMENT ON COLUMN dashboard_pinned_views.chart_type IS '展示视图形态（TREND/DISTRIBUTION/DONUT/TABLE/KPI）';
COMMENT ON COLUMN dashboard_pinned_views.default_range IS '卡片自身默认时间窗（TODAY/7D/30D）';
COMMENT ON COLUMN dashboard_pinned_views.spec_version IS '受控查询配方协议版本号';
COMMENT ON COLUMN dashboard_pinned_views.query_spec_json IS '结构化受控只读查询配方 JSON（严禁含自由 SQL）';
COMMENT ON COLUMN dashboard_pinned_views.sort_order IS '个人固定区展示排序序号';
COMMENT ON COLUMN dashboard_pinned_views.created_at IS '创建时间（UTC）';
COMMENT ON COLUMN dashboard_pinned_views.updated_at IS '更新时间（UTC）';
COMMENT ON COLUMN dashboard_pinned_views.deleted_at IS '软删除时间（UTC）';

ALTER TABLE dashboard_pinned_views ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard_pinned_views FORCE ROW LEVEL SECURITY;

CREATE POLICY dashboard_pinned_views_tenant_isolation ON dashboard_pinned_views
  USING (tenant_id = current_setting('app.current_tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.current_tenant_id', true));
```

---

## 2. 聚合快照与运营脱敏不变量（`apps/api`）

### 2.1 单源 4 阶同源漏斗 SQL 不变量（拟新增 `dashboard-snapshot.service.ts`）

```ts
/**
 * 审查重点：
 * 1. 所有 4 阶严格基于同一批 leads（同一 tenant_id + 授权 storeIds + 时间窗）单次扫描
 * 2. 条件逐层嵌套，数学上保证 stage1 >= stage2 >= stage3 >= stage4，绝不出现转化率 > 100%
 */
export async function queryMonotonicLeadFunnel(
  tx: TenantTx,
  tenantId: TenantId,
  storeIds: readonly StoreId[],
  startAt: Date,
  endAt: Date,
): Promise<LeadFunnelCounts> {
  if (storeIds.length === 0) {
    return { newLeads: 0, contacted: 0, highIntent: 0, won: 0, dealAmountCents: 0 };
  }
  const [row] = await tx
    .select({
      newLeads: sql<number>`COUNT(*)::int`,
      contacted: sql<number>`COUNT(*) FILTER (
        WHERE ${leads.wecomExternalUserId} IS NOT NULL
           OR ${leads.lastFollowedAt} IS NOT NULL
           OR ${leads.status} <> 'NEW'
      )::int`,
      highIntent: sql<number>`COUNT(*) FILTER (
        WHERE (${leads.wecomExternalUserId} IS NOT NULL
               OR ${leads.lastFollowedAt} IS NOT NULL
               OR ${leads.status} <> 'NEW')
          AND (${leads.intentLevel} = 'A' OR ${leads.status} IN ('QUALIFIED', 'WON'))
      )::int`,
      won: sql<number>`COUNT(*) FILTER (WHERE ${leads.status} = 'WON')::int`,
      dealAmountCents: sql<number>`COALESCE(SUM(${leads.dealAmountCents}) FILTER (WHERE ${leads.status} = 'WON'), 0)::bigint`,
    })
    .from(leads)
    .where(
      and(
        eq(leads.tenantId, tenantId),
        isNull(leads.deletedAt),
        inArray(leads.storeId, [...storeIds]),
        // 统一按 first_touch_at 归因过滤，直接命中既有复合索引 idx_leads_tenant_store_first_touch
        gte(leads.firstTouchAt, startAt),
        lt(leads.firstTouchAt, endAt),
      ),
    );
  return row ?? { newLeads: 0, contacted: 0, highIntent: 0, won: 0, dealAmountCents: 0 };
}
```

### 2.2 角色权限裁决与运营专员字段物理裁剪（BR-02）

```ts
/**
 * 审查重点：
 * - 运营专员无 billing.view 权限时，必须在服务端 DTO 构造阶段物理剔除财务字段，严禁“后端返回前端隐藏”
 * - 多店店长标记 isPartialStoreCost=true，透明提示不包含全租户共享探针成本
 */
export function buildSanitizedKpiAndRoi(
  ctx: TenantContext,
  raw: RawDashboardMetrics,
  isMultiStoreTenant: boolean,
): { kpis: DashboardKpiItem[]; aiRoi: DashboardAiRoiDto } {
  const canViewFinancial = hasPermission(ctx.role, 'billing.view');
  const isMultiStoreManager = isMultiStoreTenant && ctx.role === 'store_manager';

  const secondKpi: DashboardKpiItem = canViewFinancial
    ? {
        key: 'DEAL_AMOUNT',
        label: '已成交金额',
        value: raw.dealAmountCents, // 整数分，前端等宽格式化为元
        unit: 'CNY_CENTS',
        deltaPct: raw.dealAmountDeltaPct,
      }
    : {
        key: 'FOLLOWED_LEADS',
        label: '已推进线索',
        value: raw.contactedLeads,
        unit: 'COUNT',
        deltaPct: raw.contactedDeltaPct,
      };

  const totalMinutes =
    raw.actions.wecomAutoReply * AI_ROI_MINUTES_PER_ACTION.wecomAutoReply +
    raw.actions.contentGenerated * AI_ROI_MINUTES_PER_ACTION.contentGenerated +
    raw.actions.matrixPublished * AI_ROI_MINUTES_PER_ACTION.matrixPublished +
    raw.actions.publicLeadMined * AI_ROI_MINUTES_PER_ACTION.publicLeadMined +
    raw.actions.nurtureTriggered * AI_ROI_MINUTES_PER_ACTION.nurtureTriggered;

  const savedHours = Math.round(totalMinutes / 6) / 10;

  return {
    kpis: [raw.newLeadsKpi, secondKpi, raw.scrmAcceptedKpi, { key: 'AI_SAVED_HOURS', label: 'AI 帮省人工', value: savedHours, unit: 'HOURS', deltaPct: raw.savedHoursDeltaPct }],
    aiRoi: {
      savedHours,
      totalMinutes,
      actions: raw.actions,
      // 运营角色物理不返回积分成本与余额
      ...(canViewFinancial
        ? {
            creditConsumedPoints: raw.creditConsumedPoints,
            creditAvailablePoints: raw.creditAvailablePoints,
            isPartialStoreCost: isMultiStoreManager,
          }
        : {}),
    },
  };
}
```

---

## 3. 受控只读问数与 0 积分 Pin 执行器（`apps/api`）

### 3.1 最前置只读积分预检 + 白名单防越权（拟新增 `dashboard-ask.service.ts`）

```ts
/**
 * 审查重点：
 * 1. 铁律 8：最前置只读积分预检（chat.estimateHold + 实时直读 credit_accounts），冻结或余额不足 0 LLM 调用立即拦截
 * 2. 防双重扣费：复用 ModelRuntimeClient.chat.invoke 内置 executeSyncWithGovernance 6 层管线统一 Hold/Commit，严禁外层再手动结算
 * 3. 双重权限校验：即使 LLM 误选 query_store_comparison 或财务维度，后端受控执行器也会强拦截
 */
export async function askDashboardQuestion(
  deps: DashboardAskDeps,
  ctx: TenantContext,
  input: { question: string; range: DashboardRange; storeId?: StoreId },
): Promise<DashboardAskResultDto> {
  const invokeReq = {
    target: { mode: 'profile', profileKey: 'chat.fast' } as const,
    idempotencyKey: `dash_ask:${ctx.traceId}`,
    messages: [
      { role: 'system' as const, content: buildControlledToolRouterPrompt(ctx.role, deps.planCode) },
      { role: 'user' as const, content: input.question },
    ],
    outputSchema: AskIntentPlanSchema,
    maxOutputTokens: 512,
  };

  // 1. 最前置只读积分预检（零写锁、零冻结、零 LLM 调用）
  const estimatedPoints = await deps.modelRuntime.chat
    .estimateHold(ctx, invokeReq)
    .catch(() => ASK_ESTIMATED_POINTS_FALLBACK);
  const account = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
    const [row] = await tx
      .select({
        status: creditAccounts.status,
        totalRemainingPoints: creditAccounts.totalRemainingPoints,
        heldPoints: creditAccounts.heldPoints,
      })
      .from(creditAccounts)
      .where(eq(creditAccounts.tenantId, ctx.tenantId));
    return row ?? null;
  });

  if (account?.status === 'FROZEN') {
    throw AppError.of({
      code: 'CREDIT_ACCOUNT_FROZEN',
      httpStatus: 403,
      message: '当前积分账户已冻结，暂无法发起新的智能问数分析',
    });
  }
  const availablePoints = account ? Math.max(0, account.totalRemainingPoints - account.heldPoints) : 0;
  if (availablePoints < estimatedPoints) {
    throw AppError.of({
      code: 'BILLING_INSUFFICIENT_CREDITS',
      httpStatus: 402,
      message: '当前积分余额不足，暂无法生成新的分析视图',
      details: { action: 'TOPUP_CREDITS', requiredPoints: estimatedPoints, availablePoints },
    });
  }

  // 2. 轻量结构化意图解析（chat.fast + outputSchema，内置 6 层管线统一 Hold/Commit 结算）
  const llmResult = await deps.modelRuntime.chat.invoke(ctx, invokeReq);
  const plan = llmResult.object;
  const consumedPoints = llmResult.billingSummary?.points ?? llmResult.meta.chargedPoints;

  if (!plan || plan.status !== 'MATCHED') {
    return {
      status: plan?.status ?? 'OUT_OF_SCOPE', // OUT_OF_SCOPE | FORBIDDEN_SCOPE
      summary: plan?.reason ?? '暂不支持该分析维度，请尝试从推荐问题中发起分析',
      consumedPoints,
      suggestions: getRecommendedQuestions(ctx.role),
    };
  }

  // 3. 强制注入租户与权限上下文，执行受控只读聚合工具（零幻觉真实库数据）
  const spec = DashboardQuerySpecSchema.parse(plan.querySpec);
  const execResult = await executeControlledMetricTool(deps.db, ctx, deps.planCode, spec, input.storeId);
  if (execResult.status === 'DEGRADED') {
    return {
      status: 'FORBIDDEN_SCOPE',
      summary: execResult.degradedReason,
      consumedPoints,
      suggestions: getRecommendedQuestions(ctx.role),
    };
  }

  return {
    status: 'OK',
    title: plan.title,
    summary: formatDeterministicSummary(spec, execResult.payload),
    querySpec: spec,
    payload: execResult.payload,
    consumedPoints,
    canPin: true,
  };
}

/**
 * 确定性摘要格式化纯函数（0 LLM 调用、100% 取自 PG 真实聚合结果，杜绝数字幻觉）
 * - TREND：输出周期总计与峰值日期
 * - DISTRIBUTION / DONUT：输出 Top1 占比与总计
 * - KPI：拼接前 2 项核心指标与环比
 * - TABLE：输出命中行数与首条关键项
 */
export function formatDeterministicSummary(
  spec: DashboardQuerySpec,
  payload: DashboardToolPayloadDto,
): string {
  // 按 payload.kind 穷尽分支拼接人类可读中文摘要（略去文案模板样板）
  switch (payload.kind) {
    case 'TREND': {
      const firstSeries = payload.series[0];
      const total = firstSeries ? firstSeries.data.reduce((acc, v) => acc + v, 0) : 0;
      return `${spec.range} 共计 ${total}，已按日生成趋势视图。`;
    }
    case 'DISTRIBUTION':
    case 'DONUT': {
      const top = payload.items[0];
      return top ? `排名首位为「${top.label}」（${top.value}），共覆盖 ${payload.items.length} 项分布。` : '当前周期暂无分布数据。';
    }
    case 'KPI':
      return payload.metrics.slice(0, 2).map((m) => `${m.label} ${m.value}`).join('，') || '当前周期暂无指标数据。';
    case 'TABLE':
      return `共查询到 ${payload.rows.length} 条经营明细记录。`;
  }
}
```

### 3.2 Pin 并发上限 3 张事务锁（拟新增 `dashboard-pin.repo.ts`）

```ts
/**
 * 审查重点：
 * - 方法签名强制显式传入必填 tenantId: TenantId 与 userId: UserId
 * - pg_advisory_xact_lock 防止并发双击突破单用户 3 张上限
 */
export async function createPinWithLimit(
  tx: TenantTx,
  tenantId: TenantId,
  userId: UserId,
  input: CreateDashboardPinInput,
): Promise<DashboardPinRow> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${`${tenantId}:${userId}:dashboard_pin`}))`,
  );

  const existing = await tx
    .select({ id: dashboardPinnedViews.id })
    .from(dashboardPinnedViews)
    .where(
      and(
        eq(dashboardPinnedViews.tenantId, tenantId),
        eq(dashboardPinnedViews.userId, userId),
        isNull(dashboardPinnedViews.deletedAt),
      ),
    );

  if (existing.length >= DASHBOARD_PIN_MAX_COUNT) {
    throw AppError.of({
      code: 'DASHBOARD_PIN_LIMIT_REACHED',
      httpStatus: 409,
      message: '最多可固定 3 张常用视角，请先取消固定其中一张再添加',
    });
  }

  const [created] = await tx
    .insert(dashboardPinnedViews)
    .values({
      id: IdFactory.dashboardPin(),
      tenantId,
      userId,
      title: input.title,
      toolId: input.querySpec.toolId,
      chartType: input.querySpec.chartType,
      defaultRange: input.querySpec.range,
      specVersion: input.querySpec.specVersion,
      querySpecJson: input.querySpec,
      sortOrder: existing.length,
    })
    .returning();

  return created;
}
```

---

## 4. UI 视觉组件契约与前端深链改造（`packages/ui` & `apps/web-merchant`）

### 4.1 沉淀至 `@lingshu/ui` 的 3 个轻量视觉组件接口（确保业务层 100% 满足门禁 U1-hex / U4）

所有新增颜色、微光、阶梯渐变与阴影字面量 Token 一律落入 `packages/ui/src/tokens.css`（唯一放行色值真源，满足 `U1-hex` 门禁）；`packages/ui/src/cockpit-stage.css` 仅引用 `var(--...)` 语义变量编排布局与动效，`apps/web-merchant/src/pages/dashboard/*` 仅组合布局：

```tsx
// 1. packages/ui/src/ai/cockpit-ask-dock.tsx（问数即生视图轻盈输入坞）
export interface CockpitAskDockProps {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onSubmit: () => void;
  readonly suggestions: readonly string[];
  readonly onSelectSuggestion: (text: string) => void;
  readonly loading?: boolean;
  readonly disabledReason?: string | null;
  readonly placeholder?: string;
}
// 视觉红线：内部提交按钮强制使用 <Button variant="primary" icon={<Sparkles />} />（纯明亮科技蓝，禁渐变）
// 输入框严格单层聚焦环（outline: none + 3px 柔和品牌光晕），绝无双层套圈

// 2. packages/ui/src/cockpit-funnel.tsx（公域声量前置条 + 4 阶单调转化漏斗）
export interface CockpitFunnelProps {
  readonly publicVoiceItems: readonly { label: string; valueText: string; available: boolean }[];
  readonly stages: readonly {
    key: string;
    label: string;
    count: number;
    conversionPct: number | null; // 相对上一阶的等宽转化率
    colorIndex: 1 | 2 | 4 | 5;    // 取自 --color-dataviz-1..6
  }[];
  readonly onStageClick?: (stageKey: string) => void;
}

// 3. packages/ui/src/cockpit-roi-strip.tsx（一行式 AI 省人 ROI 透明战绩条）
export interface CockpitRoiStripProps {
  readonly savedHours: number;
  readonly actionHighlights: readonly { label: string; count: number; unit: string }[];
  readonly creditConsumedPoints?: number; // 运营角色不传，组件自动收敛隐藏
  readonly isPartialStoreCost?: boolean;
  readonly onOpenFormula: () => void;
}
```

### 4.2 `/crm` 与 `/scrm` 深链增量改造局部 Diff（FR-CHG-02）

```diff
--- a/apps/web-merchant/src/pages/crm/useLeadCenterController.ts
+++ b/apps/web-merchant/src/pages/crm/useLeadCenterController.ts
@@ -56,6 +56,10 @@
     if (paramStatus && LEAD_STATUSES.includes(paramStatus as LeadStatus)) {
       setStatusFilter(paramStatus);
       setMoreOpen(true);
     }
+    if (searchParams.get('overdueOnly') === 'true') {
+      setQuickPreset('OVERDUE');
+    }
```

```diff
--- a/apps/web-merchant/src/pages/scrm/ScrmPage.tsx
+++ b/apps/web-merchant/src/pages/scrm/ScrmPage.tsx
@@ -22,7 +22,12 @@
 export function ScrmPage() {
   const { currentStoreId, stores, user } = useMerchantSession();
   const navigate = useNavigate();
   const [searchParams, setSearchParams] = useSearchParams();
-  const activeTab = (searchParams.get('tab') || 'hosting') as ScrmTab;
+  const rawTab = searchParams.get('tab');
+  const activeTab: ScrmTab =
+    rawTab === 'config'
+      ? 'settings'
+      : rawTab === 'live'
+        ? 'hosting'
+        : ((rawTab || 'hosting') as ScrmTab);
+  // 当以 ?tab=live 进入时，自动激活待人工接管队列筛选（HUMAN_TAKEOVER）
```
