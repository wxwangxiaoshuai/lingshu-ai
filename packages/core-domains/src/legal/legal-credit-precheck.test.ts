import { describe, expect, it, vi } from 'vitest';
import type { TenantContext } from '@lingshu/shared';
import { createLegalAuthorityService } from './services/legal-authority.service.js';
import { createContractDiffService } from './services/contract-diff.service.js';

const MOCK_CTX: TenantContext = {
  tenantId: 'tn_precheck_test' as TenantContext['tenantId'],
  userId: 'usr_precheck_test' as TenantContext['userId'],
  role: 'tenant_owner',
  traceId: 'tr_precheck_test' as TenantContext['traceId'],
};

describe('legal 下游计费最前置预检', () => {
  it('legalAuthority.searchLaws 在账户 FROZEN 时拦截且零次调用 invoker.invoke', async () => {
    const invoke = vi.fn();
    const svc = createLegalAuthorityService({
      invoker: { invoke },
      creditQuery: {
        getSpendableSummary: vi.fn().mockResolvedValue({
          status: 'FROZEN',
          spendableNetAvailablePoints: 1000,
        }),
      },
    });

    await expect(svc.searchLaws(MOCK_CTX, '劳动合同法')).rejects.toMatchObject({
      httpStatus: 403,
    });
    expect(invoke).not.toHaveBeenCalled();
  });

  it('legalAuthority.searchLaws 在余额不足时拦截且零次调用 invoker.invoke', async () => {
    const invoke = vi.fn();
    const svc = createLegalAuthorityService({
      invoker: { invoke },
      creditQuery: {
        getSpendableSummary: vi.fn().mockResolvedValue({
          status: 'ACTIVE',
          spendableNetAvailablePoints: 0,
        }),
      },
    });

    await expect(svc.searchLaws(MOCK_CTX, '广告法')).rejects.toMatchObject({
      httpStatus: 402,
    });
    expect(invoke).not.toHaveBeenCalled();
  });

  it('contractDiff.createDiff 在余额不足时早于 COS downloadFileBuffer 拦截', async () => {
    const downloadFileBuffer = vi.fn();
    const svc = createContractDiffService({
      db: {} as never,
      creditQuery: {
        getSpendableSummary: vi.fn().mockResolvedValue({
          status: 'ACTIVE',
          spendableNetAvailablePoints: 0,
        }),
      },
      fileStorage: {
        downloadFileBuffer,
        purgeFiles: vi.fn(),
      } as never,
    });

    await expect(
      svc.createDiff(MOCK_CTX, {
        title: '门店租约终版验货',
        v1FileIds: [{ fileId: 'file_v1' as never, fileName: 'v1.pdf', order: 0, rotation: 0 }],
        v2FileIds: [{ fileId: 'file_v2' as never, fileName: 'v2.pdf', order: 0, rotation: 0 }],
        idempotencyKey: 'diff_precheck_1',
      }),
    ).rejects.toMatchObject({
      httpStatus: 402,
    });
    expect(downloadFileBuffer).not.toHaveBeenCalled();
  });
});
