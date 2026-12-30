import {
  AppError,
  COMMENT_PLATFORM_LABELS,
  IdFactory,
  PROACTIVE_ROUTINE_LIMITS,
  type AgentTurnId,
  type CommentActionStatus,
  type CommentColdStartStage,
  type CommentLeadItemId,
  type CommentLeadRadarCardProps,
  type CommentLeadRadarItem,
  type CommentPlatform,
  type CommentReplyMode,
  type CommentScanBatchId,
  type CommentScanMode,
  type CommentTriggerSource,
  type DesktopExecutionId,
  type DesktopSlotId,
  type PlanCode,
  type ProactiveRoutineId,
  type ProactiveRoutineRunId,
  type RawScannedComment,
  type StoreId,
  type TenantContext,
} from '@lingshu/shared';
import {
  commentMiningRepository,
  leadRepository,
  withTenantTransaction,
  type CommentLeadItemRow,
  type CommentScanBatchRow,
} from '@lingshu/db';
import { maskNicknameForLockedTrial } from '../domain/anti-swallow.js';
import { buildCommentDedupFingerprint } from '../domain/dedup.js';
import { isLocalIpMatch, matchStoreByIpLocation } from '../domain/local-match.js';
import { normalizeNickname } from '../domain/nickname-match.js';
import {
  COMMENT_MINING_PLAN_QUOTAS,
  evaluateScanQuota,
  getMaxPatrolAccounts,
  isItemEffectivelyLocked,
  startOfChinaTodayUtc,
} from '../domain/quota.js';
import { resolveSafeCommentTargetUrl, validateCommentScanTarget } from '../domain/url-whitelist.js';
import type { CommentMiningServiceDeps } from '../ports.js';
import { analyzeCommentsBatch, verifyAndSanitizePublicReply } from './comment-analysis.service.js';
import { createCommentAttributionService } from './comment-attribution.service.js';

export interface DispatchCommentScanInput {
  readonly mode: CommentScanMode;
  readonly platform?: CommentPlatform;
  readonly workUrl?: string;
  readonly maxComments?: number;
  readonly slotId?: DesktopSlotId;
  readonly triggerSource: CommentTriggerSource;
  readonly routineId?: ProactiveRoutineId;
  readonly routineRunId?: ProactiveRoutineRunId;
  readonly turnId?: AgentTurnId;
  readonly executionId?: DesktopExecutionId;
}

export type DispatchCommentScanResult =
  | { readonly status: 'COLD_START_DEMO'; readonly demoCard: CommentLeadRadarCardProps }
  | { readonly status: 'QUOTA_BLOCKED'; readonly reasonZh: string; readonly suggestUpgrade: boolean }
  | { readonly status: 'INSUFFICIENT_CREDITS'; readonly availablePoints: number; readonly requiredMinPoints: number }
  | { readonly status: 'REJECTED'; readonly code: string; readonly messageZh: string }
  | {
      readonly status: 'DISPATCHED';
      readonly batchId: CommentScanBatchId;
      readonly desktopExecutionId: DesktopExecutionId;
      readonly platform: CommentPlatform;
      readonly slotId: DesktopSlotId;
      readonly online: boolean;
    };

export interface SettleScanBatchInput {
  readonly desktopExecutionId: DesktopExecutionId;
  readonly succeeded: boolean;
  readonly riskCircuitOpen?: boolean;
  readonly workId?: string | null;
  readonly workTitle?: string | null;
  readonly workAuthorName?: string | null;
  readonly comments?: readonly RawScannedComment[];
  readonly failureReasonZh?: string;
}

/** 构造未绑端冷启动演练卡（FR-07 阶段 A，0 积分消耗） */
export function buildIndustryDemoRadarCard(industryLabel?: string | null, city?: string | null): CommentLeadRadarCardProps {
  const cityLabel = city?.trim() || '上海';
  const biz = industryLabel?.trim() || '本地门店';
  return {
    cardMode: 'DEMO_DRILL',
    scanMode: 'OWN_WORKS',
    platform: 'douyin',
    platformLabel: '抖音',
    workTitle: `【演练示例】${biz}热门作品评论区高意向挖掘预览`,
    totalScanned: 48,
    highIntentCount: 2,
    localHighCount: 2,
    showLocalFilter: true,
    riskCircuitOpen: false,
    replyMode: 'LIGHT_COPY',
    canTogglePrefill: false,
    lockedCount: 0,
    atmosphereSummary: '绑定桌面执行端后，即可只读巡检您的抖音、小红书、视频号或知乎真实评论区。',
    items: [
      {
        itemId: IdFactory.commentLeadItem(),
        authorNickname: '爱探店的林小姐',
        ipLocation: cityLabel,
        isLocalMatch: true,
        commentText: '请问这个套餐周末能用吗？门店具体在哪个位置呀，想带朋友过去试试',
        publishedAtLabel: '12 分钟前',
        intentLevel: 'A',
        intentTags: ['问地址', '想预约'],
        targetCommentUrl: 'https://creator.douyin.com/creator-micro/interactive/comment',
        publicReplyFriendly: '周末全天都可以用呀！门店交通很方便，具体位置和预约指引我都放在主页置顶啦～',
        publicReplyProfessional: '您好，周末正常接待，建议提前 1 天预约时段以便为您预留位置，详情可看主页置顶说明。',
        privateReplyScript: '您好，看到您在评论区问周末预约，这边帮您发一下门店定位和周末可约时段。',
        compliancePassed: true,
        actionStatus: 'PENDING',
        isLockedByPlan: false,
      },
      {
        itemId: IdFactory.commentLeadItem(),
        authorNickname: '城西陈先生',
        ipLocation: cityLabel,
        isLocalMatch: true,
        commentText: '双人体验价是多少钱？发个链接看看',
        publishedAtLabel: '28 分钟前',
        intentLevel: 'A',
        intentTags: ['问价', '求链接'],
        targetCommentUrl: 'https://creator.douyin.com/creator-micro/interactive/comment',
        publicReplyFriendly: '双人体验套餐有专属优惠价，详细价目和核销方式都在主页置顶，也可以私信我发您对比～',
        publicReplyProfessional: '您好，双人体验方案含全套基础项目，具体价格明细已整理在主页置顶，欢迎随时私信咨询。',
        privateReplyScript: '您好，这边给您发一下双人体验价目表，点击即可锁定名额。',
        compliancePassed: true,
        actionStatus: 'PENDING',
        isLockedByPlan: false,
      },
    ],
  };
}

function toRadarItemDto(
  row: CommentLeadItemRow,
  currentPlanCode: PlanCode,
): CommentLeadRadarItem {
  const locked = isItemEffectivelyLocked(currentPlanCode, row.isLockedByPlan);
  const safeUrl = resolveSafeCommentTargetUrl({
    platform: row.platform,
    scanMode: row.scanMode,
    workUrl: row.workUrl,
  });
  if (locked) {
    return {
      itemId: row.id,
      authorNickname: maskNicknameForLockedTrial(row.authorNickname),
      ipLocation: row.ipLocation,
      isLocalMatch: row.isLocalMatch,
      commentText: '该条高意向评论已在当前体验版锁定，升级套餐后即可解锁完整原文与防吞评话术。',
      intentLevel: row.intentLevel,
      intentTags: row.intentTagsJson.slice(0, 2),
      targetCommentUrl: safeUrl,
      compliancePassed: true,
      actionStatus: row.actionStatus,
      leadId: null,
      isLockedByPlan: true,
    };
  }
  return {
    itemId: row.id,
    authorNickname: row.authorNickname,
    ipLocation: row.ipLocation,
    isLocalMatch: row.isLocalMatch,
    commentText: row.commentText,
    intentLevel: row.intentLevel,
    intentTags: row.intentTagsJson.slice(0, 4),
    targetCommentUrl: safeUrl,
    publicReplyFriendly: row.publicReplyFriendly ?? undefined,
    publicReplyProfessional: row.publicReplyProfessional ?? undefined,
    privateReplyScript: row.privateReplyScript ?? undefined,
    editedReplyText: row.editedReplyText ?? null,
    compliancePassed: row.compliancePassed,
    actionStatus: row.actionStatus,
    leadId: row.leadId ?? null,
    isLockedByPlan: false,
  };
}

/** 公域评论区高意向线索挖掘核心编排服务 */
export function createCommentMiningService(deps: CommentMiningServiceDeps) {
  const attributionService = createCommentAttributionService({
    db: deps.db,
    leadIngestPort: deps.leadIngestPort,
    entitlementPort: deps.entitlementPort,
  });

  /** 严格按 BR-04 顺序执行前置校验并派发只读采集任务 */
  async function precheckAndDispatchScan(
    ctx: TenantContext,
    input: DispatchCommentScanInput,
  ): Promise<DispatchCommentScanResult> {
    // 1. 域名白名单 + 微信视频号边界校验
    const target = validateCommentScanTarget({
      mode: input.mode,
      platform: input.platform,
      workUrl: input.workUrl,
    });
    if (!target.ok) {
      return { status: 'REJECTED', code: target.code, messageZh: target.messageZh };
    }

    // 2. 门店冻结检查 + 零设备冷启动判定（仅 MANUAL）
    const slotSnapshot = await deps.slotSelector.listEnrichedSlots(ctx);
    if (slotSnapshot.storeFrozen) {
      return { status: 'REJECTED', code: 'STORE_FROZEN', messageZh: '当前门店已停用，无法发起评论区巡检' };
    }
    if (slotSnapshot.deviceCount === 0 && input.triggerSource === 'MANUAL') {
      const bizCtx = await deps.businessContextPort?.getBusinessContext(ctx);
      return {
        status: 'COLD_START_DEMO',
        demoCard: buildIndustryDemoRadarCard(bizCtx?.industryLabel, bizCtx?.storeCity),
      };
    }

    // 3. 租户级短锁保护：套餐频次预检(排除 FAILED) -> 积分余额只读预检(>=50) -> 选槽派发
    return deps.lock.withLock(
      {
        target: { scope: 'tenant', tenantId: ctx.tenantId, resource: 'comment_mining:quota_lock' },
        ttlMs: 5_000,
        waitTimeoutMs: 3_000,
        retryIntervalMs: 80,
        traceId: ctx.traceId,
      },
      async () => {
        const planCode = await deps.entitlementPort.getActivePlanCode(ctx.tenantId);
        const policy = COMMENT_MINING_PLAN_QUOTAS[planCode];
        const usedCount = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          commentMiningRepository.countQuotaUsage(tx, ctx.tenantId, {
            mode: input.mode,
            sinceUtc: policy.period === 'LIFETIME' ? null : startOfChinaTodayUtc(),
          }),
        );
        const quota = evaluateScanQuota({ planCode, mode: input.mode, usedCount });
        if (!quota.allowed) {
          return {
            status: 'QUOTA_BLOCKED',
            reasonZh: quota.reasonZh,
            suggestUpgrade: quota.suggestUpgrade,
          };
        }

        const credit = await deps.creditPort.getAvailablePoints(ctx.tenantId);
        if (credit.availablePoints < PROACTIVE_ROUTINE_LIMITS.MIN_CREDIT_ENTRY_POINTS) {
          return {
            status: 'INSUFFICIENT_CREDITS',
            availablePoints: credit.availablePoints,
            requiredMinPoints: PROACTIVE_ROUTINE_LIMITS.MIN_CREDIT_ENTRY_POINTS,
          };
        }

        // 4. 配额与余额均通过后再选槽（修复 F-06）
        const slotResult = await deps.slotSelector.selectSlot(ctx, {
          purpose: 'comment_scan',
          preferredPlatform: target.platform,
          explicitSlotId: input.slotId,
          allowOffline: input.triggerSource === 'ROUTINE',
        });
        if (!slotResult.matched) {
          return { status: 'REJECTED', code: slotResult.gapReason, messageZh: slotResult.messageZh };
        }

        // 5. 写入 RUNNING 批次并派发桌面端只读任务（0 额外工具费）
        const batchId = IdFactory.commentScanBatch();
        const maxComments = Math.min(input.maxComments ?? quota.maxComments, quota.maxComments);
        const dispatch = await deps.desktopDispatcher.dispatchCommentScan(ctx, {
          slotId: slotResult.slotId,
          allowOffline: input.triggerSource === 'ROUTINE',
          turnId: input.turnId,
          executionId: input.executionId,
          args: {
            batchId,
            platform: target.platform,
            mode: input.mode,
            workUrl: target.normalizedUrl,
            maxComments,
          },
        });

        const effectiveStoreId = slotResult.effectiveStoreId ?? ctx.storeId;
        if (!effectiveStoreId) {
          throw AppError.validation({ storeId: ['缺少归属门店，无法记录评论巡检批次'] });
        }

        await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          commentMiningRepository.insertBatch(tx, ctx.tenantId, {
            id: batchId,
            storeId: effectiveStoreId,
            mode: input.mode,
            platform: target.platform,
            workUrl: target.normalizedUrl,
            desktopExecutionId: dispatch.desktopExecutionId,
            routineId: input.routineId ?? null,
            routineRunId: input.routineRunId ?? null,
            triggerSource: input.triggerSource,
            status: 'RUNNING',
            quotaPlanCode: planCode,
            createdByUserId: input.triggerSource === 'MANUAL' ? ctx.userId : null,
          }),
        );

        return {
          status: 'DISPATCHED',
          batchId,
          desktopExecutionId: dispatch.desktopExecutionId,
          platform: target.platform,
          slotId: slotResult.slotId,
          online: slotResult.online,
        };
      },
    );
  }

  /** 构建工作台 CommentLeadRadarCard Props（动态结合租户实时套餐计算锁定态） */
  async function buildRadarCardProps(
    ctx: TenantContext,
    batch: CommentScanBatchRow,
    items: readonly CommentLeadItemRow[],
  ): Promise<CommentLeadRadarCardProps> {
    const [currentPlan, prefs, bizCtx] = await Promise.all([
      deps.entitlementPort.getActivePlanCode(ctx.tenantId),
      withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        commentMiningRepository.getPreferences(tx, ctx.tenantId),
      ),
      deps.businessContextPort?.getBusinessContext(ctx),
    ]);

    const visibleItems = items.filter((i) => i.intentLevel === 'A' || i.intentLevel === 'B');
    const dtoItems = visibleItems.slice(0, 60).map((row) => toRadarItemDto(row, currentPlan));
    const lockedCount = dtoItems.filter((i) => i.isLockedByPlan).length;
    const highCount = dtoItems.filter((i) => i.intentLevel === 'A').length;
    const localHighCount = dtoItems.filter((i) => i.intentLevel === 'A' && i.isLocalMatch).length;
    const canTogglePrefill =
      COMMENT_MINING_PLAN_QUOTAS[currentPlan].allowDesktopPrefill &&
      (ctx.role === 'tenant_owner' || ctx.role === 'store_manager');

    const safeWorkUrl = batch.workUrl
      ? resolveSafeCommentTargetUrl({ platform: batch.platform, scanMode: batch.mode, workUrl: batch.workUrl })
      : undefined;

    return {
      cardMode: highCount === 0 && dtoItems.length === 0 ? 'ZERO_INTENT' : 'REAL_RESULT',
      batchId: batch.id,
      scanMode: batch.mode,
      platform: batch.platform,
      platformLabel: COMMENT_PLATFORM_LABELS[batch.platform] ?? batch.platform,
      workTitle: batch.workTitle,
      workUrl: safeWorkUrl,
      totalScanned: batch.totalScanned,
      highIntentCount: highCount,
      localHighCount,
      showLocalFilter: bizCtx?.isLocalPhysicalBusiness ?? true,
      riskCircuitOpen: batch.riskCircuitOpen,
      replyMode: prefs?.replyMode ?? 'LIGHT_COPY',
      canTogglePrefill,
      lockedCount,
      atmosphereSummary: batch.atmosphereSummary ?? undefined,
      hookSuggestion: batch.hookSuggestion ?? undefined,
      items: dtoItems,
    };
  }

  /**
   * 异步结算桌面端 comments.scan 回执（事务外完成 AI 与 980 I/O，短事务落盘 + 自动入池 + D-03 发卡）
   */
  async function settleScanBatch(
    ctx: TenantContext,
    input: SettleScanBatchInput,
  ): Promise<{ readonly batch: CommentScanBatchRow | null; readonly cardProps?: CommentLeadRadarCardProps }> {
    const batch = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      commentMiningRepository.findBatchByDesktopExecutionId(tx, ctx.tenantId, input.desktopExecutionId),
    );
    if (!batch || batch.status !== 'RUNNING') {
      return { batch };
    }

    if (!input.succeeded) {
      const failedBatch = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        commentMiningRepository.updateBatchSettlement(tx, ctx.tenantId, batch.id, {
          status: 'FAILED',
          totalScanned: 0,
          newDedupedCount: 0,
          highIntentCount: 0,
          localHighCount: 0,
          mediumIntentCount: 0,
          lockedCount: 0,
          riskCircuitOpen: Boolean(input.riskCircuitOpen),
          atmosphereSummary: input.failureReasonZh ?? '桌面端采集未成功完成，本次不计入巡检次数。',
        }),
      );
      if (batch.routineId && batch.routineRunId) {
        await deps.patrolFinalizer?.onBatchSettledForRoutineRun({
          tenantId: ctx.tenantId,
          routineId: batch.routineId,
          routineRunId: batch.routineRunId,
        });
      }
      return { batch: failedBatch };
    }

    const rawComments = input.comments ?? [];
    const fallbackWorkId = input.workId?.trim() || batch.workId || batch.id;
    const fallbackWorkTitle = input.workTitle?.trim() || batch.workTitle;
    const fallbackWorkUrl = resolveSafeCommentTargetUrl({
      platform: batch.platform,
      scanMode: batch.mode,
      workUrl: batch.workUrl,
    });

    // 1. 事务外：计算幂等指纹并过滤本租户历史已处理评论
    const withFp = rawComments.map((c) => {
      const workId = c.workId?.trim() || fallbackWorkId;
      return {
        raw: c,
        workId,
        workUrl: resolveSafeCommentTargetUrl({
          platform: batch.platform,
          scanMode: batch.mode,
          workUrl: c.workUrl ?? fallbackWorkUrl,
        }),
        workTitle: c.workTitle?.trim() || fallbackWorkTitle,
        fingerprint: buildCommentDedupFingerprint({
          platform: batch.platform,
          externalCommentId: c.externalCommentId,
          workId,
          externalAccountId: c.externalAccountId,
          authorNickname: c.authorNickname,
          commentText: c.commentText,
        }),
      };
    });

    const uniqueByFp = new Map<string, (typeof withFp)[number]>();
    for (const entry of withFp) {
      if (!uniqueByFp.has(entry.fingerprint)) {
        uniqueByFp.set(entry.fingerprint, entry);
      }
    }
    const dedupList = Array.from(uniqueByFp.values());
    const existingFps = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      commentMiningRepository.findExistingFingerprints(
        tx,
        ctx.tenantId,
        dedupList.map((e) => e.fingerprint),
      ),
    );
    const freshEntries = dedupList.filter((e) => !existingFps.has(e.fingerprint));

    // 2. 事务外：读取经营画像与多店属地，批量执行 AI 分级 + 双话术 + 防吞评 & 980 合规双检
    const [bizCtx, currentPlan] = await Promise.all([
      deps.businessContextPort?.getBusinessContext(ctx),
      deps.entitlementPort.getActivePlanCode(ctx.tenantId),
    ]);

    const analysis = await analyzeCommentsBatch(
      ctx,
      { llmPort: deps.llmPort, compliancePort: deps.compliancePort },
      {
        platform: batch.platform,
        scanMode: batch.mode,
        workTitle: fallbackWorkTitle,
        storeProfileSummary: bizCtx?.storeProfileSummary ?? '本地生活与中小企业门店',
        bookingShortUrl: bizCtx?.bookingShortUrl,
        comments: freshEntries.map((e) => e.raw),
      },
    );

    // 3. 计算同城匹配、企业版多店属地分派与 TRIAL 同行第 4 条起锁定
    const visibleHighCap =
      batch.mode === 'TARGET_WORK' ? COMMENT_MINING_PLAN_QUOTAS[currentPlan].targetWorkVisibleHighCap : null;
    let highSeen = 0;
    let localHighCount = 0;
    let mediumCount = 0;
    let lockedCount = 0;

    const toInsert = analysis.items.map((item, idx) => {
      const entry = freshEntries[idx]!;
      const localMatch =
        (bizCtx?.isLocalPhysicalBusiness ?? true) &&
        isLocalIpMatch(item.raw.ipLocation, {
          city: bizCtx?.storeCity,
          province: bizCtx?.storeProvince,
        });

      let targetStoreId = batch.storeId as StoreId;
      if (currentPlan === 'ENTERPRISE' && bizCtx?.activeStores && bizCtx.activeStores.length > 1) {
        targetStoreId = matchStoreByIpLocation(item.raw.ipLocation, bizCtx.activeStores) ?? targetStoreId;
      }

      let isLockedByPlan = false;
      if (item.intentLevel === 'A') {
        highSeen += 1;
        if (localMatch) localHighCount += 1;
        if (visibleHighCap !== null && highSeen > visibleHighCap) {
          isLockedByPlan = true;
          lockedCount += 1;
        }
      } else if (item.intentLevel === 'B') {
        mediumCount += 1;
      }

      const publishedDate = item.raw.publishedAtIso ? new Date(item.raw.publishedAtIso) : null;
      return {
        id: IdFactory.commentLeadItem(),
        storeId: targetStoreId,
        batchId: batch.id,
        scanMode: batch.mode,
        platform: batch.platform,
        workId: entry.workId,
        workUrl: entry.workUrl,
        workTitle: entry.workTitle,
        externalCommentId: item.raw.externalCommentId ?? null,
        dedupFingerprint: entry.fingerprint,
        authorNickname: item.raw.authorNickname,
        authorNicknameNorm: normalizeNickname(item.raw.authorNickname),
        authorProfileUrl: item.raw.authorProfileUrl ?? null,
        externalAccountId: item.raw.externalAccountId ?? null,
        ipLocation: item.raw.ipLocation ?? null,
        isLocalMatch: localMatch,
        commentText: item.raw.commentText,
        commentPublishedAt: publishedDate && !Number.isNaN(publishedDate.getTime()) ? publishedDate : null,
        likeCount: item.raw.likeCount ?? 0,
        replyCount: item.raw.replyCount ?? 0,
        intentLevel: item.intentLevel,
        intentTagsJson: [...item.intentTags],
        publicReplyFriendly: item.publicReplyFriendly,
        publicReplyProfessional: item.publicReplyProfessional,
        privateReplyScript: item.privateReplyScript,
        compliancePassed: item.compliancePassed,
        actionStatus: 'PENDING' as CommentActionStatus,
        isLockedByPlan,
      };
    });

    // 4. 短事务落盘 comment_lead_items 并更新批次状态
    const { updatedBatch, persistedItems } = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      const inserted = await commentMiningRepository.insertItemsIgnoreConflict(tx, ctx.tenantId, toInsert);
      const updated = await commentMiningRepository.updateBatchSettlement(tx, ctx.tenantId, batch.id, {
        status: input.riskCircuitOpen ? 'PARTIAL_RISK' : 'COMPLETED',
        workId: fallbackWorkId,
        workTitle: fallbackWorkTitle,
        workAuthorName: input.workAuthorName ?? batch.workAuthorName,
        totalScanned: rawComments.length,
        newDedupedCount: freshEntries.length,
        highIntentCount: highSeen,
        localHighCount,
        mediumIntentCount: mediumCount,
        lockedCount,
        riskCircuitOpen: Boolean(input.riskCircuitOpen),
        atmosphereSummary: analysis.atmosphereSummary,
        hookSuggestion: analysis.hookSuggestion,
      });
      return { updatedBatch: updated!, persistedItems: inserted };
    });

    // 5. 自家作品 A 级高意向自动幂等入 944 线索池（显式 autoHandoff: false）
    if (batch.mode === 'OWN_WORKS' && highSeen > 0) {
      const autoIds = persistedItems.filter((i) => i.intentLevel === 'A' && !i.isLockedByPlan).map((i) => i.id);
      if (autoIds.length > 0) {
        await attributionService.ingestCommentItems(ctx, {
          itemIds: autoIds,
          initialStatus: 'NEW',
        });
      }
    }

    const finalItems = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      commentMiningRepository.listItemsByBatchId(tx, ctx.tenantId, batch.id),
    );
    const cardProps = await buildRadarCardProps(ctx, updatedBatch, finalItems);

    // 6. 参照 925 D-03 写入折叠步骤轨 + a2ui/surface(comment_lead_radar) 并唤醒 Turn
    if (batch.triggerSource === 'MANUAL' && deps.surfaceEmitter) {
      const summaryText =
        cardProps.highIntentCount > 0
          ? `已在${cardProps.platformLabel}评论区识别到 ${cardProps.highIntentCount} 条高意向评论（其中同城 ${cardProps.localHighCount} 条）。`
          : `已完成${cardProps.platformLabel}评论区只读巡检，本次未发现新增高意向询盘评论。`;
      await deps.surfaceEmitter.emitRadarSurfaceAndWakeTurn({
        tenantId: ctx.tenantId,
        desktopExecutionId: input.desktopExecutionId,
        cardProps,
        summaryText,
      });
    }

    // 7. 若属于 946 自动巡检批次，通知齐备汇总器检查同 routineRunId 终态
    if (batch.routineId && batch.routineRunId) {
      await deps.patrolFinalizer?.onBatchSettledForRoutineRun({
        tenantId: ctx.tenantId,
        routineId: batch.routineId,
        routineRunId: batch.routineRunId,
      });
    }

    return { batch: updatedBatch, cardProps };
  }

  /** 三段式冷启动状态评估（FR-07） */
  async function evaluateColdStartState(ctx: TenantContext): Promise<{
    readonly stage: CommentColdStartStage;
    readonly deviceCount: number;
    readonly onlineDeviceCount: number;
  }> {
    const [slotSnapshot, bizCtx] = await Promise.all([
      deps.slotSelector.listEnrichedSlots(ctx),
      deps.businessContextPort?.getBusinessContext(ctx),
    ]);
    const onlineDeviceIds = new Set(slotSnapshot.slots.filter((s) => s.online).map((s) => s.deviceId));
    if (slotSnapshot.deviceCount === 0) {
      return { stage: 'STAGE_A_NO_DEVICE', deviceCount: 0, onlineDeviceCount: 0 };
    }
    if (bizCtx?.hasRecentOwnWorks) {
      return {
        stage: 'STAGE_C_OWN_WORKS_READY',
        deviceCount: slotSnapshot.deviceCount,
        onlineDeviceCount: onlineDeviceIds.size,
      };
    }
    return {
      stage: 'STAGE_B_PEER_ICEBREAKER',
      deviceCount: slotSnapshot.deviceCount,
      onlineDeviceCount: onlineDeviceIds.size,
    };
  }

  /** 获取偏好、实时配额余量与冷启动状态 */
  async function getPreferencesAndQuota(ctx: TenantContext) {
    const [planCode, prefs, coldStart] = await Promise.all([
      deps.entitlementPort.getActivePlanCode(ctx.tenantId),
      withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        commentMiningRepository.getPreferences(tx, ctx.tenantId),
      ),
      evaluateColdStartState(ctx),
    ]);
    const policy = COMMENT_MINING_PLAN_QUOTAS[planCode];
    const sinceUtc = policy.period === 'LIFETIME' ? null : startOfChinaTodayUtc();
    const [ownUsed, targetUsed] = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      Promise.all([
        commentMiningRepository.countQuotaUsage(tx, ctx.tenantId, { mode: 'OWN_WORKS', sinceUtc }),
        commentMiningRepository.countQuotaUsage(tx, ctx.tenantId, { mode: 'TARGET_WORK', sinceUtc }),
      ]),
    );
    return {
      planCode,
      replyMode: prefs?.replyMode ?? 'LIGHT_COPY',
      riskAcknowledged: Boolean(prefs?.prefillRiskAckedAt),
      patrolSlotIds: prefs?.patrolSlotIdsJson ?? [],
      maxPatrolAccounts: policy.maxPatrolAccounts,
      allowDesktopPrefill: policy.allowDesktopPrefill,
      quota: {
        period: policy.period,
        ownWorksLimit: policy.ownWorksLimit,
        ownWorksUsed: ownUsed,
        targetWorkLimit: policy.targetWorkLimit,
        targetWorkUsed: targetUsed,
      },
      coldStart,
    };
  }

  /** 切换回复模式（切 DESKTOP_PREFILL 限老板/店长 + 必须风险知情确认 BR-08） */
  async function updateReplyMode(
    ctx: TenantContext,
    input: { readonly replyMode: CommentReplyMode; readonly riskAcknowledged?: boolean },
  ) {
    if (input.replyMode === 'DESKTOP_PREFILL') {
      if (ctx.role !== 'tenant_owner' && ctx.role !== 'store_manager') {
        throw AppError.forbidden('仅老板或店长可开启桌面端辅助定位预填模式');
      }
      const planCode = await deps.entitlementPort.getActivePlanCode(ctx.tenantId);
      if (!COMMENT_MINING_PLAN_QUOTAS[planCode].allowDesktopPrefill) {
        throw AppError.forbidden('面试体验版暂不支持桌面端辅助定位预填，升级轻量获客组及以上即可解锁');
      }
      if (!input.riskAcknowledged) {
        throw AppError.validation({ riskAcknowledged: ['开启桌面端辅助定位前必须先确认风险提示'] });
      }
    }
    return withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      commentMiningRepository.upsertReplyMode(tx, ctx.tenantId, {
        replyMode: input.replyMode,
        ...(input.replyMode === 'DESKTOP_PREFILL'
          ? { riskAckedAt: new Date(), riskAckedByUserId: ctx.userId }
          : {}),
      }),
    );
  }

  /** 更新 946 自动巡检槽位列表（校验 PRO <= 2 / ENTERPRISE <= 10） */
  async function updatePatrolSlots(ctx: TenantContext, slotIds: readonly DesktopSlotId[]) {
    const planCode = await deps.entitlementPort.getActivePlanCode(ctx.tenantId);
    const maxAllowed = getMaxPatrolAccounts(planCode);
    if (maxAllowed <= 0) {
      throw AppError.forbidden('每日自动评论巡检需全能增长小队或企业定制版支持');
    }
    const dedup = Array.from(new Set(slotIds));
    if (dedup.length > maxAllowed) {
      throw AppError.validation({
        slotIds: [`当前套餐最多配置 ${maxAllowed} 个自动巡检账号槽位`],
      });
    }
    const snapshot = await deps.slotSelector.listEnrichedSlots(ctx);
    const visibleIds = new Set(snapshot.slots.map((s) => s.slotId));
    const invalid = dedup.filter((id) => !visibleIds.has(id));
    if (invalid.length > 0) {
      throw AppError.forbidden('包含无权访问或不存在的桌面账号槽位');
    }
    return withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      commentMiningRepository.upsertPatrolSlotIds(tx, ctx.tenantId, dedup),
    );
  }

  /** 商家行内微调话术二次合规检查与持久化 */
  async function recheckEditedReply(ctx: TenantContext, itemId: CommentLeadItemId, replyText: string) {
    const item = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      commentMiningRepository.findItemById(tx, ctx.tenantId, itemId),
    );
    if (!item) {
      throw AppError.notFound('公域评论线索不存在');
    }
    const check = await verifyAndSanitizePublicReply(ctx, replyText, deps.compliancePort);
    await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      commentMiningRepository.updateItemEditedReply(tx, ctx.tenantId, itemId, check.finalText, check.passed),
    );
    return {
      itemId,
      passed: check.passed,
      finalText: check.finalText,
      blockedReasons: check.blockedReasons,
    };
  }

  /** 更新单条评论状态为 REPLIED 或 IGNORED（已入池且标为 REPLIED 时同事务推进 NEW -> CONTACTING） */
  async function updateItemStatus(
    ctx: TenantContext,
    itemId: CommentLeadItemId,
    actionStatus: 'REPLIED' | 'IGNORED',
  ) {
    const updated = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      const now = new Date();
      const row = await commentMiningRepository.updateItemActionStatus(
        tx,
        ctx.tenantId,
        itemId,
        actionStatus,
        actionStatus === 'REPLIED' ? now : undefined,
      );
      if (row && actionStatus === 'REPLIED' && row.leadId) {
        const lead = await leadRepository.findById(tx, ctx.tenantId, row.leadId);
        if (lead && lead.status === 'NEW') {
          await leadRepository.updateById(tx, ctx.tenantId, row.leadId, {
            status: 'CONTACTING',
            lastFollowedAt: now,
          });
        }
      }
      return row;
    });
    if (!updated) {
      throw AppError.notFound('公域评论线索不存在');
    }
    return updated;
  }

  return {
    precheckAndDispatchScan,
    settleScanBatch,
    buildRadarCardProps,
    evaluateColdStartState,
    getPreferencesAndQuota,
    updateReplyMode,
    updatePatrolSlots,
    recheckEditedReply,
    updateItemStatus,
    ingestCommentItems: attributionService.ingestCommentItems,
    findSoftAttributionCandidates: attributionService.findSoftAttributionCandidates,
    mergeSoftAttribution: attributionService.mergeSoftAttribution,
  };
}

export type CommentMiningService = ReturnType<typeof createCommentMiningService>;
