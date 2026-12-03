import type {
  BucketId,
  HoldId,
  KybStatus,
  LedgerAllocationId,
  LedgerId,
  MerchantSubRole,
  OrderId,
  PaymentTransactionId,
  RefundOrderId,
  StoreId,
  StoreStatus,
  TeamInviteId,
  TeamJoinRequestId,
  TeamJoinRequestStatus,
  TenantId,
  TenantStatus,
  TraceId,
  UserId,
  UserRole,
  UserStatus,
} from '@lingshu/shared';
import type {
  CreditAccountEntity,
  CreditBucketEntity,
  CreditHoldEntity,
  CreditLedgerAllocationEntity,
  CreditLedgerEntity,
} from '../../src/modules/credit/domain/credit.types.js';
import type {
  OrderEntity,
  PaymentTransactionEntity,
  RefundOrderEntity,
} from '../../src/modules/order/domain/order.types.js';

export interface InMemoryTenantRecord {
  readonly id: TenantId;
  name: string;
  industry: string;
  status: TenantStatus;
  kybStatus: KybStatus;
  isFrozen: boolean;
  frozenAt: Date | null;
  frozenReason: string | null;
  entitlementsSnapshot: Record<string, unknown>;
  readonly createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

export interface InMemoryStoreRecord {
  readonly id: StoreId;
  readonly tenantId: TenantId;
  name: string;
  city: string;
  address: string;
  status: StoreStatus;
  readonly createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

export interface InMemoryUserRecord {
  readonly id: UserId;
  readonly tenantId: TenantId;
  storeId: StoreId | null;
  readonly mobile: string;
  displayName: string;
  passwordHash: string;
  role: UserRole;
  status: UserStatus;
  readonly createdAt: Date;
  updatedAt: Date;
}

export interface InMemoryTeamInviteRecord {
  readonly id: TeamInviteId;
  readonly tenantId: TenantId;
  readonly storeId: StoreId;
  readonly role: MerchantSubRole;
  readonly token: string;
  status: 'ACTIVE' | 'REVOKED';
  readonly expiresAt: Date;
  readonly createdBy: UserId;
  revokedAt: Date | null;
  readonly createdAt: Date;
  updatedAt: Date;
}

export interface InMemoryTeamJoinRequestRecord {
  readonly id: TeamJoinRequestId;
  readonly tenantId: TenantId;
  readonly inviteId: TeamInviteId;
  storeId: StoreId;
  role: MerchantSubRole;
  readonly mobile: string;
  readonly displayName: string;
  readonly passwordHash: string;
  status: TeamJoinRequestStatus;
  rejectReason: string | null;
  reviewedBy: UserId | null;
  reviewedAt: Date | null;
  createdUserId: UserId | null;
  readonly createdAt: Date;
  updatedAt: Date;
}

export interface InMemoryAuditLogRecord {
  readonly tenantId: TenantId;
  readonly actorUserId: UserId;
  readonly action: string;
  readonly targetType: string;
  readonly targetId: string;
  readonly traceId: TraceId;
  readonly beforeSnapshot?: Record<string, unknown>;
  readonly afterSnapshot?: Record<string, unknown>;
  readonly createdAt: Date;
}

export interface InMemoryDatabaseState {
  readonly tenants: Map<TenantId, InMemoryTenantRecord>;
  readonly stores: Map<StoreId, InMemoryStoreRecord>;
  readonly users: Map<UserId, InMemoryUserRecord>;
  readonly teamInvites: Map<TeamInviteId, InMemoryTeamInviteRecord>;
  readonly teamJoinRequests: Map<TeamJoinRequestId, InMemoryTeamJoinRequestRecord>;
  readonly orders: Map<OrderId, OrderEntity>;
  readonly paymentTransactions: Map<PaymentTransactionId, PaymentTransactionEntity>;
  readonly refundOrders: Map<RefundOrderId, RefundOrderEntity>;
  readonly creditAccounts: Map<TenantId, CreditAccountEntity>;
  readonly creditBuckets: Map<BucketId, CreditBucketEntity>;
  readonly creditHolds: Map<HoldId, CreditHoldEntity>;
  readonly creditLedger: Map<LedgerId, CreditLedgerEntity>;
  readonly creditLedgerAllocations: Map<LedgerAllocationId, CreditLedgerAllocationEntity>;
  readonly auditLogs: InMemoryAuditLogRecord[];
}

/**
 * 无 PG 单测共享内存数据库状态（P0-2 修复）：
 * auth / store / team / admin 四个内存态 DataStore 共用同一份实例，确保端到端数据互通
 */
export function createInMemoryDatabaseState(): InMemoryDatabaseState {
  const now = new Date();
  const tenants = new Map<TenantId, InMemoryTenantRecord>();
  tenants.set('tn_platform' as TenantId, {
    id: 'tn_platform' as TenantId,
    name: '灵枢 AI 平台管理中心',
    industry: 'b2b_service',
    status: 'ACTIVE',
    kybStatus: 'APPROVED',
    isFrozen: false,
    frozenAt: null,
    frozenReason: null,
    entitlementsSnapshot: {},
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  });

  return {
    tenants,
    stores: new Map(),
    users: new Map(),
    teamInvites: new Map(),
    teamJoinRequests: new Map(),
    orders: new Map(),
    paymentTransactions: new Map(),
    refundOrders: new Map(),
    creditAccounts: new Map(),
    creditBuckets: new Map(),
    creditHolds: new Map(),
    creditLedger: new Map(),
    creditLedgerAllocations: new Map(),
    auditLogs: [],
  };
}

export function seedInMemoryTenant(
  state: InMemoryDatabaseState,
  tenant: Partial<InMemoryTenantRecord> & { id: TenantId; name: string; industry: string; status: TenantStatus },
): void {
  const now = tenant.createdAt ?? new Date();
  state.tenants.set(tenant.id, {
    id: tenant.id,
    name: tenant.name,
    industry: tenant.industry,
    status: tenant.status,
    kybStatus: tenant.kybStatus ?? 'UNSUBMITTED',
    isFrozen: tenant.isFrozen ?? false,
    frozenAt: tenant.frozenAt ?? null,
    frozenReason: tenant.frozenReason ?? null,
    entitlementsSnapshot: tenant.entitlementsSnapshot ?? {},
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  });
}

export function seedInMemoryStore(
  state: InMemoryDatabaseState,
  store: Partial<InMemoryStoreRecord> & { id: StoreId; tenantId: TenantId; name: string },
): void {
  const now = store.createdAt ?? new Date();
  state.stores.set(store.id, {
    id: store.id,
    tenantId: store.tenantId,
    name: store.name,
    city: store.city ?? '',
    address: store.address ?? '',
    status: store.status ?? 'ACTIVE',
    deletedAt: store.deletedAt ?? null,
    createdAt: now,
    updatedAt: now,
  });
}

export function seedInMemoryUser(
  state: InMemoryDatabaseState,
  user: Omit<InMemoryUserRecord, 'updatedAt'> & { updatedAt?: Date },
): void {
  state.users.set(user.id, { ...user, updatedAt: user.updatedAt ?? user.createdAt });
}

export function setInMemoryTenantStatus(state: InMemoryDatabaseState, tenantId: TenantId, status: TenantStatus): void {
  const existing = state.tenants.get(tenantId);
  if (existing) {
    existing.status = status;
    existing.updatedAt = new Date();
  }
}

export function setInMemoryTenantEntitlements(
  state: InMemoryDatabaseState,
  tenantId: TenantId,
  snapshot: Record<string, unknown>,
): void {
  const existing = state.tenants.get(tenantId);
  if (existing) {
    existing.entitlementsSnapshot = snapshot;
    existing.updatedAt = new Date();
  }
}

export function setInMemoryUserStatus(state: InMemoryDatabaseState, userId: UserId, status: UserStatus): void {
  const existing = state.users.get(userId);
  if (existing) {
    existing.status = status;
    existing.updatedAt = new Date();
  }
}
