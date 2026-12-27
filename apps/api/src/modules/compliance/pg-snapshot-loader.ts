import {
  COMPLIANCE_LIMITS,
  type ComplianceWordId,
  type Logger,
  type TenantId,
} from '@lingshu/shared';
import {
  auditRepository,
  complianceEvolutionRepository,
  complianceRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import type {
  ComplianceAuditSinkPort,
  ComplianceCandidateRecorderPort,
  ComplianceSnapshotLoaderPort,
  DfaRuleEntry,
} from '@lingshu/compliance';

/** 基于真实 PG 的合规快照加载器（每次加载强制走 withTenantTransaction 显式 tenantId） */
export function createPgComplianceSnapshotLoader(db: LingShuDb): ComplianceSnapshotLoaderPort {
  return {
    async load(input) {
      return withTenantTransaction(db, input.tenantId, async (tx) => {
        const [entries, evolvedReplacements, policy] = await Promise.all([
          complianceRepository.loadEffectiveWordEntries(
            tx,
            input.tenantId,
            input.industry,
            input.channel,
          ),
          complianceEvolutionRepository.loadActiveEvolvedReplacements(tx, input.tenantId),
          complianceRepository.getTenantPolicy(tx, input.tenantId),
        ]);

        const nowMs = Date.now();
        const rules: DfaRuleEntry[] = [];
        const activeWhitelist = new Set<string>();

        for (const row of entries) {
          if (row.layer === 'TENANT_WHITELIST') {
            // 持证白名单：过期后自动忽略，不再豁免
            if (!row.expiresAt || row.expiresAt.getTime() > nowMs) {
              activeWhitelist.add(row.normalizedWord);
            }
            continue;
          }
          rules.push({
            wordId: row.id as ComplianceWordId,
            word: row.word,
            normalizedWord: row.normalizedWord,
            matchMode: row.matchMode,
            safePhrases: Array.isArray(row.safePhrases) ? row.safePhrases : [],
            severity: row.severity,
            allowTenantWhitelist: row.allowTenantWhitelist,
            layer: row.layer,
            category: row.category,
            legalBasis: row.legalBasis,
            suggestedReplacement: row.suggestedReplacement,
          });
        }

        return {
          rules,
          activeWhitelist,
          evolvedReplacements,
          reachStartMinute: policy?.reachStartMinute ?? COMPLIANCE_LIMITS.DEFAULT_REACH_START_MINUTE,
          reachEndMinute: policy?.reachEndMinute ?? COMPLIANCE_LIMITS.DEFAULT_REACH_END_MINUTE,
        };
      });
    },
  };
}

/** 桥接既有 audit_logs 表的脱敏合规审计落库适配器 */
export function createPgComplianceAuditSink(
  db: LingShuDb,
  logger: Logger,
): ComplianceAuditSinkPort {
  return {
    async record(event) {
      try {
        await withTenantTransaction(db, event.ctx.tenantId, async (tx) => {
          await auditRepository.append(tx, {
            tenantId: event.ctx.tenantId,
            actorUserId: event.ctx.userId,
            action: event.action,
            targetType: event.targetType,
            targetId: event.targetId,
            traceId: event.ctx.traceId,
            clientIp: event.ctx.clientIp ?? null,
            afterSnapshot: event.metadata,
          });
        });
      } catch (err) {
        logger.warn({ err, traceId: event.ctx.traceId, action: event.action }, '写入合规审计日志失败');
      }
    },
  };
}

/** 将 Tier 2 复检通过的词级替换对写入租户级候选池 */
export function createPgComplianceCandidateRecorder(
  db: LingShuDb,
  logger: Logger,
): ComplianceCandidateRecorderPort {
  return {
    async recordWordCandidates(tenantId: TenantId, pairs) {
      if (pairs.length === 0) return;
      try {
        await withTenantTransaction(db, tenantId, async (tx) => {
          for (const pair of pairs) {
            await complianceEvolutionRepository.upsertTenantCandidate(tx, tenantId, {
              normalizedWord: pair.normalizedWord,
              candidateReplacement: pair.replacement,
              source: 'LLM_EVOLVED',
            });
          }
        });
      } catch (err) {
        logger.warn({ err, tenantId }, '写入租户级改写候选池失败');
      }
    },
  };
}
