import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createDbPool,
  leadConfigRepository,
  stores,
  tenants,
  users,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import {
  createLogger,
  IdFactory,
  type PlanCode,
  type StoreId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { resolveCredentialKeyRing } from '@lingshu/shared/credential-cipher';
import { assertTestPing, requireTestEnv } from '@lingshu/shared/test-env';
import { createLeadAttributionRuleSyncService } from '../../lead/lead-attribution-rule-sync.service.js';
import type { LeadIngestPort } from '../../lead/ports.js';
import { createWecomMockGateway } from '../adapters/wecom-mock.gateway.js';
import { createWecomChannelEntryService } from './wecom-channel-entry.service.js';
import { createWecomConnectionService } from './wecom-connection.service.js';
import { createWecomIdentityService } from './wecom-identity.service.js';
import { createWecomRulesService } from './wecom-rules.service.js';

describe('T5 WeCom connection, rules, channel entries & identity PG integration', () => {
  const logger = createLogger('wecom-t5-it', 'silent');
  let dbHandle: DbPoolHandle;
  const tenantId: TenantId = IdFactory.tenant();
  const store1: StoreId = IdFactory.store();
  const store2: StoreId = IdFactory.store();
  const ownerId: UserId = IdFactory.user();
  const managerId: UserId = IdFactory.user();
  let ownerCtx: TenantContext;
  let managerCtx: TenantContext;
  let currentPlan: PlanCode = 'PRO';
  const mockGw = createWecomMockGateway();
  const keyRing = resolveCredentialKeyRing({});

  beforeAll(async () => {
    const env = requireTestEnv({ database: true });
    dbHandle = createDbPool({ connectionString: env.databaseUrl!, logger });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');

    ownerCtx = { tenantId, storeId: store1, userId: ownerId, role: 'tenant_owner', traceId: IdFactory.trace() };
    managerCtx = { tenantId, storeId: store1, userId: managerId, role: 'store_manager', traceId: IdFactory.trace() };

    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.insert(tenants).values({ id: tenantId, name: 'T5 企微集成测试企业', industry: 'OTHER', status: 'ACTIVE' });
      await tx.insert(stores).values([
        { id: store1, tenantId, name: '徐汇店', status: 'ACTIVE' },
        { id: store2, tenantId, name: '静安店', status: 'ACTIVE' },
      ]);
      const ts = String(Date.now()).slice(-7);
      await tx.insert(users).values([
        { id: ownerId, tenantId, mobile: `1391${ts}`, displayName: '老板', passwordHash: 'h', role: 'tenant_owner', status: 'ACTIVE' },
        { id: managerId, tenantId, mobile: `1392${ts}`, displayName: '店长', passwordHash: 'h', role: 'store_manager', status: 'ACTIVE' },
      ]);
    });
  });

  afterAll(async () => {
    if (!dbHandle) return;
    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      for (const tbl of [
        'wecom_action_jobs',
        'wecom_messages',
        'wecom_sessions',
        'wecom_contact_identities',
        'wecom_channel_entries',
        'wecom_tag_mappings',
        'wecom_corp_tags',
        'wecom_members',
        'wecom_kf_accounts',
        'wecom_connections',
        'lead_attribution_rules',
        'users',
        'stores',
      ]) {
        await tx.execute(`DELETE FROM ${tbl} WHERE tenant_id = '${tenantId}'`);
      }
      await tx.execute(`DELETE FROM tenants WHERE id = '${tenantId}'`);
    });
    await dbHandle.close();
  });

  it('covers AC-01 connection/probe/multi-store permission, AC-02 entries/944 sync, AC-03 identity unionid merge, and AC-09 tag policy', async () => {
    const connSvc = createWecomConnectionService({
      db: dbHandle.db,
      gateway: mockGw.gateway,
      keyRing,
      logger,
      getTenantPlanCode: async () => currentPlan,
    });
    const rulesSvc = createWecomRulesService({
      db: dbHandle.db,
      getTenantPlanCode: async () => currentPlan,
    });
    const attrSync = createLeadAttributionRuleSyncService();
    const entrySvc = createWecomChannelEntryService({
      db: dbHandle.db,
      gateway: mockGw.gateway,
      connectionService: connSvc,
      attributionRuleSync: attrSync,
      getTenantPlanCode: async () => currentPlan,
    });

    const credsInput = {
      connectMode: 'SELF_BUILT' as const,
      corpId: `ww_t5_${Date.now()}`,
      corpName: 'T5 测试企业',
      agentId: 1000010,
      corpSecret: 'secret_t5_12345678',
      callbackToken: 'tok_t5_1234',
      encodingAesKey: 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG',
    };

    // 1. TRIAL 套餐硬拦截
    currentPlan = 'TRIAL';
    await expect(connSvc.saveConnection(ownerCtx, credsInput)).rejects.toThrow(/体验版/);
    currentPlan = 'PRO';

    // 2. 多门店下店长不可保存租户级企微连接（P1-6）
    await expect(connSvc.saveConnection(managerCtx, credsInput)).rejects.toThrow(/老板/);

    // 3. 互斥冲突探测拦截（AC-01）
    mockGw.faults.probeMutexConflict = true;
    await expect(connSvc.saveConnection(ownerCtx, credsInput)).rejects.toThrow(/互斥|占用/);
    mockGw.faults.probeMutexConflict = false;

    // 4. 老板正常保存并首次同步客服/成员/标签
    const saved = await connSvc.saveConnection(ownerCtx, credsInput);
    expect(saved.syncSummary.kfCount).toBe(1);
    expect(saved.syncSummary.tagCount).toBe(5);

    // 5. AC-02：创建活码并同步 944 归因规则（含 promisedOffer），再 PATCH 修改福利不重建码
    const entry = await entrySvc.createEntry(ownerCtx, {
      entryType: 'CONTACT_WAY',
      name: '抖音探店活码',
      storeId: store1,
      sourceChannel: 'DOUYIN',
      servicerWecomUserIds: ['emp_zhang'],
      promisedOffer: '到店免费体验一次',
      secretCode: 'T5CODE1',
    });
    expect(entry.qrCodeUrl).toContain('work.weixin.qq.com');

    const patched = await entrySvc.updateEntry(ownerCtx, entry.id, {
      expectedVersion: entry.entryVersion,
      idempotencyKey: 'patch_offer_1',
      promisedOffer: '到店立减50元',
    });
    expect(patched.promisedOffer).toBe('到店立减50元');
    expect(patched.qrCodeUrl).toBe(entry.qrCodeUrl);

    const rules944 = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      leadConfigRepository.listAttributionRulesBySourceObject(tx, tenantId, entry.id),
    );
    expect(rules944.some((r) => r.defaultPromisedOffer === '到店立减50元')).toBe(true);

    // 6. AC-09：授权标签组 + 互斥组多选拒绝
    const summary = await connSvc.getConnectionSummary(ownerCtx);
    const pol = await rulesSvc.updateTagPolicy(ownerCtx, {
      expectedVersion: summary!.configVersion,
      idempotencyKey: 'tag_pol_1',
      groupIds: ['grp_intent', 'grp_service'],
      exclusiveGroupId: 'grp_intent',
    });
    await expect(
      rulesSvc.updateTagMappings(ownerCtx, {
        expectedVersion: pol.configVersion,
        idempotencyKey: 'tag_map_conflict',
        scope: 'TENANT',
        trigger: 'A',
        tagIds: ['tag_intent_a', 'tag_intent_b'],
      }),
    ).rejects.toThrow(/互斥/);

    const mapOk = await rulesSvc.updateTagMappings(ownerCtx, {
      expectedVersion: pol.configVersion,
      idempotencyKey: 'tag_map_ok',
      scope: 'TENANT',
      trigger: 'A',
      tagIds: ['tag_intent_a', 'tag_vip'],
    });
    expect(mapOk.tagIds).toEqual(['tag_intent_a', 'tag_vip']);

    // 7. AC-03：跨通道 unionid 身份收敛入池 944（autoHandoff: false）
    const fakeLeadId = IdFactory.lead();
    const ingestSpy = vi.fn().mockResolvedValue({
      leadId: fakeLeadId,
      isMerged: false,
      isIdempotentReplay: false,
      matchedRuleId: null,
      handoffState: 'NONE',
      handoffId: null,
    });
    const fakeLeadPort: LeadIngestPort = {
      ingestLead: ingestSpy,
      importLeadsCsv: vi.fn(),
      registerSourceChannel: vi.fn(),
    };
    const idSvc = createWecomIdentityService({ db: dbHandle.db, leadIngestPort: fakeLeadPort });

    const r1 = await idSvc.resolveAndIngestContact(ownerCtx, {
      connectionId: saved.connection.id,
      storeId: store1,
      channelEntryId: entry.id,
      unionid: 'union_same_customer',
      kfExternalUserId: 'kf_ext_1',
      nickname: '陈小姐',
      idempotencyKey: 'wecom:kf:1',
    });
    const r2 = await idSvc.resolveAndIngestContact(ownerCtx, {
      connectionId: saved.connection.id,
      storeId: store1,
      channelEntryId: entry.id,
      unionid: 'union_same_customer',
      contactExternalUserId: 'contact_ext_1',
      followWecomUserId: 'emp_zhang',
      idempotencyKey: 'wecom:contact:1',
    });
    expect(r1.identity.id).toBe(r2.identity.id);
    expect(r2.identity.kfExternalUserId).toBe('kf_ext_1');
    expect(r2.identity.contactExternalUserId).toBe('contact_ext_1');
    expect(ingestSpy).toHaveBeenCalledWith(
      ownerCtx,
      expect.objectContaining({ autoHandoff: false }),
    );
  });
});
