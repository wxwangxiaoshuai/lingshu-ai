import { z } from 'zod';
import {
  AppError,
  DASHBOARD_CHART_TYPES,
  DASHBOARD_METRIC_TOOLS,
  DASHBOARD_RANGES,
  DashboardQuerySpecSchema,
  hasPermission,
  type DashboardAskBody,
  type DashboardAskResultDto,
  type Logger,
  type PlanCode,
  type StoreId,
  type TenantContext,
  type UserRole,
} from '@lingshu/shared';
import {
  dashboardAlertsRepository,
  dashboardMetricsRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import type { ModelRuntimeClient } from '@lingshu/model-runtime';
import {
  ASK_ESTIMATED_POINTS_FALLBACK,
  formatDeterministicSummary,
  getRecommendedQuestions,
} from './dashboard.constants.js';
import { executeControlledMetricTool } from './dashboard-metric-tools.js';

/** 模型结构化意图解析输出 Schema（仅允许映射到 6 个受控工具白名单，严禁自由 SQL） */
export const AskIntentPlanSchema = z.object({
  status: z.enum(['MATCHED', 'OUT_OF_SCOPE', 'FORBIDDEN_SCOPE']),
  title: z.string().trim().min(1).max(40).optional(),
  reason: z.string().trim().max(200).optional(),
  querySpec: z
    .object({
      specVersion: z.literal(1),
      toolId: z.enum(DASHBOARD_METRIC_TOOLS),
      range: z.enum(DASHBOARD_RANGES),
      chartType: z.enum(DASHBOARD_CHART_TYPES),
      channelFilter: z.string().trim().min(1).max(32).optional(),
      limit: z.number().int().min(1).max(20).optional(),
    })
    .optional(),
});
export type AskIntentPlan = z.infer<typeof AskIntentPlanSchema>;

export interface DashboardAskServiceDeps {
  readonly db: LingShuDb;
  readonly modelRuntime: ModelRuntimeClient;
  readonly logger: Logger;
  readonly now?: () => Date;
}

const FINANCIAL_INTENT_PATTERN = /(成交额|营收|收入|金额|客单价|积分消耗|算力成本|花费|多少钱|roi成本)/i;

function buildControlledToolRouterPrompt(
  role: UserRole,
  planCode: PlanCode,
  defaultRange: string,
): string {
  const canViewFinancial = hasPermission(role, 'billing.view');
  const canCompareStores = planCode === 'ENTERPRISE' && role === 'tenant_owner';
  return [
    '你是畅营家经营驾驶舱的受控只读问数路由器。你的唯一职责是将商家自然语言问题映射为受控查询配方 JSON，严禁编造数据或生成 SQL。',
    '可用只读工具白名单（toolId）：',
    '1. query_lead_funnel：线索漏斗转化拆解（chartType: DISTRIBUTION | TABLE）',
    '2. query_channel_trend：按日线索与触达趋势（chartType: TREND）',
    '3. query_channel_ranking：各获客渠道占比与排行（chartType: DONUT | DISTRIBUTION | TABLE）',
    `4. query_store_comparison：多门店线索与转化对比（chartType: DISTRIBUTION | TABLE，当前允许=${canCompareStores ? '是' : '否'}）`,
    '5. query_ai_roi_breakdown：AI 帮省人工动作与工时拆解（chartType: DISTRIBUTION | KPI）',
    '6. query_exception_summary：当前经营异常与待办汇总（chartType: TABLE | KPI）',
    `默认时间窗 range=${defaultRange}（可选 TODAY | 7D | 30D）。`,
    canViewFinancial
      ? '当前操作人可查看财务与积分字段。'
      : '当前操作人为运营角色，严禁回答成交额、营收、积分消耗等财务敏感问题；若问题核心索取这些财务指标，返回 status="FORBIDDEN_SCOPE" 与友好 reason。',
    canCompareStores
      ? ''
      : '若问题要求跨门店对比，返回 status="FORBIDDEN_SCOPE" 与友好 reason。',
    '若问题超出上述 6 类经营维度（如闲聊、写文案、查无关数据），返回 status="OUT_OF_SCOPE" 与友好 reason。',
  ]
    .filter(Boolean)
    .join('\n');
}

/** 创建驾驶舱页内「问数即生视图」服务（最前置只读积分预检 + 6 工具白名单 + 防双重扣费） */
export function createDashboardAskService(deps: DashboardAskServiceDeps) {
  const getNow = deps.now ?? (() => new Date());

  return {
    async askQuestion(
      ctx: TenantContext,
      input: DashboardAskBody,
    ): Promise<DashboardAskResultDto> {
      const now = getNow();
      const planCode: PlanCode = ctx.entitlements?.planCode ?? 'TRIAL';
      const canViewFinancial = hasPermission(ctx.role, 'billing.view');

      // 0. 运营专员明确问财务/积分敏感词时直接 0 积分友好拦截
      if (!canViewFinancial && FINANCIAL_INTENT_PATTERN.test(input.question)) {
        return {
          status: 'FORBIDDEN_SCOPE',
          summary: '当前运营角色仅支持查看线索、触达与 AI 产出维度，成交额与积分成本仅对老板和店长开放',
          consumedPoints: 0,
          suggestions: getRecommendedQuestions(ctx.role, false),
        };
      }

      const invokeReq = {
        target: { mode: 'profile' as const, profileKey: 'chat.fast' as const },
        idempotencyKey: `dash_ask:${ctx.traceId}`,
        messages: [
          {
            role: 'system' as const,
            content: buildControlledToolRouterPrompt(ctx.role, planCode, input.range),
          },
          { role: 'user' as const, content: input.question },
        ],
        outputSchema: AskIntentPlanSchema,
        maxOutputTokens: 512,
      };

      // 1. 铁律 8：最前置只读积分预检（estimateHold + 实时直读 credit_accounts，0 写锁、0 LLM 调用）
      const estimatedPoints = deps.modelRuntime.chat.estimateHold
        ? await deps.modelRuntime.chat
            .estimateHold(ctx, invokeReq)
            .catch(() => ASK_ESTIMATED_POINTS_FALLBACK)
        : ASK_ESTIMATED_POINTS_FALLBACK;

      const { account, allStores } = await withTenantTransaction(
        deps.db,
        ctx.tenantId,
        async (tx) => {
          const acc = await dashboardMetricsRepository.getCreditAccountSnapshot(tx, ctx.tenantId);
          const storesList = await dashboardAlertsRepository.listActiveStores(tx, ctx.tenantId);
          return { account: acc, allStores: storesList };
        },
      );

      if (account?.status === 'FROZEN') {
        throw AppError.of({
          code: 'CREDIT_ACCOUNT_FROZEN',
          httpStatus: 403,
          message: '当前积分账户已冻结，暂无法发起新的智能问数分析',
        });
      }

      const availablePoints = account?.availablePoints ?? 0;
      if (availablePoints < estimatedPoints) {
        throw AppError.of({
          code: 'BILLING_INSUFFICIENT_CREDITS',
          httpStatus: 402,
          action: 'TOPUP_CREDITS',
          message: '当前积分余额不足，暂无法生成新的分析视图',
          meta: {
            action: 'TOPUP_CREDITS',
            requiredPoints: estimatedPoints,
            availablePoints,
          },
        });
      }

      const isMultiStore = allStores.length > 1;
      const canCompareStores = planCode === 'ENTERPRISE' && ctx.role === 'tenant_owner' && isMultiStore;
      const authorizedStoreIds: StoreId[] =
        ctx.role === 'tenant_owner'
          ? allStores.map((s) => s.id)
          : ctx.storeId
            ? allStores.filter((s) => s.id === ctx.storeId).map((s) => s.id)
            : [];

      // 2. 轻量结构化意图解析（由 ModelRuntimeClient 内置 6 层管线统一 Hold/Commit 结算，严禁外层双重扣费）
      const llmResult = await deps.modelRuntime.chat.invoke<AskIntentPlan>(ctx, invokeReq);
      const plan = llmResult.object;
      const consumedPoints = llmResult.billingSummary?.points ?? llmResult.meta.chargedPoints ?? 0;

      if (!plan || plan.status !== 'MATCHED' || !plan.querySpec) {
        return {
          status: plan?.status === 'FORBIDDEN_SCOPE' ? 'FORBIDDEN_SCOPE' : 'OUT_OF_SCOPE',
          summary: plan?.reason ?? '暂不支持该分析维度，请尝试从推荐问题中发起分析',
          consumedPoints,
          suggestions: getRecommendedQuestions(ctx.role, canCompareStores),
        };
      }

      // 3. 后端二次白名单校验 + 强制注入租户/门店/角色上下文执行真实 PG 聚合
      const parsedSpec = DashboardQuerySpecSchema.safeParse({
        ...plan.querySpec,
        range: plan.querySpec.range ?? input.range,
      });
      if (!parsedSpec.success) {
        deps.logger.warn(
          { traceId: ctx.traceId, tenantId: ctx.tenantId, issues: parsedSpec.error.issues },
          '问数模型返回非法 querySpec，已拦截降级',
        );
        return {
          status: 'OUT_OF_SCOPE',
          summary: '暂无法解析该分析条件，请尝试更具体的经营指标提问',
          consumedPoints,
          suggestions: getRecommendedQuestions(ctx.role, canCompareStores),
        };
      }

      const spec = parsedSpec.data;
      const execResult = await executeControlledMetricTool(
        deps.db,
        ctx,
        {
          planCode,
          authorizedStoreIds,
          selectedStoreId: input.storeId,
        },
        spec,
        now,
      );

      if (execResult.status === 'DEGRADED') {
        return {
          status: 'FORBIDDEN_SCOPE',
          summary: execResult.degradedReason,
          consumedPoints,
          suggestions: getRecommendedQuestions(ctx.role, canCompareStores),
        };
      }

      return {
        status: 'OK',
        title: plan.title ?? input.question.slice(0, 24),
        summary: formatDeterministicSummary(spec, execResult.payload),
        querySpec: spec,
        payload: execResult.payload,
        consumedPoints,
        canPin: true,
      };
    },
  };
}

export type DashboardAskService = ReturnType<typeof createDashboardAskService>;
