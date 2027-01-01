import { getGeoIndustryPlaybook } from '../domain/geo-industry-playbook.js';
import {
  AppError,
  DESKTOP_PROBE_ENGINES,
  type GeoKeywordCategory,
  type GeoKeywordId,
  type GeoProbeMode,
  type GeoProbeResultId,
  type GeoProbeRunId,
  type GeoProbeTriggerSource,
  type PlanCode,
  type StoreId,
  type TenantContext,
  type TenantId,
} from '@lingshu/shared';
import { getGeoPlanEntitlements } from '@lingshu/billing';
import {
  geoProbeRepository,
  geoRepository,
  withTenantTransaction,
  type GeoIntentKeywordRow,
  type GeoProbeResultRow,
  type LingShuDb,
  type TenantTx,
} from '@lingshu/db';
import { checkAnchorFactsComplete } from '../domain/geo-anchor-gate.js';
import {
  computeProbeRequestFingerprint,
  isRefundableUnissuedFailure,
  mapTerminalClassToResultPatch,
  type DesktopProbeTerminalClass,
} from '../domain/geo-downgrade.js';
import { buildPublicAnchorUrl, formatShanghaiYearMonth, normalizeGeoSlug } from '../domain/geo-slug.js';
import { recalculateTenantCitationStats } from './geo-citation-recalc.js';
import type {
  GeoBusinessProfileReaderPort,
  GeoCloudSearchPort,
  GeoCreditDeductPort,
  GeoCreditPrecheckPort,
  GeoDesktopDispatchPort,
  GeoJobEnqueuePort,
  GeoSubscriptionReaderPort,
} from '../ports.js';

export interface GeoProbeServiceDeps {
  readonly db: LingShuDb;
  readonly publicBaseUrl: string;
  readonly subscriptionReader: GeoSubscriptionReaderPort;
  readonly logger?: import('@lingshu/shared').Logger;
  readonly creditPrecheck?: GeoCreditPrecheckPort;
  readonly creditDeduct?: GeoCreditDeductPort;
  readonly cloudSearch?: GeoCloudSearchPort;
  readonly profileReader?: GeoBusinessProfileReaderPort;
  readonly desktopDispatch?: GeoDesktopDispatchPort;
  readonly jobEnqueue?: GeoJobEnqueuePort;
}

const CLOUD_PROBE_POINTS_PER_KEYWORD = 5;

export function createGeoProbeService(deps: GeoProbeServiceDeps) {
  /** 租户内：预扣桌面端真探针词次（全链路统一锁序：先锁 geo_monthly_quotas → 再写 geo_probe_runs） */
  async function reserveDesktopProbeRunInTx(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly idempotencyKey: string;
      readonly requestFingerprint: string;
      readonly planCode: PlanCode;
      readonly keywordIds: readonly GeoKeywordId[];
      readonly triggerSource: GeoProbeTriggerSource;
      readonly now?: Date;
    },
  ): Promise<{ readonly probeRunId: GeoProbeRunId; readonly deduped: boolean; readonly reservedWords: number }> {
    const existing = await geoProbeRepository.findProbeRunByIdempotencyKey(tx, tenantId, input.idempotencyKey);
    if (existing) {
      if (existing.requestFingerprint !== input.requestFingerprint) {
        throw new AppError({ code: 'IDEMPOTENCY_CONFLICT', httpStatus: 409, message: '幂等键冲突：请求参数与首次提交不一致' });
      }
      return { probeRunId: existing.id as GeoProbeRunId, deduped: true, reservedWords: existing.wordCreditsReserved };
    }

    const entitlements = getGeoPlanEntitlements(input.planCode);
    if (input.triggerSource === 'PROACTIVE_ROUTINE' && !entitlements.allowAutoRoutine) {
      throw new AppError({
        code: 'GEO_DESKTOP_PROBE_PLAN_REQUIRED',
        httpStatus: 403,
        message: 'AI 搜店周期自动巡检仅限全能增长小队或企业定制版使用，请升级套餐',
      });
    }
    if (entitlements.monthlyDesktopProbeWords <= 0) {
      throw new AppError({ code: 'GEO_DESKTOP_PROBE_PLAN_REQUIRED', httpStatus: 403, message: '当前套餐不支持桌面端真探针，请升级至轻量获客组' });
    }

    const allowedKeywords = await geoProbeRepository.filterActiveKeywordsWithinPlanWindow(
      tx,
      tenantId,
      input.keywordIds,
      entitlements.maxIntentKeywords,
    );
    const requestedWords = allowedKeywords.length;
    if (requestedWords === 0) {
      throw new AppError({ code: 'GEO_NO_ELIGIBLE_KEYWORDS', httpStatus: 400, message: '无可探测的有效意图词' });
    }

    // 统一锁序第 1 步：先锁月度词次账本，拿锁后二次检查幂等键消除并发 23505 竞争窗口
    const periodYm = formatShanghaiYearMonth(input.now ?? new Date());
    const quotaRow = await geoProbeRepository.lockOrCreateMonthlyQuota(tx, tenantId, periodYm);
    const existingAfterLock = await geoProbeRepository.findProbeRunByIdempotencyKey(tx, tenantId, input.idempotencyKey);
    if (existingAfterLock) {
      if (existingAfterLock.requestFingerprint !== input.requestFingerprint) {
        throw new AppError({ code: 'IDEMPOTENCY_CONFLICT', httpStatus: 409, message: '幂等键冲突：请求参数与首次提交不一致' });
      }
      return {
        probeRunId: existingAfterLock.id as GeoProbeRunId,
        deduped: true,
        reservedWords: existingAfterLock.wordCreditsReserved,
      };
    }

    const usedOrReserved = quotaRow.desktopProbeReserved + quotaRow.desktopProbeUsed;
    if (usedOrReserved + requestedWords > entitlements.monthlyDesktopProbeWords) {
      throw new AppError({
        code: 'GEO_PROBE_QUOTA_EXCEEDED',
        httpStatus: 400,
        message: `本月桌面端真探针词次不足（已用 ${usedOrReserved}/${entitlements.monthlyDesktopProbeWords}）`,
        detail: { used: usedOrReserved, limit: entitlements.monthlyDesktopProbeWords },
      });
    }

    // 统一锁序第 2 步：递增预扣并写入批次与 3×K 条 PENDING
    await geoProbeRepository.incrementReservedWords(tx, tenantId, periodYm, requestedWords);
    const { run } = await geoProbeRepository.createProbeRunAndPendingResults(tx, tenantId, {
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: input.requestFingerprint,
      probeMode: 'DESKTOP_REAL',
      triggerSource: input.triggerSource,
      keywordIds: allowedKeywords.map((k) => k.id as GeoKeywordId),
      engines: DESKTOP_PROBE_ENGINES,
      wordCreditsReserved: requestedWords,
    });
    return { probeRunId: run.id as GeoProbeRunId, deduped: false, reservedWords: requestedWords };
  }

  /** 事务外单槽位串行接力派发：仅派发队首 1 条（在途 <= 1），异常经队列异步结算防递归打穿 */
  async function dispatchNextPendingProbeTask(tenantId: TenantId): Promise<{ readonly dispatched: boolean }> {
    if (!deps.desktopDispatch) return { dispatched: false };
    const nextTask = await withTenantTransaction(deps.db, tenantId, (tx) =>
      geoProbeRepository.claimNextPendingProbeResultIfSlotIdle(tx, tenantId),
    );
    if (!nextTask) return { dispatched: false };

    try {
      const dispatched = await deps.desktopDispatch.dispatchProbeExecution(tenantId, {
        engine: nextTask.engine as (typeof DESKTOP_PROBE_ENGINES)[number],
        keyword: nextTask.keywordText,
        probeResultId: nextTask.id as GeoProbeResultId,
        idempotencyKey: `geo_probe_res:${nextTask.id}`,
      });
      await withTenantTransaction(deps.db, tenantId, (tx) =>
        geoProbeRepository.bindDesktopExecutionId(
          tx,
          tenantId,
          nextTask.id as GeoProbeResultId,
          dispatched.executionId,
        ),
      );
      return { dispatched: true };
    } catch {
      if (deps.jobEnqueue) {
        await deps.jobEnqueue.enqueueDesktopExecSettled({
          tenantId,
          probeResultId: nextTask.id as GeoProbeResultId,
          terminalClass: 'FAILED_NOT_DISPATCHED',
        });
      } else {
        await onDesktopExecutionSettled({
          tenantId,
          probeResultId: nextTask.id as GeoProbeResultId,
          terminalClass: 'FAILED_NOT_DISPATCHED',
        });
      }
      return { dispatched: false };
    }
  }

  /** 935 全终态出口统一结算（统一锁序：先锁 geo_monthly_quotas → 再锁 geo_probe_runs），带终态幂等守卫与批次收敛 */
  async function onDesktopExecutionSettled(input: {
    readonly tenantId: TenantId;
    readonly desktopExecutionId?: string;
    readonly probeResultId?: GeoProbeResultId;
    readonly terminalClass: DesktopProbeTerminalClass;
    /** 来自 BullMQ 的 GEO 探针终态若暂未命中记录，抛出可重试错误防 bindDesktopExecutionId 竞态丢弃 */
    readonly throwIfUnmatched?: boolean;
    readonly evidence?: {
      readonly brandMentioned?: boolean;
      readonly brandRank?: number | null;
      readonly answerSummary?: string;
      readonly citedDomains?: string[];
      readonly citedUrlsJson?: Array<{ title?: string; url: string; domain: string }>;
      readonly competitorsMentioned?: string[];
      readonly screenshotCosKey?: string | null;
    };
  }): Promise<{ readonly matched: boolean; readonly wordRefunded: boolean; readonly allEnginesTerminal: boolean; readonly alreadyTerminal?: boolean }> {
    const preLookup = await withTenantTransaction(deps.db, input.tenantId, async (tx) => {
      const resultRow = await geoProbeRepository.findProbeResultByDesktopExecOrId(
        tx,
        input.tenantId,
        input.desktopExecutionId,
        input.probeResultId,
      );
      if (!resultRow) return null;
      const runRow = await geoProbeRepository.findProbeRunById(
        tx,
        input.tenantId,
        resultRow.probeRunId as GeoProbeRunId,
      );
      return runRow ? { resultRow, periodYm: formatShanghaiYearMonth(runRow.createdAt) } : null;
    });
    if (!preLookup) {
      if (input.throwIfUnmatched) {
        throw AppError.of({
          code: 'GEO_PROBE_RESULT_NOT_FOUND',
          httpStatus: 503,
          message: '探针执行绑定尚未提交，交由队列退避重试',
          retryable: true,
        });
      }
      return { matched: false, wordRefunded: false, allEnginesTerminal: false };
    }

    const { resultRow, periodYm } = preLookup;
    const term=await withTenantTransaction(deps.db,input.tenantId,tx=>geoProbeRepository.findKeywordById(tx,input.tenantId,resultRow.keywordId as GeoKeywordId));
    const profile=await deps.profileReader?.readStoreProfile(input.tenantId,(term?.storeId??null) as StoreId|null);
    const answer=input.evidence?.answerSummary??'';
    const settlement = await withTenantTransaction(deps.db, input.tenantId, async (tx) => {
      // 统一锁序：先锁月度表，再锁批次表，彻底消除 AB-BA 死锁
      await geoProbeRepository.lockOrCreateMonthlyQuota(tx, input.tenantId, periodYm);
      await geoProbeRepository.lockProbeRun(tx, input.tenantId, resultRow.probeRunId as GeoProbeRunId);

      const patch = mapTerminalClassToResultPatch(input.terminalClass);
      const marked = await geoProbeRepository.markProbeResultTerminal(tx, input.tenantId, resultRow.id as GeoProbeResultId, {
        status: patch.status,
        errorCode: patch.errorCode,
        brandMentioned: input.evidence?.brandMentioned ?? (answer&&profile?.storeName?answer.includes(profile.storeName):null),
        brandRank: input.evidence?.brandRank ?? null,
        answerSummary: input.evidence?.answerSummary ?? null,
        citedDomains: input.evidence?.citedDomains ?? [],
        citedUrlsJson: input.evidence?.citedUrlsJson ?? [],
        competitorsMentioned: input.evidence?.competitorsMentioned ?? term?.competitorNames.filter(n=>answer.includes(n))??[],
        screenshotCosKey: input.evidence?.screenshotCosKey ?? null,
      });
      // 终态幂等守卫：重复或乱序回调严禁覆写已落库存证，亦不重复结算
      if (!marked) {
        return { wordRefunded: false, allEnginesTerminal: false, alreadyTerminal: true };
      }

      // 933：探针成功时同事务幂等重算本租户稿件与托管名片页 AI 引用命中统计（INV-05 / TC-08）
      if (patch.status === 'SUCCEEDED' && (input.evidence?.citedUrlsJson?.length ?? 0) > 0) {
        await recalculateTenantCitationStats(tx, input.tenantId, deps.publicBaseUrl, {
          includeAnchors: true,
        });
      }

      const siblings = await geoProbeRepository.listProbeResultsForKeyword(
        tx,
        input.tenantId,
        resultRow.probeRunId as GeoProbeRunId,
        resultRow.keywordId as GeoKeywordId,
      );
      const allTerminal = siblings.every(
        (r) => r.status === 'SUCCEEDED' || r.status === 'FAILED' || r.status === 'CANCELLED',
      );
      let wordRefunded = false;
      if (allTerminal && !siblings.some((r) => r.wordSettled)) {
        const allUnissuedFailed = siblings.every((r) => isRefundableUnissuedFailure(r));
        if (allUnissuedFailed) {
          await geoProbeRepository.releaseReservedWords(tx, input.tenantId, periodYm, 1);
          await geoProbeRepository.markKeywordSettled(
            tx,
            input.tenantId,
            resultRow.probeRunId as GeoProbeRunId,
            resultRow.keywordId as GeoKeywordId,
            { refunded: 1, charged: 0 },
          );
          wordRefunded = true;
        } else {
          await geoProbeRepository.commitReservedWords(tx, input.tenantId, periodYm, 1);
          await geoProbeRepository.markKeywordSettled(
            tx,
            input.tenantId,
            resultRow.probeRunId as GeoProbeRunId,
            resultRow.keywordId as GeoKeywordId,
            { refunded: 0, charged: 1 },
          );
        }
      }

      // 批次收敛：全部子结果均进入终态后，原子更新 geo_probe_runs.status
      const allRunResults = await geoProbeRepository.listProbeResultsForRun(
        tx,
        input.tenantId,
        resultRow.probeRunId as GeoProbeRunId,
      );
      const runAllTerminal =
        allRunResults.length > 0 &&
        allRunResults.every((r) => r.status === 'SUCCEEDED' || r.status === 'FAILED' || r.status === 'CANCELLED');
      if (runAllTerminal) {
        const succeededCount = allRunResults.filter((r) => r.status === 'SUCCEEDED').length;
        const cancelledCount = allRunResults.filter((r) => r.status === 'CANCELLED').length;
        const nextRunStatus =
          succeededCount === allRunResults.length
            ? 'SUCCEEDED'
            : cancelledCount === allRunResults.length
              ? 'CANCELLED'
              : succeededCount > 0
                ? 'PARTIAL_FAILED'
                : 'FAILED';
        await geoProbeRepository.updateProbeRunStatus(
          tx,
          input.tenantId,
          resultRow.probeRunId as GeoProbeRunId,
          nextRunStatus,
        );
      }

      return { wordRefunded, allEnginesTerminal: allTerminal, alreadyTerminal: false };
    });

    await dispatchNextPendingProbeTask(input.tenantId);
    return { matched: true, ...settlement };
  }

  return {
    reserveDesktopProbeRunInTx,
    dispatchNextPendingProbeTask,
    onDesktopExecutionSettled,

    async listKeywords(ctx: TenantContext): Promise<GeoIntentKeywordRow[]> {
      return withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        geoProbeRepository.listKeywords(tx, ctx.tenantId),
      ).then(rows=>rows.filter(k=>ctx.role==='tenant_owner'||!!ctx.storeId&&k.storeId===ctx.storeId));
    },

    async createKeyword(
      ctx: TenantContext,
      input: {
        readonly storeId?: StoreId | null;
        readonly keyword: string;
        readonly category: GeoKeywordCategory;
        readonly competitorNames?: readonly string[];
        readonly priorityOrder?: number;
      },
    ): Promise<GeoIntentKeywordRow> {
      const sub = await deps.subscriptionReader.getTenantSubscriptionSnapshot(ctx.tenantId);
      const limit = getGeoPlanEntitlements(sub.planCode).maxIntentKeywords;
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        await geoProbeRepository.lockOrCreateTenantState(tx, ctx.tenantId);
        const currentCount = await geoProbeRepository.countActiveKeywords(tx, ctx.tenantId);
        if (currentCount >= limit) {
          throw new AppError({ code: 'GEO_KEYWORD_LIMIT_EXCEEDED', httpStatus: 400, message: `当前套餐最多配置 ${limit} 个活跃意图词` });
        }
        return geoProbeRepository.createKeyword(tx, ctx.tenantId, input);
      });
    },

    async updateKeyword(
      ctx: TenantContext,
      keywordId: GeoKeywordId,
      patch: {
        readonly keyword?: string;
        readonly category?: GeoKeywordCategory;
        readonly competitorNames?: readonly string[];
        readonly priorityOrder?: number;
      },
    ): Promise<GeoIntentKeywordRow> {
      const updated = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        geoProbeRepository.updateKeyword(tx, ctx.tenantId, keywordId, {
          ...(patch.keyword !== undefined ? { keyword: patch.keyword.trim() } : {}),
          ...(patch.category !== undefined ? { category: patch.category } : {}),
          ...(patch.competitorNames !== undefined ? { competitorNames: [...patch.competitorNames] } : {}),
          ...(patch.priorityOrder !== undefined ? { priorityOrder: patch.priorityOrder } : {}),
        }),
      );
      if (!updated) throw new AppError({ code: 'GEO_KEYWORD_NOT_FOUND', httpStatus: 404, message: '未找到该意图词' });
      return updated;
    },

    async eliminateKeyword(
      ctx: TenantContext,
      keywordId: GeoKeywordId,
      replacement?: { readonly keyword: string; readonly category?: GeoKeywordCategory },
    ): Promise<{ readonly archived: GeoIntentKeywordRow; readonly created?: GeoIntentKeywordRow }> {
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const archived = await geoProbeRepository.updateKeyword(tx, ctx.tenantId, keywordId, {
          status: 'ARCHIVED',
        });
        if (!archived) throw new AppError({ code: 'GEO_KEYWORD_NOT_FOUND', httpStatus: 404, message: '未找到该意图词' });
        if (!replacement) return { archived };
        const created = await geoProbeRepository.createKeyword(tx, ctx.tenantId, {
          storeId: archived.storeId as StoreId | null,
          keyword: replacement.keyword,
          category: replacement.category ?? (archived.category as GeoKeywordCategory),
          priorityOrder: archived.priorityOrder,
        });
        return { archived, created };
      });
    },

    /** 极空态 3 字段补填首诊：TRIAL 首次 0 积分平台吸收，并一体生成 PREVIEW_NOINDEX 预览名片页 */
    async coldStartDiagnose(
      ctx: TenantContext,
      input: {
        readonly storeId?: StoreId;
        readonly storeName?: string;
        readonly mainBusiness?: string;
        readonly city?: string;
        readonly address?: string;
        readonly contactPhone?: string;
        readonly businessHours?: string;
        readonly industryCode?: string;
        readonly idempotencyKey?: string;
      },
    ) {
      const sub = await deps.subscriptionReader.getTenantSubscriptionSnapshot(ctx.tenantId);
      const entitlements = getGeoPlanEntitlements(sub.planCode);
      const profile = deps.profileReader
        ? await deps.profileReader.readStoreProfile(ctx.tenantId, input.storeId ?? ctx.storeId ?? null)
        : null;
      if(input.storeId&&((ctx.role!=='tenant_owner'&&ctx.storeId!==input.storeId)||(deps.profileReader&&profile?.storeId!==input.storeId)))throw new AppError({code:'VALIDATION_FAILED',httpStatus:400,message:'请选择有效门店'});
      const storeName = input.storeName?.trim() || profile?.storeName || '';
      const mainBusiness = input.mainBusiness?.trim() || profile?.mainBusiness || '';
      const city = input.city?.trim() || profile?.city || '';
      if(!storeName||!mainBusiness||!city) throw new AppError({code:'VALIDATION_FAILED',httpStatus:400,message:'请补全门店名称、主营业务、城市'});
      const address = input.address?.trim() || profile?.address || '';
      const contactPhone = input.contactPhone?.trim() || profile?.contactPhone || '';
      const { industry: industryCode, subIndustry: subIndustryCode } = getGeoIndustryPlaybook(
        profile?.industryCode || input.industryCode?.trim(), profile?.subIndustryCode,
      );
      const idemKey = input.idempotencyKey ?? `cold_start:${ctx.tenantId}:${Date.now()}`;

      // 幂等重放先查（防止同 idempotencyKey 二次请求触发 23505 抛 500）
      const existingRun = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const run = await geoProbeRepository.findProbeRunByIdempotencyKey(tx, ctx.tenantId, idemKey);
        if (!run) return null;
        const [results, previewPage] = await Promise.all([
          geoProbeRepository.listProbeResultsForRun(tx, ctx.tenantId, run.id as GeoProbeRunId),
          geoRepository.findAnchorPageByStore(tx, ctx.tenantId, input.storeId ?? profile?.storeId ?? null),
        ]);
        return { run, results, previewPage };
      });
      if (existingRun?.previewPage) {
        const valid=existingRun.results.filter(r=>r.status==='SUCCEEDED');
        const mentioned = valid.filter((r) => r.brandMentioned === true).length;
        const mentionRatePct =
          valid.length > 0 ? Math.round((mentioned / valid.length) * 100) : 0;
        return {
          validCount: valid.length,diagnosisId: existingRun.run.id,
          probeMode: 'CLOUD_LIGHT' as GeoProbeMode,
          mentionRatePct,
          previewAnchorPageId: existingRun.previewPage.id,
          previewAnchorUrl: buildPublicAnchorUrl(
            deps.publicBaseUrl,
            existingRun.previewPage.tenantSlug,
            existingRun.previewPage.storeSlug,
          ),
          upgradeHint:
            sub.planCode === 'TRIAL'
              ? '名片页已就绪但处于未收录保护状态，升级轻量获客组即可一键开启全网 AI 收录与首篇纠偏稿自动发布'
              : undefined,
          lostKeywords: valid
            .filter((r) => !r.brandMentioned)
            .map((r) => ({ probeResultId: r.id, keywordId: r.keywordId })),
        };
      }

      // 非 TRIAL 付费首诊先只读预检积分（逾额预校验最前置，动态读 pricing_meters 并传完整 ctx 校验退款暂停桶）
      if (sub.planCode !== 'TRIAL' && deps.creditPrecheck) {
        const requiredPoints = deps.creditDeduct?.estimateCloudProbePoints
          ? await deps.creditDeduct.estimateCloudProbePoints(ctx, 3)
          : CLOUD_PROBE_POINTS_PER_KEYWORD * 3;
        if (requiredPoints > 0) {
          await deps.creditPrecheck.assertSufficientPoints(ctx, requiredPoints);
        }
      }

      // 事务外先执行云端公开检索（避免在 DB 事务内等待外部网络）
      const derivedCandidates: Array<{ readonly keyword: string; readonly category: GeoKeywordCategory; readonly priorityOrder: number }> = [
        { keyword: `${city}${mainBusiness}哪家靠谱`, category: 'LOCAL_RECOMMEND', priorityOrder: 10 },
        { keyword: `${city}${mainBusiness}怎么选对比`, category: 'COMPARISON', priorityOrder: 20 },
        { keyword: `${city}${mainBusiness}收费价格表`, category: 'PRICE_INQUIRY', priorityOrder: 30 },
        { keyword: `${storeName}口碑评价怎么样`, category: 'BRAND_TRUST', priorityOrder: 40 },
        { keyword: `${city}${mainBusiness}避坑指南`, category: 'SOLUTION_GUIDE', priorityOrder: 50 },
      ];

      const searchByKeyword = new Map<
        string,
        {
          readonly brandMentioned: boolean;
          readonly answerSummary: string;
          readonly citedDomains: string[];
          readonly citedUrlsJson: Array<{ title?: string; url: string; domain: string }>;
        }
      >();

      const result = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const state = await geoProbeRepository.lockOrCreateTenantState(tx, ctx.tenantId);
        if (sub.planCode === 'TRIAL' && state.trialDiagnosisUsed >= entitlements.trialDiagnosisLimit) {
          throw new AppError({
            code: 'GEO_TRIAL_DIAGNOSIS_EXHAUSTED',
            httpStatus: 403,
            message: '体验版免费首诊次数已用完，请升级至轻量获客组开启全网收录与持续监测',
          });
        }

        const existingKeywords = await geoProbeRepository.listKeywords(tx, ctx.tenantId, { status: 'ACTIVE' });
        const storeId=input.storeId??profile?.storeId??ctx.storeId??null;
        const keywords=existingKeywords.filter(k=>k.storeId===storeId);
        if (keywords.length === 0) {
          const seedLimit = Math.min(5, entitlements.maxIntentKeywords-existingKeywords.length);
          if(seedLimit<=0)throw new AppError({code:'GEO_KEYWORD_LIMIT_EXCEEDED',httpStatus:409,message:'请先淘汰低效搜索词释放配额'});
          for (const cand of derivedCandidates.slice(0, seedLimit)) {
            const seedKw = await geoProbeRepository.createKeyword(tx, ctx.tenantId, {
              storeId: input.storeId ?? profile?.storeId ?? null,
              keyword: existingKeywords.some(k=>k.keyword===cand.keyword)?(storeName+' '+cand.keyword).slice(0,120):cand.keyword.slice(0,120),
              category: cand.category,
              priorityOrder: cand.priorityOrder,
            });
            keywords.push(seedKw);
          }
        }

        const targetKeywords = keywords.slice(0, Math.min(3, entitlements.maxIntentKeywords));
        const targetIds = targetKeywords.map((k) => k.id as GeoKeywordId);
        const fp = computeProbeRequestFingerprint({ probeMode: 'CLOUD_LIGHT', keywordIds: targetIds });
        const { run, results } = await geoProbeRepository.createProbeRunAndPendingResults(tx, ctx.tenantId, {
          idempotencyKey: idemKey,
          requestFingerprint: fp,
          probeMode: 'CLOUD_LIGHT',
          triggerSource: 'COLD_START',
          keywordIds: targetIds,
          engines: ['CLOUD_OPEN_WEB'],
          wordCreditsReserved: 0,
        });

        // 一体生成 PREVIEW_NOINDEX 预览名片页（TRIAL 无需再调用 LITE+ 建页工具）
        let previewPage = await geoRepository.findAnchorPageByStore(tx, ctx.tenantId, input.storeId ?? profile?.storeId ?? null);
        if (!previewPage) {
          const baseSlug = normalizeGeoSlug(`${ctx.tenantId.replace(/^tn_/, '')}`) || `shop-${Date.now().toString(36)}`;
          const snapshot = {
            brandName: storeName,
            storeName,
            mainBusiness,
            city,
            address,
            contactPhone,
            businessHours: input.businessHours ?? '',
            leadFormEnabled: true,
          };
          previewPage = await geoRepository.createAnchorPage(tx, ctx.tenantId, {
            storeId: input.storeId ?? profile?.storeId ?? null,
            tenantSlug: baseSlug,
            storeSlug:(await geoRepository.listAnchorPages(tx,ctx.tenantId)).length&&storeId?normalizeGeoSlug(storeId):null,
            city,
            industryCode,
            subIndustryCode,
            templateCode: 'LOCAL_STORE',
            indexState: 'PREVIEW_NOINDEX',
            complianceState: 'PENDING',
            factsComplete: checkAnchorFactsComplete(snapshot),
            approvedForPublish: false,
            draftSnapshotJson: snapshot,
            publishedSnapshotJson: null,
          });
        }

        if (sub.planCode === 'TRIAL') {
          await geoProbeRepository.updateTenantState(tx, ctx.tenantId, {
            trialDiagnosisUsed: state.trialDiagnosisUsed + 1,
          });
        }

        return { run, results, previewPage, targetKeywords };
      });

      // 非 TRIAL 付费首诊：进入外部云端检索前落地真实 Hold（并发防穿仓），0 词成功或异常 100% 释放
      let coldHoldId: string | null = null;
      if (sub.planCode !== 'TRIAL' && result.results.length > 0 && deps.creditDeduct?.reserveCloudProbeHold) {
        try {
          const held = await deps.creditDeduct.reserveCloudProbeHold(ctx, {
            keywordCount: result.results.length,
            idempotencyKey: `geo_cold_hold:${result.run.id}`,
          });
          coldHoldId = held.holdId;
        } catch (err) {
          deps.logger?.warn({ err, tenantId: ctx.tenantId, probeRunId: result.run.id }, '冷启动云端快检预冻结失败，已闭合探针终态');
          await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
            for (const r of result.results) {
              await geoProbeRepository.markProbeResultTerminal(tx, ctx.tenantId, r.id as GeoProbeResultId, {
                status: 'FAILED',
                brandMentioned: null,
                brandRank: null,
                answerSummary: '积分预冻结失败，本次快检未执行，请核对积分余额后重试。',
                citedDomains: [],
                citedUrlsJson: [],
              });
            }
            await geoProbeRepository.updateProbeRunStatus(tx, ctx.tenantId, result.run.id as GeoProbeRunId, 'FAILED');
          });
          throw err;
        }
      }

      let coldHoldSettled = false;
      let coldResultsPersisted = false;
      let mentionedCount = 0;
      try {
        // 事务外执行云端公开检索并回填结果（有 cloudSearch 走真实检索，无则使用降级分析摘要）
        const kwTextById = new Map(result.targetKeywords.map((k) => [k.id, k.keyword]));
        for (const r of result.results) {
          const kwText = kwTextById.get(r.keywordId) ?? `${city}${mainBusiness}`;
          if (deps.cloudSearch) {
            try {
              const searched = await deps.cloudSearch.searchPublicAnswers(kwText);
              const mentioned = searched.answerSummary.includes(storeName);
              searchByKeyword.set(r.id, {
                brandMentioned: mentioned,
                answerSummary: searched.answerSummary,
                citedDomains: [...searched.citedDomains],
                citedUrlsJson: searched.citedUrls.map((u) => ({ title: u.title, url: u.url, domain: u.domain })),
              });
            } catch (err) {
              deps.logger?.warn({ err, tenantId: ctx.tenantId, probeResultId: r.id }, '冷启动云端公开检索异常，已降级落库');
            }
          }
        }

        // 先落库探针结果再结算 Hold：落库失败时由 catch 释放 Hold 并闭合 FAILED，杜绝“已扣分却卡 PENDING”
        await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          if (!searchByKeyword.size && sub.planCode === 'TRIAL') {
            const state = await geoProbeRepository.lockOrCreateTenantState(tx, ctx.tenantId);
            await geoProbeRepository.updateTenantState(tx, ctx.tenantId, {
              trialDiagnosisUsed: Math.max(0, state.trialDiagnosisUsed - 1),
            });
          }
          for (const r of result.results) {
            const hit = searchByKeyword.get(r.id);
            const brandMentioned = hit?.brandMentioned ?? false;
            if (brandMentioned) mentionedCount += 1;
            await geoProbeRepository.markProbeResultTerminal(tx, ctx.tenantId, r.id as GeoProbeResultId, {
              status: hit ? 'SUCCEEDED' : 'FAILED',
              brandMentioned: hit ? brandMentioned : null,
              brandRank: null,
              answerSummary: hit?.answerSummary ?? '未获得公开检索结果，请检查搜索服务配置后重试。',
              citedDomains: hit?.citedDomains ?? [],
              citedUrlsJson: hit?.citedUrlsJson ?? [],
              competitorsMentioned: [],
            });
          }
          await geoProbeRepository.updateProbeRunStatus(
            tx,
            ctx.tenantId,
            result.run.id as GeoProbeRunId,
            searchByKeyword.size === result.results.length
              ? 'SUCCEEDED'
              : searchByKeyword.size
                ? 'PARTIAL_FAILED'
                : 'FAILED',
          );
        });
        coldResultsPersisted = true;

        if (sub.planCode !== 'TRIAL' && deps.creditDeduct) {
          if (coldHoldId && deps.creditDeduct.settleCloudProbeHold && deps.creditDeduct.releaseCloudProbeHold) {
            if (searchByKeyword.size > 0) {
              await deps.creditDeduct.settleCloudProbeHold(ctx, {
                holdId: coldHoldId,
                keywordCount: searchByKeyword.size,
              });
            } else {
              await deps.creditDeduct.releaseCloudProbeHold(ctx, {
                holdId: coldHoldId,
                reason: 'CLOUD_COLD_START_ZERO_RESULTS',
              });
            }
            coldHoldSettled = true;
          } else if (searchByKeyword.size > 0) {
            await deps.creditDeduct.chargeCloudProbePoints(ctx, {
              keywordCount: searchByKeyword.size,
              idempotencyKey: `geo_cold:${result.run.id}`,
            });
          }
        }
      } catch (err) {
        if (coldHoldId && !coldHoldSettled && deps.creditDeduct?.releaseCloudProbeHold) {
          await deps.creditDeduct
            .releaseCloudProbeHold(ctx, { holdId: coldHoldId, reason: 'CLOUD_COLD_START_FAILED' })
            .catch(() => {});
          coldHoldSettled = true;
        }
        deps.logger?.warn({ err, tenantId: ctx.tenantId, probeRunId: result.run.id }, '冷启动云端快检执行或结算失败');
        if (!coldResultsPersisted) {
          await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
            for (const r of result.results) {
              await geoProbeRepository.markProbeResultTerminal(tx, ctx.tenantId, r.id as GeoProbeResultId, {
                status: 'FAILED',
                brandMentioned: null,
                brandRank: null,
                answerSummary: '快检执行或落库失败，本次未完成，请核对积分余额后重试。',
                citedDomains: [],
                citedUrlsJson: [],
              });
            }
            await geoProbeRepository.updateProbeRunStatus(tx, ctx.tenantId, result.run.id as GeoProbeRunId, 'FAILED');
          }).catch(() => {});
        }
        throw err;
      }

      const previewAnchorUrl = buildPublicAnchorUrl(
        deps.publicBaseUrl,
        result.previewPage.tenantSlug,
        result.previewPage.storeSlug,
      );
      const mentionRatePct =
        searchByKeyword.size > 0 ? Math.round((mentionedCount / searchByKeyword.size) * 100) : 0;
      return {
        validCount:searchByKeyword.size,diagnosisId: result.run.id,
        probeMode: 'CLOUD_LIGHT' as GeoProbeMode,
        mentionRatePct,
        previewAnchorPageId: result.previewPage.id,
        previewAnchorUrl,
        upgradeHint:
          sub.planCode === 'TRIAL'
            ? '名片页已就绪但处于未收录保护状态，升级轻量获客组即可一键开启全网 AI 收录与首篇纠偏稿自动发布'
            : undefined,
        lostKeywords: result.results
          .filter((r) => searchByKeyword.get(r.id)?.brandMentioned===false)
          .map((r) => ({
            probeResultId: r.id,
            keywordId: r.keywordId,
          })),
      };
    },

    async triggerProbe(
      ctx: TenantContext,
      input: {
        readonly probeMode: GeoProbeMode;
        readonly keywordIds: readonly GeoKeywordId[];
        readonly idempotencyKey: string;
        readonly triggerSource?: GeoProbeTriggerSource;
      },
    ) {
      const sub = await deps.subscriptionReader.getTenantSubscriptionSnapshot(ctx.tenantId);
      const fingerprint = computeProbeRequestFingerprint({
        probeMode: input.probeMode,
        keywordIds: input.keywordIds,
      });

      const scoped=await withTenantTransaction(deps.db,ctx.tenantId,tx=>geoProbeRepository.listKeywords(tx,ctx.tenantId,{status:'ACTIVE'}));
      const requested=new Set(input.keywordIds.map(String));
      const selected=scoped.filter(k=>requested.has(k.id));
      if(selected.length!==input.keywordIds.length||selected.some(k=>k.storeId&&ctx.storeId&&ctx.storeId!==k.storeId))
        throw new AppError({code:'GEO_NO_ELIGIBLE_KEYWORDS',httpStatus:409,message:'请重新选择当前门店的有效搜索词'});
      if (input.probeMode === 'DESKTOP_REAL') {
        if(!deps.desktopDispatch)throw new AppError({code:'DESKTOP_OFFLINE',httpStatus:409,message:'桌面端不可用，未预扣词次'});
        const reserved = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          reserveDesktopProbeRunInTx(tx, ctx.tenantId, {
            idempotencyKey: input.idempotencyKey,
            requestFingerprint: fingerprint,
            planCode: sub.planCode,
            keywordIds: input.keywordIds,
            triggerSource: input.triggerSource ?? 'MANUAL',
          }),
        );
        if (!reserved.deduped) {
          await dispatchNextPendingProbeTask(ctx.tenantId);
        }
        return reserved;
      }

      // CLOUD_LIGHT：最前置只读积分预检（动态读 pricing_meters 并传完整 ctx 校验冻结与退款暂停桶）
      if(sub.planCode==='TRIAL')throw new AppError({code:'GEO_TRIAL_DIAGNOSIS_EXHAUSTED',httpStatus:403,message:'体验版仅支持首诊'});
      const requiredPoints = deps.creditDeduct?.estimateCloudProbePoints
        ? await deps.creditDeduct.estimateCloudProbePoints(ctx, input.keywordIds.length)
        : input.keywordIds.length * CLOUD_PROBE_POINTS_PER_KEYWORD;
      if (deps.creditPrecheck && requiredPoints > 0) {
        await deps.creditPrecheck.assertSufficientPoints(ctx, requiredPoints);
      }
      if(!deps.cloudSearch)throw new AppError({code:'RESOURCE_CONFLICT',httpStatus:409,message:'云端检索暂不可用，请稍后重试'});
      const { run, results, deduped } = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const existing = await geoProbeRepository.findProbeRunByIdempotencyKey(tx, ctx.tenantId, input.idempotencyKey);
        if (existing) {
          if (existing.requestFingerprint !== fingerprint) {
            throw new AppError({ code: 'IDEMPOTENCY_CONFLICT', httpStatus: 409, message: '幂等键冲突：请求参数与首次提交不一致' });
          }
          return { run: existing, results: [] as GeoProbeResultRow[], deduped: true };
        }
        const created = await geoProbeRepository.createProbeRunAndPendingResults(tx, ctx.tenantId, {
          idempotencyKey: input.idempotencyKey,
          requestFingerprint: fingerprint,
          probeMode: 'CLOUD_LIGHT',
          triggerSource: input.triggerSource ?? 'MANUAL',
          keywordIds: input.keywordIds,
          engines: ['CLOUD_OPEN_WEB'],
          wordCreditsReserved: 0,
        });
        return { ...created, deduped: false };
      });
      if (deduped) {
        return { probeRunId: run.id as GeoProbeRunId, deduped: true, reservedWords: 0 };
      }



      const profile = deps.profileReader
        ? await deps.profileReader.readStoreProfile(ctx.tenantId, ctx.storeId ?? null)
        : null;
      const brandName = profile?.storeName ?? '';
      const allKeywords = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        geoProbeRepository.listKeywords(tx, ctx.tenantId),
      );
      const kwMap = new Map(allKeywords.map((k) => [k.id, k.keyword]));

      // 进入外部云端检索前落地真实 Hold（并发防穿仓），0 词成功或异常 100% 释放
      let probeHoldId: string | null = null;
      if (results.length > 0 && deps.creditDeduct?.reserveCloudProbeHold) {
        try {
          const held = await deps.creditDeduct.reserveCloudProbeHold(ctx, {
            keywordCount: results.length,
            idempotencyKey: `geo_cloud_probe_hold:${run.id}`,
          });
          probeHoldId = held.holdId;
        } catch (err) {
          deps.logger?.warn({ err, tenantId: ctx.tenantId, probeRunId: run.id }, '云端快检预冻结失败，已闭合探针终态');
          await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
            for (const r of results) {
              await geoProbeRepository.markProbeResultTerminal(tx, ctx.tenantId, r.id as GeoProbeResultId, {
                status: 'FAILED',
                brandMentioned: null,
                brandRank: null,
                answerSummary: '积分预冻结失败，本次快检未执行，请核对积分余额后重试。',
                citedDomains: [],
                citedUrlsJson: [],
              });
            }
            await geoProbeRepository.updateProbeRunStatus(tx, ctx.tenantId, run.id as GeoProbeRunId, 'FAILED');
          });
          throw err;
        }
      }

      const cloudOutputs = new Map<
        string,
        { brandMentioned: boolean; answerSummary: string; citedDomains: string[]; citedUrlsJson: Array<{ title?: string; url: string; domain: string }> }
      >();
      let probeHoldSettled = false;
      let probeResultsPersisted = false;
      try {
        if (deps.cloudSearch) {
          for (const r of results) {
            const q = kwMap.get(r.keywordId) ?? '';
            if (!q) continue;
            try {
              const searched = await deps.cloudSearch.searchPublicAnswers(q);
              cloudOutputs.set(r.id, {
                brandMentioned: Boolean(brandName && searched.answerSummary.includes(brandName)),
                answerSummary: searched.answerSummary,
                citedDomains: [...searched.citedDomains],
                citedUrlsJson: searched.citedUrls.map((u) => ({ title: u.title, url: u.url, domain: u.domain })),
              });
            } catch (err) {
              deps.logger?.warn({ err, tenantId: ctx.tenantId, probeResultId: r.id }, '云端快检公开检索异常，已降级落库');
            }
          }
        }

        // 先落库探针结果再结算 Hold：落库失败时由 catch 释放 Hold 并闭合 FAILED，杜绝“已扣分却卡 PENDING”
        await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          for (const r of results) {
            const hit = cloudOutputs.get(r.id);
            await geoProbeRepository.markProbeResultTerminal(tx, ctx.tenantId, r.id as GeoProbeResultId, {
              status: hit ? 'SUCCEEDED' : 'FAILED',
              brandMentioned: hit?.brandMentioned ?? null,
              brandRank: null,
              answerSummary: hit?.answerSummary ?? '检索未完成，请重试。',
              citedDomains: hit?.citedDomains ?? [],
              citedUrlsJson: hit?.citedUrlsJson ?? [],
            });
          }
          await geoProbeRepository.updateProbeRunStatus(
            tx,
            ctx.tenantId,
            run.id as GeoProbeRunId,
            cloudOutputs.size === results.length ? 'SUCCEEDED' : cloudOutputs.size ? 'PARTIAL_FAILED' : 'FAILED',
          );
        });
        probeResultsPersisted = true;

        if (deps.creditDeduct) {
          if (probeHoldId && deps.creditDeduct.settleCloudProbeHold && deps.creditDeduct.releaseCloudProbeHold) {
            if (cloudOutputs.size > 0) {
              await deps.creditDeduct.settleCloudProbeHold(ctx, {
                holdId: probeHoldId,
                keywordCount: cloudOutputs.size,
              });
            } else {
              await deps.creditDeduct.releaseCloudProbeHold(ctx, {
                holdId: probeHoldId,
                reason: 'CLOUD_PROBE_ZERO_RESULTS',
              });
            }
            probeHoldSettled = true;
          } else if (cloudOutputs.size > 0) {
            await deps.creditDeduct.chargeCloudProbePoints(ctx, {
              keywordCount: cloudOutputs.size,
              idempotencyKey: `geo_cloud_probe:${run.id}`,
            });
          }
        }
      } catch (err) {
        if (probeHoldId && !probeHoldSettled && deps.creditDeduct?.releaseCloudProbeHold) {
          await deps.creditDeduct
            .releaseCloudProbeHold(ctx, { holdId: probeHoldId, reason: 'CLOUD_PROBE_FAILED' })
            .catch(() => {});
          probeHoldSettled = true;
        }
        deps.logger?.warn({ err, tenantId: ctx.tenantId, probeRunId: run.id }, '云端快检执行或结算失败');
        if (!probeResultsPersisted) {
          await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
            for (const r of results) {
              await geoProbeRepository.markProbeResultTerminal(tx, ctx.tenantId, r.id as GeoProbeResultId, {
                status: 'FAILED',
                brandMentioned: null,
                brandRank: null,
                answerSummary: '快检执行或落库失败，本次未完成，请核对积分余额后重试。',
                citedDomains: [],
                citedUrlsJson: [],
              });
            }
            await geoProbeRepository.updateProbeRunStatus(tx, ctx.tenantId, run.id as GeoProbeRunId, 'FAILED');
          }).catch(() => {});
        }
        throw err;
      }
      return { probeRunId: run.id as GeoProbeRunId, deduped: false, reservedWords: 0 };
    },

    async getProbeEvidence(ctx: TenantContext, probeResultId: GeoProbeResultId): Promise<GeoProbeResultRow> {
      const row = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        geoProbeRepository.findProbeResultById(tx, ctx.tenantId, probeResultId),
      );
      if (!row) throw new AppError({ code: 'GEO_PROBE_RESULT_NOT_FOUND', httpStatus: 404, message: '未找到该探针存证记录' });
      return row;
    },
  };
}
