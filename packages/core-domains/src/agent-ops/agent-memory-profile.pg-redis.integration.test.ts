import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createDbPool,
  storeRepository,
  tenantAgentMemoryRepository,
  tenantRepository,
  users,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import {
  BUSINESS_PROFILE_META,
  IdFactory,
  createLogger,
  type StoreId,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';
import { createAgentMemoryService } from './agent-memory.service.js';

const TEST_DB_URL = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;

describe('单店经营画像作用域折叠 PG 集成验收', () => {
  let dbPool: DbPoolHandle;
  const createdTenantIds: TenantId[] = [];
  const logger = createLogger('agent-memory-profile-integration-test');

  let tenantId: TenantId;
  let storeId: StoreId;
  let ownerId: UserId;

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true });
    dbPool = createDbPool({ connectionString: TEST_DB_URL!, logger });
    await assertTestPing(await dbPool.ping(), 'PostgreSQL');

    tenantId = IdFactory.tenant();
    storeId = IdFactory.store();
    ownerId = IdFactory.user();
    createdTenantIds.push(tenantId);
    const mobileSeed = Date.now().toString().slice(-8);

    await withTenantTransaction(dbPool.db, tenantId, async (tx) => {
      await tenantRepository.create(tx, {
        id: tenantId,
        name: `单店画像回显测试_${tenantId.slice(-6)}`,
        industry: 'beauty_health',
        status: 'ACTIVE',
      });
      await storeRepository.create(tx, {
        id: storeId,
        tenantId,
        name: '总店',
        city: '上海',
        address: '测试路 1 号',
        status: 'ACTIVE',
      });
      await tx.insert(users).values({
        id: ownerId,
        tenantId,
        storeId,
        mobile: `139${mobileSeed}`,
        displayName: '测试老板',
        passwordHash: 'hash_owner_profile',
        role: 'tenant_owner',
        status: 'ACTIVE',
      });
    });
  });
  beforeEach(ensureSuiteReady);

  afterAll(async () => {
    if (!dbPool) return;
    for (const tid of createdTenantIds) {
      await withPlatformAdminTransaction(dbPool.db, async (tx) => {
        await tx.execute(`DELETE FROM tenant_agent_memories WHERE tenant_id = '${tid}'`);
        await tx.execute(`DELETE FROM users WHERE tenant_id = '${tid}'`);
        await tx.execute(`DELETE FROM stores WHERE tenant_id = '${tid}'`);
        await tx.execute(`DELETE FROM tenants WHERE id = '${tid}'`);
      });
    }
    await dbPool.close();
  });

  function ownerCtx(): TenantContext {
    return {
      traceId: 'trc_profile_single_store' as TraceId,
      tenantId,
      storeId,
      userId: ownerId,
      role: 'tenant_owner',
    };
  }

  it('对话写入的门店画像可被聚合视图读出，老板再次保存后折叠为品牌画像', async () => {
    const memorySvc = createAgentMemoryService({ db: dbPool.db });
    await withTenantTransaction(dbPool.db, tenantId, async (tx) => {
      await tenantAgentMemoryRepository.upsertBusinessProfileField(tx, tenantId, {
        id: IdFactory.tenantAgentMemory(),
        scope: 'STORE',
        storeId,
        memoryKey: BUSINESS_PROFILE_META.industry.memoryKey,
        content: '美发行业——烫染/造型专门店',
        sourceType: 'CHAT_EXTRACTED',
        actorUserId: ownerId,
      });
    });

    const before = await memorySvc.getBusinessProfile(ownerCtx(), { storeId });
    expect(before.brandProfile.industry).toBeNull();
    expect(before.storeProfile.industry).toBe('美发行业——烫染/造型专门店');
    expect(before.effectiveProfile.industry).toBe('美发行业——烫染/造型专门店');

    const saved = await memorySvc.upsertBusinessProfile(ownerCtx(), {
      scope: 'STORE',
      storeId,
      fields: { industry: '美发行业——烫染造型专门店' },
      sourceType: 'MANUAL',
    });
    expect(saved.brandProfile.industry).toBe('美发行业——烫染造型专门店');
    expect(saved.storeProfile.industry).toBeNull();
    expect(saved.effectiveProfile.industry).toBe('美发行业——烫染造型专门店');
  });
});
