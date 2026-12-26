import {
  AppError,
  COMMENT_PLATFORM_LABELS,
  type CommentLeadItemId,
  type CommentScanBatchId,
  type LeadId,
  type SoftAttributionCandidateDto,
  type StoreId,
  type TenantContext,
} from '@lingshu/shared';
import {
  commentMiningRepository,
  withTenantTransaction,
  type CommentLeadItemRow,
  type LingShuDb,
} from '@lingshu/db';
import type { LeadIngestPort } from '../../lead/ports.js';
import { computeNicknameSimilarity, SOFT_ATTRIBUTION_SIMILARITY_THRESHOLD } from '../domain/nickname-match.js';
import { isItemEffectivelyLocked } from '../domain/quota.js';
import type { CommentMiningEntitlementPort } from '../ports.js';

export interface CommentAttributionServiceDeps {
  readonly db: LingShuDb;
  readonly leadIngestPort: LeadIngestPort;
  readonly entitlementPort: CommentMiningEntitlementPort;
}

export interface IngestCommentItemsResult {
  readonly ingestedCount: number;
  readonly skippedLockedCount: number;
  readonly leadIds: readonly LeadId[];
}

/**
 * 924 -> 944 双轨分层入池与 927/944 7 天昵称软归因合并服务
 */
export function createCommentAttributionService(deps: CommentAttributionServiceDeps) {
  /** 单条或整批幂等写入 944 线索池（强制 autoHandoff: false，无 externalAccountId 用 contactNote 兜底） */
  async function ingestCommentItems(
    ctx: TenantContext,
    input: {
      readonly batchId?: CommentScanBatchId;
      readonly itemIds?: readonly CommentLeadItemId[];
      readonly initialStatus?: 'NEW' | 'CONTACTING';
      readonly bypassLockCheck?: boolean;
    },
  ): Promise<IngestCommentItemsResult> {
    const currentPlan = await deps.entitlementPort.getActivePlanCode(ctx.tenantId);
    const items: CommentLeadItemRow[] = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      if (input.itemIds && input.itemIds.length > 0) {
        return commentMiningRepository.findItemsByIds(tx, ctx.tenantId, input.itemIds);
      }
      if (input.batchId) {
        const all = await commentMiningRepository.listItemsByBatchId(tx, ctx.tenantId, input.batchId);
        return all.filter((i) => i.intentLevel === 'A' && i.actionStatus !== 'IGNORED');
      }
      return [];
    });

    let ingestedCount = 0;
    let skippedLockedCount = 0;
    const leadIds: LeadId[] = [];

    for (const item of items) {
      if (!input.bypassLockCheck && isItemEffectivelyLocked(currentPlan, item.isLockedByPlan)) {
        skippedLockedCount += 1;
        continue;
      }
      if (item.leadId) {
        leadIds.push(item.leadId);
        continue;
      }

      const platformLabel = COMMENT_PLATFORM_LABELS[item.platform] ?? item.platform;
      const hasExtAccount = Boolean(item.externalAccountId?.trim());
      const res = await deps.leadIngestPort.ingestLead(ctx, {
        idempotencyKey: `comment:${item.dedupFingerprint}`,
        storeId: item.storeId as StoreId,
        customerName: item.authorNickname,
        externalPlatform: hasExtAccount ? item.platform.toUpperCase() : undefined,
        externalAccountId: hasExtAccount ? item.externalAccountId!.trim() : undefined,
        contactNote: hasExtAccount ? undefined : `${platformLabel}评论者：${item.authorNickname}`,
        sourceChannel: 'SOCIAL_COMMENT',
        sourceObjectType: 'SOCIAL_WORK',
        sourceObjectId: item.workId,
        sourceObjectName: item.workTitle,
        intentTag: item.intentTagsJson[0] ?? '评论区高意向',
        intentLevel: item.intentLevel,
        initialStatus: input.initialStatus ?? 'NEW',
        autoHandoff: false,
        triggerSource: 'AUTO_CAPTURE',
        metadata: {
          commentItemId: item.id,
          commentSnippet: item.commentText.slice(0, 160),
          ipLocation: item.ipLocation ?? null,
          isLocalMatch: item.isLocalMatch,
          workUrl: item.workUrl,
          scanMode: item.scanMode,
        },
      });

      await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        commentMiningRepository.bindLeadId(tx, ctx.tenantId, item.id, res.leadId),
      );
      leadIds.push(res.leadId);
      ingestedCount += 1;
    }

    return { ingestedCount, skippedLockedCount, leadIds };
  }

  /** 927/944 7 天昵称软归因候选检索（限定 REPLIED + 未合并 + 相似度 >= 0.75） */
  async function findSoftAttributionCandidates(
    ctx: TenantContext,
    externalNickname: string,
    days = 7,
  ): Promise<SoftAttributionCandidateDto[]> {
    const sinceUtc = new Date(Date.now() - days * 86_400_000);
    const rows = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      commentMiningRepository.listRepliedUnmergedSince(tx, ctx.tenantId, sinceUtc, 200),
    );

    const matched: SoftAttributionCandidateDto[] = [];
    for (const row of rows) {
      const score = computeNicknameSimilarity(externalNickname, row.authorNickname);
      if (score >= SOFT_ATTRIBUTION_SIMILARITY_THRESHOLD) {
        matched.push({
          itemId: row.id,
          platform: row.platform,
          platformLabel: COMMENT_PLATFORM_LABELS[row.platform] ?? row.platform,
          workTitle: row.workTitle,
          authorNickname: row.authorNickname,
          commentText: row.commentText,
          repliedAt: (row.repliedAt ?? row.updatedAt).toISOString(),
          similarityScore: Math.round(score * 100) / 100,
        });
      }
    }
    return matched.sort((a, b) => b.similarityScore - a.similarityScore).slice(0, 5);
  }

  /** 人工确认一键合并软归因：事务内经 LeadIngestPort.appendTouchpointToLead 追加 SOCIAL_COMMENT 触点 */
  async function mergeSoftAttribution(
    ctx: TenantContext,
    input: { readonly itemId: CommentLeadItemId; readonly targetLeadId: LeadId },
  ): Promise<{ readonly merged: boolean; readonly isIdempotentReplay: boolean; readonly touchpointId: string }> {
    if (!deps.leadIngestPort.appendTouchpointToLead) {
      throw AppError.internal('线索服务尚未启用软归因触点追加能力');
    }
    return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      const item = await commentMiningRepository.findItemById(tx, ctx.tenantId, input.itemId);
      if (!item) {
        throw AppError.notFound('公域评论线索不存在');
      }
      if (item.mergedWecomLeadId && item.mergedWecomLeadId !== input.targetLeadId) {
        throw AppError.conflict('该评论线索已合并至其他企微客户，禁止重复归因');
      }
      const tpRes = await deps.leadIngestPort.appendTouchpointToLead!(tx, ctx.tenantId, {
        leadId: input.targetLeadId,
        idempotencyKey: `comment_merge:${item.id}`,
        sourceChannel: 'SOCIAL_COMMENT',
        attributionMode: 'SOFT',
        sourceObjectType: 'SOCIAL_WORK',
        sourceObjectId: item.workId,
        sourceObjectName: item.workTitle,
        intentTag: item.intentTagsJson[0] ?? '公域评论软归因',
        touchedAt: item.repliedAt ?? item.createdAt,
        metadata: {
          commentItemId: item.id,
          authorNickname: item.authorNickname,
          commentSnippet: item.commentText.slice(0, 160),
          platform: item.platform,
        },
      });
      await commentMiningRepository.markMergedWecomLead(tx, ctx.tenantId, item.id, input.targetLeadId);
      return {
        merged: true,
        isIdempotentReplay: tpRes.isIdempotentReplay,
        touchpointId: tpRes.touchpointId,
      };
    });
  }

  return {
    ingestCommentItems,
    findSoftAttributionCandidates,
    mergeSoftAttribution,
  };
}
