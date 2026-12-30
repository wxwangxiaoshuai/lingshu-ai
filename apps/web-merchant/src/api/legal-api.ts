import type {
  CreateLegalLedgerBody,
  CreateLegalPlaybookBody,
  CreateLegalTemplateDraftBody,
  ExtractLegalLedgerBody,
  LegalCompanyRiskLevel,
  LegalContractClause,
  LegalContractFinding,
  LegalContractLedgerDto,
  LegalContractReviewStatus,
  LegalContractType,
  LegalCoreElements,
  LegalDealStatus,
  LegalDisputeDetailDto,
  LegalFileFormat,
  LegalLedgerExtractResultDto,
  LegalLedgerStatus,
  LegalLedgerSummaryCountsDto,
  LegalMarketingChannel,
  LegalMarketingPlatform,
  LegalMarketingVerdict,
  LegalOffPaperPitfall,
  LegalPlaybookListDto,
  LegalPlaybookRuleDto,
  LegalStrictness,
  LegalTemplateCategory,
  LegalTemplateDraftDto,
  LegalTemplateMetaDto,
  PagedResult,
  PatchLegalTemplateDraftBody,
  UpdateLegalLedgerBody,
  UpdateLegalPlaybookBody,
  VerifiedLegalCitation,
} from '@lingshu/shared';
import { merchantFetch } from '../api-client';

export interface LegalContractReviewDto {
  readonly id: string;
  readonly storeId: string | null;
  readonly createdBy: string;
  readonly sourceChannel: 'LEGAL_PAGE' | 'WORKBENCH';
  readonly fileFormat: LegalFileFormat;
  readonly title: string;
  readonly contractType: LegalContractType;
  readonly myPartyRole: string | null;
  readonly counterpartyName: string | null;
  readonly isNaturalPerson: boolean;
  readonly strictness: LegalStrictness;
  readonly enabledChecklist: string[];
  readonly customFocus: string | null;
  readonly status: LegalContractReviewStatus;
  readonly currentStep: number;
  readonly dealStatus: LegalDealStatus;
  readonly billingStage: 'NONE' | 'QCC_DONE' | 'REVIEW_STARTED';
  readonly heldPoints: number;
  readonly chargedPoints: number;
  readonly isTrialFree: boolean;
  readonly authorityDegraded: boolean;
  readonly companyCheckId: string | null;
  readonly counterpartyCandidates: Array<{ name: string; creditCode?: string; regStatus?: string; legalRep?: string }>;
  readonly coreElements: LegalCoreElements;
  readonly offPaperPitfalls: LegalOffPaperPitfall[];
  readonly clauses: LegalContractClause[];
  readonly findings: LegalContractFinding[];
  readonly citations: VerifiedLegalCitation[];
  readonly summary: string | null;
  readonly errorMessage: string | null;
  readonly followupRemaining?: number;
  readonly linkedLedgerId?: string | null;
  readonly preSignChecklist?: string[];
  readonly companyCheck?: LegalCompanyCheckDto | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface LegalContractDiffDto {
  readonly id: string;
  readonly title: string;
  readonly v1SourceReviewId: string | null;
  readonly v1SourceMode: 'UPLOAD' | 'CLEAN_SNAPSHOT' | 'ORIGINAL';
  readonly status: 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED';
  readonly isSubstantivelySame: boolean;
  readonly highRiskCount: number;
  readonly diffItems: Array<{
    diffItemId: string;
    clauseRef: string;
    changeType: 'ADDED' | 'REMOVED' | 'MODIFIED';
    severity: 'HIGH' | 'MEDIUM' | 'LOW';
    v1Text: string;
    v2Text: string;
    impactSummary: string;
  }>;
  readonly summary: string | null;
  readonly chargedPoints: number;
  readonly createdAt: string;
}

export interface LegalCompanyCheckDto {
  readonly id: string;
  readonly companyName: string;
  readonly creditCode: string | null;
  readonly isNaturalPerson: boolean;
  readonly riskLevel: LegalCompanyRiskLevel;
  readonly trademarkChecked: boolean;
  readonly trademarkSummary: {
    status: string;
    classMatched: boolean;
    holderMatchesCounterparty: boolean;
    notes?: string;
  } | null;
  readonly triggers: string[];
  readonly suggestedTerms: string[];
  readonly degraded: boolean;
  readonly chargedPoints: number;
  readonly checkedAt: string;
}

export interface LegalMarketingAuditDto {
  readonly id: string;
  readonly sourceChannel: LegalMarketingChannel;
  readonly sourceRefId: string | null;
  readonly platform: LegalMarketingPlatform;
  readonly inputText: string;
  readonly verdict: LegalMarketingVerdict;
  readonly dfaHits: Array<{ word: string; level: string; category?: string }>;
  readonly semanticFindings: Array<{
    findingId: string;
    quote: string;
    reason: string;
    severity: 'BLOCK' | 'WARN';
    citationKeys: string[];
    evidenceLevel: 'STATUTORY_VERIFIED' | 'PRACTICE_SUGGESTION';
  }>;
  readonly rewrites: { safe: string; engaging: string };
  readonly promoRules: string | null;
  readonly extractedAtomicWords: string[];
  readonly pushedWords: string[];
  readonly citations: VerifiedLegalCitation[];
  readonly authorityDegraded: boolean;
  readonly chargedPoints: number;
  readonly createdAt: string;
}

const BASE = '/api/v1/merchant/legal';

export const merchantLegalApi = {
  listContracts(params?: { dealStatus?: LegalDealStatus; keyword?: string; page?: number; pageSize?: number }) {
    const qs = new URLSearchParams();
    if (params?.dealStatus) qs.set('dealStatus', params.dealStatus);
    if (params?.keyword) qs.set('keyword', params.keyword);
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    const q = qs.toString();
    return merchantFetch<PagedResult<LegalContractReviewDto>>(`${BASE}/contracts${q ? `?${q}` : ''}`);
  },

  quickScanContract(body: {
    title?: string;
    fileFormat: LegalFileFormat;
    rawText: string;
    storeId?: string | null;
  }) {
    return merchantFetch<{
      reviewId: string;
      title: string;
      contractType: LegalContractType;
      parties: string[];
      counterpartyName: string | null;
      isNaturalPerson: boolean;
      coreElements: LegalCoreElements;
      preliminaryPitfalls: LegalOffPaperPitfall[];
      defaultChecklist: string[];
      dailyQuotaRemaining: number;
      pricingNotice?: string;
    }>(`${BASE}/contracts/quick-scan`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  startContractReview(
    reviewId: string,
    body: {
      contractType?: LegalContractType;
      myPartyRole?: string;
      counterpartyName?: string;
      isNaturalPerson?: boolean;
      strictness?: LegalStrictness;
      enabledChecklist?: string[];
      customFocus?: string;
      enableCompanyCheck?: boolean;
      idempotencyKey: string;
    },
  ) {
    return merchantFetch<{ reviewId: string; jobId: string; status: string }>(
      `${BASE}/contracts/${reviewId}/start-review`,
      { method: 'POST', body: JSON.stringify(body) },
    );
  },

  getContractDetail(reviewId: string) {
    return merchantFetch<LegalContractReviewDto>(`${BASE}/contracts/${reviewId}`);
  },

  confirmCounterparty(reviewId: string, body: { companyName: string; isNaturalPerson?: boolean }) {
    return merchantFetch<{ reviewId: string; status: string }>(
      `${BASE}/contracts/${reviewId}/confirm-counterparty`,
      { method: 'POST', body: JSON.stringify(body) },
    );
  },

  cancelContractReview(reviewId: string) {
    return merchantFetch<{ status: string; settledPoints: number; refundedPoints: number }>(
      `${BASE}/contracts/${reviewId}/cancel`,
      { method: 'POST', body: JSON.stringify({}) },
    );
  },

  updateContractElements(reviewId: string, body: { coreElements?: LegalCoreElements; dealStatus?: LegalDealStatus }) {
    return merchantFetch<LegalContractReviewDto>(`${BASE}/contracts/${reviewId}/elements`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },

  updateFinding(reviewId: string, findingId: string, body: { action: 'ACCEPT' | 'UNDO' | 'EDIT' | 'IGNORE'; editedText?: string }) {
    return merchantFetch<LegalContractReviewDto>(`${BASE}/contracts/${reviewId}/findings/${findingId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },

  acceptAllRedlines(reviewId: string) {
    return merchantFetch<LegalContractReviewDto>(`${BASE}/contracts/${reviewId}/findings/accept-redlines`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  followupFinding(reviewId: string, findingId: string, question: string) {
    return merchantFetch<{ candidateText: string; diffSummary: string; chargedPoints?: number }>(
      `${BASE}/contracts/${reviewId}/findings/${findingId}/followup`,
      { method: 'POST', body: JSON.stringify({ question }) },
    );
  },

  generateWechatScript(reviewId: string) {
    return merchantFetch<{ scriptText: string }>(`${BASE}/contracts/${reviewId}/wechat-script`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  exportContract(reviewId: string, format: 'DOCX_REDLINE' | 'DOCX_CLEAN' | 'REPORT_DOCX' | 'LAWYER_PACK') {
    return merchantFetch<{ downloadUrl: string; fileName: string; preSignChecklist: string[]; degradedAnchorsCount: number }>(
      `${BASE}/contracts/${reviewId}/export`,
      { method: 'POST', body: JSON.stringify({ format }) },
    );
  },

  deleteContract(reviewId: string) {
    return merchantFetch<{ deleted: boolean; purgedFileCount: number }>(`${BASE}/contracts/${reviewId}`, {
      method: 'DELETE',
    });
  },

  listDiffs(page = 1, pageSize = 20) {
    return merchantFetch<PagedResult<LegalContractDiffDto>>(`${BASE}/diffs?page=${page}&pageSize=${pageSize}`);
  },

  createDiff(body: {
    title?: string;
    v1SourceReviewId?: string;
    v1SourceMode?: 'UPLOAD' | 'CLEAN_SNAPSHOT' | 'ORIGINAL';
    v1RawText?: string;
    v2RawText: string;
    idempotencyKey: string;
  }) {
    return merchantFetch<LegalContractDiffDto>(`${BASE}/diffs`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  listCompanyChecks(page = 1, pageSize = 20) {
    return merchantFetch<PagedResult<LegalCompanyCheckDto>>(`${BASE}/company-checks?page=${page}&pageSize=${pageSize}`);
  },

  createCompanyCheck(body: {
    companyName: string;
    enableTrademarkCheck?: boolean;
    forceRefresh?: boolean;
    idempotencyKey?: string;
  }) {
    return merchantFetch<{ status: string; record?: LegalCompanyCheckDto; candidates?: Array<{ name: string }> }>(
      `${BASE}/company-checks`,
      { method: 'POST', body: JSON.stringify(body) },
    );
  },

  refreshCompanyCheck(checkId: string) {
    return merchantFetch<{ status: string; record?: LegalCompanyCheckDto }>(
      `${BASE}/company-checks/${checkId}/refresh`,
      { method: 'POST', body: JSON.stringify({}) },
    );
  },

  listMarketingAudits(page = 1, pageSize = 20) {
    return merchantFetch<PagedResult<LegalMarketingAuditDto>>(`${BASE}/marketing-audits?page=${page}&pageSize=${pageSize}`);
  },

  runMarketingAudit(body: {
    text: string;
    platform: LegalMarketingPlatform;
    sourceChannel: LegalMarketingChannel;
    sourceRefId?: string | null;
    idempotencyKey: string;
  }) {
    return merchantFetch<LegalMarketingAuditDto>(`${BASE}/marketing-audits`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  dfaRecheck(auditId: string, body: { editedText: string; platform: LegalMarketingPlatform }) {
    return merchantFetch<{ passed: boolean; hits: Array<{ word: string; level: string }>; chargedPoints: number }>(
      `${BASE}/marketing-audits/${auditId}/dfa-recheck`,
      { method: 'POST', body: JSON.stringify(body) },
    );
  },

  pushWordsToCompliance(auditId: string, words: string[]) {
    return merchantFetch<{ addedCount: number; skippedWords: string[]; pushedWords: string[] }>(
      `${BASE}/marketing-audits/${auditId}/push-words`,
      { method: 'POST', body: JSON.stringify({ words }) },
    );
  },

  exportDisputeCase(caseId: string, format: 'DOCX_DRAFT' | 'LAWYER_PACK') {
    return merchantFetch<{ fileName: string; downloadUrl: string }>(`${BASE}/cases/${caseId}/export`, {
      method: 'POST',
      body: JSON.stringify({ format }),
    });
  },

  // --- Feature 903：合同履约台账、15 套模板起草、企业法务底线与 PC 端客诉详情 ---

  listLedgers(params?: {
    status?: LegalLedgerStatus;
    storeId?: string;
    expiringOnly?: boolean;
    keyword?: string;
    page?: number;
    pageSize?: number;
  }) {
    const qs = new URLSearchParams();
    if (params?.status) qs.set('status', params.status);
    if (params?.storeId) qs.set('storeId', params.storeId);
    if (params?.expiringOnly) qs.set('expiringOnly', 'true');
    if (params?.keyword) qs.set('keyword', params.keyword);
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    const q = qs.toString();
    return merchantFetch<{
      readonly items: LegalContractLedgerDto[];
      readonly total: number;
      readonly summary: LegalLedgerSummaryCountsDto;
    }>(`${BASE}/ledgers${q ? `?${q}` : ''}`);
  },

  getLedgerDetail(id: string) {
    return merchantFetch<LegalContractLedgerDto>(`${BASE}/ledgers/${id}`);
  },

  createLedger(body: Partial<CreateLegalLedgerBody> & { title: string; counterpartyName: string }) {
    return merchantFetch<LegalContractLedgerDto>(`${BASE}/ledgers`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  extractLedgerFromFiles(body: ExtractLegalLedgerBody) {
    return merchantFetch<LegalLedgerExtractResultDto>(`${BASE}/ledgers/extract`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  updateLedger(id: string, body: UpdateLegalLedgerBody) {
    return merchantFetch<{ readonly ledger: LegalContractLedgerDto; readonly renewedCopy?: LegalContractLedgerDto }>(
      `${BASE}/ledgers/${id}`,
      { method: 'PATCH', body: JSON.stringify(body) },
    );
  },

  resolveLedgerNode(ledgerId: string, nodeId: string, action: 'DONE' | 'IGNORED') {
    return merchantFetch<LegalContractLedgerDto>(`${BASE}/ledgers/${ledgerId}/nodes/${nodeId}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    });
  },

  deleteLedger(id: string) {
    return merchantFetch<{ readonly deleted: true }>(`${BASE}/ledgers/${id}`, { method: 'DELETE' });
  },

  listTemplates(params?: { category?: LegalTemplateCategory; keyword?: string }) {
    const qs = new URLSearchParams();
    if (params?.category) qs.set('category', params.category);
    if (params?.keyword) qs.set('keyword', params.keyword);
    const q = qs.toString();
    return merchantFetch<{ readonly items: LegalTemplateMetaDto[] }>(`${BASE}/templates${q ? `?${q}` : ''}`);
  },

  createTemplateDraft(code: string, body: Partial<CreateLegalTemplateDraftBody>) {
    return merchantFetch<LegalTemplateDraftDto>(`${BASE}/templates/${encodeURIComponent(code)}/drafts`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  patchTemplateDraft(draftId: string, body: PatchLegalTemplateDraftBody) {
    return merchantFetch<LegalTemplateDraftDto>(`${BASE}/templates/drafts/${draftId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },

  exportTemplateDraftDocx(draftId: string) {
    return merchantFetch<{ readonly downloadUrl: string; readonly fileName: string; readonly bufferBytes: number }>(
      `${BASE}/templates/drafts/${draftId}/export-docx`,
      { method: 'POST', body: JSON.stringify({}) },
    );
  },

  listPlaybooks() {
    return merchantFetch<LegalPlaybookListDto>(`${BASE}/playbooks`);
  },

  createPlaybook(body: Partial<CreateLegalPlaybookBody> & { title: string; ruleText: string }) {
    return merchantFetch<LegalPlaybookRuleDto>(`${BASE}/playbooks`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  updatePlaybook(id: string, body: UpdateLegalPlaybookBody) {
    return merchantFetch<LegalPlaybookRuleDto>(`${BASE}/playbooks/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },

  deletePlaybook(id: string) {
    return merchantFetch<{ readonly deleted: true }>(`${BASE}/playbooks/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  getDisputeDetail(id: string) {
    return merchantFetch<LegalDisputeDetailDto>(`${BASE}/disputes/${id}`);
  },

  resolveDispute(id: string, resolutionNote?: string) {
    return merchantFetch<LegalDisputeDetailDto>(`${BASE}/disputes/${id}/resolve`, {
      method: 'PATCH',
      body: JSON.stringify({ resolutionNote }),
    });
  },
};
