import type {
  AdminDesktopDeviceDetailDto,
  AdminDesktopDeviceListItemDto,
  AdminDesktopDeviceListQuery,
  AdminDesktopFleetSummaryDto,
  AdminDesktopForceUnbindResultDto,
  PagedResult,
} from '@lingshu/shared';
import { adminFetch } from '../api-client';

function toQuery(params: Partial<AdminDesktopDeviceListQuery>): string {
  const sp = new URLSearchParams();
  if (params.q) sp.set('q', params.q);
  if (params.status && params.status !== 'all') sp.set('status', params.status);
  if (params.paused && params.paused !== 'all') sp.set('paused', params.paused);
  if (params.platform) sp.set('platform', params.platform);
  if (params.appVersion) sp.set('appVersion', params.appVersion);
  if (params.attention) sp.set('attention', params.attention);
  sp.set('page', String(params.page ?? 1));
  sp.set('pageSize', String(params.pageSize ?? 20));
  return sp.toString();
}

export const adminDesktopApi = {
  getFleetSummary() {
    return adminFetch<AdminDesktopFleetSummaryDto>('/api/v1/admin/desktop/fleet-summary');
  },
  listDevices(query: Partial<AdminDesktopDeviceListQuery>) {
    return adminFetch<PagedResult<AdminDesktopDeviceListItemDto>>(
      `/api/v1/admin/desktop/devices?${toQuery(query)}`,
    );
  },
  getDeviceDetail(deviceId: string) {
    return adminFetch<AdminDesktopDeviceDetailDto>(`/api/v1/admin/desktop/devices/${deviceId}`);
  },
  forceUnbind(deviceId: string, reason: string) {
    return adminFetch<AdminDesktopForceUnbindResultDto>(
      `/api/v1/admin/desktop/devices/${deviceId}/force-unbind`,
      { method: 'POST', body: JSON.stringify({ reason }) },
    );
  },
};
