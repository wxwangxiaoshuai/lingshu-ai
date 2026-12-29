import type {
  CreateDashboardPinBody,
  DashboardAskBody,
  DashboardAskResultDto,
  DashboardPinDto,
  DashboardPinId,
  DashboardPinWithDataDto,
  DashboardRange,
  DashboardSnapshotDto,
  StoreId,
  UpdateDashboardPinBody,
} from '@lingshu/shared';
import { merchantFetch } from '../../api-client';

const BASE = '/api/v1/merchant/dashboard';

export const merchantDashboardApi = {
  getSnapshot(params: {
    readonly range: DashboardRange;
    readonly storeId?: StoreId | 'ALL';
    readonly forceRefresh?: boolean;
  }): Promise<DashboardSnapshotDto> {
    const qs = new URLSearchParams();
    qs.set('range', params.range);
    if (params.storeId) qs.set('storeId', params.storeId);
    if (params.forceRefresh) qs.set('forceRefresh', 'true');
    return merchantFetch<DashboardSnapshotDto>(`${BASE}/snapshot?${qs.toString()}`);
  },

  askQuestion(body: DashboardAskBody): Promise<DashboardAskResultDto> {
    return merchantFetch<DashboardAskResultDto>(`${BASE}/ask`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  createPin(body: CreateDashboardPinBody): Promise<DashboardPinWithDataDto> {
    return merchantFetch<DashboardPinWithDataDto>(`${BASE}/pins`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  updatePin(pinId: DashboardPinId, body: UpdateDashboardPinBody): Promise<DashboardPinDto> {
    return merchantFetch<DashboardPinDto>(`${BASE}/pins/${encodeURIComponent(pinId)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },

  deletePin(pinId: DashboardPinId): Promise<{ readonly deleted: true }> {
    return merchantFetch<{ readonly deleted: true }>(`${BASE}/pins/${encodeURIComponent(pinId)}`, {
      method: 'DELETE',
    });
  },

  getPinData(
    pinId: DashboardPinId,
    params: { readonly range?: DashboardRange; readonly storeId?: StoreId | 'ALL' } = {},
  ): Promise<DashboardPinWithDataDto> {
    const qs = new URLSearchParams();
    if (params.range) qs.set('range', params.range);
    if (params.storeId) qs.set('storeId', params.storeId);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return merchantFetch<DashboardPinWithDataDto>(
      `${BASE}/pins/${encodeURIComponent(pinId)}/data${suffix}`,
    );
  },
};
