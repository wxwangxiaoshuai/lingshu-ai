import type {
  CreditLedgerEntryType,
  HoldId,
  TelecomLedgerEntryType,
  TenantId,
} from '@lingshu/shared';
import type { CreditBucketSnapshot } from '../domain/buckets.js';

export interface HoldCreditsInput {
  readonly tenantId: TenantId;
  readonly holdId: HoldId;
  readonly estimatedPoints: number;
  readonly ttlSeconds?: number;
  readonly allowOverdraft?: boolean;
}

export interface HoldCreditsOutput {
  readonly holdId: HoldId;
  readonly heldPoints: number;
  readonly availableAfterHold: number;
}

export interface CommitHoldInput {
  readonly tenantId: TenantId;
  readonly holdId: HoldId;
  readonly actualPoints: number;
}

/** 并发防穿仓预冻结端口（生产实现为 Redis Lua，测试实现为内存原子实现） */
export interface CreditHoldPort {
  seedAvailableBalance(tenantId: TenantId, points: number): Promise<void>;
  hold(input: HoldCreditsInput): Promise<HoldCreditsOutput>;
  commit(input: CommitHoldInput): Promise<{ releasedPoints: number; availableAfterCommit: number }>;
  release(tenantId: TenantId, holdId: HoldId): Promise<{ releasedPoints: number }>;
  getAvailableBalance(tenantId: TenantId): Promise<number>;
}

/** 复式双账本持久化端口（屏蔽 Drizzle/SQL 细节） */
export interface BillingLedgerPort {
  findLedgerByIdempotencyKey(tenantId: TenantId, idempotencyKey: string): Promise<{ id: string } | null>;
  listCreditBuckets(tenantId: TenantId): Promise<CreditBucketSnapshot[]>;
  recordCreditLedger(entry: {
    tenantId: TenantId;
    idempotencyKey: string;
    meterKey: string;
    entryType: CreditLedgerEntryType;
    deltaPoints: number;
    costCnyMicros: number;
    revenueCnyMicros: number;
    meta?: Record<string, unknown>;
  }): Promise<{ ledgerId: string; balanceAfterPoints: number }>;
  recordTelecomLedger(entry: {
    tenantId: TenantId;
    idempotencyKey: string;
    entryType: TelecomLedgerEntryType;
    deltaMicros: number;
    costCnyMicros: number;
    meta?: Record<string, unknown>;
  }): Promise<{ ledgerId: string; balanceAfterMicros: number }>;
}
