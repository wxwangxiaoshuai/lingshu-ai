import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ApiResult,
  AppError,
  CreateLegalLedgerBodySchema,
  CreateLegalPlaybookBodySchema,
  CreateLegalTemplateDraftBodySchema,
  ExtractLegalLedgerBodySchema,
  LEGAL_COPY,
  LegalArchiveFilterSchema,
  LegalCompanyCheckIdSchema,
  LegalContractDiffIdSchema,
  LegalContractLedgerIdSchema,
  LegalContractReviewIdSchema,
  LegalContractTypeSchema,
  LegalCoreElementsSchema,
  LegalDealStatusSchema,
  LegalDisputeCaseIdSchema,
  LegalFileFormatSchema,
  LegalLedgerNodeIdSchema,
  LegalMarketingAuditIdSchema,
  LegalMarketingChannelSchema,
  LegalMarketingPlatformSchema,
  LegalPlaybookRuleIdSchema,
  LegalSourceFileItemSchema,
  LegalStrictnessSchema,
  LegalTemplateCategorySchema,
  LegalTemplateDraftIdSchema,
  ListLegalLedgersQuerySchema,
  PagedResult,
  PatchLegalTemplateDraftBodySchema,
  ResolveLegalDisputeBodySchema,
  ResolveLegalLedgerNodeBodySchema,
  StoreIdSchema,
  UpdateLegalLedgerBodySchema,
  UpdateLegalPlaybookBodySchema,
  type StoreId,
} from '@lingshu/shared';
import {
  legalCompanyCheckRepository,
  legalContractDiffRepository,
  legalContractReviewRepository,
  legalDisputeCaseRepository,
  legalMarketingAuditRepository,
  withTenantTransaction,
} from '@lingshu/db';
import { assertLegalRecordAccess, exportContractDocxBuffer } from '@lingshu/core-domains/legal';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import type { LegalApiModule } from './legal.module.js';

function parseOrThrow<TOut, TDef extends z.ZodTypeDef, TIn>(
  schema: z.ZodType<TOut, TDef, TIn>,
  raw: unknown,
): TOut {
  const res = schema.safeParse(raw);
  if (!res.success) {
    const fieldErrors: Record<string, string[]> = {};
    for (const issue of res.error.issues) {
      const k = issue.path.join('.') || '_root';
      fieldErrors[k] = [...(fieldErrors[k] ?? []), issue.message];
    }
    throw AppError.validation(fieldErrors);
  }
  return res.data;
}

/** 商家端法务合规工作台路由（挂入 prefix: /api/v1/merchant） */
export function registerMerchantLegalRoutes(
  app: FastifyInstance,
  deps: { readonly guards: AuthGuards; readonly legal: LegalApiModule },
): void {
  const contractRead = deps.guards.requireMerchantAuth({ permission: 'legal.contract.review' });
  const contractWrite = deps.guards.requireMerchantAuth({
    permission: 'legal.contract.review',
    isWriteAction: true,
  });
  const marketingRead = deps.guards.requireMerchantAuth({ permission: 'legal.marketing.audit' });
  const marketingWrite = deps.guards.requireMerchantAuth({
    permission: 'legal.marketing.audit',
    isWriteAction: true,
  });
  const sensitiveWrite = deps.guards.requireMerchantAuth({
    permission: 'legal.sensitive.manage',
    isWriteAction: true,
  });
  const complianceWrite = deps.guards.requireMerchantAuth({
    permission: 'compliance.manage',
    isWriteAction: true,
  });

  // 1. 合同审查档案列表（店长自动按本门店/本人收敛，显式传他店 storeId 时直接 403 拒绝）
  app.get('/legal/contracts', { preHandler: [contractRead] }, async (req) => {
    const ctx = req.tenantContext!;
    const q = parseOrThrow(LegalArchiveFilterSchema, req.query ?? {});
    const storeIds = ctx.role === 'store_manager' ? (ctx.storeId ? [ctx.storeId] : []) : undefined;
    if (storeIds && q.storeId && !storeIds.includes(q.storeId)) {
      throw AppError.forbidden('无权访问其他门店的法务档案');
    }
    const { items, total } = await withTenantTransaction(deps.legal.db, ctx.tenantId, (tx) =>
      legalContractReviewRepository.list(tx, ctx.tenantId, {
        storeIds,
        createdByFallback: ctx.role === 'store_manager' ? ctx.userId : undefined,
        storeId: q.storeId,
        dealStatus: q.dealStatus,
        keyword: q.keyword,
        page: q.page,
        pageSize: q.pageSize,
      }),
    );
    return ApiResult.ok(PagedResult.of(items, { page: q.page, pageSize: q.pageSize, total }), req.traceId);
  });

  // 2. 合同 3 秒快扫（0 积分、日频防刷、严禁调付费 MCP）
  app.post('/legal/contracts/quick-scan', { preHandler: [contractWrite] }, async (req, reply) => {
    const body = parseOrThrow(
      z.object({
        title: z.string().trim().max(200).optional(),
        fileFormat: LegalFileFormatSchema.default('DOCX'),
        sourceFileIds: z.array(LegalSourceFileItemSchema).max(20).default([]),
        rawText: z.string().max(120_000).optional(),
        storeId: StoreIdSchema.nullable().optional(),
        sourceChannel: z.enum(['LEGAL_PAGE', 'WORKBENCH']).optional(),
      }),
      req.body ?? {},
    );
    const data = await deps.legal.contractReviewService.quickScan(req.tenantContext!, body);
    return reply.code(201).send(ApiResult.ok(data, req.traceId));
  });

  // 3. 发起异步深度审查
  app.post('/legal/contracts/:id/start-review', { preHandler: [contractWrite] }, async (req, reply) => {
    const { id } = parseOrThrow(z.object({ id: LegalContractReviewIdSchema }), req.params);
    const body = parseOrThrow(
      z.object({
        contractType: LegalContractTypeSchema.optional(),
        myPartyRole: z.string().trim().max(120).optional(),
        counterpartyName: z.string().trim().max(200).optional(),
        isNaturalPerson: z.boolean().optional(),
        storeId: StoreIdSchema.nullable().optional(),
        strictness: LegalStrictnessSchema.optional(),
        enabledChecklist: z.array(z.string().max(80)).max(20).optional(),
        customFocus: z.string().max(600).optional(),
        enableCompanyCheck: z.boolean().default(true),
        idempotencyKey: z.string().trim().min(8).max(128),
      }),
      req.body ?? {},
    );
    const data = await deps.legal.contractReviewService.startDeepReview(req.tenantContext!, id, body);
    return reply.code(202).send(ApiResult.ok(data, req.traceId));
  });

  // 4. 查询合同审查详情（含 2s 条件轮询进度 & 防剧透守卫）
  app.get('/legal/contracts/:id', { preHandler: [contractRead] }, async (req) => {
    const { id } = parseOrThrow(z.object({ id: LegalContractReviewIdSchema }), req.params);
    const data = await deps.legal.contractReviewService.getReviewDetail(req.tenantContext!, id);
    return ApiResult.ok(data, req.traceId);
  });

  // 5. 相对方简称 3 选 1 确认续跑
  app.post('/legal/contracts/:id/confirm-counterparty', { preHandler: [contractWrite] }, async (req, reply) => {
    const { id } = parseOrThrow(z.object({ id: LegalContractReviewIdSchema }), req.params);
    const body = parseOrThrow(
      z.object({
        companyName: z.string().trim().min(1).max(200),
        isNaturalPerson: z.boolean().optional(),
      }),
      req.body ?? {},
    );
    const data = await deps.legal.contractReviewService.confirmCounterpartyAndResume(req.tenantContext!, id, body);
    return reply.code(202).send(ApiResult.ok(data, req.traceId));
  });

  // 6. 中途终止审查（排队 0 扣分 / 运行中按折后阶段实耗结算）
  app.post('/legal/contracts/:id/cancel', { preHandler: [contractWrite] }, async (req) => {
    const { id } = parseOrThrow(z.object({ id: LegalContractReviewIdSchema }), req.params);
    const data = await deps.legal.contractReviewService.cancelReview(req.tenantContext!, id);
    return ApiResult.ok(data, req.traceId);
  });

  // 7. 行内修正核心交易要素与跟进状态
  app.patch('/legal/contracts/:id/elements', { preHandler: [contractWrite] }, async (req) => {
    const { id } = parseOrThrow(z.object({ id: LegalContractReviewIdSchema }), req.params);
    const body = parseOrThrow(
      z.object({
        coreElements: LegalCoreElementsSchema.optional(),
        dealStatus: LegalDealStatusSchema.optional(),
      }),
      req.body ?? {},
    );
    const data = await deps.legal.contractReviewService.updateElements(req.tenantContext!, id, body);
    return ApiResult.ok(data, req.traceId);
  });

  // 8. 单条风险批注 4 动作
  app.patch('/legal/contracts/:id/findings/:findingId', { preHandler: [contractWrite] }, async (req) => {
    const params = parseOrThrow(
      z.object({ id: LegalContractReviewIdSchema, findingId: z.string().min(1).max(64) }),
      req.params,
    );
    const body = parseOrThrow(
      z.object({
        action: z.enum(['ACCEPT', 'UNDO', 'EDIT', 'IGNORE']),
        editedText: z.string().max(2000).optional(),
      }),
      req.body ?? {},
    );
    const data = await deps.legal.contractReviewService.updateFindingDecision(
      req.tenantContext!,
      params.id,
      params.findingId,
      body,
    );
    return ApiResult.ok(data, req.traceId);
  });

  // 9. 一键采纳全部红线必改
  app.post('/legal/contracts/:id/findings/accept-redlines', { preHandler: [contractWrite] }, async (req) => {
    const { id } = parseOrThrow(z.object({ id: LegalContractReviewIdSchema }), req.params);
    const data = await deps.legal.contractReviewService.acceptAllRedlines(req.tenantContext!, id);
    return ApiResult.ok(data, req.traceId);
  });

  // 10. 单条风险深度追问（全套餐放开，按模型实际消耗结算）
  app.post('/legal/contracts/:id/findings/:findingId/followup', { preHandler: [contractWrite] }, async (req) => {
    const params = parseOrThrow(
      z.object({ id: LegalContractReviewIdSchema, findingId: z.string().min(1).max(64) }),
      req.params,
    );
    const body = parseOrThrow(z.object({ question: z.string().trim().min(1).max(400) }), req.body ?? {});
    const data = await deps.legal.contractReviewService.followupFinding(
      req.tenantContext!,
      params.id,
      params.findingId,
      body,
    );
    return ApiResult.ok(data, req.traceId);
  });

  // 11. 生成微信发对方协商话术（0 LLM、0 积分）
  app.post('/legal/contracts/:id/wechat-script', { preHandler: [contractRead] }, async (req) => {
    const { id } = parseOrThrow(z.object({ id: LegalContractReviewIdSchema }), req.params);
    const body = parseOrThrow(
      z.object({ selectedFindingIds: z.array(z.string()).max(50).optional() }),
      req.body ?? {},
    );
    const data = await deps.legal.contractReviewService.generateWechatScript(
      req.tenantContext!,
      id,
      body.selectedFindingIds,
    );
    return ApiResult.ok(data, req.traceId);
  });

  // 12. 导出双版 Word / 审查报告 / 律师交底包（0 积分）
  app.post('/legal/contracts/:id/export', { preHandler: [contractRead] }, async (req) => {
    const { id } = parseOrThrow(z.object({ id: LegalContractReviewIdSchema }), req.params);
    const body = parseOrThrow(
      z.object({ format: z.enum(['DOCX_REDLINE', 'DOCX_CLEAN', 'REPORT_DOCX', 'LAWYER_PACK']).default('DOCX_REDLINE') }),
      req.body ?? {},
    );
    const data = await deps.legal.contractReviewService.exportDocx(req.tenantContext!, id, body.format);
    return ApiResult.ok(data, req.traceId);
  });

  // 13. 安全删除并物理销毁原件（老板全租户 / 店长限本人本门店）
  app.delete('/legal/contracts/:id', { preHandler: [contractWrite] }, async (req) => {
    const { id } = parseOrThrow(z.object({ id: LegalContractReviewIdSchema }), req.params);
    const data = await deps.legal.contractReviewService.deleteAndPurge(req.tenantContext!, id);
    return ApiResult.ok(data, req.traceId);
  });

  // 14. 防篡改比对列表 / 创建 / 详情
  app.get('/legal/diffs', { preHandler: [contractRead] }, async (req) => {
    const ctx = req.tenantContext!;
    const q = parseOrThrow(
      z.object({ page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(50).default(20) }),
      req.query ?? {},
    );
    const storeIds = ctx.role === 'store_manager' ? (ctx.storeId ? [ctx.storeId] : []) : undefined;
    const { items, total } = await withTenantTransaction(deps.legal.db, ctx.tenantId, (tx) =>
      legalContractDiffRepository.list(tx, ctx.tenantId, {
        storeIds,
        createdByFallback: ctx.role === 'store_manager' ? ctx.userId : undefined,
        page: q.page,
        pageSize: q.pageSize,
      }),
    );
    return ApiResult.ok(PagedResult.of(items, { page: q.page, pageSize: q.pageSize, total }), req.traceId);
  });

  app.post('/legal/diffs', { preHandler: [contractWrite] }, async (req, reply) => {
    const body = parseOrThrow(
      z.object({
        title: z.string().trim().max(200).optional(),
        storeId: StoreIdSchema.nullable().optional(),
        v1SourceReviewId: LegalContractReviewIdSchema.nullable().optional(),
        v1SourceMode: z.enum(['UPLOAD', 'CLEAN_SNAPSHOT', 'ORIGINAL']).optional(),
        v1FileIds: z.array(LegalSourceFileItemSchema).max(20).optional(),
        v1RawText: z.string().max(120_000).optional(),
        v2FileIds: z.array(LegalSourceFileItemSchema).max(20).optional(),
        v2RawText: z.string().max(120_000).optional(),
        idempotencyKey: z.string().trim().min(8).max(128),
      }),
      req.body ?? {},
    );
    const data = await deps.legal.contractDiffService.createDiff(req.tenantContext!, body);
    return reply.code(201).send(ApiResult.ok(data, req.traceId));
  });

  app.get('/legal/diffs/:id', { preHandler: [contractRead] }, async (req) => {
    const { id } = parseOrThrow(z.object({ id: LegalContractDiffIdSchema }), req.params);
    const data = await deps.legal.contractDiffService.getById(req.tenantContext!, id);
    return ApiResult.ok(data, req.traceId);
  });

  // 15. 合作方背调列表 / 发起 / 强制刷新
  app.get('/legal/company-checks', { preHandler: [contractRead] }, async (req) => {
    const ctx = req.tenantContext!;
    const q = parseOrThrow(
      z.object({ page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(50).default(20) }),
      req.query ?? {},
    );
    const storeIds = ctx.role === 'store_manager' ? (ctx.storeId ? [ctx.storeId] : []) : undefined;
    const { items, total } = await withTenantTransaction(deps.legal.db, ctx.tenantId, (tx) =>
      legalCompanyCheckRepository.list(tx, ctx.tenantId, {
        storeIds,
        createdByFallback: ctx.role === 'store_manager' ? ctx.userId : undefined,
        page: q.page,
        pageSize: q.pageSize,
      }),
    );
    return ApiResult.ok(PagedResult.of(items, { page: q.page, pageSize: q.pageSize, total }), req.traceId);
  });

  app.post('/legal/company-checks', { preHandler: [contractWrite] }, async (req, reply) => {
    const body = parseOrThrow(
      z.object({
        companyName: z.string().trim().min(1).max(200),
        creditCode: z.string().trim().max(64).optional(),
        storeId: StoreIdSchema.nullable().optional(),
        enableTrademarkCheck: z.boolean().optional(),
        brandName: z.string().trim().max(120).optional(),
        forceRefresh: z.boolean().optional(),
        idempotencyKey: z.string().trim().min(8).max(128).optional(),
      }),
      req.body ?? {},
    );
    const data = await deps.legal.counterpartyService.checkCounterparty(req.tenantContext!, body);
    return reply.code(201).send(ApiResult.ok(data, req.traceId));
  });

  app.post('/legal/company-checks/:id/refresh', { preHandler: [contractWrite] }, async (req) => {
    const { id } = parseOrThrow(z.object({ id: LegalCompanyCheckIdSchema }), req.params);
    const existing = await deps.legal.counterpartyService.getById(req.tenantContext!, id);
    if (!existing) throw AppError.notFound('背调记录不存在');
    assertLegalRecordAccess(req.tenantContext!, existing, 'WRITE');
    const data = await deps.legal.counterpartyService.checkCounterparty(req.tenantContext!, {
      companyName: existing.companyName,
      creditCode: existing.creditCode,
      storeId: (existing.storeId as StoreId | null) ?? null,
      enableTrademarkCheck: existing.trademarkChecked,
      forceRefresh: true,
    });
    return ApiResult.ok(data, req.traceId);
  });

  // 16. 营销合规留痕列表 / 深审 / 0 积分 DFA 复检 / 原子词反哺 980
  app.get('/legal/marketing-audits', { preHandler: [marketingRead] }, async (req) => {
    const ctx = req.tenantContext!;
    const q = parseOrThrow(
      z.object({
        sourceChannel: LegalMarketingChannelSchema.optional(),
        platform: LegalMarketingPlatformSchema.optional(),
        page: z.coerce.number().int().min(1).default(1),
        pageSize: z.coerce.number().int().min(1).max(50).default(20),
      }),
      req.query ?? {},
    );
    const { items, total } = await withTenantTransaction(deps.legal.db, ctx.tenantId, (tx) =>
      legalMarketingAuditRepository.list(tx, ctx.tenantId, q),
    );
    return ApiResult.ok(PagedResult.of(items, { page: q.page, pageSize: q.pageSize, total }), req.traceId);
  });

  app.post('/legal/marketing-audits', { preHandler: [marketingWrite] }, async (req, reply) => {
    const body = parseOrThrow(
      z.object({
        text: z.string().max(20_000).default(''),
        imageFileIds: z.array(z.string().min(1)).max(5).optional(),
        platform: LegalMarketingPlatformSchema.default('DOUYIN'),
        sourceChannel: LegalMarketingChannelSchema.default('LEGAL_PAGE'),
        sourceRefId: z.string().max(128).nullable().optional(),
        idempotencyKey: z.string().trim().min(8).max(128),
      }),
      req.body ?? {},
    );
    const data = await deps.legal.marketingAuditService.runMarketingAudit(req.tenantContext!, body);
    return reply.code(201).send(ApiResult.ok(data, req.traceId));
  });

  app.post('/legal/marketing-audits/:id/dfa-recheck', { preHandler: [marketingRead] }, async (req) => {
    const body = parseOrThrow(
      z.object({
        editedText: z.string().max(20_000),
        platform: LegalMarketingPlatformSchema.default('DOUYIN'),
      }),
      req.body ?? {},
    );
    const data = await deps.legal.marketingAuditService.dfaRecheck(req.tenantContext!, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/legal/marketing-audits/:id/push-words', { preHandler: [complianceWrite] }, async (req) => {
    const { id } = parseOrThrow(z.object({ id: LegalMarketingAuditIdSchema }), req.params);
    const body = parseOrThrow(
      z.object({ words: z.array(z.string().trim().min(1).max(24)).min(1).max(20) }),
      req.body ?? {},
    );
    const data = await deps.legal.marketingAuditService.pushWordsToCompliance(req.tenantContext!, id, body.words);
    return ApiResult.ok(data, req.traceId);
  });

  // 17. 纠纷与用工研判档案查询与落袋文书导出（供工作台 A2UI DIRECT_API 调用；严格隔离老板独占辞退测算与门店/本人边界）
  app.get('/legal/cases', { preHandler: [marketingRead] }, async (req) => {
    const ctx = req.tenantContext!;
    const q = parseOrThrow(
      z.object({ page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(50).default(20) }),
      req.query ?? {},
    );
    const isOwner = ctx.role === 'tenant_owner';
    const isManager = ctx.role === 'store_manager';
    const { items, total } = await withTenantTransaction(deps.legal.db, ctx.tenantId, (tx) =>
      legalDisputeCaseRepository.list(tx, ctx.tenantId, {
        excludeCaseTypes: isOwner ? undefined : ['LABOR_DISMISS'],
        storeIds: isManager ? (ctx.storeId ? [ctx.storeId] : []) : undefined,
        createdByFallback: isManager ? ctx.userId : undefined,
        createdByOnly: !isOwner && !isManager ? ctx.userId : undefined,
        page: q.page,
        pageSize: q.pageSize,
      }),
    );
    return ApiResult.ok(PagedResult.of(items, { page: q.page, pageSize: q.pageSize, total }), req.traceId);
  });

  app.post('/legal/cases/:caseId/export', { preHandler: [marketingRead] }, async (req) => {
    const ctx = req.tenantContext!;
    const { caseId } = parseOrThrow(z.object({ caseId: LegalDisputeCaseIdSchema }), req.params);
    const body = parseOrThrow(
      z.object({ format: z.enum(['DOCX_DRAFT', 'LAWYER_PACK']).default('DOCX_DRAFT') }),
      req.body ?? {},
    );
    const found = await withTenantTransaction(deps.legal.db, ctx.tenantId, (tx) =>
      legalDisputeCaseRepository.findById(tx, ctx.tenantId, caseId),
    );
    if (!found) throw AppError.notFound('法务研判档案不存在');
    if (found.caseType === 'LABOR_DISMISS' && ctx.role !== 'tenant_owner') {
      throw AppError.forbidden('辞退赔偿测算与解除协议仅限老板角色导出');
    }
    if (ctx.role === 'store_manager') {
      assertLegalRecordAccess(ctx, { storeId: found.storeId, createdBy: found.createdBy }, 'READ');
    } else if (ctx.role !== 'tenant_owner' && found.createdBy !== ctx.userId) {
      throw AppError.forbidden('当前账号仅可导出本人发起的非敏感纠纷研判档案');
    }
    const { buffer } = await exportContractDocxBuffer({
      title: found.title,
      sourceFormat: 'PDF',
      mode: body.format === 'LAWYER_PACK' ? 'LAWYER_PACK' : 'REPORT_DOCX',
      acceptedFindings: [
        {
          findingId: 'case_summary',
          title: found.playbookPayload.draftTitle ?? found.title,
          originalText: found.playbookPayload.riskAssessment,
          finalText:
            found.playbookPayload.draftBody ??
            [...found.playbookPayload.safeScripts, ...found.playbookPayload.evidenceChecklist].join('\n'),
          explanation: `适用城市：${found.city ?? '通用'}；成本/赔付参考：${found.playbookPayload.costEstimate ?? '以实际证据核算为准'}`,
          severity: 'REDLINE',
        },
      ],
      preSignChecklist: found.playbookPayload.evidenceChecklist.slice(0, 3),
      disclaimer: LEGAL_COPY.DISCLAIMER_INLINE,
    });
    const fileName = `${found.title}-${body.format === 'LAWYER_PACK' ? '律师交底包' : '文书草稿'}.docx`;
    return ApiResult.ok(
      {
        fileName,
        downloadUrl: `data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,${buffer.toString('base64')}`,
        bufferBytes: buffer.byteLength,
      },
      req.traceId,
    );
  });

  // =========================================================================
  // Feature 903：合同履约台账、15 套模板起草、企业法务底线与 PC 端客诉弹窗闭环
  // =========================================================================

  // 18. 合同履约台账列表（含顶部 3 格实时摘要计数）
  app.get('/legal/ledgers', { preHandler: [contractRead] }, async (req) => {
    const query = parseOrThrow(ListLegalLedgersQuerySchema, req.query ?? {});
    const data = await deps.legal.ledgerService.listLedgers(req.tenantContext!, query);
    return ApiResult.ok(data, req.traceId);
  });

  app.get('/legal/ledgers/:id', { preHandler: [contractRead] }, async (req) => {
    const { id } = parseOrThrow(z.object({ id: LegalContractLedgerIdSchema }), req.params);
    const data = await deps.legal.ledgerService.getLedgerDetail(req.tenantContext!, id);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/legal/ledgers', { preHandler: [contractWrite] }, async (req, reply) => {
    const body = parseOrThrow(CreateLegalLedgerBodySchema, req.body ?? {});
    const data = await deps.legal.ledgerService.createLedger(req.tenantContext!, body);
    return reply.code(201).send(ApiResult.ok(data, req.traceId));
  });

  app.post('/legal/ledgers/extract', { preHandler: [contractWrite] }, async (req) => {
    const body = parseOrThrow(ExtractLegalLedgerBodySchema, req.body ?? {});
    const data = await deps.legal.ledgerService.extractFromFiles(req.tenantContext!, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.patch('/legal/ledgers/:id', { preHandler: [contractWrite] }, async (req) => {
    const { id } = parseOrThrow(z.object({ id: LegalContractLedgerIdSchema }), req.params);
    const body = parseOrThrow(UpdateLegalLedgerBodySchema, req.body ?? {});
    const data = await deps.legal.ledgerService.updateLedger(req.tenantContext!, id, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/legal/ledgers/:id/nodes/:nodeId/resolve', { preHandler: [contractWrite] }, async (req) => {
    const { id, nodeId } = parseOrThrow(
      z.object({ id: LegalContractLedgerIdSchema, nodeId: LegalLedgerNodeIdSchema }),
      req.params,
    );
    const body = parseOrThrow(ResolveLegalLedgerNodeBodySchema, req.body ?? {});
    const data = await deps.legal.ledgerService.resolveNode(req.tenantContext!, id, nodeId, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.delete('/legal/ledgers/:id', { preHandler: [contractWrite] }, async (req) => {
    const { id } = parseOrThrow(z.object({ id: LegalContractLedgerIdSchema }), req.params);
    const data = await deps.legal.ledgerService.softDeleteLedger(req.tenantContext!, id);
    return ApiResult.ok(data, req.traceId);
  });

  // 19. 15 套高频合同与经营文书模板库 & 双模式问答起草
  app.get('/legal/templates', { preHandler: [contractRead] }, async (req) => {
    const q = parseOrThrow(
      z.object({
        category: LegalTemplateCategorySchema.optional(),
        keyword: z.string().trim().max(80).optional(),
      }),
      req.query ?? {},
    );
    const items = await deps.legal.templateDraftService.listTemplates(req.tenantContext!, q);
    return ApiResult.ok({ items }, req.traceId);
  });

  app.get('/legal/templates/drafts', { preHandler: [contractRead] }, async (req) => {
    const q = parseOrThrow(
      z.object({
        page: z.coerce.number().int().min(1).default(1),
        pageSize: z.coerce.number().int().min(1).max(50).default(20),
      }),
      req.query ?? {},
    );
    const data = await deps.legal.templateDraftService.listDrafts(req.tenantContext!, q.page, q.pageSize);
    return ApiResult.ok(PagedResult.of(data.items, { page: q.page, pageSize: q.pageSize, total: data.total }), req.traceId);
  });

  app.post('/legal/templates/:code/drafts', { preHandler: [contractWrite] }, async (req, reply) => {
    const { code } = parseOrThrow(z.object({ code: z.string().trim().min(1).max(64) }), req.params);
    const body = parseOrThrow(CreateLegalTemplateDraftBodySchema, req.body ?? {});
    const data = await deps.legal.templateDraftService.createDraft(req.tenantContext!, code, body);
    return reply.code(201).send(ApiResult.ok(data, req.traceId));
  });

  app.patch('/legal/templates/drafts/:draftId', { preHandler: [contractWrite] }, async (req) => {
    const { draftId } = parseOrThrow(z.object({ draftId: LegalTemplateDraftIdSchema }), req.params);
    const body = parseOrThrow(PatchLegalTemplateDraftBodySchema, req.body ?? {});
    const data = await deps.legal.templateDraftService.patchDraftClauses(req.tenantContext!, draftId, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/legal/templates/drafts/:draftId/export-docx', { preHandler: [contractWrite] }, async (req) => {
    const { draftId } = parseOrThrow(z.object({ draftId: LegalTemplateDraftIdSchema }), req.params);
    const data = await deps.legal.templateDraftService.exportDraftDocx(req.tenantContext!, draftId);
    return ApiResult.ok(data, req.traceId);
  });

  // 20. 企业法务底线记忆（Playbook，老板可维护，店长只读，运营 403）
  app.get('/legal/playbooks', { preHandler: [contractRead] }, async (req) => {
    const data = await deps.legal.playbookService.listPlaybooks(req.tenantContext!);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/legal/playbooks', { preHandler: [sensitiveWrite] }, async (req, reply) => {
    const body = parseOrThrow(CreateLegalPlaybookBodySchema, req.body ?? {});
    const data = await deps.legal.playbookService.createCustomRule(req.tenantContext!, body);
    return reply.code(201).send(ApiResult.ok(data, req.traceId));
  });

  app.patch('/legal/playbooks/:id', { preHandler: [sensitiveWrite] }, async (req) => {
    const { id } = parseOrThrow(z.object({ id: z.string().trim().min(1).max(80) }), req.params);
    const body = parseOrThrow(UpdateLegalPlaybookBodySchema, req.body ?? {});
    const data = await deps.legal.playbookService.updateRule(req.tenantContext!, id, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.delete('/legal/playbooks/:id', { preHandler: [sensitiveWrite] }, async (req) => {
    const { id } = parseOrThrow(z.object({ id: LegalPlaybookRuleIdSchema }), req.params);
    const data = await deps.legal.playbookService.deleteCustomRule(req.tenantContext!, id);
    return ApiResult.ok(data, req.traceId);
  });

  // 21. PC 端客诉急救与研判详情弹窗查询与标记已妥善处理
  app.get('/legal/disputes/:id', { preHandler: [contractRead] }, async (req) => {
    const { id } = parseOrThrow(z.object({ id: LegalDisputeCaseIdSchema }), req.params);
    const data = await deps.legal.ledgerService.getDisputeDetail(req.tenantContext!, id);
    return ApiResult.ok(data, req.traceId);
  });

  app.patch('/legal/disputes/:id/resolve', { preHandler: [contractWrite] }, async (req) => {
    const { id } = parseOrThrow(z.object({ id: LegalDisputeCaseIdSchema }), req.params);
    const body = parseOrThrow(ResolveLegalDisputeBodySchema, req.body ?? {});
    const data = await deps.legal.ledgerService.resolveDispute(req.tenantContext!, id, body);
    return ApiResult.ok(data, req.traceId);
  });
}
