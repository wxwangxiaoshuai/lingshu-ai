import type { RedisHandle } from '@lingshu/redis';
import {
  AppError,
  IdFactory,
  LEGAL_COPY,
  LEGAL_TEMPLATE_STANDARD_DAILY_LIMIT,
  RedisKeys,
  hasPermission,
  validateTemplateHardRules,
  type CreateLegalTemplateDraftBody,
  type LegalContractLedgerId,
  type LegalTemplateCategory,
  type LegalTemplateDraftDto,
  type LegalTemplateDraftId,
  type LegalTemplateMetaDto,
  type PatchLegalTemplateDraftBody,
  type StoreId,
  type TemplateClauseBlock,
  type TenantContext,
} from '@lingshu/shared';
import {
  legalTemplateDraftRepository,
  tenantRepository,
  withTenantTransaction,
  type LegalTemplateDraftRow,
  type LingShuDb,
} from '@lingshu/db';
import type { CreditQueryPort } from '../../credit/credit-query.port.js';
import { assertLegalPrecheckCredits } from '../domain/credit-precheck.js';
import { formatShanghaiDateKey } from '../domain/ledger-status.js';
import {
  findLegalTemplateByCode,
  listLegalTemplateMetas,
  renderTemplateClausesDeterministic,
} from '../domain/template-registry.js';
import type { LegalFileStoragePort, LegalLlmPort } from '../ports.js';
import type { LegalPlaybookQueryPort } from './contract-review.service.js';
import { buildStructuredDocxBuffer } from './docx-redline-exporter.service.js';

type ScopedLegalCtx = TenantContext & { readonly storeIds?: readonly StoreId[] };

function toDraftDto(
  row: LegalTemplateDraftRow,
  appliedPlaybookTitles: readonly string[] = [],
  warnings: LegalTemplateDraftDto['warnings'] = [],
): LegalTemplateDraftDto {
  const tpl = findLegalTemplateByCode(row.templateCode);
  return {
    id: row.id as LegalTemplateDraftId,
    storeId: (row.storeId as StoreId | null) ?? null,
    templateCode: row.templateCode,
    templateName: tpl?.name ?? row.templateCode,
    title: row.title,
    contractType: row.contractType,
    mode: row.mode,
    variables: row.variablesJson ?? {},
    specialRequirement: row.specialRequirement ?? null,
    renderedClauses: row.renderedClausesJson ?? [],
    appliedPlaybookIds: row.appliedPlaybookIds ?? [],
    appliedPlaybookTitles,
    customSummary: row.customSummary ?? null,
    chargedPoints: row.chargedPoints,
    linkedLedgerId: (row.linkedLedgerId as LegalContractLedgerId | null) ?? null,
    warnings,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function resolveManagerAllowedStoreIds(ctx: ScopedLegalCtx): readonly StoreId[] {
  if (ctx.storeIds && ctx.storeIds.length > 0) return ctx.storeIds;
  return ctx.storeId ? [ctx.storeId] : [];
}

/**
 * Feature 903：5 大类 × 15 套高频合同与经营文书问答引导起草服务
 */
export function createLegalTemplateDraftService(deps: {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly playbookQuery: LegalPlaybookQueryPort;
  readonly creditQuery?: Pick<CreditQueryPort, 'getSpendableSummary'>;
  readonly fileStorage?: LegalFileStoragePort;
  readonly llm?: LegalLlmPort;
}) {
  function assertAccess(ctx: ScopedLegalCtx) {
    if (!hasPermission(ctx.role, 'legal.contract.review')) {
      throw AppError.forbidden(LEGAL_COPY.ROLE_DENIED);
    }
  }

  /** 多门店隔离守卫：老板通览全部；店长仅限授权门店，严禁跨店或越权访问总部级草稿 */
  function assertDraftRecordScope(ctx: ScopedLegalCtx, storeId: string | null) {
    if (ctx.role === 'tenant_owner') return;
    if (ctx.role === 'store_operator') throw AppError.forbidden(LEGAL_COPY.ROLE_DENIED);
    const allowed = resolveManagerAllowedStoreIds(ctx);
    if (!storeId || !allowed.includes(storeId as StoreId)) {
      throw AppError.forbidden('当前账号仅可操作所属门店的合同起草记录');
    }
  }

  return {
    async listTemplates(
      ctx: ScopedLegalCtx,
      opts?: { readonly category?: LegalTemplateCategory; readonly keyword?: string },
    ): Promise<readonly LegalTemplateMetaDto[]> {
      assertAccess(ctx);
      const tenant = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        tenantRepository.findById(tx, ctx.tenantId),
      );
      return listLegalTemplateMetas({
        industry: tenant?.industry ?? null,
        category: opts?.category,
        keyword: opts?.keyword,
      });
    },

    async createDraft(
      ctx: ScopedLegalCtx,
      templateCode: string,
      input: CreateLegalTemplateDraftBody,
    ): Promise<LegalTemplateDraftDto> {
      assertAccess(ctx);
      let resolvedStoreId: StoreId | null = input.storeId ?? null;
      if (ctx.role !== 'tenant_owner') {
        const allowed = resolveManagerAllowedStoreIds(ctx);
        resolvedStoreId = resolvedStoreId ?? allowed[0] ?? null;
        assertDraftRecordScope(ctx, resolvedStoreId);
      }
      const tpl = findLegalTemplateByCode(templateCode);
      if (!tpl) throw AppError.notFound('未找到指定的合同文书模板');

      // 1. 确定性法定硬红线校验（0 积分，阻断违法项如劳动合同试用期超上限、日期倒挂、免租期超总租期）
      const hardIssues = validateTemplateHardRules(templateCode, input.variables);
      const blocking = hardIssues.filter((i) => i.severity === 'BLOCK');
      if (blocking.length > 0) {
        const fieldErrors: Record<string, string[]> = {};
        for (const b of blocking) {
          fieldErrors[b.field] = [...(fieldErrors[b.field] ?? []), b.message];
        }
        throw AppError.validation(fieldErrors, blocking[0]!.message);
      }

      const warnings = hardIssues.filter((i) => i.severity === 'WARN');
      let renderedClauses: TemplateClauseBlock[] = renderTemplateClausesDeterministic(tpl, input.variables);
      let appliedPlaybookIds: string[] = [];
      let appliedPlaybookTitles: string[] = [];
      let customSummary: string | null = null;
      let chargedPoints = 0;

      if (input.mode === 'STANDARD') {
        // 标准填表版（0 积分）：Redis 日防刷限额 30 份/日
        const dailyKey = RedisKeys.legalTemplateStandardDailyLimit(ctx.tenantId, formatShanghaiDateKey());
        const count = await deps.redis.incr(dailyKey);
        if (count === 1) await deps.redis.expire(dailyKey, 25 * 3_600);
        if (count > LEGAL_TEMPLATE_STANDARD_DAILY_LIMIT) {
          throw AppError.of({
            code: 'PLAN_QUOTA_EXCEEDED',
            httpStatus: 429,
            message: `今日免费标准版起草已达上限（${LEGAL_TEMPLATE_STANDARD_DAILY_LIMIT} 份/日），请明日再试`,
          });
        }
      } else {
        // AI 定制版：最前置只读积分余额预检 + 加载本企业生效 Playbook + LLM_TOKEN 实耗
        await assertLegalPrecheckCredits(deps.creditQuery, ctx, 1);
        const activePlaybooks = await deps.playbookQuery.listActiveForContractType(ctx, tpl.contractType);
        appliedPlaybookIds = activePlaybooks.map((p) => p.id);
        appliedPlaybookTitles = activePlaybooks.map((p) => p.title);

        if (deps.llm?.generateJsonWithUsage) {
          const llmRes = await deps.llm.generateJsonWithUsage<{
            readonly clauses?: TemplateClauseBlock[];
            readonly customSummary?: string;
          }>({
            ctx,
            systemPrompt:
              '你是畅营家 AI 法务官。请在保留基础条款结构与所有已填数字/日期完全一致的前提下，将企业法务底线(companyPlaybooks)与用户特殊交易需求融入对应条款，严禁违反国家强制性法律。返回 JSON { "customSummary": "一句话定制摘要", "clauses": [{ "clauseId", "heading", "body", "highlighted": true/false }] }。',
            userPrompt: JSON.stringify({
              templateName: tpl.name,
              variables: input.variables,
              specialRequirement: input.specialRequirement ?? '',
              companyPlaybooks: activePlaybooks,
              baseClauses: renderedClauses,
            }),
          });
          if (llmRes) {
            chargedPoints = llmRes.chargedPoints;
            if (Array.isArray(llmRes.data.clauses) && llmRes.data.clauses.length > 0) {
              renderedClauses = llmRes.data.clauses;
            }
            customSummary = llmRes.data.customSummary?.trim() || null;
          }
        }

        // 若未配 LLM 或 LLM 降级，仍确定性追加命中的企业底线补充条款保证可用
        if (!customSummary && (activePlaybooks.length > 0 || input.specialRequirement?.trim())) {
          const extraLines: string[] = [];
          if (activePlaybooks.length > 0) {
            extraLines.push(...activePlaybooks.map((p, idx) => `${idx + 1}. 【${p.title}】${p.ruleText}`));
          }
          if (input.specialRequirement?.trim()) {
            extraLines.push(`特殊约定：${input.specialRequirement.trim()}`);
          }
          renderedClauses = [
            ...renderedClauses,
            {
              clauseId: `c_custom_${renderedClauses.length + 1}`,
              heading: `第${renderedClauses.length + 1}条 企业法务底线与特别约定`,
              body: extraLines.join('\n'),
              highlighted: true,
            },
          ];
          customSummary =
            activePlaybooks.length > 0
              ? `已自动融合 ${activePlaybooks.length} 条企业法务底线${input.specialRequirement ? '及您的特别交易要求' : ''}。`
              : '已融合您的特别交易要求。';
        }
      }

      const title =
        input.title?.trim() ||
        `${tpl.name}${input.variables.partyB ? `（${String(input.variables.partyB)}）` : ''}`;

      const row = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalTemplateDraftRepository.create(tx, ctx.tenantId, {
          id: IdFactory.legalTemplateDraft(),
          storeId: resolvedStoreId,
          createdBy: ctx.userId,
          templateCode: tpl.code,
          title,
          contractType: tpl.contractType,
          mode: input.mode,
          variablesJson: input.variables,
          specialRequirement: input.specialRequirement ?? null,
          renderedClausesJson: renderedClauses,
          appliedPlaybookIds,
          customSummary,
          chargedPoints,
        }),
      );

      return toDraftDto(row, appliedPlaybookTitles, warnings);
    },

    /** 0 积分保存右侧行内微调条款（不重跑 LLM，强制校验门店范围防跨店 IDOR） */
    async patchDraftClauses(
      ctx: ScopedLegalCtx,
      draftId: LegalTemplateDraftId,
      input: PatchLegalTemplateDraftBody,
    ): Promise<LegalTemplateDraftDto> {
      assertAccess(ctx);
      const existing = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalTemplateDraftRepository.findById(tx, ctx.tenantId, draftId),
      );
      if (!existing) throw AppError.notFound('模板起草记录不存在');
      assertDraftRecordScope(ctx, existing.storeId);

      const updated = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalTemplateDraftRepository.updateClauses(tx, ctx.tenantId, draftId, {
          title: input.title,
          renderedClausesJson: input.clauses,
        }),
      );
      if (!updated) throw AppError.notFound('模板起草记录不存在');
      return toDraftDto(updated);
    },

    /** 0 积分按已保存条款生成 .docx 并返回 30 分钟 COS 签名下载链接（强制校验门店范围防跨店 IDOR） */
    async exportDraftDocx(
      ctx: ScopedLegalCtx,
      draftId: LegalTemplateDraftId,
    ): Promise<{ readonly downloadUrl: string; readonly fileName: string; readonly bufferBytes: number }> {
      assertAccess(ctx);
      const row = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalTemplateDraftRepository.findById(tx, ctx.tenantId, draftId),
      );
      if (!row) throw AppError.notFound('模板起草记录不存在');
      assertDraftRecordScope(ctx, row.storeId);

      const buffer = await buildStructuredDocxBuffer({
        title: row.title,
        clauses: row.renderedClausesJson,
        customSummary: row.customSummary,
        disclaimer: LEGAL_COPY.DISCLAIMER_INLINE,
      });

      const fileName = `${row.title}.docx`;
      if (deps.fileStorage) {
        const signed = await deps.fileStorage.uploadTempExportAndSign({
          tenantId: ctx.tenantId,
          fileName,
          buffer,
          mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        });
        return { downloadUrl: signed.downloadUrl, fileName, bufferBytes: buffer.byteLength };
      }
      return {
        downloadUrl: `data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,${buffer.toString('base64')}`,
        fileName,
        bufferBytes: buffer.byteLength,
      };
    },

    async listDrafts(ctx: ScopedLegalCtx, page = 1, pageSize = 20) {
      assertAccess(ctx);
      const isOwner = ctx.role === 'tenant_owner';
      const storeIds = isOwner ? undefined : ctx.storeIds ?? (ctx.storeId ? [ctx.storeId] : []);
      const res = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalTemplateDraftRepository.list(tx, ctx.tenantId, {
          storeIds,
          includeNullStore: isOwner,
          page,
          pageSize,
        }),
      );
      return {
        items: res.items.map((r) => toDraftDto(r)),
        total: res.total,
      };
    },
  };
}

export type LegalTemplateDraftService = ReturnType<typeof createLegalTemplateDraftService>;
