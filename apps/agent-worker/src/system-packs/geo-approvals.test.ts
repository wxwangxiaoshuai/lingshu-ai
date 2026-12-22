import { describe, expect, it, vi } from 'vitest';
import { AppError, IdFactory, type GeoAnchorPageId, type TenantContext } from '@lingshu/shared';
import { geoApprovals } from './geo-approvals.js';

describe('geoApprovals.geo_publish_anchor (P1-1 assetPort enforcement)', () => {
  it('propagates COMPLIANCE_BLOCKED when anchorService rejects BLOCKED asset via assetPort', async () => {
    const storeId = IdFactory.store();
    const anchorPageId = IdFactory.geoAnchorPage() as GeoAnchorPageId;
    const ctx: TenantContext = {
      tenantId: IdFactory.tenant(),
      userId: IdFactory.user(),
      traceId: IdFactory.trace(),
      role: 'tenant_owner',
      storeId,
    };

    const publishAnchorPage = vi.fn(async () => {
      throw AppError.of({ code: 'COMPLIANCE_BLOCKED', httpStatus: 422, message: '违规素材禁止绑定上线' });
    });
    const tools = geoApprovals({
      anchorService: {
        listAnchorPages: vi.fn(async () => [{ id: anchorPageId, storeId }] as never),
        publishAnchorPage,
      } as never,
      syndicateService: {} as never,
    });

    const publishTool = tools.find((t) => t.name === 'geo_publish_anchor');
    expect(publishTool).toBeDefined();
    await expect(
      publishTool!.execute(ctx, { anchorPageId, expectedSnapshotVersion: 2 }, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'COMPLIANCE_BLOCKED', httpStatus: 422 });
    expect(publishAnchorPage).toHaveBeenCalledWith(ctx, anchorPageId, 2);
  });
});
