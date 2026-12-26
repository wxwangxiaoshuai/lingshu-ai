import type { DesktopDeviceRow, DesktopSlotRow } from '@lingshu/db';
import {
  DESKTOP_HEALTH_LABELS,
  DESKTOP_OS_LABELS,
  DESKTOP_PURPOSE_LABELS,
  desktopActionLabel,
  desktopExecutionStatusLabel,
  desktopPlatformLabel,
  type AdminDesktopDeviceDetailDto,
  type AdminDesktopDeviceListItemDto,
  type AdminDesktopExecutionDto,
  type AdminDesktopSlotDto,
} from '@lingshu/shared';

export function toAdminDesktopListItem(input: {
  readonly device: DesktopDeviceRow;
  readonly tenantName: string;
  readonly storeName: string | null;
  readonly online: boolean;
  readonly slotCount: number;
  readonly unhealthySlotCount: number;
}): AdminDesktopDeviceListItemDto {
  const { device } = input;
  return {
    id: device.id,
    deviceName: device.deviceName,
    tenantId: device.tenantId,
    tenantName: input.tenantName,
    storeId: device.storeId,
    storeName: input.storeName,
    platform: device.platform,
    osVersion: device.osVersion,
    appVersion: device.appVersion,
    status: device.status,
    online: input.online,
    paused: device.paused,
    lastSeenAt: device.lastSeenAt?.toISOString() ?? null,
    slotCount: input.slotCount,
    unhealthySlotCount: input.unhealthySlotCount,
  };
}

export function toAdminDesktopSlotDto(
  slot: DesktopSlotRow,
  storeName: string | null,
): AdminDesktopSlotDto {
  return {
    id: slot.id,
    platform: slot.platform,
    platformLabel: desktopPlatformLabel(slot.platform),
    accountLabel: slot.accountLabel,
    purpose: slot.purpose,
    purposeLabel: DESKTOP_PURPOSE_LABELS[slot.purpose] ?? slot.purpose,
    health: slot.health,
    healthLabel: DESKTOP_HEALTH_LABELS[slot.health] ?? '状态更新中',
    storeName,
  };
}

export function toAdminDesktopExecutionDto(row: {
  readonly id: string;
  readonly taskTitle: string;
  readonly actionCode: string;
  readonly status: string;
  readonly errorMessage: string | null;
  readonly createdAt: Date;
  readonly finishedAt: Date | null;
}): AdminDesktopExecutionDto {
  return {
    id: row.id,
    taskTitle: row.taskTitle,
    actionLabel: desktopActionLabel(row.actionCode, row.taskTitle),
    status: row.status,
    statusLabel: desktopExecutionStatusLabel(row.status),
    errorMessage: row.errorMessage,
    createdAt: row.createdAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}

export function osLabel(platform: string): string {
  return DESKTOP_OS_LABELS[platform] ?? platform;
}

export function toAdminDesktopDetail(input: {
  readonly item: AdminDesktopDeviceListItemDto;
  readonly slots: readonly AdminDesktopSlotDto[];
  readonly recentExecutions: readonly AdminDesktopExecutionDto[];
}): AdminDesktopDeviceDetailDto {
  return { ...input.item, slots: input.slots, recentExecutions: input.recentExecutions };
}
