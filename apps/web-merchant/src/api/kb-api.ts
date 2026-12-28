import { bindRequest } from '../session/browser-context';
import type {
  AgentReferenceCheckDto,
  BatchSubmitKbDocumentsResultDto,
  CreateKbBody,
  CreateKbDocumentBody,
  CreateKbDocumentsBatchBody,
  CreateKbQaBatchBody,
  KbChunkAssetId,
  KbChunkEnabledFilter,
  KbChunkType,
  KbDocumentId,
  KbDocumentStatus,
  KbDocumentStatusGroup,
  KbId,
  KbParentChunkAssetDto,
  KbParentChunkId,
  KbSandboxAskBody,
  KbSandboxAskOutputDto,
  KnowledgeBaseDto,
  KbSearchBody,
  KbSearchOutputDto,
  KbSourceChannel,
  KbSourceType,
  OverrideKbDocumentBody,
  PagedResult,
  UpdateKbBody,
  UpdateKbChunkBody,
  UpdateKbDocumentBody,
} from '@lingshu/shared';
import { merchantFetch } from '../api-client';

export type MerchantKbDto = KnowledgeBaseDto;

export interface MerchantKbListDto {
  readonly ownKbs: readonly MerchantKbDto[];
  readonly mountedPlatformKbs: readonly MerchantKbDto[];
}

export interface PlatformCatalogKbDto extends MerchantKbDto {
  readonly mounted: boolean;
}

export interface KbDocumentDto {
  readonly id: KbDocumentId;
  readonly kbId: KbId;
  readonly title: string;
  readonly sourceType: KbSourceType;
  readonly sourceChannel: KbSourceChannel;
  readonly originalFileName: string | null;
  readonly mimeType: string | null;
  readonly fileSizeBytes: number;
  readonly pageCount: number | null;
  readonly activeVersion: number;
  readonly latestVersion: number;
  readonly status: KbDocumentStatus;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly effectiveFrom: string | null;
  readonly expiresAt: string | null;
  readonly hitCount: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface KbParentChunkDto {
  readonly id: KbParentChunkId;
  readonly kbId: KbId;
  readonly documentId: KbDocumentId;
  readonly chunkType: KbChunkType;
  readonly sectionPath: readonly string[];
  readonly pageNo: number | null;
  readonly content: string;
  readonly qaQuestion: string | null;
  readonly qaSimilarQuestions: readonly string[];
  readonly qaAnswer: string | null;
  readonly isEnabled: boolean;
  readonly effectiveFrom: string | null;
  readonly expiresAt: string | null;
  readonly assets?: readonly KbParentChunkAssetDto[];
  readonly updatedAt: string;
}

export interface MerchantKbAnalyticsDto {
  readonly days: number;
  readonly totalSearches: number;
  readonly zeroHitCount: number;
  readonly zeroHitRateBps: number;
  readonly p95LatencyMs: number;
  readonly topZeroHitQueries: readonly { readonly querySummary: string; readonly count: number }[];
  readonly topHitDocuments: readonly {
    readonly documentId: KbDocumentId;
    readonly kbId: KbId;
    readonly title: string;
    readonly hitCount: number;
    readonly lastHitAt: string | null;
  }[];
}

const BASE = '/api/v1/merchant/kb';

export const merchantKbApi = {
  listKbs(): Promise<MerchantKbListDto> {
    return merchantFetch(BASE);
  },

  createKb(body: CreateKbBody): Promise<MerchantKbDto> {
    return merchantFetch(BASE, { method: 'POST', body: JSON.stringify(body) });
  },

  updateKb(kbId: KbId, body: UpdateKbBody): Promise<MerchantKbDto> {
    return merchantFetch(`${BASE}/${encodeURIComponent(kbId)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },

  getKbReferences(kbId: KbId): Promise<AgentReferenceCheckDto> {
    return merchantFetch(`${BASE}/${encodeURIComponent(kbId)}/references`, { skipAuthRedirect: true });
  },

  deleteKb(kbId: KbId): Promise<{ deleted: true; kbId: KbId }> {
    return merchantFetch(`${BASE}/${encodeURIComponent(kbId)}`, { method: 'DELETE' });
  },

  listPlatformCatalog(): Promise<readonly PlatformCatalogKbDto[]> {
    return merchantFetch(`${BASE}/platform-catalog`);
  },

  mountPlatformKb(kbId: KbId): Promise<{ mounted: true; kbId: KbId }> {
    return merchantFetch(`${BASE}/platform-catalog/${encodeURIComponent(kbId)}/mount`, {
      method: 'POST',
    });
  },

  unmountPlatformKb(kbId: KbId): Promise<{ mounted: false; kbId: KbId }> {
    return merchantFetch(`${BASE}/platform-catalog/${encodeURIComponent(kbId)}/mount`, {
      method: 'DELETE',
    });
  },

  listDocuments(
    kbId: KbId,
    q: {
      page: number;
      pageSize: number;
      status?: KbDocumentStatus;
      statusGroup?: KbDocumentStatusGroup;
      keyword?: string;
      contentKind?: 'material' | 'qa_batch';
    },
  ): Promise<PagedResult<KbDocumentDto>> {
    const params = new URLSearchParams({ page: String(q.page), pageSize: String(q.pageSize) });
    if (q.status) params.set('status', q.status);
    if (q.statusGroup) params.set('statusGroup', q.statusGroup);
    if (q.keyword?.trim()) params.set('keyword', q.keyword.trim());
    if (q.contentKind) params.set('contentKind', q.contentKind);
    return merchantFetch(`${BASE}/${encodeURIComponent(kbId)}/documents?${params.toString()}`);
  },

  submitDocument(kbId: KbId, body: CreateKbDocumentBody): Promise<KbDocumentDto> {
    return merchantFetch(`${BASE}/${encodeURIComponent(kbId)}/documents`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  submitDocumentsBatch(
    kbId: KbId,
    body: CreateKbDocumentsBatchBody,
  ): Promise<BatchSubmitKbDocumentsResultDto<KbDocumentDto>> {
    return merchantFetch(`${BASE}/${encodeURIComponent(kbId)}/documents/batch`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  overrideDocument(
    kbId: KbId,
    docId: KbDocumentId,
    body: OverrideKbDocumentBody,
  ): Promise<KbDocumentDto> {
    return merchantFetch(
      `${BASE}/${encodeURIComponent(kbId)}/documents/${encodeURIComponent(docId)}/override`,
      { method: 'POST', body: JSON.stringify(body) },
    );
  },

  updateDocumentMeta(
    kbId: KbId,
    docId: KbDocumentId,
    body: UpdateKbDocumentBody,
  ): Promise<KbDocumentDto> {
    return merchantFetch(
      `${BASE}/${encodeURIComponent(kbId)}/documents/${encodeURIComponent(docId)}`,
      { method: 'PATCH', body: JSON.stringify(body) },
    );
  },

  retryDocument(kbId: KbId, docId: KbDocumentId): Promise<KbDocumentDto> {
    return merchantFetch(
      `${BASE}/${encodeURIComponent(kbId)}/documents/${encodeURIComponent(docId)}/retry`,
      { method: 'POST' },
    );
  },

  getDocumentDownloadUrl(
    kbId: KbId,
    docId: KbDocumentId,
  ): Promise<{ downloadUrl: string; expiresAt: string }> {
    return merchantFetch(
      `${BASE}/${encodeURIComponent(kbId)}/documents/${encodeURIComponent(docId)}/download-url`,
    );
  },

  deleteDocument(kbId: KbId, docId: KbDocumentId): Promise<{ deleted: true; docId: KbDocumentId }> {
    return merchantFetch(
      `${BASE}/${encodeURIComponent(kbId)}/documents/${encodeURIComponent(docId)}`,
      { method: 'DELETE' },
    );
  },

  listDocChunks(
    kbId: KbId,
    docId: KbDocumentId,
    page: number,
    pageSize: number,
    filter?: { readonly keyword?: string; readonly enabled?: KbChunkEnabledFilter },
  ): Promise<PagedResult<KbParentChunkDto>> {
    const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    if (filter?.keyword?.trim()) params.set('keyword', filter.keyword.trim());
    if (filter?.enabled && filter.enabled !== 'all') params.set('enabled', filter.enabled);
    return merchantFetch(
      `${BASE}/${encodeURIComponent(kbId)}/documents/${encodeURIComponent(docId)}/chunks?${params.toString()}`,
    );
  },

  listQa(
    kbId: KbId,
    page: number,
    pageSize: number,
    keyword?: string,
  ): Promise<PagedResult<KbParentChunkDto>> {
    const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    if (keyword?.trim()) params.set('keyword', keyword.trim());
    return merchantFetch(`${BASE}/${encodeURIComponent(kbId)}/qa?${params.toString()}`);
  },

  submitQaBatch(kbId: KbId, body: CreateKbQaBatchBody): Promise<KbDocumentDto> {
    return merchantFetch(`${BASE}/${encodeURIComponent(kbId)}/qa`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  updateChunk(
    kbId: KbId,
    chunkId: KbParentChunkId,
    body: UpdateKbChunkBody,
  ): Promise<KbParentChunkDto> {
    return merchantFetch(
      `${BASE}/${encodeURIComponent(kbId)}/chunks/${encodeURIComponent(chunkId)}`,
      { method: 'PATCH', body: JSON.stringify(body) },
    );
  },

  deleteQaChunk(kbId: KbId, chunkId: KbParentChunkId): Promise<{ deleted: true; chunkId: KbParentChunkId }> {
    return merchantFetch(`${BASE}/${encodeURIComponent(kbId)}/chunks/${encodeURIComponent(chunkId)}`, {
      method: 'DELETE',
    });
  },

  getAssetDownloadUrl(
    assetId: KbChunkAssetId,
  ): Promise<{ downloadUrl: string; expiresAt: string }> {
    return merchantFetch(`${BASE}/assets/${encodeURIComponent(assetId)}/download-url`);
  },

  searchSandbox(body: KbSearchBody): Promise<KbSearchOutputDto> {
    return merchantFetch(`${BASE}/sandbox/search`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  askSandbox(body: KbSandboxAskBody): Promise<KbSandboxAskOutputDto> {
    return merchantFetch(`${BASE}/sandbox/ask`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  getAnalyticsOverview(days: 7 | 30): Promise<MerchantKbAnalyticsDto> {
    return merchantFetch(`${BASE}/analytics/overview?days=${days}`);
  },

  async exportQaFile(kbId: KbId, format: 'json' | 'csv'): Promise<Blob> {
    const headers = new Headers();
    const url = `${BASE}/${encodeURIComponent(kbId)}/qa/export?format=${format}`;
    const scope = bindRequest(url, headers);
    const res = await fetch(url, {
      credentials: 'include', headers, signal: scope.signal,
    });
    if (!res.ok) {
      throw new Error(`导出失败（HTTP ${res.status}）`);
    }
    const file = await res.blob();
    scope.check();
    return file;
  },
};
