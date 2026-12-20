import { describe, expect, it } from 'vitest';
import {
  AppError,
  DEFAULT_CACHE_POLICIES,
  assertValidCacheLifecyclePolicy,
} from './index.js';

describe('cache-lifecycle 公共契约与策略红线', () => {
  it('全部默认敏感度预设均通过校验', () => {
    for (const policy of Object.values(DEFAULT_CACHE_POLICIES)) {
      expect(() => assertValidCacheLifecyclePolicy(policy)).not.toThrow();
    }
  });

  it('反例：BILLING 或 AUTH 配置正 maxStaleMs 或正 maxEntries 必须同步拒绝', () => {
    expect(() =>
      assertValidCacheLifecyclePolicy({ ...DEFAULT_CACHE_POLICIES.BILLING, maxStaleMs: 1_000 }),
    ).toThrow(AppError);
    expect(() =>
      assertValidCacheLifecyclePolicy({ ...DEFAULT_CACHE_POLICIES.BILLING, maxEntries: 10 }),
    ).toThrow(AppError);
    expect(() =>
      assertValidCacheLifecyclePolicy({ ...DEFAULT_CACHE_POLICIES.AUTH, maxStaleMs: 500 }),
    ).toThrow(AppError);
    expect(() =>
      assertValidCacheLifecyclePolicy({ ...DEFAULT_CACHE_POLICIES.AUTH, maxEntries: 1 }),
    ).toThrow(AppError);
  });

  it('反例：maxStaleMs 大于 idleTtlMs 或无效超时参数必须拒绝', () => {
    expect(() =>
      assertValidCacheLifecyclePolicy({
        ...DEFAULT_CACHE_POLICIES.COMPLIANCE,
        idleTtlMs: 10_000,
        maxStaleMs: 30_000,
      }),
    ).toThrow(AppError);
    expect(() =>
      assertValidCacheLifecyclePolicy({
        ...DEFAULT_CACHE_POLICIES.COMPLIANCE,
        redisTimeoutMs: 0,
      }),
    ).toThrow(AppError);
  });

  it('AppError.complianceUnavailable 返回 503 且 retryable=true', () => {
    const err = AppError.complianceUnavailable();
    expect(err.code).toBe('COMPLIANCE_UNAVAILABLE');
    expect(err.httpStatus).toBe(503);
    expect(err.retryable).toBe(true);
  });
});
