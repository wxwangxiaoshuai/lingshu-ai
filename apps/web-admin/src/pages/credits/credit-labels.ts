import type {
  CreditBucketCategory,
  CreditBucketStatus,
  CreditHoldStatus,
  CreditLedgerEntryType,
} from '@lingshu/shared';
import type { SelectOption, TagTone } from '@lingshu/ui';

export const ADMIN_BUCKET_CATEGORY_META: Record<
  CreditBucketCategory,
  { readonly label: string; readonly tone: TagTone }
> = {
  GIFT: { label: '赠送积分', tone: 'turquoise' },
  SUBSCRIPTION: { label: '套餐月赠', tone: 'blue' },
  TOPUP: { label: '加油包', tone: 'wathet' },
  COMPENSATION: { label: '故障补偿', tone: 'orange' },
  CUSTOM: { label: '专项调账', tone: 'gray' },
};

export const ADMIN_BUCKET_STATUS_META: Record<
  CreditBucketStatus,
  { readonly label: string; readonly tone: TagTone }
> = {
  ACTIVE: { label: '活跃', tone: 'green' },
  DEPLETED: { label: '已耗尽', tone: 'gray' },
  EXPIRED: { label: '已过期', tone: 'gray' },
  REVOKED: { label: '已回收', tone: 'red' },
};

export const ADMIN_LEDGER_ENTRY_META: Record<
  CreditLedgerEntryType,
  { readonly label: string; readonly tone: TagTone }
> = {
  GRANT: { label: '发放', tone: 'green' },
  CONSUME: { label: '消耗', tone: 'gray' },
  REFUND: { label: '退回', tone: 'green' },
  REVOKE: { label: '回收', tone: 'red' },
  EXPIRE: { label: '过期核销', tone: 'orange' },
  ADJUST: { label: '人工调账', tone: 'blue' },
  OVERDRAFT_REPAY: { label: '透支偿还', tone: 'orange' },
};

export const ADMIN_HOLD_STATUS_META: Record<
  CreditHoldStatus,
  { readonly label: string; readonly tone: TagTone }
> = {
  HELD: { label: '冻结中', tone: 'orange' },
  COMMITTED: { label: '已实扣', tone: 'green' },
  RELEASED: { label: '已释放', tone: 'gray' },
  EXPIRED: { label: '已超时', tone: 'red' },
};

export const ADMIN_ADJUST_BUCKET_OPTIONS: readonly SelectOption[] = [
  { value: 'CUSTOM', label: '专项调账' },
  { value: 'GIFT', label: '赠送积分' },
  { value: 'COMPENSATION', label: '故障补偿' },
  { value: 'SUBSCRIPTION', label: '套餐月赠' },
  { value: 'TOPUP', label: '加油包' },
];

export function formatAdminDateTime(iso: string | null): string {
  if (!iso) return '长期有效';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${day} ${hh}:${mm}`;
}
