import type {
  ComplianceChannel,
  ComplianceDictId,
  ComplianceDictLayer,
  ComplianceMatchMode,
  ComplianceSeverity,
  ComplianceWordId,
  FileId,
  PagedResult,
  PlatformComplianceDictLayer,
  RewriteCandidateId,
  RewriteCandidateSource,
  RewriteCandidateStatus,
  TenantId,
  TenantIndustry,
  WhitelistQualificationDownloadUrlDto,
} from '@lingshu/shared';
import { adminFetch } from '../api-client';

export interface ComplianceDictionaryDto {
  readonly id: ComplianceDictId;
  readonly layer: ComplianceDictLayer;
  readonly code: string;
  readonly name: string;
  readonly industry: TenantIndustry | null;
  readonly channel: ComplianceChannel;
  readonly isActive: boolean;
  readonly description: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ComplianceWordEntryDto {
  readonly id: ComplianceWordId;
  readonly dictionaryId: ComplianceDictId;
  readonly ownerScope: 'PLATFORM' | 'TENANT';
  readonly tenantId: TenantId | null;
  readonly word: string;
  readonly normalizedWord: string;
  readonly matchMode: ComplianceMatchMode;
  readonly safePhrases: readonly string[];
  readonly severity: ComplianceSeverity;
  readonly allowTenantWhitelist: boolean;
  readonly category: string;
  readonly legalBasis: string;
  readonly suggestedReplacement: string | null;
  readonly qualificationNote: string | null;
  readonly qualificationFileId: FileId | null;
  readonly expiresAt: string | null;
  readonly isActive: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface EvolutionCandidateDto {
  readonly id: RewriteCandidateId;
  readonly normalizedWord: string;
  readonly candidateReplacement: string;
  readonly status: RewriteCandidateStatus;
  readonly source: RewriteCandidateSource;
  readonly acceptedCount: number;
  readonly rejectedCount: number;
  readonly wilsonScoreBps: number;
  readonly decisionConfidenceBps: number | null;
  readonly decisionReason: string | null;
  readonly distinctTenantCount: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CreatePlatformDictInput {
  readonly layer: PlatformComplianceDictLayer;
  readonly code: string;
  readonly name: string;
  readonly industry?: TenantIndustry | null;
  readonly channel: ComplianceChannel;
  readonly description?: string;
  readonly isActive: boolean;
}

export interface UpdatePlatformDictInput {
  readonly name?: string;
  readonly industry?: TenantIndustry | null;
  readonly channel?: ComplianceChannel;
  readonly description?: string | null;
  readonly isActive?: boolean;
}

export interface PlatformWordEntryPayload {
  readonly word: string;
  readonly matchMode: ComplianceMatchMode;
  readonly safePhrases: readonly string[];
  readonly severity: ComplianceSeverity;
  readonly allowTenantWhitelist: boolean;
  readonly category: string;
  readonly legalBasis: string;
  readonly suggestedReplacement?: string | null;
  readonly isActive: boolean;
}

export interface BatchImportSummaryDto {
  readonly created: number;
  readonly updated: number;
  readonly skipped: number;
}

const BASE = '/api/v1/admin/compliance';

export const adminComplianceApi = {
  listDictionaries(q: {
    page?: number;
    pageSize?: number;
    layer?: PlatformComplianceDictLayer;
    isActive?: boolean;
  }): Promise<PagedResult<ComplianceDictionaryDto>> {
    const params = new URLSearchParams({
      page: String(q.page ?? 1),
      pageSize: String(q.pageSize ?? 100),
    });
    if (q.layer) params.set('layer', q.layer);
    if (q.isActive !== undefined) params.set('isActive', String(q.isActive));
    return adminFetch(`${BASE}/dictionaries?${params.toString()}`);
  },

  createDictionary(input: CreatePlatformDictInput): Promise<ComplianceDictionaryDto> {
    return adminFetch(`${BASE}/dictionaries`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  updateDictionary(
    dictId: ComplianceDictId,
    patch: UpdatePlatformDictInput,
  ): Promise<ComplianceDictionaryDto> {
    return adminFetch(`${BASE}/dictionaries/${encodeURIComponent(dictId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  listEntries(
    dictId: ComplianceDictId,
    q: {
      page: number;
      pageSize: number;
      keyword?: string;
      severity?: ComplianceSeverity;
      isActive?: boolean;
    },
  ): Promise<PagedResult<ComplianceWordEntryDto>> {
    const params = new URLSearchParams({
      page: String(q.page),
      pageSize: String(q.pageSize),
    });
    if (q.keyword) params.set('keyword', q.keyword);
    if (q.severity) params.set('severity', q.severity);
    if (q.isActive !== undefined) params.set('isActive', String(q.isActive));
    return adminFetch(`${BASE}/dictionaries/${encodeURIComponent(dictId)}/entries?${params.toString()}`);
  },

  createEntry(
    dictId: ComplianceDictId,
    input: PlatformWordEntryPayload,
  ): Promise<ComplianceWordEntryDto> {
    return adminFetch(`${BASE}/dictionaries/${encodeURIComponent(dictId)}/entries`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  batchImportEntries(
    dictId: ComplianceDictId,
    entries: readonly PlatformWordEntryPayload[],
  ): Promise<BatchImportSummaryDto> {
    return adminFetch(`${BASE}/dictionaries/${encodeURIComponent(dictId)}/entries/batch-import`, {
      method: 'POST',
      body: JSON.stringify({ entries }),
    });
  },

  updateEntry(
    entryId: ComplianceWordId,
    patch: Partial<PlatformWordEntryPayload>,
  ): Promise<ComplianceWordEntryDto> {
    return adminFetch(`${BASE}/entries/${encodeURIComponent(entryId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  deleteEntry(entryId: ComplianceWordId): Promise<{ deleted: boolean }> {
    return adminFetch(`${BASE}/entries/${encodeURIComponent(entryId)}`, {
      method: 'DELETE',
    });
  },

  listTenantWhitelists(q: {
    page: number;
    pageSize: number;
    tenantId?: string;
    expiredOnly?: boolean;
  }): Promise<PagedResult<ComplianceWordEntryDto>> {
    const params = new URLSearchParams({
      page: String(q.page),
      pageSize: String(q.pageSize),
    });
    if (q.tenantId) params.set('tenantId', q.tenantId);
    // DR-01 约定：expiredOnly 为 false 时省略参数
    if (q.expiredOnly === true) params.set('expiredOnly', 'true');
    return adminFetch(`${BASE}/tenant-whitelists?${params.toString()}`);
  },

  getWhitelistQualificationDownloadUrl(
    entryId: ComplianceWordId,
  ): Promise<WhitelistQualificationDownloadUrlDto> {
    return adminFetch(
      `${BASE}/tenant-whitelists/${encodeURIComponent(entryId)}/qualification-download-url`,
    );
  },

  revokeTenantWhitelist(
    entryId: ComplianceWordId,
    reason: string,
  ): Promise<ComplianceWordEntryDto> {
    return adminFetch(`${BASE}/tenant-whitelists/${encodeURIComponent(entryId)}/revoke`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  },

  listEvolutionCandidates(q: {
    page: number;
    pageSize: number;
    status?: RewriteCandidateStatus;
  }): Promise<PagedResult<EvolutionCandidateDto>> {
    const params = new URLSearchParams({
      page: String(q.page),
      pageSize: String(q.pageSize),
    });
    if (q.status) params.set('status', q.status);
    return adminFetch(`${BASE}/evolution-candidates?${params.toString()}`);
  },

  decideEvolutionCandidate(
    candidateId: RewriteCandidateId,
    input: { action: 'PROMOTE' | 'REJECT'; reason?: string },
  ): Promise<EvolutionCandidateDto> {
    return adminFetch(
      `${BASE}/evolution-candidates/${encodeURIComponent(candidateId)}/decision`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
    );
  },
};
