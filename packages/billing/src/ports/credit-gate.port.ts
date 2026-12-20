import type { TenantId } from '@lingshu/shared';

export type TryHoldGateResult =
  | { readonly status: 'OK'; readonly availableAfterHold: number; readonly gateVersion: number }
  | { readonly status: 'CACHE_MISS' }
  | { readonly status: 'INSUFFICIENT'; readonly currentAvailable: number };

export interface CreditGateSnapshot {
  readonly available: number;
  readonly version: number;
}

/**
 * 并发防穿仓热闸门端口（Redis Lua Hash { avail, ver }）：
 * - 通过单调版本号 ver 杜绝并发乱序 syncAvailable 导致的 402 误拒；
 * - 通过 seedIfAbsent 杜绝冷启动回填覆写并发新充值；
 * - 通过 adjustDeltaIfVersion 杜绝 Hold 失败回补叠加绝对快照导致的虚高漂移。
 */
export interface CreditGatePort {
  tryHold(params: {
    readonly tenantId: TenantId;
    readonly estimatedPoints: number;
    readonly minAllowedBalance: number;
    readonly ttlSeconds: number;
  }): Promise<TryHoldGateResult>;

  seedIfAbsent(
    tenantId: TenantId,
    signedNetAvailable: number,
    version: number,
    ttlSeconds: number,
    lockToken?: string,
  ): Promise<boolean>;

  syncAvailable(
    tenantId: TenantId,
    signedNetAvailable: number,
    version: number,
    ttlSeconds: number,
  ): Promise<boolean>;

  adjustDeltaIfVersion(
    tenantId: TenantId,
    deltaPoints: number,
    expectedVersion: number,
    ttlSeconds: number,
  ): Promise<boolean>;

  getSnapshot(tenantId: TenantId): Promise<CreditGateSnapshot | null>;
}
