import { describe, expect, it } from 'vitest';
import { AppError } from './errors.js';
import {
  assertJobIdentityPart,
  buildFreshDeliveryId,
  buildKbIngestBusinessKey,
  JOB_IDENTITY_MAX_LEN,
} from './job-identity.js';

describe('job identity contract', () => {
  it('1 与 128 合法，129 拒绝', () => {
    expect(assertJobIdentityPart('a', 'idempotencyKey')).toBe('a');
    expect(assertJobIdentityPart('k'.repeat(JOB_IDENTITY_MAX_LEN), 'deliveryId')).toHaveLength(128);
    expect(() => assertJobIdentityPart('k'.repeat(129), 'idempotencyKey')).toThrow(AppError);
    expect(() => assertJobIdentityPart('   ', 'deliveryId')).toThrow(AppError);
  });

  it('入库业务键稳定，新投递身份每次不同且长度合法', () => {
    expect(buildKbIngestBusinessKey('doc_1', 2)).toBe('kb.ingest:doc_1:v2');
    const first = buildFreshDeliveryId();
    const second = buildFreshDeliveryId();
    expect(first).not.toBe(second);
    expect(first.startsWith('dlv_')).toBe(true);
    expect(first.length).toBeGreaterThanOrEqual(1);
    expect(first.length).toBeLessThanOrEqual(128);
  });
});
