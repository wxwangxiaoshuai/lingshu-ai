import type {
  BatchHandoffLeadsBody,
  BatchLeadActionResponseDto,
  BatchUpdateLeadsBody,
  CorrectLeadAttributionBody,
  CreateAttributionRuleBody,
  CreateLeadBody,
  DispatchLeadHandoffBody,
  ImportLeadsConfirmBody,
  ImportLeadsCsvBody,
  ImportLeadsPreviewBody,
  LeadAttributionRuleDto,
  LeadAttributionRuleId,
  LeadAttributionSummaryDto,
  LeadDetailDto,
  LeadId,
  LeadImportPreviewResponseDto,
  LeadListItemDto,
  LeadRoutingConfigDto,
  ListLeadsQuery,
  StoreId,
  UpdateAttributionRuleBody,
  UpdateLeadProgressBody,
  UpsertLeadRoutingConfigBody,
  UserId,
} from '@lingshu/shared';
import { merchantFetch } from '../../api-client';
import { readStore } from '../../session/browser-context';

export interface LeadAssigneeOptionDto {
  readonly id: UserId;
  readonly displayName: string;
}

export interface LeadListResponseDto {
  readonly items: readonly LeadListItemDto[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly storeCount: number;
  readonly sourceChannels: ReadonlyArray<{ readonly code: string; readonly label: string }>;
  readonly assignees?: readonly LeadAssigneeOptionDto[];
}

export interface IngestLeadResponseDto {
  readonly leadId: LeadId;
  readonly isMerged: boolean;
  readonly isIdempotentReplay: boolean;
  readonly handoffState: string;
  readonly handoffId: string | null;
  readonly degradedCode?: string | null;
  readonly degradedReasonZh?: string | null;
}

export interface ImportLeadsCsvResponseDto {
  readonly totalRows: number;
  readonly createdCount: number;
  readonly mergedCount: number;
  readonly failedRows: ReadonlyArray<{ readonly rowNumber: number; readonly reason: string }>;
}

export interface DispatchLeadHandoffResponseDto {
  readonly handoffState: 'NONE' | 'DISPATCHED' | 'ACCEPTED' | 'COMPLETED' | 'DEGRADED';
  readonly handoffId: string | null;
  readonly toAgentCode: string | null;
  readonly toAgentName: string | null;
  readonly degradedCode: string | null;
  readonly degradedReasonZh: string | null;
}

function buildQuery(params: Record<string, string | number | boolean | undefined | null>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && String(v).trim() !== '') {
      sp.set(k, String(v));
    }
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

export const merchantLeadApi = {
  listLeads(query: Partial<ListLeadsQuery>) {
    return merchantFetch<LeadListResponseDto>(
      `/api/v1/merchant/leads${buildQuery({
        status: query.status,
        statuses: query.statuses?.length ? query.statuses.join(',') : undefined,
        intentLevel: query.intentLevel,
        sourceChannel: query.sourceChannel,
        viewFilter: query.viewFilter,
        handoffState: query.handoffState,
        assigneeUserId: query.assigneeUserId,
        assigneeScope: query.assigneeScope,
        storeId: query.storeId,
        range: query.range,
        overdueOnly: query.overdueOnly ? 'true' : undefined,
        needsAttentionOnly: query.needsAttentionOnly ? 'true' : undefined,
        keyword: query.keyword,
        page: query.page ?? 1,
        pageSize: query.pageSize ?? 20,
      })}`,
    );
  },

  getSummary(params: {
    readonly storeId?: StoreId;
    readonly range?: '7d' | '30d' | 'all';
    readonly attributionModel?: 'FIRST_TOUCH' | 'LAST_TOUCH';
    readonly groupBy?: 'sourceChannel' | 'sourceObject' | 'sourceEngine' | 'intentTag' | 'storeId';
  }) {
    return merchantFetch<LeadAttributionSummaryDto>(
      `/api/v1/merchant/leads/summary${buildQuery(params)}`,
    );
  },

  getDetail(leadId: LeadId) {
    return merchantFetch<LeadDetailDto>(`/api/v1/merchant/leads/${encodeURIComponent(leadId)}`);
  },

  revealPhone(leadId: LeadId) {
    return merchantFetch<{ readonly phone: string }>(
      `/api/v1/merchant/leads/${encodeURIComponent(leadId)}/reveal-phone`,
      { method: 'POST', body: JSON.stringify({}) },
    );
  },

  createLead(body: CreateLeadBody) {
    return merchantFetch<IngestLeadResponseDto>('/api/v1/merchant/leads', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  importCsv(body: ImportLeadsCsvBody) {
    return merchantFetch<ImportLeadsCsvResponseDto>('/api/v1/merchant/leads/import-csv', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  /** 带凭据下载中文标准 Excel 导入模板（.xlsx） */
  async downloadImportTemplate(): Promise<Blob> {
    const headers = new Headers();
    const storeId = readStore();
    if (storeId) headers.set('X-Store-Id', storeId);
    const res = await fetch('/api/v1/merchant/leads/import-template', {
      method: 'GET',
      credentials: 'include',
      headers,
    });
    if (!res.ok) {
      throw new Error('下载模板失败，请稍后重试');
    }
    return res.blob();
  },

  previewImportFile(body: ImportLeadsPreviewBody) {
    return merchantFetch<LeadImportPreviewResponseDto>('/api/v1/merchant/leads/import-preview', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  confirmImportRows(body: ImportLeadsConfirmBody) {
    return merchantFetch<ImportLeadsCsvResponseDto>('/api/v1/merchant/leads/import-confirm', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  batchUpdateLeads(body: BatchUpdateLeadsBody) {
    return merchantFetch<BatchLeadActionResponseDto>('/api/v1/merchant/leads/batch-update', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  batchHandoffLeads(body: BatchHandoffLeadsBody) {
    return merchantFetch<BatchLeadActionResponseDto>('/api/v1/merchant/leads/batch-handoff', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  updateProgress(leadId: LeadId, body: UpdateLeadProgressBody) {
    return merchantFetch<LeadDetailDto>(`/api/v1/merchant/leads/${encodeURIComponent(leadId)}/progress`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },

  correctAttribution(leadId: LeadId, body: CorrectLeadAttributionBody) {
    return merchantFetch<LeadDetailDto>(`/api/v1/merchant/leads/${encodeURIComponent(leadId)}/attribution`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },

  dispatchHandoff(leadId: LeadId, body: DispatchLeadHandoffBody = {}) {
    return merchantFetch<DispatchLeadHandoffResponseDto>(
      `/api/v1/merchant/leads/${encodeURIComponent(leadId)}/handoff`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    );
  },

  listAttributionRules() {
    return merchantFetch<{ readonly items: readonly LeadAttributionRuleDto[] }>(
      '/api/v1/merchant/leads/attribution-rules',
    );
  },

  createAttributionRule(body: CreateAttributionRuleBody) {
    return merchantFetch<LeadAttributionRuleDto>('/api/v1/merchant/leads/attribution-rules', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  updateAttributionRule(ruleId: LeadAttributionRuleId, body: UpdateAttributionRuleBody) {
    return merchantFetch<LeadAttributionRuleDto>(
      `/api/v1/merchant/leads/attribution-rules/${encodeURIComponent(ruleId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(body),
      },
    );
  },

  deleteAttributionRule(ruleId: LeadAttributionRuleId) {
    return merchantFetch<{ readonly deleted: boolean }>(
      `/api/v1/merchant/leads/attribution-rules/${encodeURIComponent(ruleId)}`,
      { method: 'DELETE' },
    );
  },

  getRoutingConfig(storeId?: StoreId) {
    return merchantFetch<LeadRoutingConfigDto>(
      `/api/v1/merchant/leads/routing-config${buildQuery({ storeId })}`,
    );
  },

  upsertRoutingConfig(body: UpsertLeadRoutingConfigBody) {
    return merchantFetch<LeadRoutingConfigDto>('/api/v1/merchant/leads/routing-config', {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  },
};
