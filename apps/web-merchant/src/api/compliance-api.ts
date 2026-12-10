import type {
  ComplianceCheckRequest,
  ComplianceCheckResult,
  ComplianceDictId,
  ComplianceMatchMode,
  ComplianceRewriteFeedbackRequest,
  ComplianceRewriteRequest,
  ComplianceRewriteResult,
  ComplianceSeverity,
  ComplianceWordId,
  FileId,
  PagedResult,
  TenantComplianceDictLayer,
} from '@lingshu/shared';
import { merchantFetch } from '../api-client';

export interface TenantWordEntryDto {
  readonly id: ComplianceWordId;
  readonly dictionaryId: ComplianceDictId;
  readonly layer?: TenantComplianceDictLayer;
  readonly word: string;
  readonly normalizedWord: string;
  readonly matchMode: ComplianceMatchMode;
  readonly safePhrases: readonly string[];
  readonly severity: ComplianceSeverity;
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

/** 对齐 GET /api/v1/merchant/compliance/policy 真实返回结构（DR-04） */
export interface TenantCompliancePolicyDto {
  readonly reachStartMinute: number;
  readonly reachEndMinute: number;
  readonly legalStartMinute: number;
  readonly legalEndMinute: number;
}

export interface CreateTenantWordEntryInput {
  readonly layer: TenantComplianceDictLayer;
  readonly word: string;
  readonly matchMode: ComplianceMatchMode;
  readonly safePhrases: readonly string[];
  readonly severity: ComplianceSeverity;
  readonly suggestedReplacement?: string | null;
  readonly qualificationNote?: string;
  readonly qualificationFileId?: FileId | null;
  readonly expiresAt?: string | null;
}

export interface UpdateTenantWordEntryInput {
  readonly matchMode?: ComplianceMatchMode;
  readonly safePhrases?: readonly string[];
  readonly severity?: ComplianceSeverity;
  readonly suggestedReplacement?: string | null;
  readonly qualificationNote?: string;
  readonly qualificationFileId?: FileId | null;
  readonly expiresAt?: string | null;
  readonly isActive?: boolean;
}

export interface WhitelistableWordDto {
  readonly word: string;
  readonly normalizedWord: string;
  readonly category: string;
  readonly legalBasis: string;
  readonly suggestedReplacement: string | null;
  readonly industry: string | null;
}

const BASE = '/api/v1/merchant/compliance';

export const merchantComplianceApi = {
  listWhitelistableWords(): Promise<readonly WhitelistableWordDto[]> {
    return merchantFetch(`${BASE}/whitelistable-words`);
  },

  listEntries(q: {
    page: number;
    pageSize: number;
    layer: TenantComplianceDictLayer;
    keyword?: string;
    severity?: ComplianceSeverity;
    isActive?: boolean;
  }): Promise<PagedResult<TenantWordEntryDto>> {
    const params = new URLSearchParams({
      page: String(q.page),
      pageSize: String(q.pageSize),
      layer: q.layer,
    });
    if (q.keyword) params.set('keyword', q.keyword);
    if (q.severity) params.set('severity', q.severity);
    if (q.isActive !== undefined) params.set('isActive', String(q.isActive));
    return merchantFetch(`${BASE}/entries?${params.toString()}`);
  },

  createEntry(input: CreateTenantWordEntryInput): Promise<TenantWordEntryDto> {
    return merchantFetch(`${BASE}/entries`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  updateEntry(
    entryId: ComplianceWordId,
    patch: UpdateTenantWordEntryInput,
  ): Promise<TenantWordEntryDto> {
    return merchantFetch(`${BASE}/entries/${encodeURIComponent(entryId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  deleteEntry(entryId: ComplianceWordId): Promise<{ deleted: boolean }> {
    return merchantFetch(`${BASE}/entries/${encodeURIComponent(entryId)}`, {
      method: 'DELETE',
    });
  },

  getPolicy(): Promise<TenantCompliancePolicyDto> {
    return merchantFetch(`${BASE}/policy`);
  },

  updatePolicy(input: {
    reachStartMinute: number;
    reachEndMinute: number;
  }): Promise<{ reachStartMinute: number; reachEndMinute: number }> {
    return merchantFetch(`${BASE}/policy`, {
      method: 'PUT',
      body: JSON.stringify(input),
    });
  },

  check(input: ComplianceCheckRequest): Promise<ComplianceCheckResult> {
    return merchantFetch(`${BASE}/check`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  rewrite(input: ComplianceRewriteRequest): Promise<ComplianceRewriteResult> {
    return merchantFetch(`${BASE}/rewrite`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  submitFeedback(
    input: ComplianceRewriteFeedbackRequest,
  ): Promise<{ recorded: boolean; promoted?: boolean }> {
    return merchantFetch(`${BASE}/rewrite-feedback`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
};
