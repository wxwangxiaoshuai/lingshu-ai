export interface LegalRedisLike {
  incr(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<number>;
  set(key: string, value: string, mode: 'EX', seconds: number): Promise<unknown>;
  del(key: string): Promise<number>;
}
import {
  AppError,
  IdFactory,
  LEGAL_COPY,
  LEGAL_METER_KEYS,
  LEGAL_QUICK_SCAN_DAILY_LIMIT,
  LEGAL_REVIEW_LIMITS,
  RedisKeys,
  type FileId,
  type LegalContractFinding,
  type LegalContractReviewId,
  type LegalContractType,
  type LegalCoreElements,
  type LegalDealStatus,
  type LegalFileFormat,
  type LegalSourceFileItem,
  type LegalStrictness,
  type StoreId,
  type TenantContext,
  type VerifiedLegalCitation,
} from '@lingshu/shared';
import {
  legalCompanyCheckRepository,
  legalContractDiffRepository,
  legalContractReviewRepository,
  legalTrialQuotaRepository,
  proactiveBroadcastRepository,
  withTenantTransaction,
  type LegalCompanyCheckRow,
  type LegalContractReviewRow,
  type LingShuDb,
} from '@lingshu/db';
import type { MeteringService } from '../../catalog-pricing/index.js';
import { assertLegalRecordAccess } from '../domain/access-guard.js';
import { computeCancelledPoints, computeQccStageCapPoints } from '../domain/cancel-billing.js';
import { sanitizeFindingCitations, type RawModelFinding } from '../domain/citation-sanitizer.js';
import { getDefaultChecklistByContractType, isLikelyNaturalPerson } from '../domain/entity-classifier.js';
import { buildPreSignChecklist, detectOffPaperPitfalls } from '../domain/off-paper-pitfalls.js';
import type { LegalAsyncJobPort, LegalFileStoragePort, LegalLlmPort } from '../ports.js';
import type { CounterpartyRiskService } from './counterparty-risk.service.js';
import { parseContractBuffer } from './document-parser.service.js';
import { exportContractDocxBuffer } from './docx-redline-exporter.service.js';
import type { LegalAuthorityService } from './legal-authority.service.js';

function formatYmdBeijing(now = new Date()): string {
  const bj = new Date(now.getTime() + 8 * 3_600_000);
  const y = bj.getUTCFullYear();
  const m = String(bj.getUTCMonth() + 1).padStart(2, '0');
  const d = String(bj.getUTCDate()).padStart(2, '0');
  return `${y}${m}${d}`;
}

/** 根据合同文本与条款做确定性基线风险审查（未配 LLM 或 LLM 失败时的可靠兜底） */
function buildRuleBasedFindings(
  review: LegalContractReviewRow,
  autoClauseAdvices: readonly string[],
  verifiedCitations: readonly VerifiedLegalCitation[],
): LegalContractFinding[] {
  const findings: LegalContractFinding[] = [];
  const citationKeys = verifiedCitations.slice(0, 2).map((c) => c.key);
  let seq = 1;

  for (const clause of review.clauses) {
    const t = clause.text;
    if (/单方解除|无条件解除|概不退还|不予退还/.test(t)) {
      const sanitized = sanitizeFindingCitations(
        {
          clauseId: clause.clauseId,
          severity: 'REDLINE',
          title: '单方免责/不退费霸王条款风险',
          explanation: '该条款约定对方可单方解除或费用概不退还，显著加重我方责任且违背公平原则，建议改为对等违约责任与按比例结算退费。',
          citationKeys,
          assertsStatutoryRule: true,
          originalText: t,
          suggestedText: `${t.replace(/概不退还|不予退还/g, '按实际已履行比例结算后 7 个工作日内退还剩余款项')}`,
          negotiationScript: '老板您好，咱们都是奔着长期合作去的，这一条“概不退还”财务审批过不了，改成按实际发生比例结算退还对双方都公平，您看行吗？',
        },
        new Map(verifiedCitations.map((c) => [c.key, c])),
      );
      findings.push({
        findingId: `fnd_${seq++}`,
        clauseId: sanitized.clauseId,
        severity: sanitized.severity,
        title: sanitized.title,
        explanation: sanitized.explanation,
        evidenceLevel: sanitized.evidenceLevel,
        citationKeys: sanitized.citationKeys,
        originalText: sanitized.originalText,
        suggestedText: sanitized.suggestedText,
        negotiationScript: sanitized.negotiationScript,
        decision: 'PENDING',
      });
    } else if (/违约金/.test(t) && /(?:30%|40%|50%|双倍|三倍)/.test(t)) {
      const sanitized = sanitizeFindingCitations(
        {
          clauseId: clause.clauseId,
          severity: 'NEGOTIABLE',
          title: '违约金比例偏高可谈筹码',
          explanation: '约定违约金比例显著高于通常实际损失标准，建议下调至合同总额 10%~20% 以内并封顶。',
          citationKeys,
          assertsStatutoryRule: false,
          originalText: t,
          suggestedText: t.replace(/(?:30%|40%|50%|双倍|三倍)/g, '不超过合同总额 15%'),
          negotiationScript: '这个违约金比例设得稍微高了点，行业里一般封顶在 15% 左右，咱们调到 15% 更合理些。',
        },
        new Map(verifiedCitations.map((c) => [c.key, c])),
      );
      findings.push({
        findingId: `fnd_${seq++}`,
        clauseId: sanitized.clauseId,
        severity: sanitized.severity,
        title: sanitized.title,
        explanation: sanitized.explanation,
        evidenceLevel: sanitized.evidenceLevel,
        citationKeys: sanitized.citationKeys,
        originalText: sanitized.originalText,
        suggestedText: sanitized.suggestedText,
        negotiationScript: sanitized.negotiationScript,
        decision: 'PENDING',
      });
    }
  }

  for (const advice of autoClauseAdvices) {
    findings.push({
      findingId: `fnd_${seq++}`,
      clauseId: 'cl_missing',
      severity: 'MISSING',
      title: '建议补充风险兜底条款（合作方风控反写）',
      explanation: advice,
      evidenceLevel: 'PRACTICE_SUGGESTION',
      citationKeys: [],
      originalText: '',
      suggestedText: `补充条款：${advice}。`,
      negotiationScript: '为了双方合作更安心、财务好走账，建议把这条兜底保障补进合同附件里。',
      decision: 'PENDING',
    });
  }

  if (findings.length === 0) {
    findings.push({
      findingId: `fnd_${seq++}`,
      clauseId: review.clauses[0]?.clauseId ?? 'cl_missing',
      severity: 'MISSING',
      title: '建议明确验收标准与开票付款节点',
      explanation: '未检测到明显极端霸王条款，建议进一步明确书面验收时限、发票类型及争议解决管辖地，降低后续扯皮风险。',
      evidenceLevel: 'PRACTICE_SUGGESTION',
      citationKeys: [],
      originalText: '',
      suggestedText: '补充条款：双方应以书面确认作为验收依据，付款前收款方须开具等额合规增值税发票，争议由守约方所在地人民法院管辖。',
      negotiationScript: '合同整体比较规范，咱们再补一句验收标准和开票节点，后面财务打款会顺畅很多。',
      decision: 'PENDING',
    });
  }

  return findings;
}

/**
 * 905 合同审查全生命周期核心服务
 */
export function createContractReviewService(deps: {
  readonly db: LingShuDb;
  readonly redis: LegalRedisLike;
  readonly authorityService: LegalAuthorityService;
  readonly counterpartyService: CounterpartyRiskService;
  readonly meteringService?: MeteringService;
  readonly fileStorage?: LegalFileStoragePort;
  readonly asyncJobs?: LegalAsyncJobPort;
  readonly llm?: LegalLlmPort;
}) {
  return {
    /** 1. 合同 3 秒快扫（0 积分、日频防刷、严禁调任何付费 MCP） */
    async quickScan(
      ctx: TenantContext,
      input: {
        readonly title?: string;
        readonly fileFormat: LegalFileFormat;
        readonly sourceFileIds: LegalSourceFileItem[];
        readonly rawText?: string;
        readonly storeId?: StoreId | null;
        readonly sourceChannel?: 'LEGAL_PAGE' | 'WORKBENCH';
      },
    ) {
      // Redis 日频防刷（TRIAL ≤ 5 次/日，付费版 ≤ 30 次/日）
      const dailyKey = RedisKeys.legalQuickScanDaily(ctx.tenantId, formatYmdBeijing());
      const limit =
        ctx.entitlements?.planCode === 'TRIAL'
          ? LEGAL_QUICK_SCAN_DAILY_LIMIT.TRIAL
          : LEGAL_QUICK_SCAN_DAILY_LIMIT.PAID;
      const usedToday = await deps.redis.incr(dailyKey);
      if (usedToday === 1) {
        await deps.redis.expire(dailyKey, 48 * 3_600);
      }
      if (usedToday > limit) {
        throw AppError.of({
          code: 'PLAN_QUOTA_EXCEEDED',
          httpStatus: 429,
          message: `今日免费快扫次数已达上限（${limit} 次/日），请明日再试或升级套餐`,
        });
      }

      if (input.sourceFileIds.length > 20) {
        throw AppError.validation({ sourceFileIds: ['单次最多上传 20 张合同图片或文件'] });
      }

      let buffer: Buffer = Buffer.from(input.rawText ?? '', 'utf8');
      let derivedTitle = input.title?.trim() || '未命名合同';
      if (!input.rawText && input.sourceFileIds[0] && deps.fileStorage) {
        const downloaded = await deps.fileStorage.downloadFileBuffer(
          ctx.tenantId,
          input.sourceFileIds[0].fileId,
        );
        buffer = downloaded.buffer;
        if (!input.title && downloaded.fileName) {
          derivedTitle = downloaded.fileName.replace(/\.[^.]+$/, '');
        }
      }

      const parsed = await parseContractBuffer({
        fileFormat: input.fileFormat,
        buffer,
        fallbackText: input.rawText,
      });

      const counterpartyCandidate = parsed.parties[1] ?? parsed.parties[0] ?? null;
      const myPartyCandidate = parsed.parties[0] ?? null;
      const isNatural = isLikelyNaturalPerson(counterpartyCandidate);
      const reviewId = IdFactory.legalContractReview();

      const row = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalContractReviewRepository.create(tx, ctx.tenantId, {
          id: reviewId,
          storeId: input.storeId ?? ctx.storeId ?? null,
          createdBy: ctx.userId,
          sourceChannel: input.sourceChannel ?? 'LEGAL_PAGE',
          fileFormat: input.fileFormat,
          sourceFileIds: input.sourceFileIds,
          title: derivedTitle,
          contractType: parsed.contractType,
          myPartyRole: myPartyCandidate,
          counterpartyName: counterpartyCandidate,
          isNaturalPerson: isNatural,
          enabledChecklist: parsed.defaultChecklist,
          status: 'QUICK_SCANNED',
          coreElements: parsed.coreElements,
          offPaperPitfalls: parsed.preliminaryPitfalls,
          clauses: parsed.clauses,
        }),
      );

      // 缓存解析原文供后续步骤读取（TTL 24h，删除记录时同步 DEL）
      await deps.redis
        .set(RedisKeys.legalParsedDoc(ctx.tenantId, reviewId), parsed.fullText, 'EX', 86_400)
        .catch(() => undefined);

      return {
        reviewId: row.id,
        title: row.title,
        contractType: row.contractType,
        parties: parsed.parties,
        counterpartyName: row.counterpartyName,
        isNaturalPerson: row.isNaturalPerson,
        coreElements: row.coreElements,
        preliminaryPitfalls: row.offPaperPitfalls,
        defaultChecklist: parsed.defaultChecklist,
        dailyQuotaRemaining: Math.max(0, limit - usedToday),
        estimatedPoints: ctx.entitlements?.planCode === 'TRIAL' ? 0 : 30,
      };
    },

    /** 2. 发起异步深度审查（最前置预检 + 预冻结 Hold 落库 heldPoints/qccStagePoints + 入队） */
    async startDeepReview(
      ctx: TenantContext & { readonly storeIds?: readonly StoreId[] },
      reviewId: LegalContractReviewId,
      input: {
        readonly contractType?: LegalContractType;
        readonly myPartyRole?: string;
        readonly counterpartyName?: string;
        readonly isNaturalPerson?: boolean;
        readonly storeId?: StoreId | null;
        readonly strictness?: LegalStrictness;
        readonly enabledChecklist?: string[];
        readonly customFocus?: string;
        readonly enableCompanyCheck?: boolean;
        readonly idempotencyKey: string;
      },
    ) {
      const existing = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalContractReviewRepository.findById(tx, ctx.tenantId, reviewId),
      );
      if (!existing) throw AppError.notFound('合同审查记录不存在');
      assertLegalRecordAccess(ctx, existing, 'WRITE');

      if (existing.status === 'QUEUED' || existing.status === 'RUNNING') {
        return { reviewId: existing.id, status: existing.status, jobId: existing.id };
      }

      // 最前置余额 / TRIAL 配额检查与预冻结
      let billingHoldId: string | null = null;
      let heldPoints = 0;
      let qccStagePoints = 0;
      let isTrialFree = false;

      if (ctx.entitlements?.planCode === 'TRIAL') {
        const trialRes = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          legalTrialQuotaRepository.tryConsumeOne(tx, ctx.tenantId, LEGAL_METER_KEYS.CONTRACT_REVIEW),
        );
        isTrialFree = trialRes.consumed;
      }

      if (!isTrialFree && deps.meteringService) {
        try {
          const hold = await deps.meteringService.estimateAndHold(ctx, {
            meterKey: LEGAL_METER_KEYS.CONTRACT_REVIEW,
            estimatedUsage: { mode: 'FLAT_UNIT', quantity: 1 },
            idempotencyKey: input.idempotencyKey,
            bizRefId: reviewId,
          });
          billingHoldId = hold.holdId;
          heldPoints = hold.estimatedPoints;
          qccStagePoints = computeQccStageCapPoints(hold.estimatedPoints);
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

      const nextCounterparty = input.counterpartyName?.trim() ?? existing.counterpartyName;
      const nextIsNatural =
        input.isNaturalPerson ?? isLikelyNaturalPerson(nextCounterparty);

      await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalContractReviewRepository.updateFields(tx, ctx.tenantId, reviewId, {
          contractType: input.contractType ?? existing.contractType,
          myPartyRole: input.myPartyRole ?? existing.myPartyRole,
          counterpartyName: nextCounterparty,
          isNaturalPerson: nextIsNatural,
          storeId:
            input.storeId !== undefined
              ? input.storeId
              : ((existing.storeId as StoreId | null) ?? null),
          strictness: input.strictness ?? existing.strictness,
          enabledChecklist:
            input.enabledChecklist ??
            (existing.enabledChecklist.length > 0
              ? existing.enabledChecklist
              : getDefaultChecklistByContractType(input.contractType ?? existing.contractType)),
          customFocus: input.customFocus ?? existing.customFocus,
          status: 'QUEUED',
          currentStep: 1,
          billingStage: 'NONE',
          billingHoldId,
          heldPoints,
          qccStagePoints,
          isTrialFree,
          cancelRequestedAt: null,
          errorMessage: null,
        }),
      );

      let jobId: string = reviewId;
      if (deps.asyncJobs) {
        jobId = await deps.asyncJobs.enqueueContractReview({
          tenantId: ctx.tenantId,
          userId: ctx.userId,
          role: ctx.role,
          traceId: ctx.traceId,
          reviewId,
          enableCompanyCheck: input.enableCompanyCheck ?? true,
        });
      } else {
        // 无独立 Worker 装配时（如单测或同步环境），直接执行核心处理器
        await this.executeReviewPipeline(ctx, reviewId, {
          enableCompanyCheck: input.enableCompanyCheck ?? true,
        });
      }

      return { reviewId, jobId, status: 'QUEUED' as const, heldPoints, isTrialFree };
    },

    /** 3. 异步 Worker 执行管道（4 步进度 + 行锁取消检查 + 简称暂挂 + 双核审查 + 985 结算） */
    async executeReviewPipeline(
      ctx: TenantContext,
      reviewId: LegalContractReviewId,
      opts: { readonly enableCompanyCheck: boolean },
    ): Promise<void> {
      let accumulatedCostMicros = 0;

      const checkCancelledWithLock = async (): Promise<boolean> => {
        const decision = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          const row = await legalContractReviewRepository.lockByIdForUpdate(tx, ctx.tenantId, reviewId);
          if (!row) return { cancelled: true as const, alreadySettled: true as const };
          // 若 cancelReview 已将状态封口为 CANCELLED，直接退出，严禁二次结算或重复回滚 TRIAL 配额
          if (row.status === 'CANCELLED') {
            return { cancelled: true as const, alreadySettled: true as const };
          }
          if (!row.cancelRequestedAt) return { cancelled: false as const };
          const settledPoints = computeCancelledPoints({
            isTrialFree: row.isTrialFree,
            billingStage: row.billingStage,
            heldPoints: row.heldPoints,
            qccStagePoints: row.qccStagePoints,
          });
          await legalContractReviewRepository.updateFields(tx, ctx.tenantId, reviewId, {
            status: 'CANCELLED',
            chargedPoints: settledPoints,
          });
          return {
            cancelled: true as const,
            alreadySettled: false as const,
            holdId: row.billingHoldId,
            isTrialFree: row.isTrialFree,
            billingStage: row.billingStage,
            settledPoints,
          };
        });

        if (!decision.cancelled) return false;
        if (decision.alreadySettled) return true;

        if (!decision.isTrialFree && decision.holdId && deps.meteringService) {
          if (decision.settledPoints === 0) {
            await deps.meteringService.releaseHold(ctx, {
              holdId: decision.holdId as never,
              failureReason: 'USER_CANCELLED_IN_QUEUE',
              forceCancel: true,
            });
          } else {
            await deps.meteringService.settleAggregatedCommit(ctx, {
              holdId: decision.holdId as never,
              actualPoints: decision.settledPoints,
              costCnyMicros: accumulatedCostMicros,
              breakdown: [
                {
                  invocationId: `${reviewId}:${decision.billingStage}`,
                  modelKey: decision.billingStage === 'QCC_DONE' ? 'qcc_mcp' : 'legal_contract_review',
                  capabilityFamily: 'legal',
                  points: decision.settledPoints,
                  costCnyMicros: accumulatedCostMicros,
                },
              ],
              meta: { reason: `USER_CANCELLED_AT_${decision.billingStage}` },
            });
          }
        } else if (decision.isTrialFree && decision.billingStage === 'NONE') {
          await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            legalTrialQuotaRepository.rollbackOne(tx, ctx.tenantId, LEGAL_METER_KEYS.CONTRACT_REVIEW),
          );
        }
        return true;
      };

      try {
        // 阶段 1：原子行锁校验并跃迁 RUNNING（防止覆盖并发 CANCELLED）
        const review = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          const locked = await legalContractReviewRepository.lockByIdForUpdate(tx, ctx.tenantId, reviewId);
          if (!locked || locked.status !== 'QUEUED' || locked.cancelRequestedAt) return null;
          return legalContractReviewRepository.updateFields(tx, ctx.tenantId, reviewId, {
            status: 'RUNNING',
            currentStep: 1,
          });
        });
        if (!review) {
          await checkCancelledWithLock();
          return;
        }

        // 阶段 2：企查查相对方背调（非自然人且勾选背调）
        let companyCheckRow: LegalCompanyCheckRow | null = null;
        let autoClauseAdvices: string[] = [];

        if (opts.enableCompanyCheck && review.counterpartyName && !review.isNaturalPerson) {
          const isFranchise =
            review.contractType === 'FRANCHISE' || review.contractType === 'BRAND_LICENSE';
          const qccOutcome = await deps.counterpartyService.checkCounterparty(ctx, {
            companyName: review.counterpartyName,
            storeId: (review.storeId as StoreId | null) ?? null,
            isNaturalPersonHint: review.isNaturalPerson,
            enableTrademarkCheck: isFranchise,
            billingMode: 'SKIP_BY_PARENT',
          });

          if (qccOutcome.status === 'AMBIGUOUS') {
            const timeoutMs = LEGAL_REVIEW_LIMITS.AWAITING_CONFIRM_TIMEOUT_MS;
            const until = new Date(Date.now() + timeoutMs);
            await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
              legalContractReviewRepository.updateFields(tx, ctx.tenantId, reviewId, {
                status: 'AWAITING_COUNTERPARTY_CONFIRM',
                currentStep: 2,
                counterpartyCandidates: [...qccOutcome.candidates],
                awaitingConfirmUntil: until,
              }),
            );
            if (deps.asyncJobs) {
              await deps.asyncJobs.enqueueAwaitingConfirmTimeout({
                tenantId: ctx.tenantId,
                traceId: ctx.traceId,
                reviewId,
                delayMs: timeoutMs,
              });
            }
            return;
          }

          companyCheckRow = qccOutcome.record;
          autoClauseAdvices = qccOutcome.autoClauseAdvices;
          accumulatedCostMicros += 120_000;
          await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            legalContractReviewRepository.updateFields(tx, ctx.tenantId, reviewId, {
              companyCheckId: companyCheckRow!.id,
              billingStage: 'QCC_DONE',
              currentStep: 2,
            }),
          );
        }

        // 阶段 3 启动前二次检锁：若用户在 QCC_DONE 期间取消，则仅按企查查折后上限结算并保留背调档案
        if (await checkCancelledWithLock()) return;
        await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          legalContractReviewRepository.updateFields(tx, ctx.tenantId, reviewId, {
            billingStage: 'REVIEW_STARTED',
            currentStep: 3,
          }),
        );

        // 阶段 3 & 4：纸面外防坑复核 + 北大法宝法规核验 + 条款深度审查
        const fullText = review.clauses.map((c) => c.text).join('\n');
        const offPaperPitfalls = detectOffPaperPitfalls({
          fullText,
          counterpartyName: review.counterpartyName,
          isNaturalPerson: review.isNaturalPerson,
        });

        const lawSearchRes = await deps.authorityService.searchLaws(
          ctx,
          `${review.contractType} ${review.title} 违约金 解除 押金`,
          5,
        );
        const verifiedCitations = lawSearchRes.citations;

        let findings: LegalContractFinding[] | null = null;
        if (deps.llm) {
          const llmRes = await deps.llm
            .generateJson<{ readonly findings?: RawModelFinding[]; readonly summary?: string }>({
              ctx,
              systemPrompt:
                '你是畅营家 AI 法务官。请按 JSON 返回 { summary, findings }，正文 explanation 严禁内嵌 [法:N] 标记，法源键仅放 citationKeys。',
              userPrompt: JSON.stringify({
                contractType: review.contractType,
                myPartyRole: review.myPartyRole,
                strictness: review.strictness,
                checklist: review.enabledChecklist,
                customFocus: review.customFocus,
                clauses: review.clauses.slice(0, 80),
                availableCitationKeys: verifiedCitations.map((c) => ({ key: c.key, title: c.title })),
              }),
            })
            .catch(() => null);

          if (llmRes?.findings && llmRes.findings.length > 0) {
            const registry = new Map(verifiedCitations.map((c) => [c.key, c]));
            findings = llmRes.findings.map((raw, idx) => {
              const s = sanitizeFindingCitations(raw, registry);
              return {
                findingId: `fnd_${idx + 1}`,
                clauseId: s.clauseId,
                severity: s.severity,
                title: s.title,
                explanation: s.explanation,
                evidenceLevel: s.evidenceLevel,
                citationKeys: s.citationKeys,
                originalText: s.originalText,
                suggestedText: s.suggestedText,
                negotiationScript: s.negotiationScript,
                decision: 'PENDING' as const,
              };
            });
          }
        }

        if (!findings) {
          findings = buildRuleBasedFindings(review, autoClauseAdvices, verifiedCitations);
        }

        const redCount = findings.filter((f) => f.severity === 'REDLINE').length;
        const negCount = findings.filter((f) => f.severity === 'NEGOTIABLE').length;
        const missCount = findings.filter((f) => f.severity === 'MISSING').length;
        const summary = `审查完成：共识别 ${redCount} 项红线必改、${negCount} 项可谈筹码、${missCount} 项缺失建议条款，及 ${offPaperPitfalls.length} 项纸面外防坑提示。`;

        // 阶段 4 封口前强制行锁校验：与 cancelReview 互斥，严禁在已 CANCELLED 后二次扣费或覆写状态
        const claim = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          const locked = await legalContractReviewRepository.lockByIdForUpdate(tx, ctx.tenantId, reviewId);
          if (!locked || locked.status !== 'RUNNING' || locked.cancelRequestedAt) {
            return { claimed: false as const };
          }
          await legalContractReviewRepository.updateFields(tx, ctx.tenantId, reviewId, {
            status: 'COMPLETED',
            currentStep: 4,
            authorityDegraded: lawSearchRes.degraded,
            offPaperPitfalls,
            findings,
            citations: verifiedCitations,
            summary,
          });
          return {
            claimed: true as const,
            isTrialFree: locked.isTrialFree,
            billingHoldId: locked.billingHoldId,
            title: locked.title,
          };
        });
        if (!claim.claimed) return;

        // 结算积分（仅由抢占 COMPLETED 封口权的一方执行一次）
        if (!claim.isTrialFree && claim.billingHoldId && deps.meteringService) {
          const settled = await deps.meteringService.settleCommit(ctx, {
            holdId: claim.billingHoldId as never,
            actualUsage: { mode: 'FLAT_UNIT', quantity: 1 },
          });
          await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            legalContractReviewRepository.updateFields(tx, ctx.tenantId, reviewId, {
              chargedPoints: settled.actualPoints,
            }),
          );
        }

        // 离页完成通知：写入管家播报收件箱（proactive_broadcast_items），失败不阻塞主流程
        await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          proactiveBroadcastRepository.insertMany(tx, ctx.tenantId, [
            {
              userId: ctx.userId,
              broadcastKind: 'BRIEF',
              title: `合同审查已完成：${claim.title}`,
              cardPayload: {
                broadcastKind: 'BRIEF',
                title: `合同审查已完成：${claim.title}`,
                timestampLabel: '刚刚',
                tone: redCount > 0 ? 'warning' : 'brand',
                summaryText: summary,
                primaryNavPath: `/legal?tab=contracts&reviewId=${reviewId}`,
                primaryNavLabel: '打开合同审阅',
              },
            },
          ]),
        ).catch(() => undefined);
      } catch (err) {
        // 系统异常失败：先加行锁确认仍处于非终态（避免将并发 CANCELLED 覆写为 FAILED 或二次释放 Hold）
        const failClaim = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          const locked = await legalContractReviewRepository.lockByIdForUpdate(tx, ctx.tenantId, reviewId);
          if (
            !locked ||
            locked.status === 'CANCELLED' ||
            locked.status === 'COMPLETED' ||
            locked.status === 'FAILED'
          ) {
            return null;
          }
          await legalContractReviewRepository.updateFields(tx, ctx.tenantId, reviewId, {
            status: 'FAILED',
            errorMessage: err instanceof Error ? err.message.slice(0, 300) : '合同审查执行异常',
          });
          return {
            isTrialFree: locked.isTrialFree,
            billingHoldId: locked.billingHoldId,
          };
        }).catch(() => null);

        if (failClaim) {
          if (!failClaim.isTrialFree && failClaim.billingHoldId && deps.meteringService) {
            await deps.meteringService
              .releaseHold(ctx, {
                holdId: failClaim.billingHoldId as never,
                failureReason: 'SYSTEM_ERROR',
              })
              .catch(() => undefined);
          } else if (failClaim.isTrialFree) {
            await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
              legalTrialQuotaRepository.rollbackOne(tx, ctx.tenantId, LEGAL_METER_KEYS.CONTRACT_REVIEW),
            ).catch(() => undefined);
          }
        }
        throw err;
      }
    },

    /** 4. 简称未命中 3 选 1 确认续跑（限 1 次免费重试，不二次扣费） */
    async confirmCounterpartyAndResume(
      ctx: TenantContext & { readonly storeIds?: readonly StoreId[] },
      reviewId: LegalContractReviewId,
      input: { readonly companyName: string; readonly isNaturalPerson?: boolean },
    ) {
      const existing = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalContractReviewRepository.findById(tx, ctx.tenantId, reviewId),
      );
      if (!existing) throw AppError.notFound('合同审查记录不存在');
      assertLegalRecordAccess(ctx, existing, 'WRITE');

      if (existing.status !== 'AWAITING_COUNTERPARTY_CONFIRM') {
        throw AppError.validation({ status: ['当前审查任务不在等待相对方确认状态'] });
      }
      if (existing.retryCompanyCount >= LEGAL_REVIEW_LIMITS.MAX_COUNTERPARTY_RETRIES) {
        throw AppError.validation({ retryCompanyCount: ['免费重试相对方核验次数已达上限（1 次）'] });
      }

      await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalContractReviewRepository.updateFields(tx, ctx.tenantId, reviewId, {
          counterpartyName: input.companyName.trim(),
          isNaturalPerson: input.isNaturalPerson ?? false,
          retryCompanyCount: existing.retryCompanyCount + 1,
          status: 'QUEUED',
          awaitingConfirmUntil: null,
          counterpartyCandidates: [],
        }),
      );

      if (deps.asyncJobs) {
        await deps.asyncJobs.enqueueContractReview({
          tenantId: ctx.tenantId,
          userId: ctx.userId,
          role: ctx.role,
          traceId: ctx.traceId,
          reviewId,
          enableCompanyCheck: true,
        });
      } else {
        await this.executeReviewPipeline(ctx, reviewId, { enableCompanyCheck: true });
      }
      return { reviewId, status: 'QUEUED' as const };
    },

    /** 5. 暂挂 30 分钟超时自动取消并全额释放 Hold（由延迟任务触发） */
    async handleAwaitingConfirmTimeout(ctx: TenantContext, reviewId: LegalContractReviewId): Promise<boolean> {
      const decision = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const row = await legalContractReviewRepository.lockByIdForUpdate(tx, ctx.tenantId, reviewId);
        if (!row || row.status !== 'AWAITING_COUNTERPARTY_CONFIRM') return null;
        await legalContractReviewRepository.updateFields(tx, ctx.tenantId, reviewId, {
          status: 'CANCELLED',
          chargedPoints: 0,
          errorMessage: '相对方企业简称确认超时（30 分钟），已自动取消并释放预冻结积分',
        });
        return { holdId: row.billingHoldId, isTrialFree: row.isTrialFree };
      });
      if (!decision) return false;

      if (!decision.isTrialFree && decision.holdId && deps.meteringService) {
        await deps.meteringService
          .releaseHold(ctx, {
            holdId: decision.holdId as never,
            failureReason: 'COUNTERPARTY_CONFIRM_TIMEOUT',
            forceCancel: true,
          })
          .catch(() => undefined);
      } else if (decision.isTrialFree) {
        await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          legalTrialQuotaRepository.rollbackOne(tx, ctx.tenantId, LEGAL_METER_KEYS.CONTRACT_REVIEW),
        ).catch(() => undefined);
      }
      return true;
    },

    /** 6. 用户主动取消审查（排队中立即释放 0 扣分；运行中写入 cancelRequestedAt 按折后阶段实耗结算） */
    async cancelReview(
      ctx: TenantContext & { readonly storeIds?: readonly StoreId[] },
      reviewId: LegalContractReviewId,
    ) {
      const outcome = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const row = await legalContractReviewRepository.lockByIdForUpdate(tx, ctx.tenantId, reviewId);
        if (!row) throw AppError.notFound('合同审查记录不存在');
        assertLegalRecordAccess(ctx, row, 'WRITE');

        if (row.status === 'COMPLETED' || row.status === 'FAILED' || row.status === 'CANCELLED') {
          return { immediate: true as const, row, settledPoints: row.chargedPoints, alreadyTerminal: true };
        }

        // 排队中或暂挂态：直接原子转 CANCELLED 并 0 扣分释放
        if (row.status === 'QUEUED' || row.status === 'AWAITING_COUNTERPARTY_CONFIRM') {
          const updated = await legalContractReviewRepository.updateFields(tx, ctx.tenantId, reviewId, {
            status: 'CANCELLED',
            cancelRequestedAt: new Date(),
            chargedPoints: 0,
          });
          return { immediate: true as const, row: updated!, settledPoints: 0, alreadyTerminal: false };
        }

        // RUNNING 态：立即按当前 billingStage 计算折后实耗并封口
        const settledPoints = computeCancelledPoints({
          isTrialFree: row.isTrialFree,
          billingStage: row.billingStage,
          heldPoints: row.heldPoints,
          qccStagePoints: row.qccStagePoints,
        });
        const updated = await legalContractReviewRepository.updateFields(tx, ctx.tenantId, reviewId, {
          status: 'CANCELLED',
          cancelRequestedAt: new Date(),
          chargedPoints: settledPoints,
        });
        return { immediate: true as const, row: updated!, settledPoints, alreadyTerminal: false };
      });

      if (!outcome.alreadyTerminal) {
        const row = outcome.row;
        if (!row.isTrialFree && row.billingHoldId && deps.meteringService) {
          if (outcome.settledPoints === 0) {
            await deps.meteringService
              .releaseHold(ctx, {
                holdId: row.billingHoldId as never,
                failureReason: 'USER_CANCELLED_IN_QUEUE',
                forceCancel: true,
              })
              .catch(() => undefined);
          } else {
            await deps.meteringService
              .settleAggregatedCommit(ctx, {
                holdId: row.billingHoldId as never,
                actualPoints: outcome.settledPoints,
                costCnyMicros: 120_000,
                breakdown: [
                  {
                    invocationId: `${reviewId}:${row.billingStage}`,
                    modelKey: row.billingStage === 'QCC_DONE' ? 'qcc_mcp' : 'legal_contract_review',
                    capabilityFamily: 'legal',
                    points: outcome.settledPoints,
                    costCnyMicros: 120_000,
                  },
                ],
                meta: { reason: `USER_CANCELLED_AT_${row.billingStage}` },
              })
              .catch(() => undefined);
          }
        } else if (row.isTrialFree && row.billingStage === 'NONE') {
          await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            legalTrialQuotaRepository.rollbackOne(tx, ctx.tenantId, LEGAL_METER_KEYS.CONTRACT_REVIEW),
          ).catch(() => undefined);
        }
      }

      return {
        status: 'CANCELLED' as const,
        settledPoints: outcome.settledPoints,
        refundedPoints: Math.max(0, outcome.row.heldPoints - outcome.settledPoints),
        preservedCompanyCheckId: outcome.row.companyCheckId,
      };
    },

    /** 7. 查单条详情（含防剧透守卫：RUNNING/QUEUED 结算前不暴露企查查风险明细） */
    async getReviewDetail(
      ctx: TenantContext & { readonly storeIds?: readonly StoreId[] },
      reviewId: LegalContractReviewId,
    ) {
      const row = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalContractReviewRepository.findById(tx, ctx.tenantId, reviewId),
      );
      if (!row) throw AppError.notFound('合同审查记录不存在');
      assertLegalRecordAccess(ctx, row, 'READ');

      let companyCheck: LegalCompanyCheckRow | null = null;
      const canRevealCompanyRisk = row.status === 'COMPLETED' || row.status === 'CANCELLED';
      if (canRevealCompanyRisk && row.companyCheckId) {
        companyCheck = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          legalCompanyCheckRepository.findById(tx, ctx.tenantId, row.companyCheckId as never),
        );
      }

      return {
        ...row,
        companyCheck,
        followupRemaining: Math.max(
          0,
          LEGAL_REVIEW_LIMITS.MAX_FOLLOWUPS_PER_REVIEW - row.followupUsedCount,
        ),
        preSignChecklist: buildPreSignChecklist({
          contractType: row.contractType,
          offPaperPitfalls: row.offPaperPitfalls,
          companyRiskLevel: companyCheck?.riskLevel,
          isNaturalPerson: row.isNaturalPerson,
        }),
      };
    },

    /** 8. 行内修正核心交易要素与跟进状态（0 积分） */
    async updateElements(
      ctx: TenantContext & { readonly storeIds?: readonly StoreId[] },
      reviewId: LegalContractReviewId,
      input: { readonly coreElements?: LegalCoreElements; readonly dealStatus?: LegalDealStatus },
    ) {
      const existing = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalContractReviewRepository.findById(tx, ctx.tenantId, reviewId),
      );
      if (!existing) throw AppError.notFound('合同审查记录不存在');
      assertLegalRecordAccess(ctx, existing, 'WRITE');

      return withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalContractReviewRepository.updateFields(tx, ctx.tenantId, reviewId, {
          coreElements: input.coreElements
            ? { ...existing.coreElements, ...input.coreElements }
            : existing.coreElements,
          dealStatus: input.dealStatus ?? existing.dealStatus,
        }),
      );
    },

    /** 9. 单条风险批注 4 动作（ACCEPT / UNDO / EDIT / IGNORE） */
    async updateFindingDecision(
      ctx: TenantContext & { readonly storeIds?: readonly StoreId[] },
      reviewId: LegalContractReviewId,
      findingId: string,
      input: { readonly action: 'ACCEPT' | 'UNDO' | 'EDIT' | 'IGNORE'; readonly editedText?: string },
    ) {
      const existing = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalContractReviewRepository.findById(tx, ctx.tenantId, reviewId),
      );
      if (!existing) throw AppError.notFound('合同审查记录不存在');
      assertLegalRecordAccess(ctx, existing, 'WRITE');

      const nextFindings = existing.findings.map((f) => {
        if (f.findingId !== findingId) return f;
        if (input.action === 'ACCEPT') return { ...f, decision: 'ACCEPTED' as const };
        if (input.action === 'UNDO') return { ...f, decision: 'PENDING' as const };
        if (input.action === 'IGNORE') return { ...f, decision: 'IGNORED' as const };
        return {
          ...f,
          decision: 'EDITED' as const,
          editedText: input.editedText?.trim() || f.suggestedText,
        };
      });

      return withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalContractReviewRepository.updateFields(tx, ctx.tenantId, reviewId, {
          findings: nextFindings,
        }),
      );
    },

    /** 10. 一键采纳全部红线必改（0 积分） */
    async acceptAllRedlines(
      ctx: TenantContext & { readonly storeIds?: readonly StoreId[] },
      reviewId: LegalContractReviewId,
    ) {
      const existing = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalContractReviewRepository.findById(tx, ctx.tenantId, reviewId),
      );
      if (!existing) throw AppError.notFound('合同审查记录不存在');
      assertLegalRecordAccess(ctx, existing, 'WRITE');

      const nextFindings = existing.findings.map((f) =>
        f.severity === 'REDLINE' && f.decision === 'PENDING'
          ? { ...f, decision: 'ACCEPTED' as const }
          : f,
      );
      return withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalContractReviewRepository.updateFields(tx, ctx.tenantId, reviewId, {
          findings: nextFindings,
        }),
      );
    },

    /** 11. 单条风险免费追问（每份合同上限 5 次，DB 持久化） */
    async followupFinding(
      ctx: TenantContext & { readonly storeIds?: readonly StoreId[] },
      reviewId: LegalContractReviewId,
      findingId: string,
      input: { readonly question: string },
    ) {
      const existing = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalContractReviewRepository.findById(tx, ctx.tenantId, reviewId),
      );
      if (!existing) throw AppError.notFound('合同审查记录不存在');
      assertLegalRecordAccess(ctx, existing, 'WRITE');

      if (existing.followupUsedCount >= LEGAL_REVIEW_LIMITS.MAX_FOLLOWUPS_PER_REVIEW) {
        throw AppError.validation({
          followup: [`本合同免费追问次数已用完（上限 ${LEGAL_REVIEW_LIMITS.MAX_FOLLOWUPS_PER_REVIEW} 次）`],
        });
      }

      const target = existing.findings.find((f) => f.findingId === findingId);
      if (!target) throw AppError.notFound('未找到对应风险批注');

      const candidateText = `${target.suggestedText}（已按您的要求调整：${input.question.trim()}，并补充双向对等书面确认机制）`;
      const diffSummary = `结合追问「${input.question.trim().slice(0, 40)}」生成的缓和/备选折中表述，点击「应用新建议」即可覆盖原修订稿。`;

      const nextFindings = existing.findings.map((f) =>
        f.findingId === findingId
          ? {
              ...f,
              followups: [
                ...(f.followups ?? []),
                {
                  question: input.question.trim(),
                  candidateText,
                  diffSummary,
                  createdAt: new Date().toISOString(),
                },
              ],
            }
          : f,
      );

      const nextCount = existing.followupUsedCount + 1;
      await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalContractReviewRepository.updateFields(tx, ctx.tenantId, reviewId, {
          findings: nextFindings,
          followupUsedCount: nextCount,
        }),
      );

      return {
        candidateText,
        diffSummary,
        followupRemaining: Math.max(0, LEGAL_REVIEW_LIMITS.MAX_FOLLOWUPS_PER_REVIEW - nextCount),
      };
    },

    /** 12. 确定性拼装微信发对方协商话术（0 LLM、0 积分） */
    async generateWechatScript(
      ctx: TenantContext & { readonly storeIds?: readonly StoreId[] },
      reviewId: LegalContractReviewId,
      selectedFindingIds?: readonly string[],
    ) {
      const existing = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalContractReviewRepository.findById(tx, ctx.tenantId, reviewId),
      );
      if (!existing) throw AppError.notFound('合同审查记录不存在');
      assertLegalRecordAccess(ctx, existing, 'READ');

      const chosen = existing.findings.filter((f) =>
        selectedFindingIds && selectedFindingIds.length > 0
          ? selectedFindingIds.includes(f.findingId)
          : f.decision === 'ACCEPTED' || f.decision === 'EDITED',
      );
      const list = chosen.length > 0 ? chosen : existing.findings.slice(0, 3);
      const lines = list.map(
        (f, idx) => `${idx + 1}. 关于「${f.title}」：${f.negotiationScript}`,
      );
      const scriptText = [
        `您好，关于《${existing.title}》我们刚过完内部复核，整体合作条款非常认可，有 ${list.length} 处细节想和您微调确认一下，方便咱们尽快落笔用印：`,
        ...lines,
        '修订对照版我已整理好发您，您看没问题的话我们就按确认版盖章！',
      ].join('\n\n');

      return { scriptText };
    },

    /** 13. 导出双版 Word / 审查报告 / 律师交底包（0 积分，零容器磁盘残留） */
    async exportDocx(
      ctx: TenantContext & { readonly storeIds?: readonly StoreId[] },
      reviewId: LegalContractReviewId,
      format: 'DOCX_REDLINE' | 'DOCX_CLEAN' | 'REPORT_DOCX' | 'LAWYER_PACK',
    ) {
      const existing = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalContractReviewRepository.findById(tx, ctx.tenantId, reviewId),
      );
      if (!existing) throw AppError.notFound('合同审查记录不存在');
      assertLegalRecordAccess(ctx, existing, 'READ');

      const companyCheck = existing.companyCheckId
        ? await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            legalCompanyCheckRepository.findById(tx, ctx.tenantId, existing.companyCheckId as never),
          )
        : null;

      const preSignChecklist = buildPreSignChecklist({
        contractType: existing.contractType,
        offPaperPitfalls: existing.offPaperPitfalls,
        companyRiskLevel: companyCheck?.riskLevel,
        isNaturalPerson: existing.isNaturalPerson,
      });

      const acceptedFindings = existing.findings
        .filter((f) => f.decision === 'ACCEPTED' || f.decision === 'EDITED' || format === 'REPORT_DOCX' || format === 'LAWYER_PACK')
        .map((f) => ({
          findingId: f.findingId,
          title: f.title,
          originalText: f.originalText,
          finalText: f.decision === 'EDITED' && f.editedText ? f.editedText : f.suggestedText,
          explanation: f.explanation,
          severity: f.severity,
        }));

      let sourceBuffer: Buffer | undefined;
      if (existing.fileFormat === 'DOCX' && existing.sourceFileIds[0] && deps.fileStorage) {
        const downloaded = await deps.fileStorage
          .downloadFileBuffer(ctx.tenantId, existing.sourceFileIds[0].fileId)
          .catch(() => null);
        sourceBuffer = downloaded?.buffer;
      }

      const { buffer, degradedAnchorsCount } = await exportContractDocxBuffer({
        title: existing.title,
        sourceFormat: existing.fileFormat,
        sourceBuffer,
        mode: format,
        acceptedFindings,
        preSignChecklist,
        disclaimer: LEGAL_COPY.DISCLAIMER_INLINE,
      });

      const suffix =
        format === 'DOCX_REDLINE'
          ? '修订留痕版'
          : format === 'DOCX_CLEAN'
            ? '采纳净稿版'
            : format === 'LAWYER_PACK'
              ? '律师交底包'
              : '审查报告';
      const fileName = `${existing.title}-${suffix}.docx`;

      let downloadUrl = '';
      if (deps.fileStorage) {
        const signed = await deps.fileStorage.uploadTempExportAndSign({
          tenantId: ctx.tenantId,
          fileName,
          buffer,
          mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        });
        downloadUrl = signed.downloadUrl;
      } else {
        downloadUrl = `data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,${buffer.toString('base64')}`;
      }

      return {
        downloadUrl,
        fileName,
        preSignChecklist,
        degradedAnchorsCount,
        bufferBytes: buffer.byteLength,
      };
    },

    /** 14. 安全软删除并异步物理销毁 COS 原件与 Redis 解析缓存（保护在途防篡改比对） */
    async deleteAndPurge(
      ctx: TenantContext & { readonly storeIds?: readonly StoreId[] },
      reviewId: LegalContractReviewId,
    ) {
      const existing = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalContractReviewRepository.findById(tx, ctx.tenantId, reviewId),
      );
      if (!existing) throw AppError.notFound('合同审查记录不存在');
      assertLegalRecordAccess(ctx, existing, 'DELETE');

      const hasActiveDiff = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalContractDiffRepository.hasActiveRefToReview(tx, ctx.tenantId, reviewId),
      );
      if (hasActiveDiff) {
        throw AppError.conflict('该合同正在进行防篡改比对，请等待比对完成后再删除销毁原件');
      }

      await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalContractReviewRepository.softDelete(tx, ctx.tenantId, reviewId),
      );

      // 立即清理 Redis 原文解析缓存
      await deps.redis.del(RedisKeys.legalParsedDoc(ctx.tenantId, reviewId)).catch(() => undefined);

      const fileIds = existing.sourceFileIds.map((f) => f.fileId as FileId);
      if (fileIds.length > 0) {
        if (deps.asyncJobs) {
          await deps.asyncJobs.enqueueFilePurge({
            tenantId: ctx.tenantId,
            traceId: ctx.traceId,
            reviewId,
            fileIds,
          });
        } else if (deps.fileStorage) {
          await deps.fileStorage.purgeFiles(ctx.tenantId, fileIds).catch(() => undefined);
        }
      }

      return { deleted: true, purgedFileCount: fileIds.length };
    },
  };
}

export type ContractReviewService = ReturnType<typeof createContractReviewService>;
