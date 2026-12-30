import { createHash } from 'node:crypto';
import { getWecomPlanEntitlements } from '@lingshu/billing';
import {
  storeRepository,
  subscriptionRepository,
  wecomNurtureSyncRepository,
  wecomSessionRepository,
  withTenantTransaction,
  type LingShuDb,
  type WecomFeedbackInsightRow,
} from '@lingshu/db';
import type { RedisHandle } from '@lingshu/redis';
import {
  AppError,
  assertPermission,
  RedisKeys,
  type Logger,
  type StoreId,
  type TenantContext,
  type WecomFeedbackInsightId,
  type WecomFeedbackKind,
  type WecomFeedbackStatus,
  type WecomFeedbackTarget,
} from '@lingshu/shared';
import type { MeteringService } from '../../catalog-pricing/metering.service.js';
import type { CreditQueryPort } from '../../credit/credit-query.port.js';
import type { LeadNurtureQueryPort } from '../../lead/lead-nurture-query.port.js';
import type { WecomComplianceGuardPort } from './wecom-compliance.helper.js';
import type { WecomKbFeedbackPort, WecomModelPort } from '../ports.js';
import { assertWecomNurtureCreditOrThrow, maskSensitiveText } from './wecom-credit-precheck.helper.js';
import { assertWecomStoreScope } from './wecom-nurture-dispatch.helper.js';

const REFRESH_COOLDOWN_SEC = 30 * 60;

export interface WecomFeedbackServiceDeps {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly creditQuery: CreditQueryPort;
  readonly meteringService: MeteringService;
  readonly modelPort: WecomModelPort;
  readonly complianceGuard: WecomComplianceGuardPort;
  readonly leadNurtureQuery: LeadNurtureQueryPort;
  readonly kbFeedbackPort?: WecomKbFeedbackPort;
  readonly geoAnchor?: {
    appendFaqDraft(
      ctx: TenantContext,
      input: { readonly storeId: StoreId; readonly question: string; readonly answer: string; readonly idempotencyKey: string },
    ): Promise<{ readonly id: string }>;
  };
  readonly viralRadar?: {
    createObjectionTopicDraft(
      ctx: TenantContext,
      input: { readonly storeId: StoreId; readonly title: string; readonly objectionSummary: string; readonly idempotencyKey: string },
    ): Promise<{ readonly id: string }>;
  };
  readonly logger: Logger;
}

/** 928 私域高频未答盲区与 LOST 抗拒点聚类复盘及幂等一键反哺服务（FR-07 / FR-08 / BR-09） */
export function createWecomFeedbackService(deps: WecomFeedbackServiceDeps) {
  async function resolvePlanScope(ctx: TenantContext) {
    const sub = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      subscriptionRepository.findByTenant(tx, ctx.tenantId),
    );
    return getWecomPlanEntitlements(sub?.planCode ?? 'TRIAL').feedbackInsightScope;
  }

  async function resolvePrimaryActiveStoreIdOrThrow(ctx: TenantContext): Promise<StoreId> {
    if (ctx.storeId) return ctx.storeId;
    const stores = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      storeRepository.listActiveByTenant(tx, ctx.tenantId),
    );
    if (!stores[0]) {
      throw AppError.validation({ storeId: ['请先选择归属门店后再执行反哺'] });
    }
    return stores[0].id as StoreId;
  }

  async function listInsights(
    ctx: TenantContext,
    filter: { readonly windowDays?: 7 | 30; readonly status?: WecomFeedbackStatus; readonly kind?: WecomFeedbackKind },
  ): Promise<{ readonly scope: 'TOP3_READONLY' | 'FULL_WITH_FEEDBACK'; readonly items: WecomFeedbackInsightRow[] }> {
    assertPermission(ctx, 'lead.view');
    const scope = await resolvePlanScope(ctx);
    if (scope === 'SANDBOX') {
      throw AppError.of({ code: 'WECOM_PLAN_REQUIRED', httpStatus: 403, message: '体验版不支持真实私域复盘，请升级套餐。', action: 'UPGRADE_PLAN' });
    }
    const windowDays = filter.windowDays ?? 7;
    const windowSince = new Date(Date.now() - windowDays * 24 * 3600 * 1000);
    const storeIds = ctx.role !== 'tenant_owner' && ctx.storeId ? [ctx.storeId] : undefined;
    const items = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      if (scope === 'TOP3_READONLY') {
        // R4-P1-8：LITE 套餐做「常规 Top 3 + 待审侧边栏候选（上限 50）」两路并集去重，防止 hitCount=1 被挤出
        const [topRegular, pendingSidebar] = await Promise.all([
          wecomNurtureSyncRepository.listFeedbackInsights(tx, ctx.tenantId, {
            windowSince,
            status: filter.status,
            kind: filter.kind,
            storeIds,
            includePendingSidebarCandidates: false,
            limit: 3,
          }),
          !filter.kind || filter.kind === 'SIDEBAR_QA_CANDIDATE'
            ? !filter.status || filter.status === 'PENDING'
              ? wecomNurtureSyncRepository.listPendingSidebarCandidates(tx, ctx.tenantId, { storeIds, limit: 50 })
              : []
            : [],
        ]);
        const seen = new Set<string>();
        const merged: WecomFeedbackInsightRow[] = [];
        for (const row of [...pendingSidebar, ...topRegular]) {
          if (seen.has(row.id)) continue;
          seen.add(row.id);
          merged.push(row);
        }
        return merged;
      }
      return wecomNurtureSyncRepository.listFeedbackInsights(tx, ctx.tenantId, {
        windowSince,
        status: filter.status,
        kind: filter.kind,
        storeIds,
        includePendingSidebarCandidates: true,
        limit: 50,
      });
    });
    return { scope, items };
  }

  async function getInsightById(ctx: TenantContext, insightId: WecomFeedbackInsightId): Promise<WecomFeedbackInsightRow> {
    assertPermission(ctx, 'lead.view');
    const scope = await resolvePlanScope(ctx);
    if (scope === 'SANDBOX') {
      throw AppError.of({ code: 'WECOM_PLAN_REQUIRED', httpStatus: 403, message: '请升级套餐后查看私域复盘洞察。', action: 'UPGRADE_PLAN' });
    }
    const row = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      wecomNurtureSyncRepository.findFeedbackInsightById(tx, ctx.tenantId, insightId),
    );
    if (!row) throw AppError.notFound('未找到该私域洞察记录');
    assertWecomStoreScope(ctx, row.storeId, '无权查看其他门店的私域复盘洞察');
    return row;
  }

  async function refreshInsights(
    ctx: TenantContext,
    opts?: { readonly skipCooldown?: boolean; readonly idempotencyKey?: string },
  ): Promise<WecomFeedbackInsightRow[]> {
    assertPermission(ctx, 'content.generate');
    const scope = await resolvePlanScope(ctx);
    if (scope !== 'FULL_WITH_FEEDBACK') {
      throw AppError.of({
        code: 'WECOM_PLAN_REQUIRED',
        httpStatus: 403,
        message: '手动全量聚类复盘需全能增长小队及以上套餐，请升级后使用。',
        action: 'UPGRADE_PLAN',
      });
    }

    if (!opts?.skipCooldown) {
      const cdKey = RedisKeys.wecomFeedbackRefreshCooldown(ctx.tenantId);
      const setOk = await deps.redis.set(cdKey, '1', 'EX', REFRESH_COOLDOWN_SEC, 'NX');
      if (!setOk) {
        throw AppError.conflict('近 30 分钟内已执行过盲区聚类分析，请稍后再试');
      }
    }

    // 最前置余额 >= 0 且 ACTIVE 预检（INV-03）
    await assertWecomNurtureCreditOrThrow(deps.creditQuery, ctx, 3);

    const now = new Date();
    const windowStartAt = new Date(now.getTime() - 7 * 24 * 3600 * 1000);
    const [lostLeads, handoffSessions] = await Promise.all([
      deps.leadNurtureQuery.listLostObjectionsForFeedback(ctx, { since: windowStartAt, limit: 150 }),
      withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        wecomSessionRepository.list(tx, ctx.tenantId, { filter: 'PENDING_HUMAN', page: 1, pageSize: 50 }),
      ),
    ]);

    const samples: Array<{ readonly kind: WecomFeedbackKind; readonly text: string; readonly storeId: StoreId | null }> = [];
    for (const s of handoffSessions.items) {
      const raw = [s.muteReason, s.lastMessagePreview].filter(Boolean).join('：');
      if (raw.trim()) samples.push({ kind: 'KF_BLIND_SPOT', text: maskSensitiveText(raw), storeId: s.storeId });
    }
    for (const l of lostLeads) {
      const raw = [l.lostReason, l.closeNote].filter(Boolean).join('：');
      if (raw.trim()) samples.push({ kind: 'LOST_OBJECTION', text: maskSensitiveText(raw), storeId: l.storeId });
    }
    if (samples.length === 0) return [];

    const hold = await deps.meteringService.estimateAndHold(ctx, {
      meterKey: 'wecom.feedback_cluster',
      estimatedUsage: { mode: 'FLAT_UNIT', quantity: 3 },
      idempotencyKey: opts?.idempotencyKey ?? `wfbk_cluster:${ctx.tenantId}:${Math.floor(now.getTime() / 60_000)}`,
      allowOverdraft: false,
    });

    try {
      let clusters: Array<{
        readonly kind: WecomFeedbackKind;
        readonly title: string;
        readonly hitCount: number;
        readonly sampleQuotes: readonly string[];
        readonly suggestedTarget: WecomFeedbackTarget;
        readonly suggestedTitle: string;
        readonly suggestedContent: string;
      }>;
      let actualPoints = 1;
      let costCnyMicros = 8_000;
      const breakdown: Array<{
        readonly invocationId: string;
        readonly modelKey: string;
        readonly capabilityFamily: string;
        readonly points: number;
        readonly costCnyMicros: number;
      }> = [];

      if (deps.modelPort.clusterFeedbackInsights) {
        const res = await deps.modelPort.clusterFeedbackInsights(ctx, {
          samples,
          maxOutputTokens: 600,
          billingContext: {
            mode: 'AGGREGATE_TO_PARENT',
            parentBizKey: `wecom_feedback:${ctx.tenantId}`,
            parentHoldId: hold.holdId,
          },
        });
        clusters = [...res.clusters];
        actualPoints = Math.max(1, res.usage.points);
        costCnyMicros = res.usage.costCnyMicros;
        breakdown.push(res.usage);
      } else {
        // 确定性聚类兜底（脱敏聚合）
        const byKind = new Map<WecomFeedbackKind, typeof samples>();
        for (const s of samples) {
          const arr = byKind.get(s.kind) ?? [];
          arr.push(s);
          byKind.set(s.kind, arr);
        }
        clusters = [...byKind.entries()].map(([kind, list]) => ({
          kind,
          title: kind === 'KF_BLIND_SPOT' ? '高频未答转人工咨询盲区' : '高频流失价格与信任抗拒点',
          hitCount: list.length,
          sampleQuotes: list.slice(0, 3).map((x) => maskSensitiveText(x.text).slice(0, 120)),
          suggestedTarget: kind === 'KF_BLIND_SPOT' ? 'KB_QA' : 'VIRAL_TOPIC_DRAFT',
          suggestedTitle: kind === 'KF_BLIND_SPOT' ? '常见服务细则与收费透明说明' : '为什么透明报价更省心：避坑指南',
          suggestedContent: list.slice(0, 3).map((x) => maskSensitiveText(x.text)).join('；'),
        }));
      }

      await deps.meteringService.settleAggregatedCommit(ctx, {
        holdId: hold.holdId,
        actualPoints,
        costCnyMicros,
        capOverdraftAtLimit: true,
        breakdown,
      });

      const windowEndAt = new Date(Math.floor(now.getTime() / (3600 * 1000)) * 3600 * 1000);
      return withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        wecomNurtureSyncRepository.upsertFeedbackInsightsBatch(
          tx,
          ctx.tenantId,
          clusters.map((c) => ({
            storeId: samples.find((s) => s.kind === c.kind)?.storeId ?? ctx.storeId ?? null,
            kind: c.kind,
            clusterFingerprint: createHash('sha256').update(`${c.kind}:${c.title}`).digest('hex').slice(0, 24),
            windowStartAt,
            windowEndAt,
            title: maskSensitiveText(c.title).slice(0, 120),
            hitCount: Math.max(1, c.hitCount),
            maskedSampleQuotes: c.sampleQuotes.map((q) => maskSensitiveText(q).slice(0, 200)),
            suggestedTarget: c.suggestedTarget,
            suggestedTitle: maskSensitiveText(c.suggestedTitle).slice(0, 120),
            suggestedContent: maskSensitiveText(c.suggestedContent).slice(0, 1800),
          })),
        ),
      );
    } catch (err) {
      await deps.meteringService.releaseHold(ctx, { holdId: hold.holdId, failureReason: 'feedback_cluster_failed' }).catch(() => undefined);
      throw err;
    }
  }

  /** 一键反哺（居中确认弹窗提交，幂等防重 + 980 合规硬闸 + 严禁直写上游表） */
  async function applyInsightFeedback(
    ctx: TenantContext,
    insightId: WecomFeedbackInsightId,
    input: {
      readonly target: WecomFeedbackTarget;
      readonly title: string;
      readonly content: string;
      readonly storeId?: StoreId;
      readonly idempotencyKey: string;
    },
  ): Promise<{ readonly reused: boolean; readonly targetRefId: string; readonly deepLink: string }> {
    const scope = await resolvePlanScope(ctx);
    if (scope !== 'FULL_WITH_FEEDBACK') {
      throw AppError.of({
        code: 'WECOM_PLAN_REQUIRED',
        httpStatus: 403,
        message: '一键反哺写入需全能增长小队及以上套餐，请升级后使用。',
        action: 'UPGRADE_PLAN',
      });
    }
    assertPermission(ctx, input.target === 'KB_QA' ? 'kb.manage' : 'content.generate');

    const insight = await getInsightById(ctx, insightId);
    assertWecomStoreScope(ctx, insight.storeId, '无权操作其他门店的私域复盘洞察');
    if (input.storeId) {
      assertWecomStoreScope(ctx, input.storeId, '无权将复盘洞察反哺至其他门店');
    }
    const scopedStoreId = ctx.role !== 'tenant_owner' && ctx.storeId ? ctx.storeId : input.storeId;
    const existing = insight.appliedTargetsJson[input.target];
    if (existing) {
      return { reused: true, targetRefId: existing.targetRefId, deepLink: existing.deepLink };
    }

    const comp = await deps.complianceGuard.checkFields(ctx, {
      text: `${input.title}\n${input.content}`,
      channel: 'WECHAT_PRIVATE',
      scene: 'private_assist',
      aiDisclosureIncluded: true,
    });
    if (comp.decision === 'BLOCK') {
      throw AppError.complianceBlocked('反哺内容包含违禁词，请修改后再确认。');
    }

    let ref: { targetRefId: string; deepLink: string };
    if (input.target === 'KB_QA') {
      if (!deps.kbFeedbackPort) {
        throw AppError.of({ code: 'SYS_INTERNAL_ERROR', httpStatus: 503, message: '知识库反哺服务暂未装配' });
      }
      const doc = await deps.kbFeedbackPort.submitQaBatch(ctx, {
        storeId: scopedStoreId ?? insight.storeId ?? undefined,
        items: [{ question: input.title.trim(), answer: input.content.trim() }],
        sourceChannel: 'wecom_feedback',
      });
      ref = { targetRefId: doc.id, deepLink: `/knowledge?docId=${doc.id}` };
    } else if (input.target === 'GEO_FAQ_DRAFT') {
      const targetStoreId = scopedStoreId ?? insight.storeId ?? (await resolvePrimaryActiveStoreIdOrThrow(ctx));
      if (!deps.geoAnchor) {
        throw AppError.of({ code: 'SYS_INTERNAL_ERROR', httpStatus: 503, message: '品牌名片页反哺服务暂未装配' });
      }
      const page = await deps.geoAnchor.appendFaqDraft(ctx, {
        storeId: targetStoreId,
        question: input.title.trim(),
        answer: input.content.trim(),
        idempotencyKey: `wfbk:${insightId}:geo`,
      });
      ref = { targetRefId: page.id, deepLink: `/geo?anchorId=${page.id}` };
    } else {
      const targetStoreId = scopedStoreId ?? insight.storeId ?? (await resolvePrimaryActiveStoreIdOrThrow(ctx));
      if (!deps.viralRadar) {
        throw AppError.of({ code: 'SYS_INTERNAL_ERROR', httpStatus: 503, message: '追爆选题反哺服务暂未装配' });
      }
      const item = await deps.viralRadar.createObjectionTopicDraft(ctx, {
        storeId: targetStoreId,
        title: input.title.trim(),
        objectionSummary: input.content.trim(),
        idempotencyKey: `wfbk:${insightId}:viral`,
      });
      ref = { targetRefId: item.id, deepLink: `/viral?radarId=${item.id}` };
    }

    await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      wecomNurtureSyncRepository.recordFeedbackApplied(tx, ctx.tenantId, insightId, input.target, {
        ...ref,
        idempotencyKey: input.idempotencyKey,
        appliedByUserId: ctx.userId,
        appliedAt: new Date().toISOString(),
      }),
    );
    return { reused: false, ...ref };
  }

  async function ignoreInsight(ctx: TenantContext, insightId: WecomFeedbackInsightId): Promise<WecomFeedbackInsightRow> {
    assertPermission(ctx, 'content.generate');
    const scope = await resolvePlanScope(ctx);
    if (scope !== 'FULL_WITH_FEEDBACK') {
      throw AppError.of({ code: 'WECOM_PLAN_REQUIRED', httpStatus: 403, message: '请升级套餐后管理洞察。', action: 'UPGRADE_PLAN' });
    }
    const existing = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      wecomNurtureSyncRepository.findFeedbackInsightById(tx, ctx.tenantId, insightId),
    );
    if (!existing) throw AppError.notFound('未找到该私域洞察记录');
    assertWecomStoreScope(ctx, existing.storeId, '无权操作其他门店的私域复盘洞察');
    const updated = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      wecomNurtureSyncRepository.markFeedbackIgnored(tx, ctx.tenantId, insightId),
    );
    if (!updated) throw AppError.notFound('未找到该私域洞察记录');
    return updated;
  }

  return { listInsights, getInsightById, refreshInsights, applyInsightFeedback, ignoreInsight };
}
