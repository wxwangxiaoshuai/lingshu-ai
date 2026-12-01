import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import type { PlanCode, StoreId, TenantId, UserId, UserRole } from '@lingshu/shared';
import { hasPermission } from '@lingshu/shared/permissions';
import { toast } from '@lingshu/ui';

export type MerchantRole = Exclude<UserRole, 'platform_admin'>;

export interface StoreSummary {
  readonly id: StoreId;
  readonly name: string;
  readonly city?: string;
}

export interface MerchantSessionValue {
  readonly status: 'loading' | 'authenticated' | 'unauthenticated';
  readonly user: {
    readonly id: UserId;
    readonly name: string;
    readonly role: MerchantRole;
  } | null;
  readonly tenant: {
    readonly id: TenantId;
    readonly name: string;
    readonly planCode: PlanCode;
    readonly planName: string;
    readonly creditBalance: number;
    readonly telecomBalanceMicros: number;
    readonly entitlementKeys: readonly string[];
  } | null;
  readonly stores: readonly StoreSummary[];
  readonly currentStoreId: StoreId | null;
  readonly pendingApprovalCount: number;
  readonly setCurrentStoreId: (storeId: StoreId) => void;
  readonly logout: () => Promise<void> | void;
}

export const MERCHANT_ROLE_LABELS: Record<MerchantRole, string> = {
  tenant_owner: '企业主理人',
  store_manager: '店长',
  store_operator: '门店执行专员',
};

const STORE_STORAGE_KEY = 'ls.merchant.currentStoreId';

const DEFAULT_STORES: readonly StoreSummary[] = [
  { id: 'st_jingan_01' as StoreId, name: '静安旗舰店', city: '上海' },
  { id: 'st_xuhui_02' as StoreId, name: '徐汇体验店', city: '上海' },
];

const DEFAULT_ENTITLEMENTS: readonly string[] = [
  'workbench',
  'dashboard',
  'agents',
  'content',
  'growth',
  'reach',
  'crm',
  'approvals',
  'knowledge',
];

/**
 * BR-03 门店切换器交互模式判定（纯函数，便于单测）：
 * 仅 1 家门店且角色无 store.manage 权限 → 静态展示，不渲染误导性下拉箭头
 */
export function canSwitchOrManageStore(
  role: MerchantRole,
  stores: readonly StoreSummary[],
): boolean {
  return stores.length > 1 || hasPermission(role, 'store.manage');
}

function readStoredStoreId(): string | null {
  try {
    return globalThis.localStorage?.getItem(STORE_STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
}

function writeStoredStoreId(storeId: StoreId): void {
  try {
    globalThis.localStorage?.setItem(STORE_STORAGE_KEY, storeId);
  } catch {
    // 隐私模式优雅降级
  }
}

function parseDevPreviewOverrides(): {
  role: MerchantRole;
  singleStore: boolean;
  status: MerchantSessionValue['status'];
} {
  if (!import.meta.env.DEV || typeof window === 'undefined') {
    return { role: 'tenant_owner', singleStore: false, status: 'authenticated' };
  }
  const params = new URLSearchParams(window.location.search);
  const roleParam = params.get('demoRole');
  const role: MerchantRole =
    roleParam === 'store_manager' || roleParam === 'store_operator' || roleParam === 'tenant_owner'
      ? roleParam
      : 'tenant_owner';
  const singleStore = params.get('demoStores') === '1';
  const statusParam = params.get('demoStatus');
  const status: MerchantSessionValue['status'] =
    statusParam === 'loading' || statusParam === 'unauthenticated' ? statusParam : 'authenticated';
  return { role, singleStore, status };
}

const MerchantSessionContext = createContext<MerchantSessionValue | null>(null);

export interface MerchantSessionOverride {
  status?: MerchantSessionValue['status'];
  user?: MerchantSessionValue['user'];
  tenant?: MerchantSessionValue['tenant'];
  stores?: readonly StoreSummary[];
  currentStoreId?: StoreId | null;
  pendingApprovalCount?: number;
  logout?: () => Promise<void> | void;
}

/**
 * 商家端会话上下文提供者
 * 997 退出边界：Feature 997 交付 /api/v1/auth/me 与 Cookie Session 后，
 * 替换本 Provider 内部数据源与 logout 实现，外部壳层与业务页面零改造。
 */
export function MerchantSessionProvider(props: {
  children: ReactNode;
  initialOverride?: MerchantSessionOverride;
}) {
  const devOverrides = useMemo(() => parseDevPreviewOverrides(), []);
  const stores = useMemo<readonly StoreSummary[]>(() => {
    if (props.initialOverride?.stores) return props.initialOverride.stores;
    return devOverrides.singleStore ? DEFAULT_STORES.slice(0, 1) : DEFAULT_STORES;
  }, [props.initialOverride?.stores, devOverrides.singleStore]);

  const [selectedStoreId, setSelectedStoreId] = useState<StoreId | null>(() => {
    if (props.initialOverride?.currentStoreId !== undefined) {
      return props.initialOverride.currentStoreId;
    }
    const stored = readStoredStoreId();
    if (stored && stores.some((s) => s.id === stored)) {
      return stored as StoreId;
    }
    return stores[0]?.id ?? null;
  });

  const currentStoreId = useMemo<StoreId | null>(() => {
    if (selectedStoreId && stores.some((s) => s.id === selectedStoreId)) {
      return selectedStoreId;
    }
    return stores[0]?.id ?? null;
  }, [selectedStoreId, stores]);

  const setCurrentStoreId = (storeId: StoreId) => {
    setSelectedStoreId(storeId);
    writeStoredStoreId(storeId);
  };

  const status = props.initialOverride?.status ?? devOverrides.status;
  const user: MerchantSessionValue['user'] =
    props.initialOverride?.user !== undefined
      ? props.initialOverride.user
      : status === 'authenticated'
        ? {
            id: 'usr_merchant_demo' as UserId,
            name: '林晚晴',
            role: devOverrides.role,
          }
        : null;

  const tenant: MerchantSessionValue['tenant'] =
    props.initialOverride?.tenant !== undefined
      ? props.initialOverride.tenant
      : status === 'authenticated'
        ? {
            id: 'tn_demo_01' as TenantId,
            name: '星辰美业连锁',
            planCode: 'GROWTH',
            planName: '成长版',
            creditBalance: 12800,
            telecomBalanceMicros: 368_500_000,
            entitlementKeys: DEFAULT_ENTITLEMENTS,
          }
        : null;

  const value = useMemo<MerchantSessionValue>(
    () => ({
      status,
      user,
      tenant,
      stores,
      currentStoreId,
      pendingApprovalCount: props.initialOverride?.pendingApprovalCount ?? 3,
      setCurrentStoreId,
      logout:
        props.initialOverride?.logout ??
        (() => {
          toast.info('退出登录将在认证底座（Feature 997）上线后启用');
        }),
    }),
    [status, user, tenant, stores, currentStoreId, props.initialOverride?.pendingApprovalCount, props.initialOverride?.logout],
  );

  return (
    <MerchantSessionContext.Provider value={value}>
      {props.children}
    </MerchantSessionContext.Provider>
  );
}

export function useMerchantSession(): MerchantSessionValue {
  const ctx = useContext(MerchantSessionContext);
  if (!ctx) {
    throw new Error('useMerchantSession 必须在 MerchantSessionProvider 内调用');
  }
  return ctx;
}
