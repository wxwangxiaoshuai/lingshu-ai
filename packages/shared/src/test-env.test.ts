import { afterEach, describe, expect, it } from 'vitest';
import {
  TEST_RUN_STALE_MS,
  canDeleteNamedRow,
  isTestRunMarked,
  requireTestEnv,
  runSuiteSetupOnce,
  testRunMarker,
} from './test-env.js';

const KEYS = ['TEST_DATABASE_URL', 'TEST_RLS_DATABASE_URL', 'TEST_REDIS_URL', 'DATABASE_URL', 'REDIS_URL'] as const;
const previous = new Map<string, string | undefined>();

function rememberEnv(): void {
  for (const key of KEYS) previous.set(key, process.env[key]);
}

function restoreEnv(): void {
  for (const key of KEYS) {
    const value = previous.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

describe('测试连接变量与运行标记', () => {
  afterEach(() => {
    restoreEnv();
  });

  it('缺变量时失败，且不接受 DATABASE_URL 或 REDIS_URL 回退', () => {
    rememberEnv();
    delete process.env.TEST_DATABASE_URL;
    delete process.env.TEST_RLS_DATABASE_URL;
    delete process.env.TEST_REDIS_URL;
    process.env.DATABASE_URL = 'postgres://user:secret@localhost/lingshu';
    process.env.REDIS_URL = 'redis://:secret@localhost:6379/0';

    expect(() => requireTestEnv({ database: true, redis: true })).toThrow(/请启动本地 PostgreSQL 与 Redis/);
    try {
      requireTestEnv({ database: true, redis: true });
    } catch (err) {
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).not.toContain('secret');
      expect((err as Error).message).not.toContain('postgres://');
      expect((err as Error).message).not.toContain('redis://');
    }
  });

  it('数据库两个测试变量有一个即可，空字符串视为缺失', () => {
    rememberEnv();
    delete process.env.TEST_DATABASE_URL;
    process.env.TEST_RLS_DATABASE_URL = 'postgres://rls@localhost/lingshu';
    process.env.TEST_REDIS_URL = '   ';
    const env = requireTestEnv({ database: true });
    expect(env.rlsDatabaseUrl).toContain('postgres://rls');
    expect(env.databaseUrl).toBeUndefined();
    expect(() => requireTestEnv({ redis: true })).toThrow(/TEST_REDIS_URL/);
    expect(() => requireTestEnv({ rls: true })).not.toThrow();
  });

  it('标记只认完整 runId 前缀，短标识与未登记名称都不能删', () => {
    expect(TEST_RUN_STALE_MS).toBe(15 * 60 * 1000);
    const runId = 'abcd1234efgh';
    expect(testRunMarker(runId)).toBe('lsit:abcd1234efgh:');
    expect(isTestRunMarked('lsit:abcd1234efgh:企业', runId)).toBe(true);
    expect(isTestRunMarked('lsit:abcd1234efghi:企业', runId)).toBe(false);
    expect(isTestRunMarked(null, runId)).toBe(false);
    expect(isTestRunMarked('普通企业', runId)).toBe(false);
    expect(() => testRunMarker('short')).toThrow(/12 位/);
    expect(() => testRunMarker('abcd1234efgh*')).toThrow(/连字符/);
    expect(canDeleteNamedRow(runId, '普通企业', true)).toBe(false);
    expect(canDeleteNamedRow(runId, 'lsit:abcd1234efgh:企业', false)).toBe(false);
    expect(canDeleteNamedRow(runId, 'lsit:abcd1234efgh:企业', true)).toBe(true);
  });

  it('套件准备失败后仍是同一次拒绝，不会在后续用例里重跑', async () => {
    let calls = 0;
    const ensure = runSuiteSetupOnce(async () => {
      calls += 1;
      throw new Error('请启动本地 PostgreSQL');
    });
    await expect(ensure()).rejects.toThrow(/请启动本地 PostgreSQL/);
    await expect(ensure()).rejects.toThrow(/请启动本地 PostgreSQL/);
    expect(calls).toBe(1);
  });
});
