import { describe, expect, it } from 'vitest';
import { KB_BROWSER_CONSTANTS } from '@lingshu/shared/kb-labels';
import type { AdminModelAssetDto } from '../../api/model-gateway-api';
import {
  canRetryAdminDoc,
  resolveEmbeddingDimensions,
  resolveTenantDisplayName,
} from './kb-admin-helpers';

describe('admin kb helpers', () => {
  it('resolves readable tenant display names with PLATFORM_TENANT_ID fallback (P1-6)', () => {
    expect(resolveTenantDisplayName('tn_abc', '星光医美')).toBe('星光医美');
    expect(resolveTenantDisplayName(KB_BROWSER_CONSTANTS.PLATFORM_TENANT_ID, null)).toBe('平台官方');
    expect(resolveTenantDisplayName('tn_orphan', null)).toBe('未知租户');
  });

  it('extracts defaultDimensions and supportedDimensions from embedding model configJson (P1-3)', () => {
    const model = {
      configJson: { defaultDimensions: 1536, supportedDimensions: [1024, 1536, 3072] },
    } as unknown as AdminModelAssetDto;
    expect(resolveEmbeddingDimensions(model)).toEqual({
      defaultDimension: 1536,
      supportedDimensions: [1024, 1536, 3072],
    });
    expect(resolveEmbeddingDimensions(null)).toEqual({
      defaultDimension: 1024,
      supportedDimensions: [1024, 1536],
    });
  });

  it('restricts retry to FAILED FILE/IMAGE documents (P2-1)', () => {
    expect(canRetryAdminDoc({ status: 'FAILED', sourceType: 'FILE' })).toBe(true);
    expect(canRetryAdminDoc({ status: 'FAILED', sourceType: 'IMAGE' })).toBe(true);
    expect(canRetryAdminDoc({ status: 'FAILED', sourceType: 'PLAIN_TEXT' })).toBe(false);
    expect(canRetryAdminDoc({ status: 'FAILED', sourceType: 'QA_SET' })).toBe(false);
    expect(canRetryAdminDoc({ status: 'READY', sourceType: 'FILE' })).toBe(false);
  });
});
