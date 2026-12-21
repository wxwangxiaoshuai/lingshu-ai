export interface OverviewSlotDto {
  readonly id: string;
  readonly deviceId?: string;
  readonly deviceName?: string;
  readonly platform: string;
  readonly accountLabel: string;
  readonly purpose: string;
  readonly health: string;
  readonly storeId: string | null;
  readonly storeName: string | null;
  readonly metadataVersion: number;
}

export interface OverviewDeviceDto {
  readonly id: string;
  readonly deviceName: string;
  readonly storeId: string | null;
  readonly storeName: string | null;
  readonly online: boolean;
  readonly lastSeenAt: string | null;
  readonly slotCount: number;
  readonly slots: readonly OverviewSlotDto[];
}

export interface OverviewResponseDto {
  readonly subscriptionActive?: boolean;
  readonly quota: {
    readonly maxDesktopNodes: number;
    readonly usedDesktopNodes: number;
    readonly maxSocialAccounts: number;
    readonly usedSocialAccounts: number;
  };
  readonly onlineCount: number;
  readonly isMultiStore: boolean;
  readonly stores?: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly devices: readonly OverviewDeviceDto[];
}

export interface PairStatusDto {
  readonly status: 'PENDING' | 'CLAIMED' | 'CONFIRMED' | 'EXPIRED';
  readonly claimFingerprint?: string | null;
  readonly claimedMeta?: { readonly deviceName: string; readonly platform: string } | null;
}

export type ViewMode = 'devices' | 'slots';
export type FilterTab = 'all' | 'online' | 'offline';

export const PLATFORM_LABELS: Record<string, string> = {
  zhihu: '知乎',
  xiaohongshu: '小红书',
  douyin: '抖音',
  wechat_mp: '公众号',
  baijiahao: '百家号',
  toutiao: '今日头条',
  sohu: '搜狐号',
  generic: '通用网页',
};

export const PURPOSE_OPTIONS = [
  { value: 'GENERAL', label: '通用' },
  { value: 'CONTENT_PUBLISH', label: '内容发布' },
  { value: 'GEO_PROBE', label: 'GEO 探测' },
];

export const PURPOSE_LABELS: Record<string, string> = {
  GENERAL: '通用',
  CONTENT_PUBLISH: '内容发布',
  GEO_PROBE: 'GEO 探测',
};

export const HEALTH_META: Record<string, { label: string; tone: 'green' | 'orange' | 'red' | 'gray' }> = {
  READY: { label: '就绪', tone: 'green' },
  BUSY: { label: '执行中', tone: 'orange' },
  LOGIN_EXPIRED: { label: '待登录', tone: 'orange' },
  NEED_HUMAN: { label: '需本机验证', tone: 'red' },
};

const TIME_FORMATTER = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

export function formatLastSeen(iso: string | null): string {
  if (!iso) return '未上报';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '未上报' : TIME_FORMATTER.format(d);
}

