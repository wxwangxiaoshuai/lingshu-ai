import { describe, expect, it } from 'vitest';
import { LocalPersistenceError, classifyProviderError } from './error-classifier.js';

describe('classifyProviderError (937 phase-aware classification)', () => {
  it('POST_RECEIPT_PERSIST 阶段即使消息含 timeout/ECONNREFUSED 也归为 LOCAL_PERSISTENCE_FAILURE 且不计熔断', () => {
    const res = classifyProviderError(new Error('connection ECONNREFUSED timeout'), undefined, 'POST_RECEIPT_PERSIST');
    expect(res.dispatchCategory).toBe('LOCAL_PERSISTENCE_FAILURE');
    expect(res.countsAsCircuitFailure).toBe(false);
    expect(res.retryable).toBe(false);
  });

  it('PG SQLSTATE 或 LocalPersistenceError 前置归为 LOCAL_PERSISTENCE_FAILURE 且不计熔断', () => {
    const pgErr = Object.assign(new Error('could not serialize access'), { code: '40001' });
    const res1 = classifyProviderError(pgErr, undefined, 'DISPATCH');
    expect(res1.dispatchCategory).toBe('LOCAL_PERSISTENCE_FAILURE');
    expect(res1.countsAsCircuitFailure).toBe(false);

    const res2 = classifyProviderError(new LocalPersistenceError('redis blip'), undefined, 'DEFAULT');
    expect(res2.dispatchCategory).toBe('LOCAL_PERSISTENCE_FAILURE');
    expect(res2.countsAsCircuitFailure).toBe(false);
  });

  it('DISPATCH 阶段普通未知异常归为 UPSTREAM_UNKNOWN，禁止切备且不误计熔断', () => {
    const res = classifyProviderError(new Error('unexpected shape'), undefined, 'DISPATCH');
    expect(res.dispatchCategory).toBe('UPSTREAM_UNKNOWN');
    expect(res.retryable).toBe(false);
    expect(res.countsAsCircuitFailure).toBe(false);
  });

  it('POLL 阶段普通未知异常或传输瞬断保持 retryable=true 不误杀已受理作业', () => {
    const res1 = classifyProviderError(new Error('non-json gateway page'), undefined, 'POLL');
    expect(res1.dispatchCategory).toBe('UPSTREAM_UNKNOWN');
    expect(res1.retryable).toBe(true);
    expect(res1.countsAsCircuitFailure).toBe(false);

    const res2 = classifyProviderError(new Error('socket hang up'), undefined, 'POLL');
    expect(res2.isTimeout).toBe(true);
    expect(res2.retryable).toBe(true);
  });

  it('DEFAULT 阶段保持同步/流式既有切备与熔断语义零回归', () => {
    const res = classifyProviderError(new Error('unexpected empty stream'));
    expect(res.retryable).toBe(true);
    expect(res.countsAsCircuitFailure).toBe(true);
  });

  it('明确 HTTP 429 拒绝归为 UPSTREAM_REJECTED，允许合法切备', () => {
    const err = Object.assign(new Error('rate limit'), { statusCode: 429 });
    const res = classifyProviderError(err, undefined, 'DISPATCH');
    expect(res.dispatchCategory).toBe('UPSTREAM_REJECTED');
    expect(res.retryable).toBe(true);
    expect(res.countsAsCircuitFailure).toBe(true);
  });

  it('HTTP 503 不可证明未受理，归为 UPSTREAM_UNKNOWN', () => {
    const err = Object.assign(new Error('bad gateway'), { statusCode: 503 });
    const res = classifyProviderError(err, undefined, 'DISPATCH');
    expect(res.dispatchCategory).toBe('UPSTREAM_UNKNOWN');
    expect(res.countsAsCircuitFailure).toBe(true);
  });
});
