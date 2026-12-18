import { describe, expect, it } from 'vitest';
import { canDeleteRedisKey, canUsePrefix } from './test-run-predicate.js';

const runId = 'abcd1234efgh';

describe('测试运行删除谓词', () => {
  it('簿记、哨兵和清扫锁即使被登记也不删', () => {
    for (const key of ['ls:sys:test_run:abcd', 'ls:sys:test_sentinel:keep', 'ls:sys:lock:test_run:sweep']) {
      expect(canDeleteRedisKey({ key, inRegistry: true, inMarks: true })).toBe(false);
    }
  });

  it('只登记未打标的键不删，两者都有才删', () => {
    const key = `ls:${runId}:credit:avail`;
    expect(canDeleteRedisKey({ key, inRegistry: true, inMarks: false })).toBe(false);
    expect(canDeleteRedisKey({ key, inRegistry: false, inMarks: true })).toBe(false);
    expect(canDeleteRedisKey({ key, inRegistry: true, inMarks: true })).toBe(true);
  });

  it('前缀拒绝通配符和保护段，且必须包含本次 runId', () => {
    expect(canUsePrefix(runId, `ls:sys:*[${runId.slice(0, 4)}]`)).toBe(false);
    expect(canUsePrefix(runId, 'ls:bullmq:other')).toBe(false);
    expect(canUsePrefix(runId, `ls:sys:test_sentinel:${runId}`)).toBe(false);
    expect(canUsePrefix(runId, `ls:sys:lock:${runId}`)).toBe(false);
    expect(canUsePrefix(runId, `ls:sys:test_run:${runId}`)).toBe(false);
    expect(canUsePrefix(runId, `ls:bullmq:${runId}:`)).toBe(true);
  });
});
