import type {
  AdminKbTenantsOverviewDto,
  AdminTenantKbDocItem,
  CreateKbDocumentBody,
  CreateKbQaBatchBody,
  CreatePlatformKbBody,
  KbDocumentId,
  KbDocumentStatus,
  KbChunkType,
  KbId,
  KbParentChunkId,
  KbSearchOutputDto,
  KbReindexBillingOwner,
  KbReindexJobId,
  KbReindexStatus,
  KbScope,
  KbSourceType,
  KbStatus,
  PagedResult,
  TenantId,
  TriggerKbReindexBody,
  UpdateKbBody,
  UpdateKbChunkBody,
} from '@lingshu/shared';
import { adminFetch } from '../api-client';

export interface AdminPlatformKbDto {
  readonly id: KbId;
  readonly tenantId: string;
  readonly name: string;
  readonly description: string | null;
  readonly scope: KbScope;
  readonly bizScope: string | null;
  readonly status: KbStatus;
  readonly docCount: number;
  readonly chunkCount: number;
  readonly storageBytes: number;
  readonly embeddingModelKey: string;
  readonly embeddingDimensions: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AdminPlatformDocDto {
  readonly id: KbDocumentId;
  readonly kbId: KbId;
  readonly title: string;
  readonly sourceType: KbSourceType;
  readonly originalFileName: string | null;
  readonly fileSizeBytes: number;
  readonly pageCount: number | null;
  readonly status: KbDocumentStatus;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly updatedAt: string;
}

export interface AdminDocChunkDto {
  readonly id: string;
  readonly chunkType: KbChunkType;
  readonly sectionPath: readonly string[];
  readonly pageStart: number | null;
  readonly content: string;
  readonly qaQuestion: string | null;
  readonly qaAnswer: string | null;
  readonly isEnabled: boolean;
}

export interface AdminPlatformQaDto {
  readonly id: KbParentChunkId;
  readonly kbId: KbId;
  readonly qaQuestion: string | null;
  readonly qaSimilarQuestions: readonly string[];
  readonly qaAnswer: string | null;
  readonly content: string;
  readonly isEnabled: boolean;
  readonly effectiveFrom: string | null;
  readonly expiresAt: string | null;
  readonly updatedAt: string;
}

export interface AdminKbReindexJobDto {
  readonly id: KbReindexJobId;
  readonly kbId: KbId;
  readonly tenantId: TenantId;
  readonly fromIndexVersion: number;
  readonly toIndexVersion: number;
  readonly targetModelKey: string;
  readonly targetDimensions: number;
  readonly billingOwner: KbReindexBillingOwner;
  readonly status: KbReindexStatus;
  readonly totalChunks: number;
  readonly processedChunks: number;
  readonly errorMessage: string | null;
  readonly createdAt: string;
  readonly completedAt: string | null;
}

const BASE = '/api/v1/admin/kb';

export const adminKbApi = {
  listPlatformKbs(): Promise<readonly AdminPlatformKbDto[]> {
    return adminFetch(`${BASE}/platform`);
  },

  createPlatformKb(body: CreatePlatformKbBody): Promise<AdminPlatformKbDto> {
    return adminFetch(`${BASE}/platform`, { method: 'POST', body: JSON.stringify(body) });
  },

  updatePlatformKb(kbId: KbId, body: UpdateKbBody): Promise<AdminPlatformKbDto> {
    return adminFetch(`${BASE}/platform/${encodeURIComponent(kbId)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },

  listPlatformDocuments(
    kbId: KbId,
    q: {
      page: number;
      pageSize: number;
      status?: KbDocumentStatus;
      keyword?: string;
      contentKind?: 'material' | 'qa_batch';
    },
  ): Promise<PagedResult<AdminPlatformDocDto>> {
    const params = new URLSearchParams({ page: String(q.page), pageSize: String(q.pageSize) });
    if (q.status) params.set('status', q.status);
    if (q.keyword?.trim()) params.set('keyword', q.keyword.trim());
    if (q.contentKind) params.set('contentKind', q.contentKind);
    return adminFetch(`${BASE}/platform/${encodeURIComponent(kbId)}/documents?${params.toString()}`);
  },

  submitPlatformDocument(kbId: KbId, body: CreateKbDocumentBody): Promise<AdminPlatformDocDto> {
    return adminFetch(`${BASE}/platform/${encodeURIComponent(kbId)}/documents`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  deletePlatformDocument(kbId: KbId, docId: KbDocumentId): Promise<{ deleted: true }> {
    return adminFetch(
      `${BASE}/platform/${encodeURIComponent(kbId)}/documents/${encodeURIComponent(docId)}`,
      { method: 'DELETE' },
    );
  },

  listPlatformDocChunks(
    kbId: KbId,
    docId: KbDocumentId,
    page: number,
    pageSize: number,
  ): Promise<PagedResult<AdminDocChunkDto>> {
    const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    return adminFetch(
      `${BASE}/platform/${encodeURIComponent(kbId)}/documents/${encodeURIComponent(docId)}/chunks?${params.toString()}`,
    );
  },

  getPlatformDocumentDownloadUrl(
    kbId: KbId,
    docId: KbDocumentId,
  ): Promise<{ readonly downloadUrl: string; readonly expiresAt: string }> {
    return adminFetch(
      `${BASE}/platform/${encodeURIComponent(kbId)}/documents/${encodeURIComponent(docId)}/download-url`,
    );
  },

  searchPlatformSandbox(
    kbId: KbId,
    body: { readonly query: string; readonly topK?: number; readonly enableRerank?: boolean },
  ): Promise<KbSearchOutputDto> {
    return adminFetch(`${BASE}/platform/${encodeURIComponent(kbId)}/sandbox/search`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  retryPlatformDocument(kbId: KbId, docId: KbDocumentId): Promise<AdminPlatformDocDto> {
    return adminFetch(
      `${BASE}/platform/${encodeURIComponent(kbId)}/documents/${encodeURIComponent(docId)}/retry`,
      { method: 'POST' },
    );
  },

  listPlatformQa(kbId: KbId, page: number, pageSize: number): Promise<PagedResult<AdminPlatformQaDto>> {
    const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    return adminFetch(`${BASE}/platform/${encodeURIComponent(kbId)}/qa?${params.toString()}`);
  },

  submitPlatformQaBatch(kbId: KbId, body: CreateKbQaBatchBody): Promise<AdminPlatformDocDto> {
    return adminFetch(`${BASE}/platform/${encodeURIComponent(kbId)}/qa`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  updatePlatformChunk(
    kbId: KbId,
    chunkId: KbParentChunkId,
    body: UpdateKbChunkBody,
  ): Promise<AdminPlatformQaDto> {
    return adminFetch(
      `${BASE}/platform/${encodeURIComponent(kbId)}/chunks/${encodeURIComponent(chunkId)}`,
      { method: 'PATCH', body: JSON.stringify(body) },
    );
  },

  getTenantsOverview(): Promise<AdminKbTenantsOverviewDto> {
    return adminFetch(`${BASE}/tenants/overview`);
  },

  listTenantDocuments(q: {
    page: number;
    pageSize: number;
    keyword?: string;
    status?: KbDocumentStatus;
  }): Promise<PagedResult<AdminTenantKbDocItem>> {
    const params = new URLSearchParams({ page: String(q.page), pageSize: String(q.pageSize) });
    if (q.keyword?.trim()) params.set('keyword', q.keyword.trim());
    if (q.status) params.set('status', q.status);
    return adminFetch(`${BASE}/tenants/documents?${params.toString()}`);
  },

  retryTenantDocument(tenantId: TenantId, docId: KbDocumentId): Promise<AdminPlatformDocDto> {
    return adminFetch(
      `${BASE}/tenants/${encodeURIComponent(tenantId)}/documents/${encodeURIComponent(docId)}/retry`,
      { method: 'POST' },
    );
  },

  triggerReindex(kbId: KbId, body: TriggerKbReindexBody): Promise<AdminKbReindexJobDto> {
    return adminFetch(`${BASE}/${encodeURIComponent(kbId)}/reindex`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  listReindexJobs(kbId: KbId): Promise<readonly AdminKbReindexJobDto[]> {
    return adminFetch(`${BASE}/${encodeURIComponent(kbId)}/reindex-jobs`);
  },
};
