import { GEO_DISCLOSURE } from '../domain/geo-anchor-gate.js';
import {
  AppError,IdFactory,
  GEO_POI_PLATFORMS,
  type GeoComplianceState,
  type GeoKeywordId,
  type GeoPoiAuditId,
  type GeoPoiPlatform,
  type GeoSyndicateChannel,
  type GeoSyndicateContentId,
  type GeoSyndicatePublishMode,
  type StoreId,
  type TenantContext,
  type TenantId,
} from '@lingshu/shared';
import { getGeoPlanEntitlements } from '@lingshu/billing';
import {
  geoProbeRepository,
  geoRepository,
  withTenantTransaction,
  type GeoPoiAuditRow,
  type GeoSyndicateContentRow,
  type LingShuDb,
} from '@lingshu/db';
import type { FileQueryPort } from '../../file/file-query.port.js';
import type { LeadAttributionQueryPort, LeadAttributionRuleSyncPort } from '../../lead/ports.js';
import {
  assertUrlMatchesSyndicateChannel,
  extractCanonicalContentKey,
} from '../domain/geo-citation-matcher.js';
import { formatShanghaiDay, formatShanghaiYearMonth } from '../domain/geo-slug.js';
import type {
  GeoBusinessProfileReaderPort,
  GeoComplianceCheckPort,
  GeoContentRewriterPort,
  GeoCreditPrecheckPort,
  GeoDesktopDispatchPort,
  GeoInfoCardServicePort,
  GeoJobEnqueuePort,
  GeoSubscriptionReaderPort,
} from '../ports.js';
import { recalculateTenantCitationStats } from './geo-citation-recalc.js';
import { createGeoSyndicate933Methods } from './geo-syndicate-933.methods.js';
import {
  ANTI_DIVERSION_GEO_CHANNELS,
  BACKFILL_DELAY_MS,
  RISK_FAILURE_ERROR_CODES,
} from './geo-syndicate-batch.helpers.js';

export interface GeoSyndicateServiceDeps {
  readonly db: LingShuDb;
  readonly publicBaseUrl?: string;
  readonly subscriptionReader: GeoSubscriptionReaderPort;
  /** 强制必填：禁止在缺失 980 合规端口时静默放行 PASS */
  readonly complianceCheck: GeoComplianceCheckPort;
  readonly creditPrecheck?: GeoCreditPrecheckPort;
  readonly desktopDispatch?: GeoDesktopDispatchPort;
  readonly jobEnqueue?: GeoJobEnqueuePort;
  readonly contentRewriter?: GeoContentRewriterPort;
  readonly infoCardService?: GeoInfoCardServicePort;
  readonly profileReader?: GeoBusinessProfileReaderPort;
  readonly fileQueryPort?: FileQueryPort;
  readonly leadAttributionQuery?: LeadAttributionQueryPort;
  readonly leadAttributionRuleSync?: LeadAttributionRuleSyncPort;
}

const SYNDICATE_DRAFT_POINTS = 10;

export function createGeoSyndicateService(deps: GeoSyndicateServiceDeps) {
  const methods933 = createGeoSyndicate933Methods(deps);
  const publicBaseUrl = deps.publicBaseUrl ?? 'https://p.lingshu.ai';

  return {
    ...methods933,
    async listSyndicateContents(ctx: TenantContext): Promise<GeoSyndicateContentRow[]> {
      return withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        geoRepository.listSyndicateContents(tx, ctx.tenantId),
      );
    },

    /** 起草合规寄生稿（TRIAL 首次免费试稿 0 积分；正式版先只读预检积分；强制过 980 合规检查） */
    async generateDraft(
      ctx: TenantContext,
      input: {
        readonly keywordId: GeoKeywordId;
        readonly channel: GeoSyndicateChannel;
        readonly publishMode?: GeoSyndicatePublishMode;
        readonly softAttributionCode?: string;
        readonly idempotencyKey?: string;
      },
    ): Promise<{ readonly content: GeoSyndicateContentRow; readonly compliancePassed: boolean; readonly complianceReasons: readonly string[] }> {
      const sub = await deps.subscriptionReader.getTenantSubscriptionSnapshot(ctx.tenantId);
      const entitlements = getGeoPlanEntitlements(sub.planCode);
      const idemKey = input.idempotencyKey ?? `geo_draft:${ctx.tenantId}:${input.keywordId}:${input.channel}:${Date.now()}`;

      if (sub.planCode !== 'TRIAL' && deps.creditPrecheck) {
        await deps.creditPrecheck.assertSufficientPoints(ctx.tenantId, SYNDICATE_DRAFT_POINTS);
      }

      const existing = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        geoRepository.findSyndicateContentByIdempotencyKey(tx, ctx.tenantId, idemKey),
      );
      if (existing) {
        return { content: existing, compliancePassed: existing.complianceState === 'PASS', complianceReasons: [] };
      }

      const kw = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        geoProbeRepository.findKeywordById(tx, ctx.tenantId, input.keywordId),
      );
      if (!kw) throw new AppError({ code: 'GEO_KEYWORD_NOT_FOUND', httpStatus: 404, message: '未找到目标意图词' });

      const allowSoftCode = !ANTI_DIVERSION_GEO_CHANNELS.has(input.channel);
      const effectiveSoftCode = allowSoftCode ? input.softAttributionCode : undefined;
      const title = `${kw.keyword}：服务选择与咨询指南`;
      const summary = `围绕「${kw.keyword}」整理客观选型维度、服务透明度与实操建议，帮助用户快速决策。`;
      const attributionTail = effectiveSoftCode
        ? `\n\n> 如需获取完整报价清单与门店体验预约，可私信回复口令「${effectiveSoftCode}」。`
        : '';
      const bodyMarkdown = `# ${title}\n\n## 核心评估维度\n\n1. 服务流程与价格透明度\n2. 资质与真实案例核验\n3. 售后保障与响应时效\n\n## 总结建议\n\n建议优先核对官方公开事实页并实地或线上沟通确认方案。${attributionTail}\n\n${GEO_DISCLOSURE}`;

      // 强制过 980 合规检查（透传 channel 激活小红书/抖音反导流硬闸门）
      const complianceRes = await deps.complianceCheck.checkFields(
        ctx,
        { title, summary, bodyMarkdown },
        { channel: input.channel },
      );
      const compliancePassed = complianceRes.passed;
      const complianceReasons = complianceRes.reasons;
      const complianceState: GeoComplianceState = compliancePassed ? 'PASS' : 'REJECTED';
      const publishMode: GeoSyndicatePublishMode =
        input.publishMode ??
        (input.channel === 'WECHAT_MP'
          ? 'WECHAT_MASS_SEND'
          : input.channel === 'MANUAL_PACK'
            ? 'MANUAL_COPY_PACK'
            : 'AUTO_PUBLISH');

      const content = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const state = await geoProbeRepository.lockOrCreateTenantState(tx, ctx.tenantId);
        if (sub.planCode === 'TRIAL' && state.trialDraftUsed >= entitlements.trialDraftLimit) {
          throw new AppError({ code: 'GEO_TRIAL_DRAFT_EXHAUSTED', httpStatus: 403, message: '体验版免费试稿已用完，请升级至轻量获客组' });
        }
        const created = await geoRepository.createSyndicateContent(tx, ctx.tenantId, {
          keywordId: input.keywordId,
          channel: input.channel,
          publishMode,
          title,
          summary,
          bodyMarkdown,
          softAttributionCode: effectiveSoftCode ?? null,
          complianceState,
          publishStatus: compliancePassed ? 'PENDING_APPROVAL' : 'DRAFT',
          idempotencyKey: idemKey,
        });
        if (sub.planCode === 'TRIAL') {
          await geoProbeRepository.updateTenantState(tx, ctx.tenantId, {
            trialDraftUsed: state.trialDraftUsed + 1,
          });
        }
        if (effectiveSoftCode && deps.leadAttributionRuleSync) {
          await deps.leadAttributionRuleSync.upsertSoftAttributionRule(tx, ctx.tenantId, {
            storeId: (kw.storeId as StoreId | null) ?? null,
            sourceChannel: 'GEO_CONTENT',
            sourceObjectId: created.id,
            sourceObjectName: created.title,
            keywordCode: effectiveSoftCode,
            intentTag: kw.keyword,
            actorUserId: ctx.userId,
          });
        }
        return created;
      });

      return { content, compliancePassed, complianceReasons };
    },

    /** 确认发布或公众号系统内一键群发 / 仅存草稿（强制重跑 980 合规检查 + 事务内锁行 CAS 状态守卫防重复群发 + 东八区日限额） */
    async publishSyndicateContent(
      ctx: TenantContext,
      contentId: GeoSyndicateContentId,
      input: {
        readonly publishMode?: GeoSyndicatePublishMode;
        readonly expectedUpdatedAt?:string;
        readonly editedTitle?: string;
        readonly editedBodyMarkdown?: string;
        readonly idempotencyKey?: string;
      },
    ): Promise<{ readonly content: GeoSyndicateContentRow; readonly remainingMassSendQuota: number | null }> {
      const sub = await deps.subscriptionReader.getTenantSubscriptionSnapshot(ctx.tenantId);
      if (!getGeoPlanEntitlements(sub.planCode).allowAutoPublish) {
        throw new AppError({ code: 'GEO_AUTO_PUBLISH_PLAN_REQUIRED', httpStatus: 403, message: '体验版不支持自动发布，请升级至轻量获客组' });
      }

      const preRead = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        geoRepository.findSyndicateContentById(tx, ctx.tenantId, contentId),
      );
      if (!preRead) throw new AppError({ code: 'GEO_CONTENT_NOT_FOUND', httpStatus: 404, message: '未找到该稿件' });

      const finalTitle = input.editedTitle?.trim() || preRead.title;
      const edited=input.editedBodyMarkdown?.trim()||preRead.bodyMarkdown;
      const finalBody=edited.includes(GEO_DISCLOSURE)?edited:edited+'\n\n'+GEO_DISCLOSURE;
      const finalMode = (input.publishMode ?? preRead.publishMode) as GeoSyndicatePublishMode;

      const modes=preRead.channel==='MANUAL_PACK'?['MANUAL_COPY_PACK']:preRead.channel==='WECHAT_MP'?['WECHAT_DRAFT_ONLY','WECHAT_MASS_SEND']:['AUTO_PUBLISH'];
      if(!modes.includes(finalMode))throw new AppError({code:'VALIDATION_FAILED',httpStatus:400,message:'渠道与发布方式不匹配'});
      if(finalMode!=='MANUAL_COPY_PACK'&&!deps.desktopDispatch)throw new AppError({code:'DESKTOP_OFFLINE',httpStatus:409,message:'桌面端不可用，请连接后重试'});
      // 编辑后或每次发布前强制过 980 合规检查
      if (input.editedTitle || input.editedBodyMarkdown) {
        const res = await deps.complianceCheck.checkFields(ctx, { title: finalTitle, bodyMarkdown: finalBody });
        if (!res.passed) {
          throw new AppError({ code: 'GEO_CONTENT_COMPLIANCE_BLOCKED', httpStatus: 400, message: `修改后稿件未通过合规检查：${res.reasons.join('；')}` });
        }
      } else if (preRead.complianceState !== 'PASS') {
        throw new AppError({ code: 'GEO_CONTENT_COMPLIANCE_BLOCKED', httpStatus: 400, message: '稿件尚未通过合规检查，禁止发布' });
      }

      const executionId=IdFactory.agentLedgerEntry();
      const targetStatus: GeoSyndicateContentRow['publishStatus'] =
        finalMode === 'MANUAL_COPY_PACK' ? 'APPROVED' : 'DISPATCHING';
      // 东八区当日 00:00（Asia/Shanghai）统计公众号当日群发次数，消除 UTC 零点错位
      const ymd = formatShanghaiDay(new Date());
      const shanghaiDayStart = new Date(
        `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}T00:00:00+08:00`,
      );

      // 第 1 步：事务内悲观锁 + 状态机前置守卫 CAS 切为 DISPATCHING/PUBLISHED，彻底杜绝并发重复群发
      const { claimed, todayMassSendCount } = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        // 同一租户不同稿件也必须串行检查当日群发额度。
        if(finalMode==='WECHAT_MASS_SEND'){
          await geoProbeRepository.lockOrCreateTenantState(tx,ctx.tenantId);
          if(await geoRepository.countTodayWechatMassSend(tx,ctx.tenantId,shanghaiDayStart)>=1)
            throw new AppError({code:'RESOURCE_CONFLICT',httpStatus:409,message:'今天已群发，请改为保存至草稿箱'});
        }
        const locked = await geoRepository.lockSyndicateContentById(tx, ctx.tenantId, contentId);
        if(locked&&input.expectedUpdatedAt&&locked.updatedAt.toISOString()!==input.expectedUpdatedAt)
          throw new AppError({code:'RESOURCE_CONFLICT',httpStatus:409,message:'稿件已变更，请重新核对'});
        if (!locked) throw new AppError({ code: 'GEO_CONTENT_NOT_FOUND', httpStatus: 404, message: '未找到该稿件' });
        if (
          locked.publishStatus === 'DISPATCHING' ||
          locked.publishStatus === 'PUBLISHED' ||
          locked.publishStatus === 'DRAFT_SAVED'
        ) {
          throw new AppError({
            code: 'RESOURCE_CONFLICT',
            httpStatus: 409,
            message: '该稿件已在发布中或已完成发布，禁止重复提交',
          });
        }
        const row = (await geoRepository.updateSyndicateContent(tx, ctx.tenantId, contentId, {
          title: finalTitle,
          bodyMarkdown: finalBody,
          publishMode: finalMode,
          complianceState: 'PASS',
          desktopExecutionId:finalMode==='MANUAL_COPY_PACK'?null:executionId,
          publishStatus: targetStatus,
        }))!;
        const cnt = await geoRepository.countTodayWechatMassSend(tx, ctx.tenantId, shanghaiDayStart);
        return { claimed: row, todayMassSendCount: cnt };
      });

      // 第 2 步：事务外派发 935 桌面端执行；若派发异常则原子回滚为 FAILED 防卡死
      let updated = claimed;
      if (
        deps.desktopDispatch &&
        (claimed.channel === 'ZHIHU' || claimed.channel === 'BAIJIAHAO' || claimed.channel === 'WECHAT_MP') &&
        finalMode !== 'MANUAL_COPY_PACK'
      ) {
        try {
          await deps.desktopDispatch.dispatchSyndicatePublish(ctx.tenantId, {
            executionId,
            contentId,
            channel: claimed.channel,
            publishMode: finalMode,
            title: finalTitle,
            bodyMarkdown: finalBody,
            idempotencyKey: input.idempotencyKey ?? `geo_pub:${contentId}:${finalMode}`,
          });

        } catch (err) {
          await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            geoRepository.updateSyndicateContent(tx, ctx.tenantId, contentId, {
              publishStatus: 'FAILED',
            }),
          );
          throw err;
        }
      }

      const remainingMassSendQuota =
        claimed.channel === 'WECHAT_MP' ? Math.max(0, 1 - todayMassSendCount) : null;
      return { content: updated, remainingMassSendQuota };
    },

    async submitBacklink(
      ctx: TenantContext,
      contentId: GeoSyndicateContentId,
      publishedUrl: string,
    ): Promise<GeoSyndicateContentRow> {
      const updated = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const item = await geoRepository.lockSyndicateContentById(tx, ctx.tenantId, contentId);
        if (!item) return null;
        if (
          item.complianceState !== 'PASS' ||
          !['APPROVED', 'PUBLISHED', 'DRAFT_SAVED', 'NEED_HUMAN'].includes(item.publishStatus)
        ) {
          throw new AppError({ code: 'RESOURCE_CONFLICT', httpStatus: 409, message: '请先审核稿件再回填' });
        }
        // 933：强校验 URL 域名归属目标渠道并提取平台级等价内容键（TC-08）
        const canonicalKey = assertUrlMatchesSyndicateChannel(
          item.channel as GeoSyndicateChannel,
          publishedUrl,
        );
        const row = await geoRepository.updateSyndicateContent(tx, ctx.tenantId, contentId, {
          publishedUrl,
          canonicalContentKey: canonicalKey,
          publishStatus: 'PUBLISHED',
        });
        if (row) {
          await recalculateTenantCitationStats(tx, ctx.tenantId, publicBaseUrl, {
            canonicalKeysFilter: [canonicalKey],
            includeAnchors: false,
          });
          return geoRepository.findSyndicateContentById(tx, ctx.tenantId, contentId);
        }
        return row;
      });
      if (!updated) throw new AppError({ code: 'GEO_CONTENT_NOT_FOUND', httpStatus: 404, message: '未找到该稿件' });
      return updated;
    },

    async onSyndicateExecutionSettled(
      tenantId: TenantId,
      desktopExecutionId: string,
      outcome: {
        readonly succeeded: boolean;
        readonly publishedUrl?: string | null;
        readonly draftSaved?: boolean;
        readonly errorCode?: string;
      },
    ): Promise<boolean> {
      const settled = await withTenantTransaction(deps.db, tenantId, async (tx) => {
        const content = await geoRepository.findSyndicateContentByDesktopExecutionId(
          tx,
          tenantId,
          desktopExecutionId,
        );
        if (!content) return { matched: false, needsBackfill: false, contentId: null as GeoSyndicateContentId | null };
        // 933：同时放行 DISPATCHING 与 NEED_HUMAN 终态回执
        if (content.publishStatus !== 'DISPATCHING' && content.publishStatus !== 'NEED_HUMAN') {
          return { matched: true, needsBackfill: false, contentId: null as GeoSyndicateContentId | null };
        }

        const nextStatus = outcome.succeeded
          ? outcome.draftSaved
            ? 'DRAFT_SAVED'
            : 'PUBLISHED'
          : 'FAILED';
        const finalUrl = outcome.publishedUrl ?? content.publishedUrl;
        const canonicalKey = finalUrl ? extractCanonicalContentKey(finalUrl) : content.canonicalContentKey;
        const nextRiskFailures = outcome.succeeded
          ? 0
          : RISK_FAILURE_ERROR_CODES.has(outcome.errorCode ?? '')
            ? content.consecutiveRiskFailures + 1
            : content.consecutiveRiskFailures;

        await geoRepository.updateSyndicateContent(tx, tenantId, content.id as GeoSyndicateContentId, {
          publishStatus: nextStatus,
          publishedUrl: finalUrl,
          canonicalContentKey: canonicalKey,
          consecutiveRiskFailures: nextRiskFailures,
        });

        if (nextStatus === 'PUBLISHED' && canonicalKey) {
          await recalculateTenantCitationStats(tx, tenantId, publicBaseUrl, {
            canonicalKeysFilter: [canonicalKey],
            includeAnchors: false,
          });
        }

        const needsBackfill =
          nextStatus === 'PUBLISHED' &&
          !finalUrl &&
          (content.channel === 'XIAOHONGSHU' || content.channel === 'DOUYIN_IMAGETEXT');
        return {
          matched: true,
          needsBackfill,
          contentId: content.id as GeoSyndicateContentId,
        };
      });

      // 933：小红书/抖音已发布但审核中未出直链，自动入队第 1 档 15min 二次回查（TC-07）
      if (settled.needsBackfill && settled.contentId) {
        await deps.jobEnqueue?.enqueueBackfillUrl?.({
          tenantId,
          contentId: settled.contentId,
          attempt: 1,
          delayMs: BACKFILL_DELAY_MS[1],
          idempotencyKey: `geo_backfill:${settled.contentId}:attempt_1`,
        });
      }
      return settled.matched;
    },

    // ── 本地 4 平台 POI 核查 ──────────────────────────────────────────────────────

    async listPoiAudits(ctx: TenantContext, storeId?: StoreId): Promise<GeoPoiAuditRow[]> {
      return withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        geoRepository.listPoiAudits(tx, ctx.tenantId, storeId),
      );
    },

    async runPoiAudits(
      ctx: TenantContext,
      input: { readonly storeId: StoreId; readonly storeName: string; readonly address?: string; readonly platforms?: readonly GeoPoiPlatform[] },
    ): Promise<GeoPoiAuditRow[]> {
      const sub = await deps.subscriptionReader.getTenantSubscriptionSnapshot(ctx.tenantId);
      if (getGeoPlanEntitlements(sub.planCode).poiAuditScope === 'NONE') {
        throw new AppError({ code: 'GEO_POI_AUDIT_PLAN_REQUIRED', httpStatus: 403, message: '体验版不支持 POI 一致性体检，请升级至轻量获客组' });
      }
      const platforms = input.platforms ?? GEO_POI_PLATFORMS;
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const rows: GeoPoiAuditRow[] = [];
        for (const platform of platforms) {
          const row = await geoRepository.upsertPoiAudit(tx, ctx.tenantId, {
            storeId: input.storeId,
            platform,
            // 尚未取得平台观测值，不能仅凭官方地址判定冲突。
            auditStatus: 'NOT_FOUND',
            diffItemsJson: input.address
              ? [{ field: '门店地址与营业时间', expected: `${input.storeName} · ${input.address}`, observed: '待商家核对平台展示信息' }]
              : [],
            fixCopyPack: `【官方标准信息】门店名称：${input.storeName}${input.address ? `；详细地址：${input.address}` : ''}`,
          });
          rows.push(row);
        }
        return rows;
      });
    },

    async resolvePoiAudit(ctx: TenantContext, auditId: GeoPoiAuditId): Promise<GeoPoiAuditRow> {
      const row = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        geoRepository.resolvePoiAudit(tx, ctx.tenantId, auditId),
      );
      if (!row) throw new AppError({ code: 'GEO_POI_AUDIT_NOT_FOUND', httpStatus: 404, message: '未找到该 POI 核查记录' });
      return row;
    },

    // ── 顶部战报与 944 归因 ROI 聚合 ──────────────────────────────────────────────

    async getOverview(ctx: TenantContext, query: {storeId?: StoreId; days?: string; model?: 'FIRST_TOUCH' | 'LAST_TOUCH'} = {}) {
      const storeId = ctx.role === 'tenant_owner' ? query.storeId : ctx.storeId;
      const dateFromIso = new Date(Date.now() - Number(query.days ?? 30) * 86400000).toISOString();
      const sub = await deps.subscriptionReader.getTenantSubscriptionSnapshot(ctx.tenantId);
      const entitlements = getGeoPlanEntitlements(sub.planCode);
      const periodYm = formatShanghaiYearMonth(new Date());

      const { state, quota, keywords, anchorPages, recentResults } = await withTenantTransaction(
        deps.db,
        ctx.tenantId,
        async (tx) => {
          const [st, qt, kws, pages, results] = await Promise.all([
            geoProbeRepository.findTenantState(tx, ctx.tenantId),
            geoProbeRepository.findMonthlyQuota(tx, ctx.tenantId, periodYm),
            geoProbeRepository.listKeywords(tx, ctx.tenantId, { status: 'ACTIVE' }),
            geoRepository.listAnchorPages(tx, ctx.tenantId),
            geoProbeRepository.listRecentProbeResults(tx, ctx.tenantId, 100),
          ]);
          return { state: st, quota: qt, keywords: kws, anchorPages: pages, recentResults: results };
        },
      );

      const scopedKeywords = keywords.filter(k => !storeId || k.storeId === storeId);
      const ids = new Set(scopedKeywords.map(k => k.id));
      const scopedResults = recentResults.filter(r => ids.has(r.keywordId));
      const succeeded = scopedResults.filter(r => r.status === 'SUCCEEDED' && r.createdAt.toISOString() >= dateFromIso);
      const mentioned = succeeded.filter((r) => r.brandMentioned === true).length;
      const mentionRatePct = succeeded.length > 0 ? Math.round((mentioned / succeeded.length) * 100) : 0;
      const crawlerHits30d = anchorPages.filter(p => !storeId || p.storeId === storeId).reduce((sum, p) => sum + p.crawlerHits30d, 0);

      let geoLeadsCount = 0;
      let geoWonDealAmountCents: number | null = null;
      let keywordRoiRows: ReadonlyArray<{ readonly groupKey: string; readonly totalCount: number; readonly qualifiedCount: number; readonly wonCount: number; readonly totalDealAmountCents: number }> = [];

      if (deps.leadAttributionQuery) {
        const summary = await deps.leadAttributionQuery.queryAttributionSummary(ctx, {
          storeId, dateFromIso,
          attributionModel: entitlements.allowFullRoiFunnel ? query.model ?? 'FIRST_TOUCH' : 'FIRST_TOUCH',
          groupBy: 'intentTag',
          sourceChannels: entitlements.allowFullRoiFunnel ? ['GEO_PAGE', 'GEO_CONTENT'] : ['GEO_PAGE'],
        });
        geoLeadsCount = summary.totals.totalCount;
        if (entitlements.allowFullRoiFunnel) {
          geoWonDealAmountCents = summary.totals.totalDealAmountCents;
          keywordRoiRows = summary.groups.map((g) => ({
            groupKey: g.groupKey,
            totalCount: g.totalCount,
            qualifiedCount: g.qualifiedCount,
            wonCount: g.wonCount,
            totalDealAmountCents: g.totalDealAmountCents,
          }));
        }
      }

      return {
        planCode: sub.planCode,
        subscriptionStatus: sub.status,
        mentionRatePct,
        activeKeywordCount: keywords.length,
        maxIntentKeywords: entitlements.maxIntentKeywords,
        monthlyProbeUsed: (quota?.desktopProbeUsed ?? 0) + (quota?.desktopProbeReserved ?? 0),
        monthlyProbeLimit: entitlements.monthlyDesktopProbeWords,
        indexedAnchorCount: anchorPages.filter((p) => p.indexState === 'INDEXABLE').length,
        maxIndexedStores: entitlements.maxIndexedStores,
        crawlerHits30d,
        geoLeadsCount,
        geoWonDealAmountCents,
        allowFullRoiFunnel: entitlements.allowFullRoiFunnel,
        keywordRoiRows,
        recentProbes: scopedResults.map(({id, keywordId, engine, status, brandRank, brandMentioned, createdAt}) =>
          ({id, keywordId, engine, status, brandRank, brandMentioned, createdAt})),
        downgradeGraceDeadlineAt: state?.downgradeGraceDeadlineAt?.toISOString() ?? null,
      };
    },
  };
}
