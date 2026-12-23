import { afterAll, describe, expect, it } from 'vitest';
import { IdFactory, createLogger, type StoreId, type TenantId, type UserId } from '@lingshu/shared';
import { requireTestEnv } from '@lingshu/shared/test-env';
import {
  cleanupViralTestTenantFixtures,
  createDbPool,
  viralRepository,
  withTenantTransaction,
} from '@lingshu/db';

/** P2-1 回归：追爆审批单超过 100 条后，列表窗口、精确计数与关键字/申请人过滤仍然正确 */
describe('Feature 931 审批单分页与计数（超过 100 条不丢数据）', () => {
  const tenantId = `tn_test931p_${Date.now().toString(36)}` as TenantId;
  const storeId = IdFactory.store() as StoreId;
  const userA = IdFactory.user() as UserId;
  const userB = IdFactory.user() as UserId;
  const logger = createLogger('viral-approvals-paging-test', 'silent');
  let dbPool: ReturnType<typeof createDbPool> | null = null;

  afterAll(async () => {
    if (dbPool) {
      await cleanupViralTestTenantFixtures(dbPool.db, tenantId, { includeRelatedTenantData: true });
      await dbPool.close();
    }
  });

  it('150 条审批：count 精确、limit 可超过 100、过滤口径与 count 一致', async () => {
    const env = requireTestEnv({ database: true });
    dbPool = createDbPool({ connectionString: env.databaseUrl!, logger });
    const db = dbPool.db;
    const base = Date.now() - 1_000_000;
    await withTenantTransaction(db, tenantId, async (tx) => {
      for (let i = 0; i < 150; i += 1) {
        await viralRepository.createApproval(tx, tenantId, {
          id: `vapp_${tenantId}_${i}`,
          storeId,
          taskId: `vtsk_${i}`,
          draftId: `vdr_${i}`,
          draftVersion: 1,
          platform: i % 2 === 0 ? 'DOUYIN_VIDEO' : 'XIAOHONGSHU',
          accountSlotId: 'slot_x',
          targetSnapshotHash: `h${i}`,
          requesterUserId: i < 120 ? userA : userB,
          status: i < 140 ? 'PENDING' : 'APPROVED',
          idempotencyKey: `idem_${tenantId}_${i}`,
          createdAt: new Date(base + i * 1000),
        } as never);
      }
    });

    await withTenantTransaction(db, tenantId, async (tx) => {
      expect(await viralRepository.countApprovals(tx, tenantId, { status: 'PENDING' })).toBe(140);
      expect(await viralRepository.countApprovals(tx, tenantId, { status: 'PENDING', requesterUserId: userB })).toBe(20);
      expect(await viralRepository.countApprovals(tx, tenantId, { keyword: 'DOUYIN' })).toBe(75);

      const window = await viralRepository.listApprovals(tx, tenantId, { limit: 130 });
      expect(window).toHaveLength(130);
      // 默认倒序：最新创建在前，第 121～130 条仍可翻到（旧实现硬截断 100 会丢失）
      expect(window[0]!.id).toBe(`vapp_${tenantId}_149`);
      expect(window[129]!.id).toBe(`vapp_${tenantId}_20`);

      const oldest = await viralRepository.listApprovals(tx, tenantId, { limit: 3, oldestFirst: true });
      expect(oldest.map((r) => r.id)).toEqual([0, 1, 2].map((i) => `vapp_${tenantId}_${i}`));

      const filtered = await viralRepository.listApprovals(tx, tenantId, { keyword: 'xiaohongshu', limit: 200 });
      expect(filtered).toHaveLength(75);
      // LIKE 通配符被转义，不会匹配全部
      expect(await viralRepository.countApprovals(tx, tenantId, { keyword: '%' })).toBe(0);
    });
  });
});
