import {
  AppError,
  IdFactory,
  type LegalContractDiffId,
  type LegalContractReviewId,
  type LegalSourceFileItem,
  type StoreId,
  type TenantContext,
} from '@lingshu/shared';
import {
  legalContractDiffRepository,
  legalContractReviewRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import type { CreditQueryPort } from '../../credit/credit-query.port.js';
import { assertLegalRecordAccess } from '../domain/access-guard.js';
import { computeContractSemanticDiff } from '../domain/contract-diff-engine.js';
import { assertLegalPrecheckCredits } from '../domain/credit-precheck.js';
import type { LegalAsyncJobPort, LegalFileStoragePort, LegalLlmPort } from '../ports.js';
import { parseContractBuffer } from './document-parser.service.js';

/** 从审查记录构造 V1 文本快照（支持 CLEAN_SNAPSHOT 采纳净稿版 或 ORIGINAL 原稿） */
function buildV1SnapshotFromReview(
  review: {
    readonly clauses: readonly { readonly clauseId: string; readonly text: string }[];
    readonly findings: readonly {
      readonly clauseId: string;
      readonly decision: string;
      readonly suggestedText: string;
      readonly editedText?: string;
    }[];
  },
  mode: 'CLEAN_SNAPSHOT' | 'ORIGINAL',
): string[] {
  if (mode === 'ORIGINAL') {
    return review.clauses.map((c) => c.text);
  }
  const patchByClause = new Map<string, string>();
  for (const f of review.findings) {
    if (f.decision === 'ACCEPTED') patchByClause.set(f.clauseId, f.suggestedText);
    if (f.decision === 'EDITED' && f.editedText) patchByClause.set(f.clauseId, f.editedText);
  }
  return review.clauses.map((c) => patchByClause.get(c.clauseId) ?? c.text);
}

/**
 * 905/903 合同终版防篡改语义比对服务（统一按量计费收口：纯确定性比对 0 积分，若触发 LLM 语义研判按 LLM_TOKEN 实耗结算）
 */
export function createContractDiffService(deps: {
  readonly db: LingShuDb;
  readonly creditQuery?: Pick<CreditQueryPort, 'getSpendableSummary'>;
  readonly fileStorage?: LegalFileStoragePort;
  readonly asyncJobs?: LegalAsyncJobPort;
  readonly llm?: LegalLlmPort;
}) {
  return {
    async createDiff(
      ctx: TenantContext & { readonly storeIds?: readonly StoreId[] },
      input: {
        readonly title?: string;
        readonly storeId?: StoreId | null;
        readonly v1SourceReviewId?: LegalContractReviewId | null;
        readonly v1SourceMode?: 'UPLOAD' | 'CLEAN_SNAPSHOT' | 'ORIGINAL';
        readonly v1FileIds?: LegalSourceFileItem[];
        readonly v1RawText?: string;
        readonly v2FileIds?: LegalSourceFileItem[];
        readonly v2RawText?: string;
        readonly idempotencyKey: string;
      },
    ) {
      let v1Lines: string[] = [];
      let v1SourceMode: 'UPLOAD' | 'CLEAN_SNAPSHOT' | 'ORIGINAL' = input.v1SourceMode ?? 'UPLOAD';
      let title = input.title?.trim() || '合同终版防篡改比对';
      let resolvedStoreId: StoreId | null = input.storeId ?? ctx.storeId ?? null;

      if (input.v1SourceReviewId) {
        const review = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          legalContractReviewRepository.findById(tx, ctx.tenantId, input.v1SourceReviewId!),
        );
        if (!review) throw AppError.notFound('预置来源合同审查记录不存在');
        assertLegalRecordAccess(ctx, review, 'READ');
        v1SourceMode = input.v1SourceMode === 'ORIGINAL' ? 'ORIGINAL' : 'CLEAN_SNAPSHOT';
        v1Lines = buildV1SnapshotFromReview(review, v1SourceMode);
        if (!input.title) title = `${review.title}（终版防篡改验货）`;
        resolvedStoreId = (review.storeId as StoreId | null) ?? resolvedStoreId;
      } else if (input.v1RawText) {
        v1Lines = input.v1RawText.split('\n');
      } else if (input.v1FileIds?.[0] && deps.fileStorage) {
        const dl = await deps.fileStorage.downloadFileBuffer(ctx.tenantId, input.v1FileIds[0].fileId);
        const inferredFormat =
          dl.mimeType.includes('pdf') || dl.fileName.toLowerCase().endsWith('.pdf')
            ? 'PDF'
            : dl.mimeType.startsWith('image/') || /\.(png|jpe?g|webp)$/i.test(dl.fileName)
              ? 'IMAGE_SET'
              : 'DOCX';
        const parsed = await parseContractBuffer({ fileFormat: inferredFormat, buffer: dl.buffer });
        v1Lines = parsed.clauses.map((c) => c.text);
      }

      // 最前置只读积分余额预检
      await assertLegalPrecheckCredits(deps.creditQuery, ctx, 1);

      const diffId = IdFactory.legalContractDiff();
      const row = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalContractDiffRepository.create(tx, ctx.tenantId, {
          id: diffId,
          storeId: resolvedStoreId,
          createdBy: ctx.userId,
          title,
          v1SourceReviewId: input.v1SourceReviewId ?? null,
          v1SourceMode,
          v1FileIds: input.v1FileIds ?? [],
          v1TextSnapshot: v1Lines,
          v2FileIds: input.v2FileIds ?? [],
          billingHoldId: null,
          isTrialFree: false,
        }),
      );

      if (input.v2RawText !== undefined || !deps.asyncJobs) {
        return this.executeDiff(ctx, diffId, { v2RawText: input.v2RawText });
      }

      await deps.asyncJobs.enqueueContractDiff({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        role: ctx.role,
        traceId: ctx.traceId,
        diffId,
      });
      return row;
    },

    async executeDiff(
      ctx: TenantContext,
      diffId: LegalContractDiffId,
      opts?: { readonly v2RawText?: string },
    ) {
      const row = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalContractDiffRepository.findById(tx, ctx.tenantId, diffId),
      );
      if (!row) throw AppError.notFound('防篡改比对记录不存在');

      try {
        let v2Lines: string[] = [];
        if (opts?.v2RawText !== undefined) {
          v2Lines = opts.v2RawText.split('\n');
        } else if (row.v2FileIds[0] && deps.fileStorage) {
          const dl = await deps.fileStorage.downloadFileBuffer(ctx.tenantId, row.v2FileIds[0].fileId);
          const inferredFormat =
            dl.mimeType.includes('pdf') || dl.fileName.toLowerCase().endsWith('.pdf')
              ? 'PDF'
              : dl.mimeType.startsWith('image/') || /\.(png|jpe?g|webp)$/i.test(dl.fileName)
                ? 'IMAGE_SET'
                : 'DOCX';
          const parsed = await parseContractBuffer({ fileFormat: inferredFormat, buffer: dl.buffer });
          v2Lines = parsed.clauses.map((c) => c.text);
        }

        const result = computeContractSemanticDiff(row.v1TextSnapshot, v2Lines);
        let summary = result.summary;
        let chargedPoints = 0;

        // 若装配了 LLM 且存在差异，按 LLM_TOKEN 实耗补充业务影响摘要
        if (deps.llm?.generateJsonWithUsage && result.diffItems.length > 0) {
          const llmRes = await deps.llm.generateJsonWithUsage<{ readonly summary?: string }>({
            ctx,
            systemPrompt: '你是畅营家 AI 法务官。请根据合同版本差异输出 1 句简明核心风险结论，返回 JSON { "summary": "..." }。',
            userPrompt: JSON.stringify(result.diffItems.slice(0, 12)),
          });
          if (llmRes) {
            chargedPoints += llmRes.chargedPoints;
            if (llmRes.data.summary?.trim()) summary = llmRes.data.summary.trim();
          }
        }

        return withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          legalContractDiffRepository.updateFields(tx, ctx.tenantId, diffId, {
            status: 'COMPLETED',
            isSubstantivelySame: result.isSubstantivelySame,
            highRiskCount: result.highRiskCount,
            diffItems: result.diffItems,
            summary,
            chargedPoints,
          }),
        );
      } catch (err) {
        await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          legalContractDiffRepository.updateFields(tx, ctx.tenantId, diffId, {
            status: 'FAILED',
            errorMessage: err instanceof Error ? err.message.slice(0, 300) : '防篡改比对失败',
          }),
        );
        throw err;
      }
    },

    async getById(
      ctx: TenantContext & { readonly storeIds?: readonly StoreId[] },
      diffId: LegalContractDiffId,
    ) {
      const row = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalContractDiffRepository.findById(tx, ctx.tenantId, diffId),
      );
      if (!row) throw AppError.notFound('防篡改比对记录不存在');
      assertLegalRecordAccess(ctx, row, 'READ');
      return row;
    },
  };
}

export type ContractDiffService = ReturnType<typeof createContractDiffService>;
