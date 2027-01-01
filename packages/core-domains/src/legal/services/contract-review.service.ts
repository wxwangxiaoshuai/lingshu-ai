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
  legalLedgerRepository,
  proactiveBroadcastRepository,
  withTenantTransaction,
  type LegalCompanyCheckRow,
  type LegalContractReviewRow,
  type LingShuDb,
} from '@lingshu/db';
import type { CreditQueryPort } from '../../credit/credit-query.port.js';
import { assertLegalRecordAccess } from '../domain/access-guard.js';
import { sanitizeFindingCitations, type RawModelFinding } from '../domain/citation-sanitizer.js';
import { assertLegalPrecheckCredits } from '../domain/credit-precheck.js';
import { getDefaultChecklistByContractType, isLikelyNaturalPerson } from '../domain/entity-classifier.js';
import { buildPreSignChecklist, detectOffPaperPitfalls } from '../domain/off-paper-pitfalls.js';
import type { LegalAsyncJobPort, LegalFileStoragePort, LegalLlmPort } from '../ports.js';
import type { CounterpartyRiskService } from './counterparty-risk.service.js';
import { parseContractBuffer } from './document-parser.service.js';
import { exportContractDocxBuffer } from './docx-redline-exporter.service.js';
import type { LegalAuthorityService } from './legal-authority.service.js';

export interface ActivePlaybookRuleItem {
  readonly id: string;
  readonly title: string;
  readonly ruleText: string;
}

export interface LegalPlaybookQueryPort {
  listActiveForContractType(
    ctx: TenantContext,
    contractType: LegalContractType,
  ): Promise<readonly ActivePlaybookRuleItem[]>;
}

/** 确定性检查合同正文是否明显违背已启用的企业法务底线（LLM 未装配或未覆盖时的可靠兜底） */
function matchPlaybookViolationsRuleBased(
  review: LegalContractReviewRow,
  activePlaybooks: readonly ActivePlaybookRuleItem[],
  startSeq: number,
): LegalContractFinding[] {
  const matched: LegalContractFinding[] = [];
  let seq = startSeq;
  for (const pb of activePlaybooks) {
    for (const clause of review.clauses) {
      const t = clause.text;
      let triggered = false;
      if (/账期|付款/.test(pb.title + pb.ruleText) && /(?:60|90|120)\s*(?:日|天)/.test(t)) {
        triggered = true;
      } else if (/自动续约/.test(pb.title + pb.ruleText) && /自动续约|自动顺延/.test(t)) {
        triggered = true;
      } else if (/公对私|个人银行卡/.test(pb.title + pb.ruleText) && /个人账户|个人银行卡|微信转账/.test(t)) {
        triggered = true;
      } else if (/违约金/.test(pb.title + pb.ruleText) && /违约金/.test(t) && /(?:30%|40%|50%|双倍)/.test(t)) {
        triggered = true;
      }
      if (triggered) {
        matched.push({
          findingId: `fnd_${seq++}`,
          clauseId: clause.clauseId,
          severity: 'REDLINE',
          title: `触发企业底线：${pb.title}`,
          explanation: `该条款涉嫌违背贵司预设的法务底线「${pb.title}」（${pb.ruleText}），建议严格按公司底线口径修订。`,
          evidenceLevel: 'PRACTICE_SUGGESTION',
          citationKeys: [],
          originalText: t,
          suggestedText: `请按企业底线修订：${pb.ruleText}`,
          negotiationScript: `您好，我们公司内控明确要求「${pb.ruleText}」，这一条需要按标准口径微调一下，感谢配合。`,
          decision: 'PENDING',
          playbookRuleId: pb.id,
          playbookRuleTitle: pb.title,
        });
        break;
      }
    }
  }
  return matched;
}

/** 根据合同文本与条款做确定性基线风险审查（未配 LLM 或 LLM 失败时的可靠兜底） */
function buildRuleBasedFindings(
  review: LegalContractReviewRow,
  autoClauseAdvices: readonly string[],
  verifiedCitations: readonly VerifiedLegalCitation[],
  activePlaybooks: readonly ActivePlaybookRuleItem[],
): LegalContractFinding[] {
  const findings: LegalContractFinding[] = [];
  const citationKeys = verifiedCitations.slice(0, 2).map((c) => c.key);
  let seq = 1;

  // 先检查企业法务底线命中项（固化快照 ID 与标题，BR-03 历史不可变）
  const pbHits = matchPlaybookViolationsRuleBased(review, activePlaybooks, seq);
  findings.push(...pbHits);
  seq += pbHits.length;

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
 * 905/903 合同审查全生命周期核心服务（全站统一按量计费收口 + Playbook 底线注入）
 */
export function createContractReviewService(deps: {
  readonly db: LingShuDb;
  readonly redis: LegalRedisLike;
  readonly authorityService: LegalAuthorityService;
  readonly counterpartyService: CounterpartyRiskService;
  readonly creditQuery?: Pick<CreditQueryPort, 'getSpendableSummary'>;
  readonly playbookQuery?: LegalPlaybookQueryPort;
  readonly fileStorage?: LegalFileStoragePort;
  readonly asyncJobs?: LegalAsyncJobPort;
  readonly llm?: LegalLlmPort;
}) {
  return {
    /** 1. 合同 3 秒快扫（全套餐不限次、0 积分本地解析，严禁调任何付费 MCP） */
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
        dailyQuotaRemaining: null,
        pricingNotice: '按模型与数据工具实际消耗扣分',
      };
    },

    /** 2. 发起异步深度审查（最前置只读积分余额预检 + 零大额锁分 + 入队） */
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

      // 最前置只读积分余额预检（不再使用旧打包固定价 Hold 或 legal_trial_quotas）
      await assertLegalPrecheckCredits(deps.creditQuery, ctx, 1);

      const transition = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const locked = await legalContractReviewRepository.lockByIdForUpdate(tx, ctx.tenantId, reviewId);
        if (!locked) throw AppError.notFound('合同审查记录不存在');
        assertLegalRecordAccess(ctx, locked, 'WRITE');
        if (locked.status === 'QUEUED' || locked.status === 'RUNNING') {
          return { alreadyActive: true as const, status: locked.status, prevStatus: locked.status };
        }
        const nextCounterparty = input.counterpartyName?.trim() ?? locked.counterpartyName;
        const nextIsNatural =
          input.isNaturalPerson ?? isLikelyNaturalPerson(nextCounterparty);
        await legalContractReviewRepository.updateFields(tx, ctx.tenantId, reviewId, {
          contractType: input.contractType ?? locked.contractType,
          myPartyRole: input.myPartyRole ?? locked.myPartyRole,
          counterpartyName: nextCounterparty,
          isNaturalPerson: nextIsNatural,
          storeId:
            input.storeId !== undefined
              ? input.storeId
              : ((locked.storeId as StoreId | null) ?? null),
          strictness: input.strictness ?? locked.strictness,
          enabledChecklist:
            input.enabledChecklist ??
            (locked.enabledChecklist.length > 0
              ? locked.enabledChecklist
              : getDefaultChecklistByContractType(input.contractType ?? locked.contractType)),
          customFocus: input.customFocus ?? locked.customFocus,
          status: 'QUEUED',
          currentStep: 1,
          billingStage: 'NONE',
          billingHoldId: null,
          heldPoints: 0,
          qccStagePoints: 0,
          cancelRequestedAt: null,
          errorMessage: null,
        });
        return { alreadyActive: false as const, status: 'QUEUED' as const, prevStatus: locked.status };
      });

      if (transition.alreadyActive) {
        return { reviewId, status: transition.status, jobId: reviewId };
      }

      let jobId: string = reviewId;
      if (deps.asyncJobs) {
        try {
          jobId = await deps.asyncJobs.enqueueContractReview({
            tenantId: ctx.tenantId,
            userId: ctx.userId,
            role: ctx.role,
            traceId: ctx.traceId,
            reviewId,
            enableCompanyCheck: input.enableCompanyCheck ?? true,
          });
        } catch (err) {
          // 入队失败立即将仍处于 QUEUED 的记录回滚到前序状态，防止永久卡死无法重试（D-07）
          await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
            const cur = await legalContractReviewRepository.lockByIdForUpdate(tx, ctx.tenantId, reviewId);
            if (cur && cur.status === 'QUEUED') {
              await legalContractReviewRepository.updateFields(tx, ctx.tenantId, reviewId, {
                status: transition.prevStatus,
                errorMessage: '审查任务入队失败，请稍后重试',
              });
            }
          }).catch(() => undefined);
          throw err;
        }
      } else {
        await this.executeReviewPipeline(ctx, reviewId, {
          enableCompanyCheck: input.enableCompanyCheck ?? true,
        });
      }

      return { reviewId, jobId, status: 'QUEUED' as const };
    },

    /** 3. 异步 Worker 执行管道（按已实际发生的 MCP + LLM_TOKEN 实耗累计 + Playbook 注入） */
    async executeReviewPipeline(
      ctx: TenantContext,
      reviewId: LegalContractReviewId,
      opts: { readonly enableCompanyCheck: boolean },
    ): Promise<void> {
      let actualChargedPoints = 0;

      const checkCancelledWithLock = async (): Promise<boolean> => {
        const cancelled = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          const row = await legalContractReviewRepository.lockByIdForUpdate(tx, ctx.tenantId, reviewId);
          if (!row || row.status === 'CANCELLED') return true;
          if (!row.cancelRequestedAt) return false;
          await legalContractReviewRepository.updateFields(tx, ctx.tenantId, reviewId, {
            status: 'CANCELLED',
            chargedPoints: Math.max(row.chargedPoints, actualChargedPoints),
          });
          return true;
        });
        return cancelled;
      };

      try {
        // 阶段 1：原子行锁校验并跃迁 RUNNING
        const review = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          const locked = await legalContractReviewRepository.lockByIdForUpdate(tx, ctx.tenantId, reviewId);
          if (!locked || locked.status !== 'QUEUED' || locked.cancelRequestedAt) return null;
          actualChargedPoints = locked.chargedPoints;
          return legalContractReviewRepository.updateFields(tx, ctx.tenantId, reviewId, {
            status: 'RUNNING',
            currentStep: 1,
          });
        });
        if (!review) {
          await checkCancelledWithLock();
          return;
        }

        // 阶段 2：企查查相对方背调（按工具 meterKey 独立实时扣分）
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
                chargedPoints: actualChargedPoints,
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
          actualChargedPoints += qccOutcome.chargedPoints;
          await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            legalContractReviewRepository.updateFields(tx, ctx.tenantId, reviewId, {
              companyCheckId: companyCheckRow!.id,
              billingStage: 'QCC_DONE',
              currentStep: 2,
              chargedPoints: actualChargedPoints,
            }),
          );
        }

        if (await checkCancelledWithLock()) return;
        await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          legalContractReviewRepository.updateFields(tx, ctx.tenantId, reviewId, {
            billingStage: 'REVIEW_STARTED',
            currentStep: 3,
          }),
        );

        // 阶段 3 & 4：加载企业法务底线 + 纸面外防坑复核 + 北大法宝法规核验 + 条款深度审查
        const activePlaybooks = deps.playbookQuery
          ? await deps.playbookQuery.listActiveForContractType(ctx, review.contractType).catch(() => [])
          : [];
        const playbookById = new Map(activePlaybooks.map((p) => [p.id, p]));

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
        actualChargedPoints += lawSearchRes.chargedPoints;
        const verifiedCitations = lawSearchRes.citations;

        let findings: LegalContractFinding[] | null = null;
        if (deps.llm) {
          const invokeLlm = async () => {
            const payload = {
              ctx,
              systemPrompt:
                '你是畅营家 AI 法务官。请按 JSON 返回 { summary, findings }，正文 explanation 严禁内嵌 [法:N] 标记，法源键仅放 citationKeys。若条款违背企业法务底线(companyPlaybooks)，请将该项 severity 置为 REDLINE 并填入对应 playbookRuleId 与 playbookRuleTitle；若企业底线与国家强制性法律冲突，以国家强制法为准并在 explanation 中温和提示。',
              userPrompt: JSON.stringify({
                contractType: review.contractType,
                myPartyRole: review.myPartyRole,
                strictness: review.strictness,
                checklist: review.enabledChecklist,
                customFocus: review.customFocus,
                companyPlaybooks: activePlaybooks,
                clauses: review.clauses.slice(0, 80),
                availableCitationKeys: verifiedCitations.map((c) => ({ key: c.key, title: c.title })),
              }),
            };
            if (deps.llm!.generateJsonWithUsage) {
              const res = await deps.llm!.generateJsonWithUsage<{
                readonly findings?: Array<RawModelFinding & { readonly playbookRuleId?: string; readonly playbookRuleTitle?: string }>;
                readonly summary?: string;
              }>(payload);
              if (!res) return null;
              actualChargedPoints += res.chargedPoints;
              return res.data;
            }
            return deps.llm!.generateJson<{
              readonly findings?: Array<RawModelFinding & { readonly playbookRuleId?: string; readonly playbookRuleTitle?: string }>;
              readonly summary?: string;
            }>(payload);
          };

          const llmRes = await invokeLlm();
          if (llmRes?.findings && llmRes.findings.length > 0) {
            const registry = new Map(verifiedCitations.map((c) => [c.key, c]));
            findings = llmRes.findings.map((raw, idx) => {
              const s = sanitizeFindingCitations(raw, registry);
              const pbHit = raw.playbookRuleId ? playbookById.get(raw.playbookRuleId) : undefined;
              return {
                findingId: `fnd_${idx + 1}`,
                clauseId: s.clauseId,
                severity: pbHit ? 'REDLINE' : s.severity,
                title: s.title,
                explanation: s.explanation,
                evidenceLevel: s.evidenceLevel,
                citationKeys: s.citationKeys,
                originalText: s.originalText,
                suggestedText: s.suggestedText,
                negotiationScript: s.negotiationScript,
                decision: 'PENDING' as const,
                ...(pbHit ? { playbookRuleId: pbHit.id, playbookRuleTitle: pbHit.title } : {}),
              };
            });
          }
        }

        if (!findings) {
          findings = buildRuleBasedFindings(review, autoClauseAdvices, verifiedCitations, activePlaybooks);
        }

        const redCount = findings.filter((f) => f.severity === 'REDLINE').length;
        const negCount = findings.filter((f) => f.severity === 'NEGOTIABLE').length;
        const missCount = findings.filter((f) => f.severity === 'MISSING').length;
        const summary = `审查完成：共识别 ${redCount} 项红线必改、${negCount} 项可谈筹码、${missCount} 项缺失建议条款，及 ${offPaperPitfalls.length} 项纸面外防坑提示。`;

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
            chargedPoints: actualChargedPoints,
          });
          return { claimed: true as const, title: locked.title };
        });
        if (!claim.claimed) return;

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
        await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          const locked = await legalContractReviewRepository.lockByIdForUpdate(tx, ctx.tenantId, reviewId);
          if (
            !locked ||
            locked.status === 'CANCELLED' ||
            locked.status === 'COMPLETED' ||
            locked.status === 'FAILED'
          ) {
            return;
          }
          await legalContractReviewRepository.updateFields(tx, ctx.tenantId, reviewId, {
            status: 'FAILED',
            chargedPoints: Math.max(locked.chargedPoints, actualChargedPoints),
            errorMessage: err instanceof Error ? err.message.slice(0, 300) : '合同审查执行异常',
          });
        }).catch(() => undefined);
        throw err;
      }
    },

    /** 4. 简称未命中 3 选 1 确认续跑（限 1 次重试） */
    async confirmCounterpartyAndResume(
      ctx: TenantContext & { readonly storeIds?: readonly StoreId[] },
      reviewId: LegalContractReviewId,
      input: { readonly companyName: string; readonly isNaturalPerson?: boolean },
    ) {
      const prevSnapshot = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const locked = await legalContractReviewRepository.lockByIdForUpdate(tx, ctx.tenantId, reviewId);
        if (!locked) throw AppError.notFound('合同审查记录不存在');
        assertLegalRecordAccess(ctx, locked, 'WRITE');

        if (locked.status !== 'AWAITING_COUNTERPARTY_CONFIRM') {
          throw AppError.validation({ status: ['当前审查任务不在等待相对方确认状态'] });
        }
        if (locked.retryCompanyCount >= LEGAL_REVIEW_LIMITS.MAX_COUNTERPARTY_RETRIES) {
          throw AppError.validation({ retryCompanyCount: ['重试相对方核验次数已达上限（1 次）'] });
        }

        await legalContractReviewRepository.updateFields(tx, ctx.tenantId, reviewId, {
          counterpartyName: input.companyName.trim(),
          isNaturalPerson: input.isNaturalPerson ?? false,
          retryCompanyCount: locked.retryCompanyCount + 1,
          status: 'QUEUED',
          awaitingConfirmUntil: null,
          counterpartyCandidates: [],
        });
        return {
          retryCompanyCount: locked.retryCompanyCount,
          awaitingConfirmUntil: locked.awaitingConfirmUntil,
          counterpartyCandidates: locked.counterpartyCandidates,
        };
      });

      if (deps.asyncJobs) {
        try {
          await deps.asyncJobs.enqueueContractReview({
            tenantId: ctx.tenantId,
            userId: ctx.userId,
            role: ctx.role,
            traceId: ctx.traceId,
            reviewId,
            enableCompanyCheck: true,
          });
        } catch (err) {
          // 入队失败恢复至 AWAITING_COUNTERPARTY_CONFIRM 与原重试计数，防止永久卡死（D-07）
          await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
            const cur = await legalContractReviewRepository.lockByIdForUpdate(tx, ctx.tenantId, reviewId);
            if (cur && cur.status === 'QUEUED') {
              await legalContractReviewRepository.updateFields(tx, ctx.tenantId, reviewId, {
                status: 'AWAITING_COUNTERPARTY_CONFIRM',
                retryCompanyCount: prevSnapshot.retryCompanyCount,
                awaitingConfirmUntil: prevSnapshot.awaitingConfirmUntil,
                counterpartyCandidates: prevSnapshot.counterpartyCandidates,
              });
            }
          }).catch(() => undefined);
          throw err;
        }
      } else {
        await this.executeReviewPipeline(ctx, reviewId, { enableCompanyCheck: true });
      }
      return { reviewId, status: 'QUEUED' as const };
    },

    /** 5. 暂挂 30 分钟超时自动取消（自然按已实际发生消耗留存） */
    async handleAwaitingConfirmTimeout(ctx: TenantContext, reviewId: LegalContractReviewId): Promise<boolean> {
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const row = await legalContractReviewRepository.lockByIdForUpdate(tx, ctx.tenantId, reviewId);
        if (!row || row.status !== 'AWAITING_COUNTERPARTY_CONFIRM') return false;
        await legalContractReviewRepository.updateFields(tx, ctx.tenantId, reviewId, {
          status: 'CANCELLED',
          errorMessage: '相对方企业简称确认超时（30 分钟），已自动取消',
        });
        return true;
      });
    },

    /** 6. 用户主动取消审查（自然按已实际发生的 MCP / LLM 调用实耗结算，零大额锁分折算） */
    async cancelReview(
      ctx: TenantContext & { readonly storeIds?: readonly StoreId[] },
      reviewId: LegalContractReviewId,
    ) {
      const outcome = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const row = await legalContractReviewRepository.lockByIdForUpdate(tx, ctx.tenantId, reviewId);
        if (!row) throw AppError.notFound('合同审查记录不存在');
        assertLegalRecordAccess(ctx, row, 'WRITE');

        if (row.status === 'COMPLETED' || row.status === 'FAILED' || row.status === 'CANCELLED') {
          return { row, settledPoints: row.chargedPoints };
        }

        const updated = await legalContractReviewRepository.updateFields(tx, ctx.tenantId, reviewId, {
          status: 'CANCELLED',
          cancelRequestedAt: new Date(),
        });
        return { row: updated!, settledPoints: updated!.chargedPoints };
      });

      return {
        status: 'CANCELLED' as const,
        settledPoints: outcome.settledPoints,
        refundedPoints: 0,
        preservedCompanyCheckId: outcome.row.companyCheckId,
      };
    },

    /** 7. 查单条详情（含防剧透守卫 + 903 已关联履约台账 ID） */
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

      const linkedLedger = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalLedgerRepository.findBySourceReviewId(tx, ctx.tenantId, reviewId),
      );

      return {
        ...row,
        companyCheck,
        linkedLedgerId: linkedLedger?.id ?? null,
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

    /** 11. 单条风险追问（已移除 5 次免费计数特例，统一走最前置预检 + LLM_TOKEN 实耗结算） */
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

      const target = existing.findings.find((f) => f.findingId === findingId);
      if (!target) throw AppError.notFound('未找到对应风险批注');

      await assertLegalPrecheckCredits(deps.creditQuery, ctx, 1);

      let candidateText = `${target.suggestedText}（已按您的要求调整：${input.question.trim()}，并补充双向对等书面确认机制）`;
      let diffSummary = `结合追问「${input.question.trim().slice(0, 40)}」生成的折中修订表述，点击「应用新建议」即可覆盖原修订稿。`;
      let chargedPoints = 0;

      if (deps.llm?.generateJsonWithUsage) {
        const llmRes = await deps.llm.generateJsonWithUsage<{
          readonly candidateText?: string;
          readonly diffSummary?: string;
        }>({
          ctx,
          systemPrompt: '你是畅营家 AI 法务官。请按用户追问重写该合同条款建议稿，返回 JSON { "candidateText": "...", "diffSummary": "..." }。',
          userPrompt: JSON.stringify({
            findingTitle: target.title,
            originalText: target.originalText,
            currentSuggestedText: target.suggestedText,
            userQuestion: input.question.trim(),
          }),
        });
        if (llmRes) {
          chargedPoints = llmRes.chargedPoints;
          if (llmRes.data.candidateText?.trim()) candidateText = llmRes.data.candidateText.trim();
          if (llmRes.data.diffSummary?.trim()) diffSummary = llmRes.data.diffSummary.trim();
        }
      }

      const nextFindings = existing.findings.map((f) =>
        f.findingId === findingId
          ? {
              ...f,
              followups: [
                ...(f.followups ?? []).slice(-19),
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

      await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalContractReviewRepository.updateFields(tx, ctx.tenantId, reviewId, {
          findings: nextFindings,
          followupUsedCount: existing.followupUsedCount + 1,
          chargedPoints: existing.chargedPoints + chargedPoints,
        }),
      );

      return {
        candidateText,
        diffSummary,
        chargedPoints,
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

      await deps.redis.del(RedisKeys.legalParsedDoc(ctx.tenantId, reviewId)).catch(() => undefined);

      const fileIds = existing.sourceFileIds.map((f) => f.fileId as FileId);
      if (fileIds.length > 0) {
        if (deps.asyncJobs) {
          await deps.asyncJobs.enqueueFilePurge({
            tenantId: ctx.tenantId,
            traceId: ctx.traceId,
            entityId: reviewId,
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
