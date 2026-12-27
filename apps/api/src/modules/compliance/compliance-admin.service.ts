import {
  AppError,
  PLATFORM_TENANT_ID,
  type ComplianceChannel,
  type ComplianceDictId,
  type ComplianceDictLayer,
  type ComplianceMatchMode,
  type ComplianceSeverity,
  type ComplianceWordId,
  type FileId,
  type RewriteCandidateId,
  type RewriteCandidateStatus,
  type TenantContext,
  type TenantId,
  type TenantIndustry,
  type WhitelistQualificationDownloadUrlDto,
} from '@lingshu/shared';
import type { FileQueryPort } from '@lingshu/core-domains/file';
import {
  auditRepository,
  complianceEvolutionRepository,
  complianceRepository,
  withPlatformAdminTransaction,
  type LingShuDb,
} from '@lingshu/db';
import { normalizeComplianceWord, type VersionedSnapshotCache } from '@lingshu/compliance';

export interface ComplianceAdminServiceDeps {
  readonly db: LingShuDb;
  readonly snapshotCache: VersionedSnapshotCache;
  readonly fileQueryPort: FileQueryPort;
}

function isPgUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const rec = err as { code?: unknown; cause?: { code?: unknown } };
  return rec.code === '23505' || rec.cause?.code === '23505';
}

/** 平台管理端合规词库与进化候选池治理服务（全量走 withPlatformAdminTransaction + audit_logs） */
export function createComplianceAdminService(deps: ComplianceAdminServiceDeps) {
  return {
    async listDictionaries(q: {
      page: number;
      pageSize: number;
      layer?: ComplianceDictLayer;
      isActive?: boolean;
    }) {
      return withPlatformAdminTransaction(deps.db, (tx) =>
        complianceRepository.listPlatformDictionaries(tx, q),
      );
    },

    async createDictionary(
      ctx: TenantContext,
      input: {
        layer: ComplianceDictLayer;
        code: string;
        name: string;
        industry?: TenantIndustry | null;
        channel: ComplianceChannel;
        description?: string | null;
        isActive: boolean;
      },
    ) {
      let created;
      try {
        created = await withPlatformAdminTransaction(deps.db, async (tx) => {
          const row = await complianceRepository.createPlatformDictionary(tx, input);
          await auditRepository.append(tx, {
            tenantId: PLATFORM_TENANT_ID,
            actorUserId: ctx.userId,
            action: 'admin.compliance.dict.create',
            targetType: 'compliance_dictionary',
            targetId: row.id,
            traceId: ctx.traceId,
            clientIp: ctx.clientIp ?? null,
            afterSnapshot: { code: row.code, layer: row.layer, name: row.name },
          });
          return row;
        });
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          throw AppError.conflict('词库编码已存在，请更换编码');
        }
        throw err;
      }
      await deps.snapshotCache.bumpPlatformVersion();
      return created;
    },

    async updateDictionary(
      ctx: TenantContext,
      dictId: ComplianceDictId,
      patch: {
        name?: string;
        industry?: TenantIndustry | null;
        channel?: ComplianceChannel;
        description?: string | null;
        isActive?: boolean;
      },
    ) {
      const updated = await withPlatformAdminTransaction(deps.db, async (tx) => {
        const row = await complianceRepository.updatePlatformDictionary(tx, dictId, patch);
        if (!row) {
          throw AppError.of({
            code: 'COMPLIANCE_DICT_NOT_FOUND',
            httpStatus: 404,
            message: '目标平台合规词库不存在',
          });
        }
        await auditRepository.append(tx, {
          tenantId: PLATFORM_TENANT_ID,
          actorUserId: ctx.userId,
          action: 'admin.compliance.dict.update',
          targetType: 'compliance_dictionary',
          targetId: row.id,
          traceId: ctx.traceId,
          clientIp: ctx.clientIp ?? null,
          afterSnapshot: patch,
        });
        return row;
      });
      await deps.snapshotCache.bumpPlatformVersion();
      return updated;
    },

    async listEntries(
      dictId: ComplianceDictId,
      q: { page: number; pageSize: number; keyword?: string; severity?: ComplianceSeverity; isActive?: boolean },
    ) {
      return withPlatformAdminTransaction(deps.db, async (tx) => {
        const dict = await complianceRepository.findPlatformDictionaryById(tx, dictId);
        if (!dict) {
          throw AppError.of({
            code: 'COMPLIANCE_DICT_NOT_FOUND',
            httpStatus: 404,
            message: '目标平台合规词库不存在',
          });
        }
        return complianceRepository.listPlatformEntriesByDict(tx, dictId, q);
      });
    },

    async createEntry(
      ctx: TenantContext,
      dictId: ComplianceDictId,
      input: {
        word: string;
        matchMode: ComplianceMatchMode;
        safePhrases: string[];
        severity: ComplianceSeverity;
        allowTenantWhitelist: boolean;
        category: string;
        legalBasis: string;
        suggestedReplacement?: string | null;
        isActive: boolean;
      },
    ) {
      const normalizedWord = normalizeComplianceWord(input.word);
      if (!normalizedWord) {
        throw AppError.validation({ word: ['词条归一化后不能为空'] });
      }
      const res = await withPlatformAdminTransaction(deps.db, async (tx) => {
        const dict = await complianceRepository.findPlatformDictionaryById(tx, dictId);
        if (!dict) {
          throw AppError.of({
            code: 'COMPLIANCE_DICT_NOT_FOUND',
            httpStatus: 404,
            message: '目标平台合规词库不存在',
          });
        }
        const out = await complianceRepository.upsertPlatformWordEntry(tx, {
          dictionaryId: dictId,
          word: input.word,
          normalizedWord,
          matchMode: input.matchMode,
          safePhrases: input.safePhrases,
          severity: input.severity,
          allowTenantWhitelist: input.allowTenantWhitelist,
          category: input.category,
          legalBasis: input.legalBasis,
          suggestedReplacement: input.suggestedReplacement ?? null,
          isActive: input.isActive,
          createdBy: ctx.userId,
        });
        await auditRepository.append(tx, {
          tenantId: PLATFORM_TENANT_ID,
          actorUserId: ctx.userId,
          action: 'admin.compliance.entry.upsert',
          targetType: 'compliance_word_entry',
          targetId: out.row.id,
          traceId: ctx.traceId,
          clientIp: ctx.clientIp ?? null,
          afterSnapshot: { normalizedWord, severity: input.severity, action: out.action },
        });
        return out.row;
      });
      await deps.snapshotCache.bumpPlatformVersion();
      return res;
    },

    async batchImportEntries(
      ctx: TenantContext,
      dictId: ComplianceDictId,
      entries: Array<{
        word: string;
        matchMode: ComplianceMatchMode;
        safePhrases: string[];
        severity: ComplianceSeverity;
        allowTenantWhitelist: boolean;
        category: string;
        legalBasis: string;
        suggestedReplacement?: string | null;
        isActive: boolean;
      }>,
    ) {
      const summary = await withPlatformAdminTransaction(deps.db, async (tx) => {
        const dict = await complianceRepository.findPlatformDictionaryById(tx, dictId);
        if (!dict) {
          throw AppError.of({
            code: 'COMPLIANCE_DICT_NOT_FOUND',
            httpStatus: 404,
            message: '目标平台合规词库不存在',
          });
        }
        let created = 0;
        let updated = 0;
        let skipped = 0;
        const seen = new Set<string>();
        for (const item of entries) {
          const normalizedWord = normalizeComplianceWord(item.word);
          if (!normalizedWord || seen.has(normalizedWord)) {
            skipped++;
            continue;
          }
          seen.add(normalizedWord);
          const out = await complianceRepository.upsertPlatformWordEntry(tx, {
            dictionaryId: dictId,
            word: item.word,
            normalizedWord,
            matchMode: item.matchMode,
            safePhrases: item.safePhrases,
            severity: item.severity,
            allowTenantWhitelist: item.allowTenantWhitelist,
            category: item.category,
            legalBasis: item.legalBasis,
            suggestedReplacement: item.suggestedReplacement ?? null,
            isActive: item.isActive,
            createdBy: ctx.userId,
          });
          if (out.action === 'created') created++;
          else updated++;
        }
        await auditRepository.append(tx, {
          tenantId: PLATFORM_TENANT_ID,
          actorUserId: ctx.userId,
          action: 'admin.compliance.entry.batch_import',
          targetType: 'compliance_dictionary',
          targetId: dictId,
          traceId: ctx.traceId,
          clientIp: ctx.clientIp ?? null,
          afterSnapshot: { created, updated, skipped },
        });
        return { created, updated, skipped };
      });
      await deps.snapshotCache.bumpPlatformVersion();
      return summary;
    },

    async updateEntry(
      ctx: TenantContext,
      entryId: ComplianceWordId,
      patch: Partial<{
        word: string;
        matchMode: ComplianceMatchMode;
        safePhrases: string[];
        severity: ComplianceSeverity;
        allowTenantWhitelist: boolean;
        category: string;
        legalBasis: string;
        suggestedReplacement: string | null;
        isActive: boolean;
      }>,
    ) {
      const normalizedWord = patch.word ? normalizeComplianceWord(patch.word) : undefined;
      const updated = await withPlatformAdminTransaction(deps.db, async (tx) => {
        const row = await complianceRepository.updatePlatformWordEntry(tx, entryId, {
          ...patch,
          ...(normalizedWord ? { normalizedWord } : {}),
        });
        if (!row) {
          throw AppError.of({
            code: 'COMPLIANCE_WORD_NOT_FOUND',
            httpStatus: 404,
            message: '目标平台词条不存在',
          });
        }
        await auditRepository.append(tx, {
          tenantId: PLATFORM_TENANT_ID,
          actorUserId: ctx.userId,
          action: 'admin.compliance.entry.update',
          targetType: 'compliance_word_entry',
          targetId: row.id,
          traceId: ctx.traceId,
          clientIp: ctx.clientIp ?? null,
          afterSnapshot: patch,
        });
        return row;
      });
      await deps.snapshotCache.bumpPlatformVersion();
      return updated;
    },

    async deleteEntry(ctx: TenantContext, entryId: ComplianceWordId) {
      await withPlatformAdminTransaction(deps.db, async (tx) => {
        const deleted = await complianceRepository.softDeletePlatformWordEntry(tx, entryId);
        if (!deleted) {
          throw AppError.of({
            code: 'COMPLIANCE_WORD_NOT_FOUND',
            httpStatus: 404,
            message: '目标平台词条不存在',
          });
        }
        await auditRepository.append(tx, {
          tenantId: PLATFORM_TENANT_ID,
          actorUserId: ctx.userId,
          action: 'admin.compliance.entry.delete',
          targetType: 'compliance_word_entry',
          targetId: entryId,
          traceId: ctx.traceId,
          clientIp: ctx.clientIp ?? null,
        });
      });
      await deps.snapshotCache.bumpPlatformVersion();
      return { deleted: true };
    },

    async listTenantWhitelists(q: {
      page: number;
      pageSize: number;
      tenantId?: TenantId;
      expiredOnly?: boolean;
    }) {
      return withPlatformAdminTransaction(deps.db, (tx) =>
        complianceRepository.listTenantWhitelistsPlatform(tx, q),
      );
    },

    /** 受控签发租户白名单绑定资质文件的短时只读预览 URL（CHG-03，经 FileQueryPort 自动落审计） */
    async getTenantWhitelistQualificationDownloadUrl(
      ctx: TenantContext,
      entryId: ComplianceWordId,
    ): Promise<WhitelistQualificationDownloadUrlDto> {
      const entry = await withPlatformAdminTransaction(deps.db, (tx) =>
        complianceRepository.findTenantWhitelistByIdPlatform(tx, entryId),
      );
      if (!entry) {
        throw AppError.of({
          code: 'COMPLIANCE_WORD_NOT_FOUND',
          httpStatus: 404,
          message: '目标租户白名单记录不存在',
        });
      }
      if (!entry.qualificationFileId) {
        throw AppError.of({
          code: 'FILE_NOT_FOUND',
          httpStatus: 404,
          message: '该白名单词条未上传资质证明文件',
        });
      }
      const signed = await deps.fileQueryPort.getSignedReadUrlPlatform({
        fileId: entry.qualificationFileId as FileId,
        actorUserId: ctx.userId,
        traceId: ctx.traceId,
        clientIp: ctx.clientIp ?? null,
        ttlSeconds: 300,
      });
      return {
        entryId: entry.id as ComplianceWordId,
        fileId: entry.qualificationFileId as FileId,
        downloadUrl: signed.url,
        expiresAt: signed.expiresAt,
        mimeType: signed.mimeType,
        originalFileName: signed.originalFileName,
      };
    },

    async revokeTenantWhitelist(ctx: TenantContext, entryId: ComplianceWordId, reason: string) {
      const row = await withPlatformAdminTransaction(deps.db, async (tx) => {
        const revoked = await complianceRepository.revokeTenantWhitelistPlatform(tx, entryId);
        if (!revoked || !revoked.tenantId) {
          throw AppError.of({
            code: 'COMPLIANCE_WORD_NOT_FOUND',
            httpStatus: 404,
            message: '目标租户白名单记录不存在',
          });
        }
        await auditRepository.append(tx, {
          tenantId: revoked.tenantId as TenantId,
          actorUserId: ctx.userId,
          action: 'admin.compliance.whitelist.revoke',
          targetType: 'compliance_word_entry',
          targetId: revoked.id,
          traceId: ctx.traceId,
          clientIp: ctx.clientIp ?? null,
          afterSnapshot: { reason, normalizedWord: revoked.normalizedWord },
        });
        return revoked;
      });
      await deps.snapshotCache.bumpTenantVersion(row.tenantId as TenantId);
      return row;
    },

    async listEvolutionCandidates(q: { page: number; pageSize: number; status?: RewriteCandidateStatus }) {
      return withPlatformAdminTransaction(deps.db, (tx) =>
        complianceEvolutionRepository.listPlatformCandidatesPlatform(tx, q),
      );
    },

    async decideEvolutionCandidate(
      ctx: TenantContext,
      candidateId: RewriteCandidateId,
      action: 'PROMOTE' | 'REJECT',
      reason?: string,
    ) {
      const updated = await withPlatformAdminTransaction(deps.db, async (tx) => {
        const row = await complianceEvolutionRepository.decidePlatformCandidatePlatform(
          tx,
          candidateId,
          action,
          reason ?? (action === 'PROMOTE' ? '平台管理员采纳晋升' : '平台管理员驳回'),
        );
        if (!row) {
          throw AppError.of({
            code: 'COMPLIANCE_CANDIDATE_NOT_FOUND',
            httpStatus: 404,
            message: '目标平台进化候选词不存在',
          });
        }
        await auditRepository.append(tx, {
          tenantId: PLATFORM_TENANT_ID,
          actorUserId: ctx.userId,
          action: `admin.compliance.candidate.${action.toLowerCase()}`,
          targetType: 'compliance_rewrite_candidate',
          targetId: row.id,
          traceId: ctx.traceId,
          clientIp: ctx.clientIp ?? null,
          afterSnapshot: {
            normalizedWord: row.normalizedWord,
            candidateReplacement: row.candidateReplacement,
            status: row.status,
          },
        });
        return row;
      });
      if (action === 'PROMOTE') {
        await deps.snapshotCache.bumpPlatformVersion();
      }
      return updated;
    },
  };
}

export type ComplianceAdminService = ReturnType<typeof createComplianceAdminService>;
