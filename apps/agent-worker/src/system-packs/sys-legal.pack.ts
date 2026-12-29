import { z } from 'zod';
import {
  IdFactory,
  LEGAL_COPY,
  LEGAL_REVIEW_LIMITS,
  LegalContractTypeSchema,
  LegalDisputeCaseTypeSchema,
  LegalMarketingPlatformSchema,
  hasPermission,
  type SystemCapabilityPackCode,
} from '@lingshu/shared';
import {
  legalCompanyCheckRepository,
  legalContractReviewRepository,
  legalDisputeCaseRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import type { SystemCapabilityPack, ToolSpec } from '@lingshu/agent-runtime';
import type {
  ContractReviewService,
  CounterpartyRiskService,
  LegalAuthorityService,
  MarketingAuditService,
} from '@lingshu/core-domains/legal';

export interface SysLegalPackDeps {
  readonly db: LingShuDb;
  readonly authorityService?: LegalAuthorityService;
  readonly counterpartyService?: CounterpartyRiskService;
  readonly contractReviewService?: ContractReviewService;
  readonly marketingAuditService?: MarketingAuditService;
}

/**
 * 905 AI 法务官专属原生系统能力包（sys_legal）：
 * - 全工具严格执行角色权限硬拦截（运营禁触合同/背调/辞退，店长禁触辞退赔偿测算）；
 * - 付费动作与 /legal 工作台走同一套最前置预检与 985 计费，杜绝对话流套利。
 */
export function createSysLegalPack(deps: SysLegalPackDeps): SystemCapabilityPack {
  const packCode: SystemCapabilityPackCode = 'sys_legal';

  const tools: ToolSpec[] = [
    {
      name: 'legal_search_authority',
      description: '调用北大法宝 MCP 检索现行有效中国法律法规、地方法院类案或市监行政处罚案例（不可用时自动降级 906 官方合规库）',
      isReadOnly: true,
      requiredPermission: 'legal.marketing.audit',
      parameters: z.object({
        kind: z.enum(['law', 'case', 'penalty']).default('law'),
        query: z.string().trim().min(1).max(200),
        city: z.string().trim().max(40).optional(),
      }),
      async execute(ctx, rawArgs) {
        const args = rawArgs as { kind: 'law' | 'case' | 'penalty'; query: string; city?: string };
        if (!deps.authorityService) {
          return { ok: true, data: { citations: [], degraded: true, note: LEGAL_COPY.AUTHORITY_DEGRADED } };
        }
        const res =
          args.kind === 'case'
            ? await deps.authorityService.searchCases(ctx, args.query, args.city)
            : args.kind === 'penalty'
              ? await deps.authorityService.searchAdminPenalties(ctx, args.query)
              : await deps.authorityService.searchLaws(ctx, args.query);
        return { ok: true, data: res };
      },
    },
    {
      name: 'legal_check_company',
      description: '调用企查查 MCP 核验签约合作方工商与司法失信风险（自然人自动跳过；同租户 24h 免费回看；与工作台同价 10 积分）',
      isReadOnly: true,
      requiredPermission: 'legal.contract.review',
      parameters: z.object({
        companyName: z.string().trim().min(1).max(200),
        enableTrademarkCheck: z.boolean().optional(),
        brandName: z.string().trim().max(120).optional(),
      }),
      async execute(ctx, rawArgs) {
        const args = rawArgs as { companyName: string; enableTrademarkCheck?: boolean; brandName?: string };
        if (!hasPermission(ctx.role, 'legal.contract.review')) {
          return { ok: false, error: LEGAL_COPY.ROLE_DENIED };
        }
        if (!deps.counterpartyService) {
          return { ok: false, error: '合作方背调服务暂未装配' };
        }
        const outcome = await deps.counterpartyService.checkCounterparty(ctx, {
          companyName: args.companyName,
          enableTrademarkCheck: args.enableTrademarkCheck,
          brandName: args.brandName,
          billingMode: 'INDEPENDENT',
        });
        return { ok: true, data: outcome };
      },
    },
    {
      name: 'legal_list_archives',
      description: '查询当前商家已归档的合同审查、合作方背调或纠纷研判档案列表（全端同源复查）',
      isReadOnly: true,
      requiredPermission: 'legal.marketing.audit',
      parameters: z.object({
        archiveType: z.enum(['contracts', 'company_checks', 'cases']).default('contracts'),
        keyword: z.string().trim().max(80).optional(),
      }),
      async execute(ctx, rawArgs) {
        const args = rawArgs as { archiveType: 'contracts' | 'company_checks' | 'cases'; keyword?: string };
        if (args.archiveType === 'contracts' || args.archiveType === 'company_checks') {
          if (!hasPermission(ctx.role, 'legal.contract.review')) {
            return { ok: false, error: LEGAL_COPY.ROLE_DENIED };
          }
        }
        if (args.archiveType === 'contracts') {
          const res = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            legalContractReviewRepository.list(tx, ctx.tenantId, {
              storeIds: ctx.role === 'store_manager' ? (ctx.storeId ? [ctx.storeId] : []) : undefined,
              createdByFallback: ctx.role === 'store_manager' ? ctx.userId : undefined,
              keyword: args.keyword,
              page: 1,
              pageSize: 10,
            }),
          );
          return { ok: true, data: res };
        }
        if (args.archiveType === 'company_checks') {
          const res = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            legalCompanyCheckRepository.list(tx, ctx.tenantId, {
              storeIds: ctx.role === 'store_manager' ? (ctx.storeId ? [ctx.storeId] : []) : undefined,
              createdByFallback: ctx.role === 'store_manager' ? ctx.userId : undefined,
              page: 1,
              pageSize: 10,
            }),
          );
          return { ok: true, data: res };
        }
        const isOwner = ctx.role === 'tenant_owner';
        const isManager = ctx.role === 'store_manager';
        const res = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          legalDisputeCaseRepository.list(tx, ctx.tenantId, {
            excludeCaseTypes: isOwner ? undefined : ['LABOR_DISMISS'],
            storeIds: isManager ? (ctx.storeId ? [ctx.storeId] : []) : undefined,
            createdByFallback: isManager ? ctx.userId : undefined,
            createdByOnly: !isOwner && !isManager ? ctx.userId : undefined,
            page: 1,
            pageSize: 10,
          }),
        );
        return { ok: true, data: res };
      },
    },
    {
      name: 'legal_audit_marketing',
      description: '对营销推广文案执行合规深审并自动落库留痕（与工作台同价 5 积分，附双版改写与法条罚单）',
      isReadOnly: false,
      requiredPermission: 'legal.marketing.audit',
      parameters: z.object({
        text: z.string().trim().min(1).max(10_000),
        platform: LegalMarketingPlatformSchema.default('DOUYIN'),
      }),
      async execute(ctx, rawArgs) {
        const args = rawArgs as { text: string; platform: z.infer<typeof LegalMarketingPlatformSchema> };
        if (!deps.marketingAuditService) {
          return { ok: false, error: '营销合规深审服务暂未装配' };
        }
        const audit = await deps.marketingAuditService.runMarketingAudit(ctx, {
          text: args.text,
          platform: args.platform,
          sourceChannel: 'WORKBENCH',
          idempotencyKey: `wb_mkt_${ctx.traceId}_${Date.now()}`,
        });
        return { ok: true, data: audit };
      },
    },
    {
      name: 'legal_start_contract_review',
      description: '在对话流直接对用户粘贴或上传的合同文本发起审查并落库，返回可跳转 /legal 精修的合同档案 ID',
      isReadOnly: false,
      requiredPermission: 'legal.contract.review',
      parameters: z.object({
        title: z.string().trim().min(1).max(160),
        rawText: z.string().trim().min(20).max(80_000),
        contractType: LegalContractTypeSchema.optional(),
        myPartyRole: z.string().trim().max(120).optional(),
        counterpartyName: z.string().trim().max(160).optional(),
      }),
      async execute(ctx, rawArgs) {
        const args = rawArgs as {
          title: string;
          rawText: string;
          contractType?: z.infer<typeof LegalContractTypeSchema>;
          myPartyRole?: string;
          counterpartyName?: string;
        };
        if (!hasPermission(ctx.role, 'legal.contract.review')) {
          return { ok: false, error: LEGAL_COPY.ROLE_DENIED };
        }
        if (!deps.contractReviewService) {
          return { ok: false, error: '合同审查服务暂未装配' };
        }
        const scan = await deps.contractReviewService.quickScan(ctx, {
          title: args.title,
          fileFormat: 'DOCX',
          sourceFileIds: [],
          rawText: args.rawText,
          sourceChannel: 'WORKBENCH',
        });
        const started = await deps.contractReviewService.startDeepReview(ctx, scan.reviewId as never, {
          contractType: args.contractType,
          myPartyRole: args.myPartyRole,
          counterpartyName: args.counterpartyName ?? scan.counterpartyName ?? undefined,
          enableCompanyCheck: true,
          idempotencyKey: `wb_lcr_${ctx.traceId}_${scan.reviewId}`,
        });
        return {
          ok: true,
          data: { ...started, deepLink: `/legal?tab=contracts&reviewId=${scan.reviewId}` },
        };
      },
    },
    {
      name: 'legal_save_dispute_playbook',
      description: '将用工辞退、12315 客诉、尾款催收或侵权维权研判结果与落袋文书落库归档，支持后续一键导出 Word（辞退测算仅老板可用）',
      isReadOnly: false,
      requiredPermission: 'legal.marketing.audit',
      parameters: z.object({
        caseType: LegalDisputeCaseTypeSchema,
        title: z.string().trim().min(1).max(160),
        city: z.string().trim().max(60).optional(),
        facts: z.record(z.unknown()).default({}),
        riskAssessment: z.string().trim().min(1).max(800),
        costEstimate: z.string().trim().max(240).optional(),
        safeScripts: z.array(z.string().max(500)).max(8).default([]),
        evidenceChecklist: z.array(z.string().max(300)).max(10).default([]),
        forbiddenPhrases: z.array(z.string().max(240)).max(8).default([]),
        draftTitle: z.string().trim().max(160).optional(),
        draftBody: z.string().max(12_000).optional(),
      }),
      async execute(ctx, rawArgs) {
        const args = rawArgs as {
          caseType: z.infer<typeof LegalDisputeCaseTypeSchema>;
          title: string;
          city?: string;
          facts: Record<string, unknown>;
          riskAssessment: string;
          costEstimate?: string;
          safeScripts: string[];
          evidenceChecklist: string[];
          forbiddenPhrases: string[];
          draftTitle?: string;
          draftBody?: string;
        };
        if (args.caseType === 'LABOR_DISMISS' && !hasPermission(ctx.role, 'legal.sensitive.manage')) {
          return { ok: false, error: '辞退赔偿测算与解除协议起草仅限老板账号使用，请联系老板处理。' };
        }
        const saved = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          legalDisputeCaseRepository.create(tx, ctx.tenantId, {
            id: IdFactory.legalDisputeCase(),
            storeId: ctx.storeId ?? null,
            createdBy: ctx.userId,
            caseType: args.caseType,
            title: args.title,
            city: args.city ?? null,
            facts: args.facts,
            playbookPayload: {
              riskAssessment: args.riskAssessment,
              costEstimate: args.costEstimate,
              safeScripts: args.safeScripts,
              evidenceChecklist: args.evidenceChecklist,
              forbiddenPhrases: args.forbiddenPhrases,
              draftTitle: args.draftTitle,
              draftBody: args.draftBody,
            },
            citations: [],
          }),
        );
        return {
          ok: true,
          data: {
            caseId: saved.id,
            maxMcpLimit: LEGAL_REVIEW_LIMITS.MAX_MCP_CALLS_PER_AGENT_TURN,
            disclaimer: LEGAL_COPY.DISCLAIMER_INLINE,
          },
        };
      },
    },
  ];

  return {
    packCode,
    displayName: 'AI 法务合规实战包',
    description: '提供法规类案检索、签约主体背调、合同深审、营销合规体检与纠纷研判落库能力',
    executionMode: 'sync',
    preload: false,
    requiredPermissions: ['legal.marketing.audit'],
    minPlanCode: 'TRIAL',
    usageGuide:
      '涉及中国法规判例核验调用 legal_search_authority；签约主体风控背调调用 legal_check_company；营销文案合规深审调用 legal_audit_marketing；合同深审调用 legal_start_contract_review；纠纷与用工研判落库调用 legal_save_dispute_playbook（辞退测算仅限老板角色）。',
    tools,
  };
}
