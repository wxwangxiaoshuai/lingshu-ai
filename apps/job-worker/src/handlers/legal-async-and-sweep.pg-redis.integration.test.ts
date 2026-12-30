import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createLogger,
  IdFactory,
  type StoreId,
  type TenantContext,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import {
  createDbPool,
  legalLedgerRepository,
  stores,
  tenants,
  users,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import {
  createContractDiffService,
  createContractLedgerService,
  createContractReviewService,
  createCounterpartyRiskService,
  createLegalAuthorityService,
  createLegalPlaybookService,
  type PlatformConnectorInvokerPort,
} from '@lingshu/core-domains/legal';
import { createLegalAsyncHandlers } from './legal-async.handlers.js';
import { sweepLegalLedgerAlertsForTenant } from './legal-ledger-alert-sweep.handler.js';

const TEST_DB_URL = process.env.TEST_DATABASE_URL;
const TEST_REDIS_URL = process.env.TEST_REDIS_URL;
const runIt = Boolean(TEST_DB_URL && TEST_REDIS_URL);

describe.skipIf(!runIt)('Feature 903 job-worker 真机 PG+Redis 集成验证（P0-1 异步 Playbook + AC-03 30/15/7 天巡检）', () => {
  const logger = createLogger('legal-job-worker-it', 'silent');
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;

  const tenantId = IdFactory.tenant();
  const storeM1 = IdFactory.store();
  const storeM2 = IdFactory.store();
  const ownerId = IdFactory.user();
  const mgrM1Id = IdFactory.user();
  const mgrM2Id = IdFactory.user();
  const opM1Id = IdFactory.user();

  const ownerCtx: TenantContext & { storeIds?: StoreId[] } = {
    tenantId,
    storeId: storeM1,
    storeIds: [storeM1, storeM2],
    userId: ownerId,
    role: 'tenant_owner',
    traceId: IdFactory.trace() as TraceId,
  };

  beforeAll(async () => {
    dbHandle = createDbPool({ connectionString: TEST_DB_URL!, logger });
    redisHandle = createRedisClient({ url: TEST_REDIS_URL!, purpose: 'general', logger });

    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.insert(tenants).values({
        id: tenantId,
        name: '903巡检与异步审查测试企业',
        industry: '本地餐饮',
        status: 'ACTIVE',
      });
      await tx.insert(stores).values([
        { id: storeM1, tenantId, name: '静安一店', status: 'ACTIVE' },
        { id: storeM2, tenantId, name: '徐汇二店', status: 'ACTIVE' },
      ]);
      const suffix = String(Date.now()).slice(-8);
      await tx.insert(users).values([
        { id: ownerId, tenantId, storeId: null, displayName: '总部老板', mobile: `131${suffix}`, passwordHash: 'h', role: 'tenant_owner', status: 'ACTIVE' },
        { id: mgrM1Id, tenantId, storeId: storeM1, displayName: '静安店长', mobile: `132${suffix}`, passwordHash: 'h', role: 'store_manager', status: 'ACTIVE' },
        { id: mgrM2Id, tenantId, storeId: storeM2, displayName: '徐汇店长', mobile: `133${suffix}`, passwordHash: 'h', role: 'store_manager', status: 'ACTIVE' },
        { id: opM1Id, tenantId, storeId: storeM1, displayName: '静安运营', mobile: `134${suffix}`, passwordHash: 'h', role: 'store_operator', status: 'ACTIVE' },
      ]);
    });
  });

  afterAll(async () => {
    const client = await dbHandle.pool.connect();
    try {
      await client.query("SELECT set_config('app.is_platform_admin', 'true', false)");
      for (const tbl of [
        'proactive_broadcast_items',
        'legal_ledger_nodes',
        'legal_contract_ledgers',
        'legal_playbook_rules',
        'legal_contract_reviews',
        'users',
        'stores',
      ]) {
        await client.query(`DELETE FROM ${tbl} WHERE tenant_id = $1`, [tenantId]);
      }
      await client.query('DELETE FROM tenants WHERE id = $1', [tenantId]);
    } finally {
      client.release();
    }
    const keys = await redisHandle.client.keys(`ls:${tenantId}:*`).catch(() => []);
    if (keys.length > 0) await redisHandle.client.del(...keys).catch(() => undefined);
    await redisHandle.close();
    await dbHandle.close();
  });

  it('P0-1：createLegalAsyncHandlers 按 job-worker 装配 playbookQuery 后，异步合同审查自动命中企业法务底线', async () => {
    const playbookService = createLegalPlaybookService({ db: dbHandle.db });
    await playbookService.listPlaybooks(ownerCtx);

    const degradedInvoker: PlatformConnectorInvokerPort = {
      async invoke() {
        return { ok: false, degraded: true, reason: 'NOT_CONFIGURED', message: 'test' };
      },
    };
    let queuedPayload: Parameters<ReturnType<typeof createLegalAsyncHandlers>['handleContractReview']>[0] | null = null;
    const contractReviewService = createContractReviewService({
      db: dbHandle.db,
      redis: redisHandle.client,
      authorityService: createLegalAuthorityService({ invoker: degradedInvoker }),
      counterpartyService: createCounterpartyRiskService({ db: dbHandle.db, invoker: degradedInvoker }),
      playbookQuery: playbookService,
      asyncJobs: {
        async enqueueContractReview(input) {
          queuedPayload = input;
          return `job_${input.reviewId}`;
        },
        async enqueueContractDiff() {
          return 'job_diff';
        },
        async enqueueFilePurge() {
          return 'job_purge';
        },
        async enqueueAwaitingConfirmTimeout() {
          return 'job_timeout';
        },
      },
    });
    const handlers = createLegalAsyncHandlers({
      contractReviewService,
      contractDiffService: createContractDiffService({ db: dbHandle.db }),
      logger,
    });

    const scan = await contractReviewService.quickScan(ownerCtx, {
      title: '异步链路测试供货账期合同',
      fileFormat: 'DOCX',
      sourceFileIds: [],
      rawText: '甲方：测试餐饮\n乙方：优选供应链\n第一条 货款按 90 天账期结算，逾期违约金 35%。',
    });
    await contractReviewService.startDeepReview(ownerCtx, scan.reviewId as never, {
      contractType: 'SUPPLY',
      enableCompanyCheck: false,
      idempotencyKey: `p0_1_async_${scan.reviewId}`,
    });
    expect(queuedPayload).not.toBeNull();

    await handlers.handleContractReview(queuedPayload!);
    const detail = await contractReviewService.getReviewDetail(ownerCtx, scan.reviewId as never);
    expect(detail.status).toBe('COMPLETED');
    expect(detail.findings.some((f) => Boolean(f.playbookRuleTitle))).toBe(true);
  });

  it('AC-03：sweepLegalLedgerAlertsForTenant 连续跑 2 次实现 30/15/7 天按人隔离合并播报、状态推进与 100% 幂等', async () => {
    const ledgerService = createContractLedgerService({ db: dbHandle.db, redis: redisHandle.client });
    const now = new Date();
    const d5 = new Date(now.getTime() + 5 * 86_400_000).toISOString().slice(0, 10);
    const d14 = new Date(now.getTime() + 14 * 86_400_000).toISOString().slice(0, 10);
    const d28 = new Date(now.getTime() + 28 * 86_400_000).toISOString().slice(0, 10);

    const hqA = await ledgerService.createLedger(ownerCtx, {
      sourceType: 'MANUAL',
      title: '总部 A 租赁合同',
      contractType: 'LEASE',
      counterpartyName: '总部房东',
      storeId: null,
      expiryDate: d5,
      autoRenew: false,
      sourceFileIds: [],
      nodes: [],
    });
    const m1B = await ledgerService.createLedger(ownerCtx, {
      sourceType: 'MANUAL',
      title: '静安一店 B 供货合同',
      contractType: 'SUPPLY',
      counterpartyName: '静安供应商',
      storeId: storeM1,
      expiryDate: d14,
      autoRenew: false,
      sourceFileIds: [],
      nodes: [],
    });
    const m2C = await ledgerService.createLedger(ownerCtx, {
      sourceType: 'MANUAL',
      title: '徐汇二店 C 外包合同',
      contractType: 'SERVICE',
      counterpartyName: '徐汇保洁公司',
      storeId: storeM2,
      expiryDate: d28,
      autoRenew: false,
      sourceFileIds: [],
      nodes: [],
    });

    // 人为将 3 份台账置回 ACTIVE，验证巡检会自动将 ACTIVE 推进为 EXPIRING_SOON
    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await legalLedgerRepository.updateLedger(tx, tenantId, hqA.id, { status: 'ACTIVE' });
      await legalLedgerRepository.updateLedger(tx, tenantId, m1B.id, { status: 'ACTIVE' });
      await legalLedgerRepository.updateLedger(tx, tenantId, m2C.id, { status: 'ACTIVE' });
    });

    // 第 1 次巡检
    const firstRun = await sweepLegalLedgerAlertsForTenant(dbHandle.db, tenantId, now);
    expect(firstRun.claimedNodes).toBe(3);
    expect(firstRun.broadcastsInserted).toBe(3); // owner(合并A+B+C), mgrM1(仅B), mgrM2(仅C); opM1 为 0

    const bcClient = await dbHandle.pool.connect();
    let broadcastRows: Array<{ user_id: string; title: string; card_payload_json: { summaryText?: string } }> = [];
    try {
      await bcClient.query("SELECT set_config('app.is_platform_admin', 'true', false)");
      const res = await bcClient.query<{
        user_id: string;
        title: string;
        card_payload_json: { summaryText?: string };
      }>(
        "SELECT user_id, title, card_payload_json FROM proactive_broadcast_items WHERE tenant_id = $1 AND broadcast_kind = 'THRESHOLD_ALERT'",
        [tenantId],
      );
      broadcastRows = res.rows;
    } finally {
      bcClient.release();
    }
    const byUser = new Map<UserId, typeof broadcastRows>();
    for (const row of broadcastRows) {
      const uid = row.user_id as UserId;
      byUser.set(uid, [...(byUser.get(uid) ?? []), row]);
    }

    // 老板：合并为 1 条，包含 A/B/C
    const ownerItems = byUser.get(ownerId) ?? [];
    expect(ownerItems).toHaveLength(1);
    expect(ownerItems[0]!.title).toContain('3 份合同');
    expect(ownerItems[0]!.card_payload_json.summaryText).toContain('总部 A 租赁合同');
    expect(ownerItems[0]!.card_payload_json.summaryText).toContain('静安一店 B 供货合同');
    expect(ownerItems[0]!.card_payload_json.summaryText).toContain('徐汇二店 C 外包合同');

    // M1 店长：仅收 B，不含 A/C
    const mgrM1Items = byUser.get(mgrM1Id) ?? [];
    expect(mgrM1Items).toHaveLength(1);
    expect(mgrM1Items[0]!.title).toContain('静安一店 B 供货合同');
    expect(mgrM1Items[0]!.card_payload_json.summaryText).not.toContain('总部 A');
    expect(mgrM1Items[0]!.card_payload_json.summaryText).not.toContain('徐汇二店 C');

    // M2 店长：仅收 C，不含 A/B
    const mgrM2Items = byUser.get(mgrM2Id) ?? [];
    expect(mgrM2Items).toHaveLength(1);
    expect(mgrM2Items[0]!.title).toContain('徐汇二店 C 外包合同');

    // 运营：物理排除，0 投递
    expect(byUser.get(opM1Id) ?? []).toHaveLength(0);

    // 验证状态已全部从 ACTIVE 推进为 EXPIRING_SOON
    const [rowA, rowB, rowC] = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      Promise.all([
        legalLedgerRepository.findById(tx, tenantId, hqA.id),
        legalLedgerRepository.findById(tx, tenantId, m1B.id),
        legalLedgerRepository.findById(tx, tenantId, m2C.id),
      ]),
    );
    expect(rowA?.status).toBe('EXPIRING_SOON');
    expect(rowB?.status).toBe('EXPIRING_SOON');
    expect(rowC?.status).toBe('EXPIRING_SOON');

    // 第 2 次重复巡检：100% 幂等，0 重复抢占，0 重复投递
    const secondRun = await sweepLegalLedgerAlertsForTenant(dbHandle.db, tenantId, now);
    expect(secondRun.claimedNodes).toBe(0);
    expect(secondRun.broadcastsInserted).toBe(0);
  });
});
