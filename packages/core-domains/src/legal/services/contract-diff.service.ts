import {
  AppError,
  IdFactory,
  LEGAL_COPY,
  LEGAL_METER_KEYS,
  type LegalContractDiffId,
  type LegalContractReviewId,
  type LegalSourceFileItem,
  type StoreId,
  type TenantContext,
} from '@lingshu/shared';
import {
  legalContractDiffRepository,
  legalContractReviewRepository,
  legalTrialQuotaRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import type { MeteringService } from '../../catalog-pricing/index.js';
import { assertLegalRecordAccess } from '../domain/access-guard.js';
import { computeContractSemanticDiff } from '../domain/contract-diff-engine.js';
import type { LegalAsyncJobPort, LegalFileStoragePort } from '../ports.js';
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
 * 905 合同终版防篡改语义比对服务
 */
export function createContractDiffService(deps: {
  readonly db: LingShuDb;
  readonly meteringService?: MeteringService;
  readonly fileStorage?: LegalFileStoragePort;
  readonly asyncJobs?: LegalAsyncJobPort;
}) {
  return {
    /** 创建并执行防篡改比对（支持一键串联预置 V1 净稿快照，固化 v1TextSnapshot 不受原件销毁影响） */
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

      // 最前置余额 / TRIAL 配额检查与预冻结
      let billingHoldId: string | null = null;
      let isTrialFree = false;
      if (ctx.entitlements?.planCode === 'TRIAL') {
        const trialRes = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          legalTrialQuotaRepository.tryConsumeOne(tx, ctx.tenantId, LEGAL_METER_KEYS.CONTRACT_DIFF),
        );
        isTrialFree = trialRes.consumed;
      }
      if (!isTrialFree && deps.meteringService) {
        try {
          const hold = await deps.meteringService.estimateAndHold(ctx, {
            meterKey: LEGAL_METER_KEYS.CONTRACT_DIFF,
            estimatedUsage: { mode: 'FLAT_UNIT', quantity: 1 },
            idempotencyKey: input.idempotencyKey,
          });
          billingHoldId = hold.holdId;
        } catch (err) {
          if (err instanceof AppError && (err.code === 'BILLING_INSUFFICIENT_CREDITS' || err.httpStatus === 402)) {
            throw AppError.of({
              code: 'BILLING_INSUFFICIENT_CREDITS',
              httpStatus: 402,
              message: LEGAL_COPY.INSUFFICIENT_CREDITS,
            });
          }
          throw err;
        }
      }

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
          billingHoldId,
          isTrialFree,
        }),
      );

      // 若已直接提供 v2RawText 或无独立队列时，立即执行计算并结算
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

        let chargedPoints = 0;
        if (!row.isTrialFree && row.billingHoldId && deps.meteringService) {
          const settled = await deps.meteringService.settleCommit(ctx, {
            holdId: row.billingHoldId as never,
            actualUsage: { mode: 'FLAT_UNIT', quantity: 1 },
          });
          chargedPoints = settled.actualPoints;
        }

        return withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          legalContractDiffRepository.updateFields(tx, ctx.tenantId, diffId, {
            status: 'COMPLETED',
            isSubstantivelySame: result.isSubstantivelySame,
            highRiskCount: result.highRiskCount,
            diffItems: result.diffItems,
            summary: result.summary,
            chargedPoints,
          }),
        );
      } catch (err) {
        if (!row.isTrialFree && row.billingHoldId && deps.meteringService) {
          await deps.meteringService
            .releaseHold(ctx, { holdId: row.billingHoldId as never, failureReason: 'DIFF_FAILED' })
            .catch(() => undefined);
        } else if (row.isTrialFree) {
          await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            legalTrialQuotaRepository.rollbackOne(tx, ctx.tenantId, LEGAL_METER_KEYS.CONTRACT_DIFF),
          ).catch(() => undefined);
        }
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
