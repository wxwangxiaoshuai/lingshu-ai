import {
  AppError,
  GEO_CHANNEL_DAILY_SOFT_LIMITS,
  GEO_SYNDICATE_CHANNELS,
  GEO_SYNDICATE_CHANNEL_LABELS,
  IdFactory,
  type DesktopSlotId,
  type FileId,
  type GeoKeywordId,
  type GeoMediaSource,
  type GeoSyndicateChannel,
  type GeoSyndicateContentId,
  type GeoSyndicatePublishMode,
  type StoreId,
  type TenantContext,
  type TenantId,
  type TenantIndustry,
} from '@lingshu/shared';
import { getGeoPlanEntitlements } from '@lingshu/billing';
import {
  geoProbeRepository,
  geoPublicRepository,
  geoRepository,
  withTenantTransaction,
  type GeoSyndicateContentRow,
  type LingShuDb,
} from '@lingshu/db';
import type { FileQueryPort } from '../../file/file-query.port.js';
import type { LeadAttributionQueryPort } from '../../lead/ports.js';
import {
  getGeoIndustryPlaybook,
  mapCitedDomainToSyndicateChannel,
  resolveEffectiveChannelWeights,
  type EffectiveWeightTier,
} from '../domain/geo-industry-playbook.js';
import { extractCanonicalContentKey } from '../domain/geo-citation-matcher.js';
import { createModelGeoContentRewriter } from '../infra/model-content-rewriter.adapter.js';
import type {
  GeoBusinessProfileReaderPort,
  GeoCompetitorCitationContext,
  GeoComplianceCheckPort,
  GeoContentRewriterPort,
  GeoCreditPrecheckPort,
  GeoDesktopDispatchPort,
  GeoInfoCardServicePort,
  GeoJobEnqueuePort,
  GeoSubscriptionReaderPort,
} from '../ports.js';
import { recalculateTenantCitationStats } from './geo-citation-recalc.js';
import {
  ANTI_DIVERSION_GEO_CHANNELS,
  assertCanTransitionToScheduled,
  BACKFILL_DELAY_MS,
  defaultPublishModeForChannel,
  extractInfoCardTexts,
  GEO_ALLOWED_MEDIA_SCENES,
  getShanghaiDayBoundsUtc,
  hashBatchFingerprint,
  rollbackTrialDraftUsed,
  runWithConcurrency,
} from './geo-syndicate-batch.helpers.js';

class ScheduleSkipped extends Error {}

const REWRITE_CONCURRENCY = 3;
const MAX_PRO_KEYWORDS_PER_BATCH = 5;
const MAX_TOTAL_VARIANTS_PER_BATCH = 20;
const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60_000;

export interface GeoSyndicate933Deps {
  readonly db: LingShuDb;
  readonly publicBaseUrl?: string;
  readonly subscriptionReader: GeoSubscriptionReaderPort;
  readonly complianceCheck: GeoComplianceCheckPort;
  readonly creditPrecheck?: GeoCreditPrecheckPort;
  readonly desktopDispatch?: GeoDesktopDispatchPort;
  readonly jobEnqueue?: GeoJobEnqueuePort;
  readonly contentRewriter?: GeoContentRewriterPort;
  readonly infoCardService?: GeoInfoCardServicePort;
  readonly profileReader?: GeoBusinessProfileReaderPort;
  readonly fileQueryPort?: FileQueryPort;
  readonly leadAttributionQuery?: LeadAttributionQueryPort;
}

export interface BatchGenerateVariantsInput {
  readonly keywordIds: readonly GeoKeywordId[];
  readonly channels: readonly GeoSyndicateChannel[];
  readonly storeId?: StoreId | null;
  readonly mediaFileIds?: readonly FileId[];
  readonly softAttributionCode?: string;
  readonly competitorCitationContext?: GeoCompetitorCitationContext;
  readonly idempotencyKey: string;
  readonly onProgress?: (event: GeoSyndicateGenerateProgress) => void;
}

export type GeoSyndicateGenerateProgress =
  | { readonly type: 'started'; readonly total: number }
  | {
      readonly type: 'channel_started';
      readonly keywordId: GeoKeywordId;
      readonly channel: GeoSyndicateChannel;
      readonly index: number;
      readonly total: number;
    }
  | {
      readonly type: 'delta';
      readonly keywordId: GeoKeywordId;
      readonly channel: GeoSyndicateChannel;
      readonly title?: string;
      readonly bodyMarkdown?: string;
    }
  | { readonly type: 'item'; readonly item: GeoSyndicateContentRow }
  | {
      readonly type: 'failed';
      readonly keywordId: GeoKeywordId;
      readonly channel: GeoSyndicateChannel;
      readonly reason: string;
    };

export interface BatchDispatchItemInput {
  readonly contentId: GeoSyndicateContentId;
  readonly publishMode: GeoSyndicatePublishMode;
  readonly targetSlotId?: DesktopSlotId;
  readonly scheduleAt?: Date;
  readonly allowOfflineQueue?: boolean;
  readonly forceOverDailyLimit?: boolean;
}

export function createGeoSyndicate933Methods(deps: GeoSyndicate933Deps) {
  const rewriter = deps.contentRewriter ?? createModelGeoContentRewriter({ mockMode: true });
  const publicBaseUrl = deps.publicBaseUrl ?? 'https://geo.cyjhub.com';

  async function validateMediaFilesWhitelist(tenantId: TenantId, mediaFileIds?: readonly FileId[]) {
    if (!mediaFileIds || mediaFileIds.length === 0) return;
    if (!deps.fileQueryPort) return;
    const uniqueIds = [...new Set(mediaFileIds)];
    const confirmed = deps.fileQueryPort.getConfirmedFilesBatch
      ? await deps.fileQueryPort.getConfirmedFilesBatch(tenantId, uniqueIds)
      : await Promise.all(uniqueIds.map((id) => deps.fileQueryPort!.getConfirmedFile(tenantId, id)));
    if (confirmed.length !== uniqueIds.length) {
      throw AppError.of({
        code: 'FILE_NOT_CONFIRMED',
        httpStatus: 409,
        message: '存在未确认或无权访问的配图文件',
      });
    }
    for (const f of confirmed) {
      if (!GEO_ALLOWED_MEDIA_SCENES.has(`${f.bizDomain}:${f.bizScene}`)) {
        throw AppError.of({
          code: 'FILE_POLICY_VIOLATION',
          httpStatus: 403,
          message: '禁止引用非内容配图场景文件',
        });
      }
    }
  }

  async function resolveTenantWeightTier(
    tenantId: TenantId,
    industry: TenantIndustry,
    subIndustry: string | null,
  ): Promise<{ readonly effectiveWeightTier: EffectiveWeightTier; readonly sampleCount: number }> {
    const playbook = getGeoIndustryPlaybook(industry, subIndustry);
    const { subRows, indRows } = await withTenantTransaction(deps.db, tenantId, async (tx) => {
      const [sRows, iRows] = await Promise.all([
        playbook.subIndustry
          ? geoPublicRepository.listSourceAuthorityGraphReadonly(tx, {
              industryCode: playbook.industry,
              subIndustryCode: playbook.subIndustry,
              windowDays: 30,
            })
          : Promise.resolve([]),
        geoPublicRepository.listSourceAuthorityGraphReadonly(tx, {
          industryCode: playbook.industry,
          subIndustryCode: '',
          windowDays: 30,
        }),
      ]);
      return { subRows: sRows, indRows: iRows };
    });

    const toChannelRows = (rows: typeof indRows) =>
      rows
        .map((r) => {
          const ch = mapCitedDomainToSyndicateChannel(r.citedDomain);
          return ch ? { channel: ch, citationCount: r.citationCount, weightedRankScore: r.weightedRankScore } : null;
        })
        .filter((x): x is NonNullable<typeof x> => Boolean(x));

    const resolved = resolveEffectiveChannelWeights({
      playbook,
      subRealtimeRows: toChannelRows(subRows),
      industryRealtimeRows: toChannelRows(indRows),
    });
    return { effectiveWeightTier: resolved.effectiveTier, sampleCount: resolved.sampleCount };
  }

  async function dispatchOneImmediately(
    ctx: TenantContext,
    content: GeoSyndicateContentRow,
    item: BatchDispatchItemInput,
    expectedNonce?: string,
  ): Promise<{
    readonly contentId: GeoSyndicateContentId;
    readonly executionId: string;
    readonly queuedOffline: boolean;
    readonly status: string;
  }> {
    if (expectedNonce && (content.channel === 'MANUAL_PACK' || item.publishMode === 'MANUAL_COPY_PACK')) {
      throw AppError.conflict('手动复制不支持定时派发');
    }
    if (content.channel === 'MANUAL_PACK' || item.publishMode === 'MANUAL_COPY_PACK') {
      await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        geoRepository.updateSyndicateContent(tx, ctx.tenantId, content.id as GeoSyndicateContentId, {
          publishMode: 'MANUAL_COPY_PACK',
          publishStatus: 'APPROVED',
        }),
      );
      return { contentId: content.id as GeoSyndicateContentId, executionId: '', queuedOffline: false, status: 'APPROVED' };
    }
    if (!deps.desktopDispatch) {
      throw AppError.desktopOffline('桌面端不可用，请连接后重试');
    }
    const executionId = IdFactory.agentLedgerEntry();
    const now = new Date();
    await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      const locked = await geoRepository.lockSyndicateContentById(tx, ctx.tenantId, content.id as GeoSyndicateContentId);
      if (!locked) throw AppError.notFound('未找到该稿件');
      // 在写入派发状态的同一把行锁内核验，取消或重排优先时旧任务不得外调。
      if (expectedNonce && (locked.publishStatus !== 'SCHEDULED' || locked.scheduleNonce !== expectedNonce ||
        !locked.scheduledAt || locked.scheduledAt > now || locked.updatedAt.getTime() !== content.updatedAt.getTime())) {
        throw new ScheduleSkipped();
      }
      if (['DISPATCHING', 'PUBLISHED', 'DRAFT_SAVED'].includes(locked.publishStatus)) {
        throw AppError.conflict('该稿件已在发布中或已完成发布，禁止重复派发');
      }
      await geoRepository.updateSyndicateContent(tx, ctx.tenantId, content.id as GeoSyndicateContentId, {
        publishMode: item.publishMode,
        targetSlotId: item.targetSlotId ?? locked.targetSlotId,
        desktopExecutionId: executionId,
        dispatchedAt: now,
        scheduledAt: null,
        scheduleNonce: null,
        publishStatus: 'DISPATCHING',
      });
    });

    try {
      const res = await deps.desktopDispatch.dispatchSyndicatePublish(ctx, {
        executionId,
        contentId: content.id as GeoSyndicateContentId,
        channel: content.channel as Exclude<GeoSyndicateChannel, 'MANUAL_PACK'>,
        publishMode: item.publishMode as Exclude<GeoSyndicatePublishMode, 'MANUAL_COPY_PACK'>,
        title: content.title,
        bodyMarkdown: content.bodyMarkdown,
        tags: Array.isArray(content.tagsJson) ? content.tagsJson : [],
        mediaFileIds: Array.isArray(content.mediaFileIdsJson) ? content.mediaFileIdsJson : [],
        targetSlotId: (item.targetSlotId ?? content.targetSlotId ?? null) as DesktopSlotId | null,
        allowOfflineQueue: item.allowOfflineQueue,
        idempotencyKey: `geo_disp:${content.id}:${item.publishMode}:${executionId}`,
      });
      if (res.slotId && res.slotId !== content.targetSlotId) {
        await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          geoRepository.updateSyndicateContent(tx, ctx.tenantId, content.id as GeoSyndicateContentId, {
            targetSlotId: res.slotId,
          }),
        );
      }
      return {
        contentId: content.id as GeoSyndicateContentId,
        executionId,
        queuedOffline: res.queuedOffline,
        status: res.queuedOffline ? 'QUEUED_OFFLINE' : 'DISPATCHING',
      };
    } catch (err) {
      await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        geoRepository.updateSyndicateContent(tx, ctx.tenantId, content.id as GeoSyndicateContentId, {
          publishStatus: 'FAILED',
        }),
      );
      throw err;
    }
  }

  return {
    /** 933 一稿多态真实模型批量改写（支持多词批量/竞品跟写、最前置余额与 TRIAL 占位、先合规后生图） */
    async batchGenerateVariants(ctx: TenantContext, input: BatchGenerateVariantsInput) {
      const uniqueKeywords = [...new Set(input.keywordIds)];
      const uniqueChannels = [...new Set(input.channels)];
      const totalTasks = uniqueKeywords.length * uniqueChannels.length;
      if (uniqueKeywords.length === 0 || uniqueChannels.length === 0 || totalTasks > MAX_TOTAL_VARIANTS_PER_BATCH) {
        throw AppError.validation({}, `单批次最多生成 ${MAX_TOTAL_VARIANTS_PER_BATCH} 个渠道变体`);
      }

      const sub = await deps.subscriptionReader.getTenantSubscriptionSnapshot(ctx.tenantId);
      const entitlements = getGeoPlanEntitlements(sub.planCode);
      if (sub.status === 'FROZEN_READONLY' || sub.status === 'ARCHIVED' || sub.status === 'INACTIVE') {
        throw AppError.of({ code: 'SUBSCRIPTION_NOT_ACTIVE', httpStatus: 403, message: '当前订阅状态不可生成新稿件' });
      }
      const isProOrAbove = sub.planCode === 'PRO' || sub.planCode === 'ENTERPRISE';
      if (sub.planCode === 'TRIAL' && (uniqueKeywords.length > 1 || uniqueChannels.length > 1)) {
        throw AppError.of({
          code: 'GEO_PLAN_UPGRADE_REQUIRED',
          httpStatus: 403,
          message: '体验版仅支持单意图词单渠道试写，升级轻量获客组解锁一稿多态',
        });
      }
      if (!isProOrAbove && (uniqueKeywords.length > 1 || input.competitorCitationContext)) {
        throw AppError.of({
          code: 'GEO_PLAN_UPGRADE_REQUIRED',
          httpStatus: 403,
          message: '多词批量矩阵与竞品跟写仅限全能增长小队或企业定制版',
        });
      }
      if (uniqueKeywords.length > MAX_PRO_KEYWORDS_PER_BATCH) {
        throw AppError.validation({}, `单批次最多同时选择 ${MAX_PRO_KEYWORDS_PER_BATCH} 个意图词`);
      }

      await validateMediaFilesWhitelist(ctx.tenantId, input.mediaFileIds);

      const keywords = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const rows = await Promise.all(
          uniqueKeywords.map((id) => geoProbeRepository.findKeywordById(tx, ctx.tenantId, id)),
        );
        return rows.filter((r): r is NonNullable<typeof r> => Boolean(r));
      });
      if (keywords.length !== uniqueKeywords.length) {
        throw AppError.of({ code: 'GEO_KEYWORD_NOT_FOUND', httpStatus: 404, message: '存在无效或无权访问的意图词' });
      }

      // 稿件按关键词归属统计，生成画像必须使用同一门店。全店词只允许老板在全店范围使用。
      const storeId = ctx.storeId ?? input.storeId ?? keywords[0]?.storeId ?? null;
      if ((ctx.role !== 'tenant_owner' && !ctx.storeId) ||
        (input.storeId && input.storeId !== storeId) || keywords.some(row => row.storeId !== storeId)) {
        throw AppError.forbidden('请在同一门店范围内选择意图词');
      }
      // 最前置幂等重放检查（按 batch_idempotency_key 精确查询 + 同键异参 409）
      const fingerprint = hashBatchFingerprint(
        [...uniqueKeywords].sort(),
        [...uniqueChannels].sort(),
        input.competitorCitationContext,
      );
      const existingRows = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        geoRepository.listSyndicateContentsByBatchIdempotencyKey(tx, ctx.tenantId, input.idempotencyKey),
      );
      if (existingRows.length > 0 && existingRows[0]!.batchFingerprint && existingRows[0]!.batchFingerprint !== fingerprint) {
        throw AppError.conflict('相同幂等键的参数不一致，请使用新的幂等键重试', 'IDEMPOTENCY_CONFLICT');
      }

      const batchGroupId = existingRows[0]?.batchGroupId ?? IdFactory.geoSyndicateBatch();
      const existingKeySet = new Set(existingRows.map((r) => `${r.keywordId}:${r.channel}`));
      const pendingPairs = keywords.flatMap((kw) =>
        uniqueChannels
          .filter((ch) => !existingKeySet.has(`${kw.id}:${ch}`))
          .map((channel) => ({ kw, channel })),
      );

      const profile = await deps.profileReader?.readStoreProfile(ctx.tenantId, storeId as StoreId | null);
      const industry = (profile?.industryCode ?? 'general') as TenantIndustry;
      const subIndustry = profile?.subIndustryCode ?? null;
      const playbook = getGeoIndustryPlaybook(industry, subIndustry);
      const { effectiveWeightTier } = await resolveTenantWeightTier(ctx.tenantId, industry, subIndustry);

      if (pendingPairs.length === 0) {
        const replay = {
          batchGroupId,
          effectiveWeightTier,
          totalChargedPoints: 0,
          items: existingRows,
          failedChannels: [] as Array<{ keywordId: GeoKeywordId; channel: GeoSyndicateChannel; reason: string }>,
        };
        input.onProgress?.({ type: 'started', total: 0 });
        for (const item of existingRows) input.onProgress?.({ type: 'item', item });
        return replay;
      }

      input.onProgress?.({ type: 'started', total: pendingPairs.length });

      // 最前置动态余额预检（含账户冻结与 1.3x L3 修复冗余）或 TRIAL 占位
      const makeRequest = ({ kw, channel }: typeof pendingPairs[number]) => {
        const allowSoftCode = !ANTI_DIVERSION_GEO_CHANNELS.has(channel);
        return {
          keyword: kw.keyword,
          channel,
          industry,
          subIndustry,
          brandName: profile?.brandName ?? profile?.storeName ?? '畅营家商家',
          city: profile?.city,
          mainBusiness: profile?.mainBusiness,
          formula: playbook.channelFormulas[channel] ?? '',
          competitorCitationContext: input.competitorCitationContext,
          softAttributionCode: allowSoftCode ? input.softAttributionCode : undefined,
          billingMode: sub.planCode === 'TRIAL' ? 'TRIAL_WAIVED' : 'TENANT_METERED',
          idempotencyKey: `${input.idempotencyKey}:${kw.id}:${channel}`,
        } as const;
      };
      let trialReserved = false;
      if (sub.planCode === 'TRIAL') {
        await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          const state = await geoProbeRepository.lockOrCreateTenantState(tx, ctx.tenantId);
          if (state.trialDraftUsed >= entitlements.trialDraftLimit) {
            throw AppError.of({
              code: 'GEO_TRIAL_DRAFT_EXHAUSTED',
              httpStatus: 403,
              message: '体验版免费试写配额已用完，请升级套餐',
            });
          }
          await geoProbeRepository.updateTenantState(tx, ctx.tenantId, {
            trialDraftUsed: state.trialDraftUsed + 1,
          });
          trialReserved = true;
        });
      } else if (deps.creditPrecheck) {
        const estimates = await runWithConcurrency(pendingPairs, REWRITE_CONCURRENCY,
          (pair) => rewriter.estimateMaxHoldPointsPerVariant(ctx, makeRequest(pair)));
        const total = estimates.reduce((sum, estimate) => {
          if (estimate.status === 'rejected') throw estimate.reason;
          return sum + estimate.value;
        }, 0);
        await deps.creditPrecheck.assertSufficientPoints(
          ctx,
          Math.ceil(total * 13 / 10),
        );
      }

      const settled = await runWithConcurrency(pendingPairs, REWRITE_CONCURRENCY, async ({ kw, channel }) => {
        const allowSoftCode = !ANTI_DIVERSION_GEO_CHANNELS.has(channel);
        const pairIndex = pendingPairs.findIndex((pair) => pair.kw.id === kw.id && pair.channel === channel) + 1;
        input.onProgress?.({
          type: 'channel_started',
          keywordId: kw.id as GeoKeywordId,
          channel,
          index: pairIndex,
          total: pendingPairs.length,
        });
        try {
        const variant = await rewriter.rewriteForChannel(ctx, {
          ...makeRequest({ kw, channel }),
          onProgress: (partial) =>
            input.onProgress?.({
              type: 'delta',
              keywordId: kw.id as GeoKeywordId,
              channel,
              title: partial.title,
              bodyMarkdown: partial.bodyMarkdown,
            }),
        });

        // 先跑 980 行业 + 反导流合规校验，违规稿件绝不渲染上传 COS（INV-02 / TC-04）
        // 页脚含品牌兜底，必须检查真正交给渲染器的完整文案。
        const slides = variant.infoCardSlides.map((slide, index, all) => ({
          ...slide,
          footerLabel: slide.footerLabel || `${profile?.brandName ?? profile?.storeName ?? '畅营家商家'} · 第 ${index + 1}/${all.length} 页`,
        }));
        const compliance = await deps.complianceCheck.checkFields(
          ctx,
          {
            title: variant.title,
            summary: variant.summary,
            bodyMarkdown: variant.bodyMarkdown,
            tags: variant.tags.join(' '),
            infoCards: slides.map((s) => `${s.heading} ${s.bullets.join(' ')} ${s.footerLabel}`).join('\n'),
          },
          { industry, channel },
        );

        let mediaFileIds: string[] = [...(input.mediaFileIds ?? [])];
        let mediaSource: GeoMediaSource = mediaFileIds.length > 0 ? 'UPLOADED' : 'NONE';
        if (
          compliance.passed &&
          ANTI_DIVERSION_GEO_CHANNELS.has(channel) &&
          mediaFileIds.length === 0 &&
          deps.infoCardService &&
          variant.infoCardSlides.length > 0
        ) {
          mediaFileIds = await deps.infoCardService.renderAndStoreCardSet(ctx, {
            brandName: profile?.brandName ?? profile?.storeName ?? '畅营家商家',
            slides,
          });
          mediaSource = 'INFOCARD_AUTO';
        }

        const created = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          geoRepository.createSyndicateContent(tx, ctx.tenantId, {
            batchGroupId,
            batchIdempotencyKey: input.idempotencyKey,
            batchFingerprint: fingerprint,
            keywordId: kw.id as GeoKeywordId,
            channel,
            publishMode: defaultPublishModeForChannel(channel),
            title: variant.title,
            summary: variant.summary,
            bodyMarkdown: variant.bodyMarkdown,
            tagsJson: [...variant.tags],
            mediaFileIdsJson: mediaFileIds,
            mediaSource,
            infoCardSlidesJson: slides.map((s) => ({
              heading: s.heading,
              bullets: [...s.bullets],
              footerLabel: s.footerLabel,
            })),
            softAttributionCode: allowSoftCode ? (input.softAttributionCode ?? null) : null,
            complianceState: compliance.passed ? 'PASS' : 'REJECTED',
            publishStatus: compliance.passed ? 'PENDING_APPROVAL' : 'DRAFT',
            idempotencyKey: `${input.idempotencyKey}:${kw.id}:${channel}`,
          }),
        );
        input.onProgress?.({ type: 'item', item: created });
        return { row: created, chargedPoints: variant.chargedPoints, complianceReasons: compliance.reasons };
        } catch (err) {
          input.onProgress?.({
            type: 'failed',
            keywordId: kw.id as GeoKeywordId,
            channel,
            reason: err instanceof Error ? err.message : '模型改写失败',
          });
          throw err;
        }
      });

      if (trialReserved && settled.every((r) => r.status === 'rejected')) {
        await rollbackTrialDraftUsed(deps.db, ctx.tenantId);
      }

      const newItems: GeoSyndicateContentRow[] = [];
      const failedChannels: Array<{ keywordId: GeoKeywordId; channel: GeoSyndicateChannel; reason: string }> = [];
      let totalChargedPoints = 0;

      settled.forEach((res, idx) => {
        const pair = pendingPairs[idx]!;
        if (res.status === 'fulfilled') {
          newItems.push(res.value.row);
          totalChargedPoints += res.value.chargedPoints;
        } else {
          failedChannels.push({
            keywordId: pair.kw.id as GeoKeywordId,
            channel: pair.channel,
            reason: res.reason instanceof Error ? res.reason.message : '模型改写失败',
          });
        }
      });

      return {
        batchGroupId,
        effectiveWeightTier,
        totalChargedPoints,
        items: [...existingRows, ...newItems],
        failedChannels,
      };
    },

    /** 933 精修弹窗保存单渠道变体（乐观锁 409 + 场景白名单 403 + 强制重跑 980/反导流合规） */
    async updateVariant(
      ctx: TenantContext,
      contentId: GeoSyndicateContentId,
      input: {
        readonly title?: string;
        readonly summary?: string;
        readonly bodyMarkdown?: string;
        readonly tags?: readonly string[];
        readonly mediaFileIds?: readonly FileId[];
        readonly mediaSource?: GeoMediaSource;
        readonly expectedUpdatedAt: string;
      },
    ) {
      await validateMediaFilesWhitelist(ctx.tenantId, input.mediaFileIds);
      const current = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        geoRepository.findSyndicateContentById(tx, ctx.tenantId, contentId),
      );
      if (!current) throw AppError.of({ code: 'GEO_CONTENT_NOT_FOUND', httpStatus: 404, message: '未找到该稿件' });
      if (current.updatedAt.toISOString() !== input.expectedUpdatedAt) {
        throw AppError.conflict('稿件已被其他操作更新，请刷新后重试');
      }

      const nextTitle = input.title ?? current.title;
      const nextSummary = input.summary ?? current.summary;
      const nextBody = input.bodyMarkdown ?? current.bodyMarkdown;
      const nextTags = input.tags ? [...input.tags] : (Array.isArray(current.tagsJson) ? current.tagsJson : []);
      const profile = await deps.profileReader?.readStoreProfile(ctx.tenantId, null);
      const industry = (profile?.industryCode ?? 'general') as TenantIndustry;

      const compliance = await deps.complianceCheck.checkFields(
        ctx,
        {
          title: nextTitle,
          summary: nextSummary,
          bodyMarkdown: nextBody,
          tags: nextTags.join(' '),
          infoCards: extractInfoCardTexts(current),
        },
        { industry, channel: current.channel as GeoSyndicateChannel },
      );

      const updated = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const locked = await geoRepository.lockSyndicateContentById(tx, ctx.tenantId, contentId);
        if (!locked) throw AppError.of({ code: 'GEO_CONTENT_NOT_FOUND', httpStatus: 404, message: '未找到该稿件' });
        if (locked.updatedAt.toISOString() !== input.expectedUpdatedAt) {
          throw AppError.conflict('稿件已被其他操作更新，请刷新后重试');
        }
        return geoRepository.updateSyndicateContent(tx, ctx.tenantId, contentId, {
          title: nextTitle,
          summary: nextSummary,
          bodyMarkdown: nextBody,
          tagsJson: nextTags,
          ...(input.mediaFileIds ? { mediaFileIdsJson: [...input.mediaFileIds] } : {}),
          ...(input.mediaSource ? { mediaSource: input.mediaSource } : {}),
          complianceState: compliance.passed ? 'PASS' : 'REJECTED',
          publishStatus: compliance.passed
            ? locked.publishStatus === 'DRAFT'
              ? 'PENDING_APPROVAL'
              : locked.publishStatus
            : 'DRAFT',
        });
      });

      return { content: updated!, compliancePassed: compliance.passed, complianceReasons: compliance.reasons };
    },

    /** 933 重绘 3:4 干货信息卡（先合规后渲染，违规返回 422） */
    async regenerateInfoCards(ctx: TenantContext, contentId: GeoSyndicateContentId) {
      if (!deps.infoCardService) {
        throw AppError.internal('信息卡渲染服务未装配');
      }
      const current = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        geoRepository.findSyndicateContentById(tx, ctx.tenantId, contentId),
      );
      if (!current) throw AppError.of({ code: 'GEO_CONTENT_NOT_FOUND', httpStatus: 404, message: '未找到该稿件' });

      const profile = await deps.profileReader?.readStoreProfile(ctx.tenantId, null);
      const industry = (profile?.industryCode ?? 'general') as TenantIndustry;
      const compliance = await deps.complianceCheck.checkFields(
        ctx,
        {
          title: current.title,
          summary: current.summary,
          bodyMarkdown: current.bodyMarkdown,
          tags: (Array.isArray(current.tagsJson) ? current.tagsJson : []).join(' '),
          infoCards: extractInfoCardTexts(current),
        },
        { industry, channel: current.channel as GeoSyndicateChannel },
      );
      if (!compliance.passed) {
        throw AppError.of({
          code: 'GEO_CONTENT_COMPLIANCE_BLOCKED',
          httpStatus: 422,
          message: `当前稿件未通过合规/反导流检查，禁止生成信息卡：${compliance.reasons.join('；')}`,
        });
      }

      const slides =
        Array.isArray(current.infoCardSlidesJson) && current.infoCardSlidesJson.length > 0
          ? current.infoCardSlidesJson
          : [{ heading: current.title.slice(0, 36), bullets: [current.summary || '门店真实服务要点'], footerLabel: '' }];
      const mediaFileIds = await deps.infoCardService.renderAndStoreCardSet(ctx, {
        brandName: profile?.brandName ?? profile?.storeName ?? '畅营家商家',
        slides,
      });

      const updated = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        geoRepository.updateSyndicateContent(tx, ctx.tenantId, contentId, {
          mediaFileIdsJson: mediaFileIds,
          mediaSource: 'INFOCARD_AUTO',
        }),
      );
      return { content: updated!, mediaFileIds };
    },

    /** 933 批量派发 / 错峰排队 / 离线待领（最前置 allowAutoPublish + 单渠道异常隔离 + 服务端二次全字段合规强检） */
    async batchDispatch(
      ctx: TenantContext,
      input: { readonly items: readonly BatchDispatchItemInput[]; readonly idempotencyKey: string },
    ) {
      const sub = await deps.subscriptionReader.getTenantSubscriptionSnapshot(ctx.tenantId);
      if (!getGeoPlanEntitlements(sub.planCode).allowAutoPublish) {
        throw AppError.of({
          code: 'GEO_AUTO_PUBLISH_PLAN_REQUIRED',
          httpStatus: 403,
          message: '体验版不支持自动发布，请升级至轻量获客组',
        });
      }

      const profile = await deps.profileReader?.readStoreProfile(ctx.tenantId, null);
      const industry = (profile?.industryCode ?? 'general') as TenantIndustry;

      const dispatched: Array<{ contentId: GeoSyndicateContentId; executionId: string; status: string }> = [];
      const scheduled: Array<{ contentId: GeoSyndicateContentId; scheduledAt: string; scheduleNonce: string }> = [];
      const queuedOffline: Array<{ contentId: GeoSyndicateContentId; executionId: string }> = [];
      const failed: Array<{ contentId: GeoSyndicateContentId; code: string; message: string }> = [];

      for (const item of input.items) {
        try {
          const isFormalPublish = item.publishMode === 'AUTO_PUBLISH' || item.publishMode === 'WECHAT_MASS_SEND';
          if (isFormalPublish && ctx.role === 'store_operator') {
            throw AppError.forbidden('门店运营仅可保存草稿，正式发布需由老板或店长审批');
          }

          const content = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            geoRepository.findSyndicateContentById(tx, ctx.tenantId, item.contentId),
          );
          if (!content) {
            throw AppError.of({ code: 'GEO_CONTENT_NOT_FOUND', httpStatus: 404, message: '未找到该稿件' });
          }

          // 服务端临发前全字段二次合规强检（含 summary、tags 与 infoCardSlides）
          const recheck = await deps.complianceCheck.checkFields(
            ctx,
            {
              title: content.title,
              summary: content.summary,
              bodyMarkdown: content.bodyMarkdown,
              tags: (Array.isArray(content.tagsJson) ? content.tagsJson : []).join(' '),
              infoCards: extractInfoCardTexts(content),
            },
            { industry, channel: content.channel as GeoSyndicateChannel },
          );
          if (!recheck.passed) {
            throw AppError.of({
              code: 'GEO_CONTENT_COMPLIANCE_BLOCKED',
              httpStatus: 422,
              message: recheck.reasons.join('；') || '稿件触发合规/反导流拦截',
            });
          }

          if (item.scheduleAt && item.scheduleAt.getTime() > Date.now()) {
            if (content.channel === 'MANUAL_PACK' || item.publishMode === 'MANUAL_COPY_PACK') {
              throw AppError.validation({}, '手动复制不支持定时派发');
            }
            const scheduleNonce = IdFactory.trace();
            await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
              const locked = await geoRepository.lockSyndicateContentById(tx, ctx.tenantId, item.contentId);
              assertCanTransitionToScheduled(locked);
              await geoRepository.updateSyndicateContent(tx, ctx.tenantId, item.contentId, {
                publishMode: item.publishMode,
                targetSlotId: item.targetSlotId ?? locked!.targetSlotId,
                scheduledAt: item.scheduleAt,
                scheduleNonce,
                publishStatus: 'SCHEDULED',
              });
            });
            await deps.jobEnqueue?.enqueueDelayedSyndicateDispatch?.({
              tenantId: ctx.tenantId,
              contentId: item.contentId,
              scheduleNonce,
              delayMs: Math.max(0, item.scheduleAt.getTime() - Date.now()),
              idempotencyKey: `geo_sched:${ctx.tenantId}:${item.contentId}:${scheduleNonce}`,
              actorUserId: ctx.userId,
              actorRole: ctx.role,
              actorStoreId: ctx.storeId ?? null,
            });
            scheduled.push({
              contentId: item.contentId,
              scheduledAt: item.scheduleAt.toISOString(),
              scheduleNonce,
            });
            continue;
          }

          const outcome = await dispatchOneImmediately(ctx, content, item);
          if (outcome.queuedOffline) {
            queuedOffline.push({ contentId: outcome.contentId, executionId: outcome.executionId });
          } else {
            dispatched.push({ contentId: outcome.contentId, executionId: outcome.executionId, status: outcome.status });
          }
        } catch (err) {
          failed.push({
            contentId: item.contentId,
            code: err instanceof AppError ? err.code : 'DISPATCH_FAILED',
            message: err instanceof Error ? err.message : '派发失败',
          });
        }
      }

      return { dispatched, scheduled, queuedOffline, failed };
    },

    /** 933 取消错峰排队（非 SCHEDULED 返回 409；取消统一回退 PENDING_APPROVAL 并清空 schedule_nonce） */
    async cancelSchedule(ctx: TenantContext, contentId: GeoSyndicateContentId) {
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const locked = await geoRepository.lockSyndicateContentById(tx, ctx.tenantId, contentId);
        if (!locked) throw AppError.of({ code: 'GEO_CONTENT_NOT_FOUND', httpStatus: 404, message: '未找到该稿件' });
        if (locked.publishStatus !== 'SCHEDULED') {
          throw AppError.conflict('当前稿件未处于错峰排队状态，无法取消排期');
        }
        return (await geoRepository.updateSyndicateContent(tx, ctx.tenantId, contentId, {
          publishStatus: 'PENDING_APPROVAL',
          scheduledAt: null,
          scheduleNonce: null,
        }))!;
      });
    },

    /** 933 错峰延迟消费 / 扫表补偿执行（严格校验 schedule_nonce 防取消重排后误消费） */
    async executeScheduledDispatch(
      tenantId: TenantId,
      contentId: GeoSyndicateContentId,
      scheduleNonce: string,
      actorCtx?: TenantContext,
    ): Promise<{ readonly skipped: boolean; readonly queuedOffline?: boolean; readonly executionId?: string }> {
      const ctx: TenantContext = actorCtx ?? {
        tenantId,
        userId: 'usr_system' as TenantContext['userId'],
        role: 'store_manager',
        traceId: IdFactory.trace(),
      };
      const claimed = await withTenantTransaction(deps.db, tenantId, async (tx) => {
        const locked = await geoRepository.lockSyndicateContentById(tx, tenantId, contentId);
        if (!locked || locked.publishStatus !== 'SCHEDULED' || locked.scheduleNonce !== scheduleNonce) {
          return null;
        }
        return locked;
      });
      if (!claimed) return { skipped: true };

      try {
        const outcome = await dispatchOneImmediately(ctx, claimed, {
          contentId,
          publishMode: claimed.publishMode as GeoSyndicatePublishMode,
          targetSlotId: (claimed.targetSlotId ?? undefined) as DesktopSlotId | undefined,
          allowOfflineQueue: true,
        }, scheduleNonce);
        return { skipped: false, queuedOffline: outcome.queuedOffline, executionId: outcome.executionId };
      } catch (error) {
        if (error instanceof ScheduleSkipped) return { skipped: true };
        throw error;
      }
    },

    /** 933 小红书/抖音审核中二次回查消费（前置短路 + 禁用离线队列 + 阶梯推进 15min→2h→6h） */
    async executeBackfillUrlAttempt(
      tenantId: TenantId,
      contentId: GeoSyndicateContentId,
      attempt: 1 | 2 | 3,
    ): Promise<{ readonly skipped: boolean; readonly dispatched?: boolean; readonly nextAttempt?: number }> {
      const content = await withTenantTransaction(deps.db, tenantId, (tx) =>
        geoRepository.findSyndicateContentById(tx, tenantId, contentId),
      );
      if (!content || content.publishStatus !== 'PUBLISHED' || content.publishedUrl) {
        return { skipped: true };
      }
      if (content.channel !== 'XIAOHONGSHU' && content.channel !== 'DOUYIN_IMAGETEXT') {
        return { skipped: true };
      }
      const dispatchedAtMs = content.dispatchedAt?.getTime() ?? content.updatedAt.getTime();
      if (Date.now() - dispatchedAtMs > TWENTY_FOUR_HOURS_MS) {
        return { skipped: true };
      }

      const executionId = IdFactory.agentLedgerEntry();
      const ctx: TenantContext = {
        tenantId,
        userId: 'usr_system' as TenantContext['userId'],
        role: 'store_manager',
        traceId: IdFactory.trace(),
      };
      const res = await deps.desktopDispatch?.dispatchBackfillUrl?.(ctx, {
        executionId,
        contentId,
        channel: content.channel,
        targetSlotId: (content.targetSlotId ?? null) as DesktopSlotId | null,
        expectedTitle: content.title,
        backfillAttempt: attempt,
        idempotencyKey: `geo_backfill:${contentId}:attempt_${attempt}`,
      });

      if (res?.dispatched) {
        return { skipped: false, dispatched: true };
      }
      // 设备离线或槽位忙：绝不入离线队列，直接静默推进下一档
      if (attempt < 3) {
        const nextAttempt = (attempt + 1) as 2 | 3;
        await deps.jobEnqueue?.enqueueBackfillUrl?.({
          tenantId,
          contentId,
          attempt: nextAttempt,
          delayMs: BACKFILL_DELAY_MS[nextAttempt],
          idempotencyKey: `geo_backfill:${contentId}:attempt_${nextAttempt}`,
        });
        return { skipped: false, dispatched: false, nextAttempt };
      }
      return { skipped: false, dispatched: false };
    },

    /** 933 审核中二次回查终态回调（命中写回直链 + 30天补标；未命中/登录过期静默推进下一档） */
    async onBackfillUrlSettled(
      tenantId: TenantId,
      input: {
        readonly contentId: GeoSyndicateContentId;
        readonly attempt: 1 | 2 | 3;
        readonly found: boolean;
        readonly publishedUrl?: string | null;
      },
    ): Promise<{ readonly updated: boolean; readonly nextAttempt?: number }> {
      const result = await withTenantTransaction(deps.db, tenantId, async (tx) => {
        const locked = await geoRepository.lockSyndicateContentById(tx, tenantId, input.contentId);
        if (!locked || locked.publishStatus !== 'PUBLISHED' || locked.publishedUrl) {
          return { updated: false, shouldScheduleNext: false, dispatchedAtMs: 0 };
        }
        if (input.found && input.publishedUrl) {
          const canonicalKey = extractCanonicalContentKey(input.publishedUrl);
          await geoRepository.updateSyndicateContent(tx, tenantId, input.contentId, {
            publishedUrl: input.publishedUrl,
            canonicalContentKey: canonicalKey,
          });
          if (canonicalKey) {
            await recalculateTenantCitationStats(tx, tenantId, publicBaseUrl, {
              canonicalKeysFilter: [canonicalKey],
              includeAnchors: false,
            });
          }
          return { updated: true, shouldScheduleNext: false, dispatchedAtMs: 0 };
        }
        return {
          updated: false,
          shouldScheduleNext: input.attempt < 3,
          dispatchedAtMs: locked.dispatchedAt?.getTime() ?? locked.updatedAt.getTime(),
        };
      });

      if (result.shouldScheduleNext && Date.now() - result.dispatchedAtMs <= TWENTY_FOUR_HOURS_MS) {
        const nextAttempt = (input.attempt + 1) as 2 | 3;
        await deps.jobEnqueue?.enqueueBackfillUrl?.({
          tenantId,
          contentId: input.contentId,
          attempt: nextAttempt,
          delayMs: BACKFILL_DELAY_MS[nextAttempt],
          idempotencyKey: `geo_backfill:${input.contentId}:attempt_${nextAttempt}`,
        });
        return { updated: false, nextAttempt };
      }
      return { updated: result.updated };
    },

    /** 933 查询某槽位在指定东八区自然日的日频使用情况（用于审批卡预检与软护栏提示） */
    async getSlotDailyUsage(
      ctx: TenantContext,
      channel: GeoSyndicateChannel,
      targetSlotId: DesktopSlotId,
      targetDate: Date = new Date(),
    ) {
      const { startUtc, endUtc } = getShanghaiDayBoundsUtc(targetDate);
      const count = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        geoRepository.countSlotDailySyndicateUsage(tx, ctx.tenantId, targetSlotId, startUtc, endUtc),
      );
      const limit = GEO_CHANNEL_DAILY_SOFT_LIMITS[channel];
      return {
        todayPublishedCount: count,
        dailySoftLimit: limit,
        overDailyLimit: count >= limit,
      };
    },

    /** 933 7 大渠道效果矩阵（已发、草稿、AI 引用命中篇数/命中率、944 归因线索数） */
    async getChannelMetrics(ctx: TenantContext, query: { readonly storeId?: StoreId; readonly windowDays: 7 | 30 | 90 }) {
      const since = new Date(Date.now() - query.windowDays * 24 * 60 * 60_000);
      const storeId = ctx.role === 'tenant_owner' ? query.storeId : ctx.storeId;
      if (ctx.role !== 'tenant_owner' && !storeId) throw AppError.forbidden('缺少门店范围');
      const scoped = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        geoRepository.channelMetrics(tx, ctx.tenantId, since, storeId),
      );
      // 按 944 线索归因查询关联到具体 contentId 的线索数（禁口令渠道准确为 0，绝不编造）
      const leadsByObjectId = new Map<string, number>();
      if (deps.leadAttributionQuery) {
        const summary = await deps.leadAttributionQuery.queryAttributionSummary(ctx, {
          storeId: ctx.role === 'tenant_owner' ? query.storeId : ctx.storeId,
          dateFromIso: since.toISOString(),
          attributionModel: 'FIRST_TOUCH',
          groupBy: 'sourceObject',
          sourceChannels: ['GEO_CONTENT'],
        });
        for (const g of summary.groups) {
          if (g.groupKey) leadsByObjectId.set(g.groupKey, g.totalCount);
        }
      }

      const displayChannels = GEO_SYNDICATE_CHANNELS.filter((c) => c !== 'MANUAL_PACK');
      return displayChannels.map((channel) => {
        const { publishedCount, draftCount, citedCount, ids } = scoped.find((r) => r.channel === channel)
          ?? { publishedCount: 0, draftCount: 0, citedCount: 0, ids: [] };
        const citationRatePct = publishedCount > 0 ? Math.round((citedCount / publishedCount) * 100) : 0;
        const leadsCount = ids.reduce((sum, id) => sum + (leadsByObjectId.get(id) ?? 0), 0);
        return {
          channel,
          channelLabel: GEO_SYNDICATE_CHANNEL_LABELS[channel],
          publishedCount,
          draftCount,
          citedCount,
          citationRatePct,
          leadsCount,
        };
      });
    },
  };
}
