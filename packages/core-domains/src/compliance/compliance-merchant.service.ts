import {
  AppError,
  COMPLIANCE_CHAT_BATCH_MAX_WORDS,
  COMPLIANCE_LIMITS,
  type ComplianceCheckRequest,
  type ComplianceDictId,
  type ComplianceMatchMode,
  type ComplianceRewriteFeedbackRequest,
  type ComplianceRewriteRequest,
  type ComplianceSeverity,
  type ComplianceWordId,
  type FileId,
  type Logger,
  type RewriteCandidateId,
  type TenantComplianceDictLayer,
  type TenantContext,
  type TenantIndustry,
} from '@lingshu/shared';
import {
  auditRepository,
  complianceEvolutionRepository,
  complianceRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import type { FileQueryPort, FileService } from '../file/index.js';
import {
  computeWilsonScoreBps,
  createDefaultWilsonCandidateScorer,
  isCandidateGenericEnough,
  isEligibleWordLevelCandidate,
  isWithinLegalReachWindow,
  meetsPromotionThreshold,
  normalizeComplianceWord,
  shouldPromoteCandidateOverIncumbent,
  type ComplianceGuardService,
  type RewriteCandidateScorerPort,
  type VersionedSnapshotCache,
} from '@lingshu/compliance';

export interface ComplianceMerchantServiceDeps {
  readonly db: LingShuDb;
  readonly snapshotCache: VersionedSnapshotCache;
  readonly guardService: ComplianceGuardService;
  readonly fileQueryPort?: FileQueryPort;
  readonly fileService?: FileService;
  readonly candidateScorer?: RewriteCandidateScorerPort;
  readonly logger: Logger;
}

function whitelistRejectMessage(
  word: string,
  kind: 'redline' | 'absent',
  suggestion: string | null,
): string {
  if (kind === 'redline') {
    return `「${word}」是平台不可豁免的红线词，不能凭资质证明加白。`;
  }
  if (suggestion) {
    return `「${word}」不在可持证清单中。接近的可持证词是「${suggestion}」，请从清单里选择。普通产品说法不用加白。`;
  }
  return `「${word}」不在可持证清单中。持证白名单只能选择平台已开放的功效或资质宣称，普通说法不用加白。`;
}

function isPgUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const rec = err as { code?: unknown; cause?: { code?: unknown } };
  return rec.code === '23505' || rec.cause?.code === '23505';
}

/** 商家端合规词库、策略、自检、分层改写与采纳反馈进化服务 */
export function createComplianceMerchantService(deps: ComplianceMerchantServiceDeps) {
  const defaultScorer = createDefaultWilsonCandidateScorer();
  const scorer = deps.candidateScorer ?? defaultScorer;

  async function scoreCandidateSafely(input: Parameters<RewriteCandidateScorerPort['compare']>[0]) {
    try {
      return await scorer.compare(input);
    } catch (err) {
      deps.logger.warn({ err, word: input.word }, '候选词决策打分端口异常，降级为 Wilson 规则打分');
      return defaultScorer.compare(input);
    }
  }

  return {
    async listEntries(
      ctx: TenantContext,
      q: {
        page: number;
        pageSize: number;
        layer?: TenantComplianceDictLayer;
        keyword?: string;
        severity?: ComplianceSeverity;
        isActive?: boolean;
      },
    ) {
      return withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        complianceRepository.listTenantEntries(tx, ctx.tenantId, q),
      );
    },

    async listWhitelistableWords(ctx: TenantContext, industry?: TenantIndustry) {
      return withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        complianceRepository.listWhitelistablePlatformWords(tx, industry),
      );
    },

    async createEntry(
      ctx: TenantContext,
      input: {
        layer: TenantComplianceDictLayer;
        word: string;
        matchMode: ComplianceMatchMode;
        safePhrases: string[];
        severity: ComplianceSeverity;
        category?: string;
        legalBasis?: string;
        suggestedReplacement?: string | null;
        qualificationNote?: string;
        qualificationFileId?: FileId | null;
        expiresAt?: string | null;
      },
    ) {
      const normalizedWord = normalizeComplianceWord(input.word);
      if (!normalizedWord) {
        throw AppError.validation({ word: ['词条归一化后不能为空'] });
      }

      if (input.layer === 'TENANT_WHITELIST') {
        if (!input.qualificationNote?.trim()) {
          throw AppError.validation({ qualificationNote: ['添加持证白名单必须填写资质说明'] });
        }
        if (input.qualificationFileId && deps.fileQueryPort) {
          await deps.fileQueryPort.getConfirmedFile(ctx.tenantId, input.qualificationFileId, {
            bizDomain: 'compliance',
            bizScene: 'qualification_doc',
          });
        }
      }

      let created;
      try {
        created = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          const limit =
            input.layer === 'TENANT_BLACKLIST'
              ? COMPLIANCE_LIMITS.TENANT_BLACKLIST_MAX
              : COMPLIANCE_LIMITS.TENANT_WHITELIST_MAX;
          const currentCount = await complianceRepository.countTenantEntriesByLayer(
            tx,
            ctx.tenantId,
            input.layer,
          );
          if (currentCount >= limit) {
            throw AppError.of({
              code: 'COMPLIANCE_QUOTA_EXCEEDED',
              httpStatus: 422,
              message:
                input.layer === 'TENANT_BLACKLIST'
                  ? `本店自定义黑名单已达上限（${limit} 条）`
                  : `本店持证白名单已达上限（${limit} 条）`,
            });
          }

          if (input.layer === 'TENANT_WHITELIST') {
            const allowed = await complianceRepository.hasWhitelistablePlatformWord(tx, normalizedWord);
            if (!allowed) {
              const explained = await complianceRepository.explainWhitelistRejection(tx, normalizedWord);
              throw AppError.of({
                code: 'COMPLIANCE_WHITELIST_NOT_ALLOWED',
                httpStatus: 422,
                message: whitelistRejectMessage(input.word.trim(), explained.kind, explained.suggestion),
              });
            }
          }

          const dict = await complianceRepository.ensureTenantDictionary(tx, ctx.tenantId, input.layer);
          const row = await complianceRepository.createTenantEntry(tx, ctx.tenantId, {
            dictionaryId: dict.id as ComplianceDictId,
            word: input.word,
            normalizedWord,
            matchMode: input.matchMode,
            safePhrases: input.safePhrases,
            severity: input.severity,
            category: input.category ?? (input.layer === 'TENANT_WHITELIST' ? '持证白名单' : '品牌禁用词'),
            legalBasis: input.legalBasis ?? '企业自定义合规规范',
            suggestedReplacement: input.suggestedReplacement ?? null,
            qualificationNote: input.qualificationNote ?? null,
            qualificationFileId: input.qualificationFileId ?? null,
            expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
            createdBy: ctx.userId,
          });

          await auditRepository.append(tx, {
            tenantId: ctx.tenantId,
            actorUserId: ctx.userId,
            action: 'merchant.compliance.entry.create',
            targetType: 'compliance_word_entry',
            targetId: row.id,
            traceId: ctx.traceId,
            clientIp: ctx.clientIp ?? null,
            afterSnapshot: { layer: input.layer, normalizedWord, hasFile: Boolean(input.qualificationFileId) },
          });
          return row;
        });
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          throw AppError.conflict('该词条已存在，请勿重复添加');
        }
        throw err;
      }

      await deps.snapshotCache.bumpTenantVersion(ctx.tenantId);
      return created;
    },

    /** 批量新增企业黑名单只读预检：归一化、批内及库内去重、剩余配额校验（供 beforeHitlGuard 与确认卡复用） */
    async previewBatchBlacklistEntries(
      ctx: TenantContext,
      words: readonly string[],
    ): Promise<{
      readonly netNewWords: readonly { readonly word: string; readonly normalizedWord: string }[];
      readonly skippedDuplicates: readonly string[];
      readonly existingCount: number;
      readonly maxLimit: number;
    }> {
      if (!words.length || words.length > COMPLIANCE_CHAT_BATCH_MAX_WORDS) {
        throw AppError.validation({
          words: [`单次批量新增禁用词需为 1 ~ ${COMPLIANCE_CHAT_BATCH_MAX_WORDS} 个`],
        });
      }
      const dedupMap = new Map<string, string>();
      const batchDuplicates: string[] = [];
      for (const raw of words) {
        const trimmed = raw.trim();
        const normalized = normalizeComplianceWord(trimmed);
        if (!normalized) continue;
        if (dedupMap.has(normalized)) {
          batchDuplicates.push(trimmed);
          continue;
        }
        dedupMap.set(normalized, trimmed);
      }
      if (dedupMap.size === 0) {
        throw AppError.validation({ words: ['未解析到有效的禁用词'] });
      }

      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const existingRes = await complianceRepository.listTenantEntries(tx, ctx.tenantId, {
          page: 1,
          pageSize: COMPLIANCE_LIMITS.TENANT_BLACKLIST_MAX,
          layer: 'TENANT_BLACKLIST',
        });
        const existingSet = new Set(existingRes.items.map((item) => item.normalizedWord));
        const netNewWords: Array<{ word: string; normalizedWord: string }> = [];
        const skippedDuplicates: string[] = [...batchDuplicates];
        for (const [normalizedWord, word] of dedupMap.entries()) {
          if (existingSet.has(normalizedWord)) {
            skippedDuplicates.push(word);
          } else {
            netNewWords.push({ word, normalizedWord });
          }
        }
        return {
          netNewWords,
          skippedDuplicates,
          existingCount: existingRes.total,
          maxLimit: COMPLIANCE_LIMITS.TENANT_BLACKLIST_MAX,
        };
      });
    },

    /** 单事务批量新增企业黑名单（归一化去重 + 配额校验 + 单次快照刷新 + 批量审计） */
    async batchCreateBlacklistEntries(
      ctx: TenantContext,
      input: {
        readonly words: readonly string[];
        readonly severity?: ComplianceSeverity;
        readonly note?: string;
      },
    ): Promise<{
      readonly createdCount: number;
      readonly skippedDuplicates: readonly string[];
      readonly createdWords: readonly string[];
    }> {
      const preview = await this.previewBatchBlacklistEntries(ctx, input.words);
      if (preview.netNewWords.length === 0) {
        throw AppError.conflict('输入的禁用词均已存在于企业黑名单中，无需重复添加');
      }
      if (preview.existingCount + preview.netNewWords.length > preview.maxLimit) {
        const remaining = Math.max(0, preview.maxLimit - preview.existingCount);
        throw AppError.of({
          code: 'COMPLIANCE_QUOTA_EXCEEDED',
          httpStatus: 422,
          message: `企业黑名单剩余配额不足（剩余 ${remaining} 席，本次待新增 ${preview.netNewWords.length} 词，上限 ${preview.maxLimit} 条）`,
        });
      }

      const severity = input.severity ?? 'BLOCK';
      const createdWords: string[] = [];
      const skippedDuplicates = [...preview.skippedDuplicates];

      await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const currentCount = await complianceRepository.countTenantEntriesByLayer(
          tx,
          ctx.tenantId,
          'TENANT_BLACKLIST',
        );
        if (currentCount + preview.netNewWords.length > preview.maxLimit) {
          throw AppError.of({
            code: 'COMPLIANCE_QUOTA_EXCEEDED',
            httpStatus: 422,
            message: `本店自定义黑名单剩余配额不足（上限 ${preview.maxLimit} 条）`,
          });
        }
        const dict = await complianceRepository.ensureTenantDictionary(tx, ctx.tenantId, 'TENANT_BLACKLIST');
        for (const item of preview.netNewWords) {
          // 使用 ON CONFLICT DO NOTHING 规避事务内 23505 触发 PG 25P02 事务中止
          const inserted = await complianceRepository.createTenantEntryIgnoreDuplicate(tx, ctx.tenantId, {
            dictionaryId: dict.id as ComplianceDictId,
            word: item.word,
            normalizedWord: item.normalizedWord,
            matchMode: 'CONTAINS',
            safePhrases: [],
            severity,
            category: '品牌禁用词',
            legalBasis: input.note?.trim() || '企业自定义合规规范',
            suggestedReplacement: null,
            qualificationNote: null,
            qualificationFileId: null,
            expiresAt: null,
            createdBy: ctx.userId,
          });
          if (inserted) {
            createdWords.push(item.word);
          } else {
            skippedDuplicates.push(item.word);
          }
        }
        if (createdWords.length > 0) {
          await auditRepository.append(tx, {
            tenantId: ctx.tenantId,
            actorUserId: ctx.userId,
            action: 'merchant.compliance.entry.batch_create',
            targetType: 'compliance_word_entry',
            targetId: dict.id,
            traceId: ctx.traceId,
            clientIp: ctx.clientIp ?? null,
            afterSnapshot: {
              layer: 'TENANT_BLACKLIST',
              createdCount: createdWords.length,
              skippedCount: skippedDuplicates.length,
              createdWords: createdWords.slice(0, 20),
            },
          });
        }
      });

      if (createdWords.length > 0) {
        await deps.snapshotCache.bumpTenantVersion(ctx.tenantId);
      }
      return {
        createdCount: createdWords.length,
        skippedDuplicates,
        createdWords,
      };
    },

    /** 前置只读预检：校验对话流聊天附件是否满足转存为合规资质图片的条件（供 HITL 前置门禁复用） */
    async validateWhitelistChatAttachment(ctx: TenantContext, chatFileId: FileId) {
      if (!deps.fileService) {
        throw AppError.of({
          code: 'STORAGE_PROVIDER_UNAVAILABLE',
          httpStatus: 503,
          message: '文件转存服务未装配，请前往合规设置页上传资质提交',
        });
      }
      return deps.fileService.validateChatAttachmentForScene(ctx, {
        sourceFileId: chatFileId,
        targetBizDomain: 'compliance',
        targetBizScene: 'qualification_doc',
      });
    },

    /** 对话流聊天附件受控转存为合规资质文件并提交企业持证白名单 */
    async createWhitelistFromChatAttachment(
      ctx: TenantContext,
      input: {
        readonly word: string;
        readonly qualificationNote: string;
        readonly chatFileId: FileId;
        readonly idempotencyKey: string;
        readonly expiresAt?: string | null;
      },
    ) {
      if (!deps.fileService) {
        throw AppError.of({
          code: 'STORAGE_PROVIDER_UNAVAILABLE',
          httpStatus: 503,
          message: '文件转存服务未装配，请前往合规设置页上传资质提交',
        });
      }
      const promoted = await deps.fileService.promoteChatAttachmentToScene(ctx, {
        sourceFileId: input.chatFileId,
        targetBizDomain: 'compliance',
        targetBizScene: 'qualification_doc',
        idempotencyKey: input.idempotencyKey,
      });
      return this.createEntry(ctx, {
        layer: 'TENANT_WHITELIST',
        word: input.word,
        matchMode: 'CONTAINS',
        safePhrases: [],
        severity: 'WARN',
        qualificationNote: input.qualificationNote,
        qualificationFileId: promoted.fileId,
        expiresAt: input.expiresAt ?? null,
      });
    },

    async updateEntry(
      ctx: TenantContext,
      entryId: ComplianceWordId,
      patch: {
        matchMode?: ComplianceMatchMode;
        safePhrases?: string[];
        severity?: ComplianceSeverity;
        suggestedReplacement?: string | null;
        qualificationNote?: string;
        qualificationFileId?: FileId | null;
        expiresAt?: string | null;
        isActive?: boolean;
      },
    ) {
      if (patch.qualificationFileId && deps.fileQueryPort) {
        await deps.fileQueryPort.getConfirmedFile(ctx.tenantId, patch.qualificationFileId, {
          bizDomain: 'compliance',
          bizScene: 'qualification_doc',
        });
      }

      const updated = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const row = await complianceRepository.updateTenantEntry(tx, ctx.tenantId, entryId, {
          matchMode: patch.matchMode,
          safePhrases: patch.safePhrases,
          severity: patch.severity,
          suggestedReplacement: patch.suggestedReplacement,
          qualificationNote: patch.qualificationNote,
          qualificationFileId: patch.qualificationFileId,
          expiresAt: patch.expiresAt === undefined ? undefined : patch.expiresAt ? new Date(patch.expiresAt) : null,
          isActive: patch.isActive,
        });
        if (!row) {
          throw AppError.of({
            code: 'COMPLIANCE_WORD_NOT_FOUND',
            httpStatus: 404,
            message: '目标租户词条不存在或无权修改',
          });
        }
        await auditRepository.append(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'merchant.compliance.entry.update',
          targetType: 'compliance_word_entry',
          targetId: row.id,
          traceId: ctx.traceId,
          clientIp: ctx.clientIp ?? null,
          afterSnapshot: { isActive: row.isActive, expiresAt: row.expiresAt?.toISOString() ?? null },
        });
        return row;
      });

      await deps.snapshotCache.bumpTenantVersion(ctx.tenantId);
      return updated;
    },

    async deleteEntry(ctx: TenantContext, entryId: ComplianceWordId) {
      await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const deleted = await complianceRepository.softDeleteTenantEntry(tx, ctx.tenantId, entryId);
        if (!deleted) {
          throw AppError.of({
            code: 'COMPLIANCE_WORD_NOT_FOUND',
            httpStatus: 404,
            message: '目标租户词条不存在或无权删除',
          });
        }
        await auditRepository.append(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'merchant.compliance.entry.delete',
          targetType: 'compliance_word_entry',
          targetId: entryId,
          traceId: ctx.traceId,
          clientIp: ctx.clientIp ?? null,
        });
      });
      await deps.snapshotCache.bumpTenantVersion(ctx.tenantId);
      return { deleted: true };
    },

    async getPolicy(ctx: TenantContext) {
      const row = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        complianceRepository.getTenantPolicy(tx, ctx.tenantId),
      );
      return {
        reachStartMinute: row?.reachStartMinute ?? COMPLIANCE_LIMITS.DEFAULT_REACH_START_MINUTE,
        reachEndMinute: row?.reachEndMinute ?? COMPLIANCE_LIMITS.DEFAULT_REACH_END_MINUTE,
        legalStartMinute: COMPLIANCE_LIMITS.LEGAL_REACH_START_MINUTE,
        legalEndMinute: COMPLIANCE_LIMITS.LEGAL_REACH_END_MINUTE,
      };
    },

    async updatePolicy(ctx: TenantContext, input: { reachStartMinute: number; reachEndMinute: number }) {
      if (!isWithinLegalReachWindow(input.reachStartMinute, input.reachEndMinute)) {
        throw AppError.of({
          code: 'COMPLIANCE_POLICY_OUT_OF_RANGE',
          httpStatus: 422,
          message: '触达时段必须严格位于法定边界东八区 08:00–21:00 内且开始时间早于结束时间',
        });
      }
      const saved = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const row = await complianceRepository.upsertTenantPolicy(tx, ctx.tenantId, {
          reachStartMinute: input.reachStartMinute,
          reachEndMinute: input.reachEndMinute,
          updatedBy: ctx.userId,
        });
        await auditRepository.append(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'merchant.compliance.policy.update',
          targetType: 'compliance_tenant_policy',
          targetId: row.id,
          traceId: ctx.traceId,
          clientIp: ctx.clientIp ?? null,
          afterSnapshot: input,
        });
        return row;
      });
      await deps.snapshotCache.bumpTenantVersion(ctx.tenantId);
      return saved;
    },

    async check(ctx: TenantContext, input: ComplianceCheckRequest) {
      return deps.guardService.checkFields(ctx, input);
    },

    async rewrite(ctx: TenantContext, input: ComplianceRewriteRequest) {
      return deps.guardService.rewriteFields(ctx, input);
    },

    async submitRewriteFeedback(
      ctx: TenantContext,
      input: ComplianceRewriteFeedbackRequest,
      industry?: TenantIndustry,
    ) {
      const normalizedWord = normalizeComplianceWord(input.normalizedWord);
      const effectiveReplacement =
        input.action === 'MANUAL_EDITED' && input.manualReplacement
          ? input.manualReplacement.trim()
          : input.candidateReplacement.trim();

      if (!isEligibleWordLevelCandidate(normalizedWord, effectiveReplacement)) {
        return { recorded: false, promoted: false, reason: '非词级短语替换，不纳入静态库候选' };
      }

      // CR-02：入池前强制执行 DFA 合规复检，杜绝含违禁词短语晋升污染静态库
      const selfCheck = await deps.guardService.checkFields(ctx, {
        text: effectiveReplacement,
        industry,
        channel: 'GENERAL',
      });
      if (selfCheck.decision === 'BLOCK') {
        throw AppError.complianceBlocked('替换短语本身触发合规拦截，无法纳入改写候选库');
      }

      const { candidate, incumbent } = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const cand = await complianceEvolutionRepository.upsertTenantCandidate(tx, ctx.tenantId, {
          normalizedWord,
          candidateReplacement: effectiveReplacement,
          source: input.action === 'MANUAL_EDITED' ? 'MERCHANT_EDITED' : 'LLM_EVOLVED',
        });
        const acceptedCount =
          input.action === 'REJECTED' ? cand.acceptedCount : cand.acceptedCount + 1;
        const rejectedCount =
          input.action === 'REJECTED' ? cand.rejectedCount + 1 : cand.rejectedCount;
        const wilsonScoreBps = computeWilsonScoreBps(acceptedCount, rejectedCount);

        const updatedCand = await complianceEvolutionRepository.updateTenantCandidateStats(
          tx,
          ctx.tenantId,
          cand.id as RewriteCandidateId,
          { acceptedCount, rejectedCount, wilsonScoreBps },
        );
        const activeRow = await complianceEvolutionRepository.findTenantActiveForWord(
          tx,
          ctx.tenantId,
          normalizedWord,
        );
        return { candidate: updatedCand ?? cand, incumbent: activeRow };
      });

      if (
        candidate.status === 'ACTIVE' ||
        !meetsPromotionThreshold(candidate.acceptedCount, candidate.wilsonScoreBps)
      ) {
        return { recorded: true, promoted: false, candidate };
      }

      // 达阈值：无现役词直接晋升；有现役词则在事务外调用 RewriteCandidateScorerPort 裁决
      let shouldPromote = true;
      let isGeneric = isCandidateGenericEnough(effectiveReplacement);
      let confidenceBps = 8500;
      let reason = '达到采纳门槛且无现役词，自动晋升为租户现役静态替换词';

      if (incumbent && incumbent.id !== candidate.id) {
        const verdict = await scoreCandidateSafely({
          word: normalizedWord,
          incumbentReplacement: incumbent.candidateReplacement,
          candidateReplacement: candidate.candidateReplacement,
          incumbentStats: {
            accepted: incumbent.acceptedCount,
            rejected: incumbent.rejectedCount,
            wilsonScoreBps: incumbent.wilsonScoreBps,
          },
          candidateStats: {
            accepted: candidate.acceptedCount,
            rejected: candidate.rejectedCount,
            wilsonScoreBps: candidate.wilsonScoreBps,
          },
        });
        const isCalibrated = verdict.calibrated ?? true;
        shouldPromote =
          isCalibrated &&
          shouldPromoteCandidateOverIncumbent({
            winner: verdict.winner,
            scoreDeltaBps: verdict.scoreDeltaBps,
          });
        isGeneric = verdict.isGenericEnough;
        confidenceBps = verdict.confidenceBps;
        reason = isCalibrated
          ? verdict.reason
          : `${verdict.reason}（模型未支持 logprobs 校准，已阻断自动替换现役词）`;
      }

      if (!shouldPromote) {
        return { recorded: true, promoted: false, candidate, reason };
      }

      const promotedRow = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        complianceEvolutionRepository.promoteTenantCandidate(
          tx,
          ctx.tenantId,
          candidate.id as RewriteCandidateId,
          normalizedWord,
          { confidenceBps, reason },
        ),
      );

      await deps.snapshotCache.bumpTenantVersion(ctx.tenantId);

      // DR-08：通用词晋升为租户 ACTIVE 后，同步 upsert 平台候选池供管理端审阅
      if (promotedRow && isGeneric) {
        await withPlatformAdminTransaction(deps.db, (tx) =>
          complianceEvolutionRepository.syncPlatformCandidateFromTenantActivePlatform(
            tx,
            normalizedWord,
            effectiveReplacement,
            promotedRow.wilsonScoreBps,
          ),
        );
      }

      return { recorded: true, promoted: true, candidate: promotedRow ?? candidate, reason };
    },
  };
}

export type ComplianceMerchantService = ReturnType<typeof createComplianceMerchantService>;
