import { z } from 'zod';
import { DESKTOP_PLATFORM_LABELS, type DesktopPlatform } from './desktop.js';

export const AdminDesktopDeviceListQuerySchema = z.object({
  q: z.string().trim().max(80).optional(),
  status: z.enum(['all', 'online', 'offline']).default('all'),
  paused: z.enum(['all', 'paused', 'active']).default('all'),
  platform: z.enum(['macos', 'windows']).optional(),
  appVersion: z.string().trim().max(32).optional(),
  attention: z.enum(['queued', 'running', 'login_expired', 'need_human']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});

export type AdminDesktopDeviceListQuery = z.infer<typeof AdminDesktopDeviceListQuerySchema>;

export const AdminDesktopForceUnbindBodySchema = z.object({
  reason: z.string().trim().min(4).max(200),
});

export interface AdminDesktopFleetSummaryDto {
  readonly activeCount: number;
  readonly onlineCount: number;
  readonly offlineCount: number;
  readonly pausedCount: number;
  readonly queuedTaskCount: number;
  readonly runningTaskCount: number;
  readonly loginExpiredSlotCount: number;
  readonly needHumanSlotCount: number;
  readonly appVersions: readonly string[];
}

export interface AdminDesktopDeviceListItemDto {
  readonly id: string;
  readonly deviceName: string;
  readonly tenantId: string;
  readonly tenantName: string;
  readonly storeId: string | null;
  readonly storeName: string | null;
  readonly platform: string;
  readonly osVersion: string;
  readonly appVersion: string;
  readonly status: string;
  readonly online: boolean;
  readonly paused: boolean;
  readonly lastSeenAt: string | null;
  readonly slotCount: number;
  readonly unhealthySlotCount: number;
}

export interface AdminDesktopSlotDto {
  readonly id: string;
  readonly platform: string;
  readonly platformLabel: string;
  readonly accountLabel: string;
  readonly purpose: string;
  readonly purposeLabel: string;
  readonly health: string;
  readonly healthLabel: string;
  readonly storeName: string | null;
}

export interface AdminDesktopExecutionDto {
  readonly id: string;
  readonly taskTitle: string;
  readonly actionLabel: string;
  readonly status: string;
  readonly statusLabel: string;
  readonly errorMessage: string | null;
  readonly createdAt: string;
  readonly finishedAt: string | null;
}

export interface AdminDesktopDeviceDetailDto extends AdminDesktopDeviceListItemDto {
  readonly slots: readonly AdminDesktopSlotDto[];
  readonly recentExecutions: readonly AdminDesktopExecutionDto[];
}

export interface AdminDesktopForceUnbindResultDto {
  readonly ok: true;
  readonly alreadyRevoked: boolean;
  readonly cancelledCount: number;
  readonly reconcileCount: number;
}

export const DESKTOP_OS_LABELS: Readonly<Record<string, string>> = {
  macos: 'macOS',
  windows: 'Windows',
};

export const DESKTOP_PURPOSE_LABELS: Readonly<Record<string, string>> = {
  GENERAL: '通用',
  CONTENT_PUBLISH: '内容发布',
  GEO_PROBE: 'GEO 探测',
};

export const DESKTOP_HEALTH_LABELS: Readonly<Record<string, string>> = {
  READY: '就绪',
  BUSY: '执行中',
  LOGIN_EXPIRED: '待登录',
  NEED_HUMAN: '需本机验证',
};

export const DESKTOP_EXECUTION_STATUS_LABELS: Readonly<Record<string, string>> = {
  QUEUED_OFFLINE: '待电脑领取',
  DISPATCHING: '派发中',
  RUNNING: '执行中',
  NEED_HUMAN: '待人工验证',
  COMPLETED: '已完成',
  FAILED: '失败',
  CANCELLED: '已取消',
  EXPIRED: '已过期',
  RECONCILE_REQUIRED: '待人工核实',
};

export const DESKTOP_ACTION_LABELS: Readonly<Record<string, string>> = {
  'web.probe': '网页探测',
  'zhihu.article': '知乎图文',
  'content.search': '站内搜爆款',
  'content.inspect': '爆款深挖',
  'geo.probe.batch': 'AI 搜店实测',
  'comments.scan': '评论巡检',
  'comments.prefill_reply': '评论预填',
};

export function desktopPlatformLabel(platform: string): string {
  return DESKTOP_PLATFORM_LABELS[platform as DesktopPlatform] ?? platform;
}

export function desktopExecutionStatusLabel(status: string): string {
  return DESKTOP_EXECUTION_STATUS_LABELS[status] ?? '状态更新中';
}

export function desktopActionLabel(actionCode: string, taskTitle: string): string {
  return DESKTOP_ACTION_LABELS[actionCode] ?? taskTitle;
}
