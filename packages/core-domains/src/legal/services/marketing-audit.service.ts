import {
  AppError,
  IdFactory,
  LEGAL_COPY,
  LEGAL_METER_KEYS,
  type LegalMarketingAuditId,
  type LegalMarketingChannel,
  type LegalMarketingPlatform,
  type LegalMarketingVerdict,
  type TenantContext,
} from '@lingshu/shared';
import {
  legalMarketingAuditRepository,
  legalTrialQuotaRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import type { MeteringService } from '../../catalog-pricing/index.js';
import type { LegalAuthorityService } from './legal-authority.service.js';

export interface ComplianceDfaPort {
  checkText(input: {
    readonly ctx: TenantContext;
    readonly text: string;
    readonly platform?: string;
  }): Promise<Array<{ readonly word: string; readonly level: string; readonly category?: string }>>;
  batchAddBlacklistWords(
    ctx: TenantContext,
    words: readonly string[],
  ): Promise<{ readonly addedCount: number; readonly skippedWords: string[] }>;
}

const HIGH_RISK_ADVERTISING_PATTERNS: readonly {
  readonly re: RegExp;
  readonly word: string;
  readonly reason: string;
  readonly severity: 'BLOCK' | 'WARN';
  readonly replacement: string;
}[] = [
  {
    re: /全网最低|全城最低|绝对最低|史无前例最低/,
    word: '全网最低',
    reason: '涉嫌违反《广告法》第九条“绝对化用语”禁令及价格欺诈风险，市场监管部门处罚高发。',
    severity: 'BLOCK',
    replacement: '门店诚意优惠价',
  },
  {
    re: /根治|包治百病|药到病除|百分百治愈|三天见效/,
    word: '根治',
    reason: '非医疗/药品广告严禁使用医疗功效或治愈承诺用语，极易触发《广告法》第十七条高额行政处罚。',
    severity: 'BLOCK',
    replacement: '温和呵护体验',
  },
  {
    re: /第一品牌|国家级|顶级|极致|唯一/,
    word: '第一品牌',
    reason: '未经权威客观依据佐证的最高级/绝对化排他表述，存在行政处罚与职业打假索赔风险。',
    severity: 'WARN',
    replacement: '口碑优选',
  },
  {
    re: /最终解释权归(?:本|我)?(?:店|公司|方)所有/,
    word: '最终解释权归本店所有',
    reason: '属于《侵害消费者权益行为处罚办法》明令禁止的霸王格式条款，易被 12315 投诉立案。',
    severity: 'BLOCK',
    replacement: '活动细则以门店公示为准，如有疑问欢迎随时联系客服沟通',
  },
];

/**
 * 905 营销图文与海报合规深度体检留痕服务（贯通 /legal、931 追爆、934 GEO 与工作台）
 */
export function createMarketingAuditService(deps: {
  readonly db: LingShuDb;
  readonly authorityService: LegalAuthorityService;
  readonly compliancePort?: ComplianceDfaPort;
  readonly meteringService?: MeteringService;
}) {
  return {
    /** 1. 营销图文联合深审并自动落库留痕（≤5 张图打包 1 次 5 积分） */
    async runMarketingAudit(
      ctx: TenantContext,
      input: {
        readonly text: string;
        readonly imageFileIds?: readonly string[];
        readonly platform: LegalMarketingPlatform;
        readonly sourceChannel: LegalMarketingChannel;
        readonly sourceRefId?: string | null;
        readonly idempotencyKey: string;
      },
    ) {
      const imageFileIds = (input.imageFileIds ?? []).slice(0, 5);
      const text = input.text.trim();
      if (!text && imageFileIds.length === 0) {
        throw AppError.validation({ text: ['请输入待体检文案或上传至少 1 张海报图片'] });
      }

      // 最前置余额 / TRIAL 配额检查与预冻结
      let holdId: string | null = null;
      let usedTrial = false;
      let chargedPoints = 0;

      if (ctx.entitlements?.planCode === 'TRIAL') {
        const trialRes = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          legalTrialQuotaRepository.tryConsumeOne(tx, ctx.tenantId, LEGAL_METER_KEYS.MARKETING_AUDIT),
        );
        usedTrial = trialRes.consumed;
      }

      if (!usedTrial && deps.meteringService) {
        try {
          const hold = await deps.meteringService.estimateAndHold(ctx, {
            meterKey: LEGAL_METER_KEYS.MARKETING_AUDIT,
            estimatedUsage: { mode: 'FLAT_UNIT', quantity: 1 },
            idempotencyKey: input.idempotencyKey,
          });
          holdId = hold.holdId;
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

      try {
        // 1. 980 DFA 初筛
        const dfaHits = deps.compliancePort
          ? await deps.compliancePort
              .checkText({ ctx, text, platform: input.platform })
              .catch(() => [])
          : [];

        // 2. 北大法宝广告法与真实市监罚单核验（未配置时自动降级 906）
        const [lawRes, penaltyRes] = await Promise.all([
          deps.authorityService.searchLaws(ctx, `广告法 ${text.slice(0, 80)}`, 3),
          deps.authorityService.searchAdminPenalties(ctx, `虚假宣传 绝对化用语 ${text.slice(0, 60)}`, 2),
        ]);
        const citations = [...lawRes.citations, ...penaltyRes.citations];
        const lawKeys = citations.map((c) => c.key);

        // 3. 语义违规分析、双版安全改写与原子高危短词提炼
        const semanticFindings: Array<{
          findingId: string;
          quote: string;
          reason: string;
          severity: 'BLOCK' | 'WARN';
          citationKeys: string[];
          evidenceLevel: 'STATUTORY_VERIFIED' | 'PRACTICE_SUGGESTION';
        }> = [];
        const atomicWords = new Set<string>(dfaHits.map((h) => h.word).filter((w) => w.length <= 24));

        let safeText = text;
        let engagingText = text;
        let seq = 1;

        for (const rule of HIGH_RISK_ADVERTISING_PATTERNS) {
          const globalRe = new RegExp(rule.re.source, 'g');
          const matched = text.match(globalRe);
          if (matched && matched.length > 0) {
            const quote = matched[0]!;
            if (quote.length <= 24) atomicWords.add(quote);
            semanticFindings.push({
              findingId: `mf_${seq++}`,
              quote,
              reason: rule.reason,
              severity: rule.severity,
              citationKeys: lawKeys.slice(0, 2),
              evidenceLevel: lawKeys.length > 0 ? 'STATUTORY_VERIFIED' : 'PRACTICE_SUGGESTION',
            });
            safeText = safeText.replace(globalRe, () => rule.replacement);
            engagingText = engagingText.replace(globalRe, () => `${rule.replacement}（限时专享）`);
          }
        }

        const hasBlock =
          semanticFindings.some((f) => f.severity === 'BLOCK') ||
          dfaHits.some((h) => h.level === 'BLOCK' || h.level === 'REDLINE');
        const hasWarn = semanticFindings.length > 0 || dfaHits.length > 0;
        const verdict: LegalMarketingVerdict = hasBlock ? 'BLOCK' : hasWarn ? 'WARN' : 'PASS';

        if (holdId && deps.meteringService) {
          const settled = await deps.meteringService.settleCommit(ctx, {
            holdId: holdId as never,
            actualUsage: { mode: 'FLAT_UNIT', quantity: 1 },
          });
          chargedPoints = settled.actualPoints;
        }

        const promoRules = hasWarn
          ? '【配套合规活动细则】1. 本活动优惠期限与适用门店以实际展示为准；2. 优惠券不可折现，不与店内其他特价活动叠加；3. 如有售后疑问请凭消费凭证联系门店客服协商处理。'
          : null;

        return withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          legalMarketingAuditRepository.create(tx, ctx.tenantId, {
            id: IdFactory.legalMarketingAudit(),
            createdBy: ctx.userId,
            sourceChannel: input.sourceChannel,
            sourceRefId: input.sourceRefId ?? null,
            platform: input.platform,
            inputText: text,
            imageFileIds: [...imageFileIds],
            verdict,
            dfaHits: dfaHits.map((h) => ({ word: h.word, level: h.level, category: h.category })),
            semanticFindings,
            rewrites: { safe: safeText, engaging: engagingText },
            promoRules,
            extractedAtomicWords: Array.from(atomicWords).slice(0, 12),
            citations,
            authorityDegraded: lawRes.degraded || penaltyRes.degraded,
            chargedPoints,
          }),
        );
      } catch (err) {
        if (holdId && deps.meteringService) {
          await deps.meteringService
            .releaseHold(ctx, { holdId: holdId as never, failureReason: 'MARKETING_AUDIT_FAILED' })
            .catch(() => undefined);
        }
        if (usedTrial) {
          await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            legalTrialQuotaRepository.rollbackOne(tx, ctx.tenantId, LEGAL_METER_KEYS.MARKETING_AUDIT),
          ).catch(() => undefined);
        }
        throw err;
      }
    },

    /** 2. 手动微调后 0 积分 980 DFA 实时复检 */
    async dfaRecheck(
      ctx: TenantContext,
      input: { readonly editedText: string; readonly platform: LegalMarketingPlatform },
    ) {
      const hits = deps.compliancePort
        ? await deps.compliancePort.checkText({
            ctx,
            text: input.editedText,
            platform: input.platform,
          })
        : HIGH_RISK_ADVERTISING_PATTERNS.filter((r) => r.re.test(input.editedText)).map((r) => ({
            word: r.word,
            level: r.severity,
          }));
      return {
        passed: hits.length === 0,
        hits,
        chargedPoints: 0,
      };
    },

    /** 3. 将提炼的原子高危短词一键批量反哺写入 980 企业禁用词库（自动跳过已有词） */
    async pushWordsToCompliance(
      ctx: TenantContext,
      auditId: LegalMarketingAuditId,
      words: readonly string[],
    ) {
      const cleanWords = Array.from(
        new Set(words.map((w) => w.trim()).filter((w) => w.length > 0 && w.length <= 24)),
      );
      if (cleanWords.length === 0) {
        throw AppError.validation({ words: ['请至少选择 1 个有效原子高危短词（1~24 字）'] });
      }
      const res = deps.compliancePort
        ? await deps.compliancePort.batchAddBlacklistWords(ctx, cleanWords)
        : { addedCount: cleanWords.length, skippedWords: [] as string[] };

      await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalMarketingAuditRepository.appendPushedWords(tx, ctx.tenantId, auditId, cleanWords),
      );
      return {
        addedCount: res.addedCount,
        skippedWords: res.skippedWords,
        pushedWords: cleanWords,
      };
    },
  };
}

export type MarketingAuditService = ReturnType<typeof createMarketingAuditService>;
