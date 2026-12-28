import { afterAll, describe, expect, it } from 'vitest';
import {
  createDbPool,
  leadRepository,
  stores,
  tenants,
  users,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import {
  createLogger,
  IdFactory,
  resolveLeadRangeDateFrom,
  type LeadId,
  type StoreId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { assertTestPing, requireTestEnv, runSuiteSetupOnce } from '@lingshu/shared/test-env';
import { generateLeadImportTemplateXlsx, parseLeadImportFile } from './domain/lead-excel.domain.js';
import { createLeadAttributionQueryService } from './lead-attribution-query.service.js';
import { createLeadIngestService } from './lead-ingest.service.js';
import { createLeadManagementService } from './lead-management.service.js';

const TEST_DB_URL = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const TEST_REDIS_URL = process.env.TEST_REDIS_URL;

describe('Lead Batch, Summary Consistency & Excel Import — PG + Redis 真机集成测试', () => {
  const logger = createLogger('lead-batch-import-it');
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;

  const tenantId: TenantId = IdFactory.tenant();
  const storeId: StoreId = IdFactory.store();
  const ownerId: UserId = IdFactory.user();
  const salesId: UserId = IdFactory.user();
  let ownerCtx: TenantContext;

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true, redis: true });
    dbHandle = createDbPool({ connectionString: TEST_DB_URL!, logger });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    redisHandle = createRedisClient({ url: TEST_REDIS_URL!, purpose: 'general', logger });
    await assertTestPing(await redisHandle.ping(), 'Redis');

    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.insert(tenants).values({
        id: tenantId,
        name: `线索批量与导入集成测试_${tenantId.slice(-6)}`,
        industry: 'GENERAL',
        status: 'ACTIVE',
      });
      await tx.insert(stores).values({
        id: storeId,
        tenantId,
        name: '测试主店',
        status: 'ACTIVE',
      });
      await tx.insert(users).values([
        {
          id: ownerId,
          tenantId,
          storeId,
          mobile: `137${Date.now().toString().slice(-8)}`,
          displayName: '测试老板',
          role: 'tenant_owner',
          status: 'ACTIVE',
          passwordHash: 'test_hash',
        },
        {
          id: salesId,
          tenantId,
          storeId,
          mobile: `136${Date.now().toString().slice(-8)}`,
          displayName: '测试顾问',
          role: 'store_operator',
          status: 'ACTIVE',
          passwordHash: 'test_hash',
        },
      ]);
    });

    ownerCtx = {
      tenantId,
      storeId,
      userId: ownerId,
      role: 'tenant_owner',
      traceId: IdFactory.trace(),
    };
  });

  afterAll(async () => {
    if (dbHandle) {
      await withPlatformAdminTransaction(dbHandle.db, async (ptx) => {
        const tables = ['lead_activities', 'lead_touchpoints', 'leads', 'users', 'stores'];
        for (const tbl of tables) {
          await ptx.execute(`DELETE FROM ${tbl} WHERE tenant_id = '${tenantId}'`);
        }
        await ptx.execute(`DELETE FROM tenants WHERE id = '${tenantId}'`);
      });
      await dbHandle.close();
    }
    if (redisHandle) {
      const keys = await redisHandle.client.keys(`ls:${tenantId}:*`);
      if (keys.length > 0) await redisHandle.client.del(...keys);
      await redisHandle.close();
    }
  });

  it('Excel 模板解析 + 结构化导入 + 需处理口径去重一致 + 批量操作隔离副作用', async () => {
    await ensureSuiteReady();

    const ingest = createLeadIngestService({
      db: dbHandle.db,
      redis: redisHandle.client,
      handoffBus: {
        dispatchLeadHandoff: async () => ({
          handoffState: 'NONE',
          handoffId: null,
          toAgentCode: null,
          toAgentName: null,
          degradedCode: null,
          degradedReasonZh: null,
        }),
        onHandoffSettledInTx: async () => ({ handoffState: 'COMPLETED' }),
      },
    });
    const mgmt = createLeadManagementService({ db: dbHandle.db });
    const querySvc = createLeadAttributionQueryService({ db: dbHandle.db });

    // 1. 生成并解析模板 Excel，随后结构化导入（固定 autoHandoff=false）
    const templateBuf = await generateLeadImportTemplateXlsx();
    const preview = await parseLeadImportFile('template.xlsx', templateBuf);
    expect(preview.validCount).toBe(2);

    const imported = await ingest.importLeadsStructured!(ownerCtx, {
      storeId,
      rows: preview.validRows,
      idempotencyPrefix: `xlsx_it_${Date.now()}`,
    });
    expect(imported.createdCount).toBe(2);
    expect(imported.failedRows).toHaveLength(0);

    // 2. 查列表验证 assignees 与新建 2 条记录
    const listAll = await mgmt.listLeads(ownerCtx, { range: '7d', page: 1, pageSize: 20 });
    expect(listAll.total).toBe(2);
    expect(listAll.assignees.map((a) => a.id)).toContain(salesId);
    const [leadA, leadB] = listAll.items;
    expect(leadA).toBeDefined();
    expect(leadB).toBeDefined();

    // 3. 把 leadA 设为「同时降级且已逾期」，校验 summary.totals.needsAttentionCount 去重为 1 且与列表一致
    const pastDate = new Date(Date.now() - 3600_000);
    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await leadRepository.updateById(tx, tenantId, leadA!.id, {
        handoffState: 'DEGRADED',
        nextFollowUpAt: pastDate,
      });
    });

    const summary = await querySvc.queryAttributionSummary(ownerCtx, {
      dateFromIso: resolveLeadRangeDateFrom('7d')!.toISOString(),
      attributionModel: 'FIRST_TOUCH',
      groupBy: 'sourceChannel',
    });
    expect(summary.totals.degradedCount).toBe(1);
    expect(summary.totals.overdueCount).toBe(1);
    expect(summary.totals.needsAttentionCount).toBe(1);

    const needsList = await mgmt.listLeads(ownerCtx, {
      range: '7d',
      needsAttentionOnly: true,
      page: 1,
      pageSize: 20,
    });
    expect(needsList.total).toBe(1);
    expect(needsList.items[0]?.id).toBe(leadA!.id);

    // 4. 批量仅改状态：不得将未指派的 leadB 强绑给 ownerId
    const batchStatusRes = await mgmt.batchUpdateLeads(ownerCtx, {
      leadIds: [leadB!.id, 'ld_nonexistent_123456' as LeadId],
      targetStatus: 'CONTACTING',
    });
    expect(batchStatusRes.succeededCount).toBe(1);
    expect(batchStatusRes.failedItems).toHaveLength(1);
    const detailB = await mgmt.getLeadDetail(ownerCtx, leadB!.id);
    expect(detailB.status).toBe('CONTACTING');
    expect(detailB.assigneeUserId).toBeNull();

    // 5. 批量仅指派合法跟进人：不误刷未首响线索的 lastFollowedAt
    const batchAssignRes = await mgmt.batchUpdateLeads(ownerCtx, {
      leadIds: [leadA!.id],
      assigneeUserId: salesId,
    });
    expect(batchAssignRes.succeededCount).toBe(1);
    const detailA = await mgmt.getLeadDetail(ownerCtx, leadA!.id);
    expect(detailA.assigneeUserId).toBe(salesId);
    expect(detailA.lastFollowedAt).toBeNull();

    // 6. 批量指派非法/他租户用户 ID 必须失败
    const invalidAssignRes = await mgmt.batchUpdateLeads(ownerCtx, {
      leadIds: [leadA!.id],
      assigneeUserId: IdFactory.user(),
    });
    expect(invalidAssignRes.succeededCount).toBe(0);
    expect(invalidAssignRes.failedItems[0]?.reason).toContain('不存在或已停用');
  });
});
