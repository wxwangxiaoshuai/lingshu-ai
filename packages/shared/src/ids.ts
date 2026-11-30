import { randomBytes } from 'node:crypto';

/** Branded ID 类型工具：在编译期防止不同业务主键互相混传 */
declare const brand: unique symbol;
export type Brand<T, B extends string> = T & { readonly [brand]: B };

export type TenantId = Brand<string, 'TenantId'>;
export type StoreId = Brand<string, 'StoreId'>;
export type UserId = Brand<string, 'UserId'>;
export type KybId = Brand<string, 'KybId'>;
export type SubscriptionId = Brand<string, 'SubscriptionId'>;
export type BucketId = Brand<string, 'BucketId'>;
export type LedgerId = Brand<string, 'LedgerId'>;
export type HoldId = Brand<string, 'HoldId'>;
export type TraceId = Brand<string, 'TraceId'>;

/**
 * 生成带业务前缀的全局唯一 ID（时间有序前缀 + 随机熵）
 * 禁止向外暴露数据库自增整型主键
 */
export function createPrefixedId<T extends string>(prefix: string): T {
  const ts = Date.now().toString(36);
  const rand = randomBytes(8).toString('hex');
  return `${prefix}_${ts}${rand}` as T;
}

export const IdFactory = {
  tenant: () => createPrefixedId<TenantId>('tn'),
  store: () => createPrefixedId<StoreId>('st'),
  user: () => createPrefixedId<UserId>('usr'),
  kyb: () => createPrefixedId<KybId>('kyb'),
  subscription: () => createPrefixedId<SubscriptionId>('sub'),
  bucket: () => createPrefixedId<BucketId>('bkt'),
  ledger: () => createPrefixedId<LedgerId>('ldg'),
  hold: () => createPrefixedId<HoldId>('hld'),
  trace: () => createPrefixedId<TraceId>('trc'),
} as const;
