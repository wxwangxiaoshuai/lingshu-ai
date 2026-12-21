import type {
  ComplianceChannel,
  ComplianceCheckRequest,
  ComplianceCheckResult,
  ComplianceDecision,
  ComplianceFieldCheckResult,
  ComplianceFieldValue,
  ComplianceHit,
  ComplianceRewriteProvider,
  ComplianceRewriteRequest,
  ComplianceRewriteResult,
  Logger,
  RewriteChangeSummary,
  TenantContext,
} from '@lingshu/shared';
import {
  createDefaultRuleRewriteAdapter,
  createNoopSemanticReviewAdapter,
} from './adapters/defaults.js';
import type { CompiledComplianceSnapshot, VersionedSnapshotCache } from './cache/versioned-snapshot.js';
import {
  applyStaticReplacementsReverse,
  mergeNonOverlappingHits,
  scanWithDfa,
} from './domain/dfa-engine.js';
import { isEligibleWordLevelCandidate } from './domain/evolution.js';
import { scanAntiDiversionHits } from './domain/anti-diversion.js';
import { checkAiDisclosure, checkReachSchedule } from './domain/policy-checks.js';
import type {
  ComplianceAuditSinkPort,
  ComplianceCandidateRecorderPort,
  ComplianceRewritePort,
  ComplianceSemanticReviewPort,
  WordReplacementPair,
} from './ports/index.js';

export interface ComplianceGuardServiceDeps {
  readonly snapshotCache: VersionedSnapshotCache;
  readonly logger: Logger;
  readonly rewritePort?: ComplianceRewritePort;
  readonly semanticReviewPort?: ComplianceSemanticReviewPort;
  readonly auditSink?: ComplianceAuditSinkPort;
  readonly candidateRecorder?: ComplianceCandidateRecorderPort;
}

export interface ComplianceGuardService {
  checkFields(ctx: TenantContext, input: ComplianceCheckRequest): Promise<ComplianceCheckResult>;
  rewriteFields(ctx: TenantContext, input: ComplianceRewriteRequest): Promise<ComplianceRewriteResult>;
}

function decisionRank(d: ComplianceDecision): number {
  if (d === 'BLOCK') return 2;
  if (d === 'WARN') return 1;
  return 0;
}

function maxDecision(a: ComplianceDecision, b: ComplianceDecision): ComplianceDecision {
  return decisionRank(a) >= decisionRank(b) ? a : b;
}

function flattenRequestFields(
  text?: string,
  fields?: Record<string, ComplianceFieldValue>,
): Array<{ fieldPath: string; value: string; parentKey?: string; arrayIndex?: number }> {
  const result: Array<{ fieldPath: string; value: string; parentKey?: string; arrayIndex?: number }> = [];
  if (text !== undefined) {
    result.push({ fieldPath: 'text', value: text });
  }
  if (fields) {
    for (const [key, val] of Object.entries(fields)) {
      if (typeof val === 'string') {
        result.push({ fieldPath: key, value: val });
      } else {
        val.forEach((item, idx) => {
          result.push({ fieldPath: `${key}[${idx}]`, value: item, parentKey: key, arrayIndex: idx });
        });
      }
    }
  }
  return result;
}

function scanSingleField(
  snapshot: CompiledComplianceSnapshot,
  channel: ComplianceChannel,
  fieldPath: string,
  text: string,
): ComplianceFieldCheckResult {
  const dfaHits = scanWithDfa(snapshot.dfa, text, {
    activeWhitelist: snapshot.activeWhitelist,
    evolvedReplacements: snapshot.evolvedReplacements,
  });
  // 933：小红书/抖音强反导流双路扫描内聚于统一扫描管线，覆盖 checkFields 与 rewriteFields 二次复检
  const antiDiversionHits = scanAntiDiversionHits(channel, text);
  const hits = antiDiversionHits.length > 0 ? [...dfaHits, ...antiDiversionHits] : dfaHits;
  let blockCount = 0;
  let warnCount = 0;
  for (const h of hits) {
    if (h.severity === 'BLOCK') blockCount++;
    else warnCount++;
  }
  const decision: ComplianceDecision = blockCount > 0 ? 'BLOCK' : warnCount > 0 ? 'WARN' : 'PASS';
  return { fieldPath, decision, blockCount, warnCount, hits };
}

/** 创建全域合规闸门服务（纯领域编排，事务外执行 LLM Port） */
export function createComplianceGuardService(
  deps: ComplianceGuardServiceDeps,
): ComplianceGuardService {
  const rewritePort = deps.rewritePort ?? createDefaultRuleRewriteAdapter();
  const semanticReviewPort = deps.semanticReviewPort ?? createNoopSemanticReviewAdapter();

  async function rewriteSingleText(
    ctx: TenantContext,
    snapshot: CompiledComplianceSnapshot,
    channel: ComplianceChannel,
    fieldPath: string,
    original: string,
    hits: readonly ComplianceHit[],
    mode: 'auto' | 'full_polish',
  ): Promise<{
    text: string;
    provider: ComplianceRewriteProvider;
    recheck: ComplianceFieldCheckResult;
    changes: RewriteChangeSummary[];
    evolvedPairs: WordReplacementPair[];
  }> {
    const nonOverlapping = mergeNonOverlappingHits(hits);
    const allHaveStatic =
      nonOverlapping.length > 0 && nonOverlapping.every((h) => Boolean(h.suggestedReplacement));

    // Tier 1：静态替换优先（租户 ACTIVE 进化词 > 平台 ACTIVE 进化词 > 词条默认建议词）
    if (mode === 'auto' && allHaveStatic) {
      const staticOut = applyStaticReplacementsReverse(original, nonOverlapping, (h) => h.suggestedReplacement);
      const recheck = scanSingleField(snapshot, channel, fieldPath, staticOut.text);
      if (recheck.blockCount === 0) {
        return {
          text: staticOut.text,
          provider: 'rule_static',
          recheck,
          changes: staticOut.applied.map((a) => ({
            fieldPath,
            originalWord: a.hit.word,
            normalizedWord: a.hit.normalizedWord,
            replacement: a.replacement,
            provider: 'rule_static',
          })),
          evolvedPairs: [],
        };
      }
    }

    // Tier 2：调用 ComplianceRewritePort 并强制二次 DFA + 反导流复检（最多重试 1 次）
    let candidate = await rewritePort.rewrite({ ctx, fieldPath, text: original, hits: nonOverlapping, mode });
    let recheck = scanSingleField(snapshot, channel, fieldPath, candidate.rewrittenText);
    if (recheck.blockCount > 0) {
      candidate = await rewritePort.rewrite({
        ctx,
        fieldPath,
        text: candidate.rewrittenText,
        hits: mergeNonOverlappingHits(recheck.hits),
        mode,
      });
      recheck = scanSingleField(snapshot, channel, fieldPath, candidate.rewrittenText);
    }

    const provider: ComplianceRewriteProvider = allHaveStatic && mode === 'auto' ? 'hybrid' : 'llm';
    const eligiblePairs =
      recheck.blockCount === 0
        ? candidate.wordPairs.filter((p) => isEligibleWordLevelCandidate(p.originalWord, p.replacement))
        : [];

    return {
      text: candidate.rewrittenText,
      provider,
      recheck,
      changes: candidate.wordPairs.map((p) => ({
        fieldPath,
        originalWord: p.originalWord,
        normalizedWord: p.normalizedWord,
        replacement: p.replacement,
        provider,
      })),
      evolvedPairs: eligiblePairs,
    };
  }

  return {
    async checkFields(ctx, input) {
      const channel = input.channel ?? 'GENERAL';
      const snapshot = await deps.snapshotCache.getSnapshot({
        tenantId: ctx.tenantId,
        industry: input.industry,
        channel,
      });

      const entries = flattenRequestFields(input.text, input.fields);
      const fieldResults = entries.map((e) => scanSingleField(snapshot, channel, e.fieldPath, e.value));

      let blockCount = 0;
      let warnCount = 0;
      let decision: ComplianceDecision = 'PASS';
      const affectedFields: string[] = [];

      for (const fr of fieldResults) {
        blockCount += fr.blockCount;
        warnCount += fr.warnCount;
        decision = maxDecision(decision, fr.decision);
        if (fr.decision !== 'PASS') affectedFields.push(fr.fieldPath);
      }

      // 触达时段校验（外呼或传入 scheduledAt 时触发）
      const needSchedule = input.scheduledAt !== undefined || input.scene === 'outbound_call';
      const scheduleCheck = needSchedule
        ? checkReachSchedule({
            scheduledAt: input.scheduledAt,
            windowStartMinute: snapshot.reachStartMinute,
            windowEndMinute: snapshot.reachEndMinute,
          })
        : null;
      if (scheduleCheck && !scheduleCheck.allowed) {
        decision = maxDecision(decision, scheduleCheck.decision);
        blockCount++;
      }

      // AI 标识分级校验
      const combinedText = entries.map((e) => e.value).join('\n');
      const aiDisclosureCheck = input.scene
        ? checkAiDisclosure({
            scene: input.scene,
            aiDisclosureIncluded: input.aiDisclosureIncluded,
            combinedText,
          })
        : null;
      if (aiDisclosureCheck && aiDisclosureCheck.decision !== 'PASS') {
        decision = maxDecision(decision, aiDisclosureCheck.decision);
        if (aiDisclosureCheck.decision === 'BLOCK') blockCount++;
        else warnCount++;
      }

      // 可选语义复核扩展（默认 Noop，不阻塞）
      if (decision !== 'BLOCK' && combinedText.length > 0) {
        const allHits = fieldResults.flatMap((f) => f.hits);
        const semantic = await semanticReviewPort.review({ ctx, text: combinedText, dfaHits: allHits });
        decision = maxDecision(decision, semantic.decision);
      }

      // 脱敏审计落库：严禁记录明文正文，仅记录命中数、词条编码与决策结果
      if (deps.auditSink && decision !== 'PASS') {
        await deps.auditSink.record({
          ctx,
          action: 'compliance.check.flagged',
          targetType: 'compliance_check',
          targetId: snapshot.version,
          metadata: {
            decision,
            blockCount,
            warnCount,
            affectedFields,
            channel: input.channel ?? 'GENERAL',
            scene: input.scene ?? null,
          },
        });
      }

      return {
        decision,
        blockCount,
        warnCount,
        affectedFields,
        fields: fieldResults,
        scheduleCheck,
        aiDisclosureCheck,
        snapshotVersion: snapshot.version,
      };
    },

    async rewriteFields(ctx, input) {
      const channel = input.channel ?? 'GENERAL';
      const snapshot = await deps.snapshotCache.getSnapshot({
        tenantId: ctx.tenantId,
        industry: input.industry,
        channel,
      });

      const entries = flattenRequestFields(input.text, input.fields);
      const targetSet = input.targetFields ? new Set(input.targetFields) : null;
      const changes: RewriteChangeSummary[] = [];
      const remainingFields: ComplianceFieldCheckResult[] = [];
      const allEvolvedPairs: WordReplacementPair[] = [];
      const providers = new Set<ComplianceRewriteProvider>();

      let rewrittenText = input.text;
      const rewrittenFields: Record<string, ComplianceFieldValue> | undefined = input.fields
        ? structuredClone(input.fields)
        : undefined;

      for (const entry of entries) {
        const initial = scanSingleField(snapshot, channel, entry.fieldPath, entry.value);
        const isTargeted = !targetSet || targetSet.has(entry.fieldPath) || (entry.parentKey && targetSet.has(entry.parentKey));
        const rewriteMode = input.mode ?? 'auto';
        // 自动改写只处理命中的敏感词；全文润色即使没有命中也要调用模型，否则按钮看起来没有反应
        const shouldRewrite = Boolean(isTargeted) && (initial.hits.length > 0 || rewriteMode === 'full_polish');
        if (!shouldRewrite) {
          remainingFields.push(initial);
          continue;
        }

        const out = await rewriteSingleText(ctx, snapshot, channel, entry.fieldPath, entry.value, initial.hits, rewriteMode);
        providers.add(out.provider);
        changes.push(...out.changes);
        remainingFields.push(out.recheck);
        allEvolvedPairs.push(...out.evolvedPairs);

        if (entry.fieldPath === 'text' && input.text !== undefined) {
          rewrittenText = out.text;
        } else if (rewrittenFields) {
          if (entry.parentKey !== undefined && entry.arrayIndex !== undefined) {
            const arr = rewrittenFields[entry.parentKey];
            if (Array.isArray(arr)) arr[entry.arrayIndex] = out.text;
          } else {
            rewrittenFields[entry.fieldPath] = out.text;
          }
        }
      }

      if (allEvolvedPairs.length > 0 && deps.candidateRecorder) {
        await deps.candidateRecorder.recordWordCandidates(ctx.tenantId, allEvolvedPairs);
      }

      let finalDecision: ComplianceDecision = 'PASS';
      for (const f of remainingFields) {
        finalDecision = maxDecision(finalDecision, f.decision);
      }
      const providerMode: ComplianceRewriteProvider =
        providers.size === 0
          ? 'none'
          : providers.size === 1
            ? [...providers][0]!
            : 'hybrid';

      if (deps.auditSink && changes.length > 0) {
        await deps.auditSink.record({
          ctx,
          action: 'compliance.rewrite.executed',
          targetType: 'compliance_rewrite',
          targetId: snapshot.version,
          metadata: {
            passed: finalDecision !== 'BLOCK',
            decision: finalDecision,
            providerMode,
            changedCount: changes.length,
          },
        });
      }

      return {
        passed: finalDecision !== 'BLOCK',
        decision: finalDecision,
        providerMode,
        rewrittenText,
        rewrittenFields,
        changes,
        remainingFields,
      };
    },
  };
}
