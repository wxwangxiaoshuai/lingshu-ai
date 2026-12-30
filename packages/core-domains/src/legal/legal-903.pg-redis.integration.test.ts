import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createLogger,
  IdFactory,
  type StoreId,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import {
  createDbPool,
  dashboardAlertsRepository,
  legalLedgerRepository,
  proactiveBroadcastRepository,
  stores,
  tenants,
  users,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import {
  createContractLedgerService,
  createContractReviewService,
  createCounterpartyRiskService,
  createLegalAuthorityService,
  createLegalPlaybookService,
  createLegalTemplateDraftService,
  type PlatformConnectorInvokerPort,
} from './index.js';

const TEST_DB_URL = process.env.TEST_DATABASE_URL;
const TEST_REDIS_URL = process.env.TEST_REDIS_URL;
const runIt = Boolean(TEST_DB_URL && TEST_REDIS_URL);

describe.skipIf(!runIt)('Feature 903 真机 PG + Redis 全链路集成验证（AC-01~AC-07，零脏数据残留）', () => {
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;

  const tenantId = IdFactory.tenant();
  const storeM1 = IdFactory.store();
  const storeM2 = IdFactory.store();
  const ownerId = IdFactory.user();
  const mgrM1Id = IdFactory.user();
  const opM1Id = IdFactory.user();

  const ownerCtx: TenantContext & { storeIds?: StoreId[] } = {
    tenantId,
    storeId: storeM1,
    storeIds: [storeM1, storeM2],
    userId: ownerId,
    role: 'tenant_owner',
    traceId: IdFactory.trace() as TraceId,
  };
  const mgrM1Ctx: TenantContext & { storeIds?: StoreId[] } = {
    tenantId,
    storeId: storeM1,
    storeIds: [storeM1],
    userId: mgrM1Id,
    role: 'store_manager',
    traceId: IdFactory.trace() as TraceId,
  };
  const opM1Ctx: TenantContext & { storeIds?: StoreId[] } = {
    tenantId,
    storeId: storeM1,
    storeIds: [storeM1],
    userId: opM1Id,
    role: 'store_operator',
    traceId: IdFactory.trace() as TraceId,
  };

  beforeAll(async () => {
    dbHandle = createDbPool({ connectionString: TEST_DB_URL! });
    redisHandle = createRedisClient({
      url: TEST_REDIS_URL!,
      purpose: 'general',
      logger: createLogger('legal-903-it'),
    });

    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.insert(tenants).values({
        id: tenantId,
        name: '903真机测试餐饮企业',
        industry: '本地餐饮',
        status: 'ACTIVE',
      });
      await tx.insert(stores).values([
        { id: storeM1, tenantId, name: '静安一店', status: 'ACTIVE' },
        { id: storeM2, tenantId, name: '徐汇二店', status: 'ACTIVE' },
      ]);
      const randSuffix = String(Date.now()).slice(-8);
      await tx.insert(users).values([
        { id: ownerId, tenantId, storeId: null, displayName: '测试老板', mobile: `139${randSuffix}`, passwordHash: 'test_hash', role: 'tenant_owner', status: 'ACTIVE' },
        { id: mgrM1Id, tenantId, storeId: storeM1, displayName: '静安店长', mobile: `138${randSuffix}`, passwordHash: 'test_hash', role: 'store_manager', status: 'ACTIVE' },
        { id: opM1Id, tenantId, storeId: storeM1, displayName: '静安运营', mobile: `137${randSuffix}`, passwordHash: 'test_hash', role: 'store_operator', status: 'ACTIVE' },
      ]);
    });
  });

  afterAll(async () => {
    const client = await dbHandle.pool.connect();
    try {
      await client.query("SELECT set_config('app.is_platform_admin', 'true', false)");
      await client.query('DELETE FROM legal_ledger_nodes WHERE tenant_id = $1', [tenantId]);
      await client.query('DELETE FROM legal_contract_ledgers WHERE tenant_id = $1', [tenantId]);
      await client.query('DELETE FROM legal_template_drafts WHERE tenant_id = $1', [tenantId]);
      await client.query('DELETE FROM legal_playbook_rules WHERE tenant_id = $1', [tenantId]);
      await client.query('DELETE FROM legal_contract_reviews WHERE tenant_id = $1', [tenantId]);
      await client.query('DELETE FROM legal_dispute_cases WHERE tenant_id = $1', [tenantId]);
      await client.query('DELETE FROM proactive_broadcast_items WHERE tenant_id = $1', [tenantId]);
      await client.query('DELETE FROM users WHERE tenant_id = $1', [tenantId]);
      await client.query('DELETE FROM stores WHERE tenant_id = $1', [tenantId]);
      await client.query('DELETE FROM tenants WHERE id = $1', [tenantId]);
    } finally {
      client.release();
    }
    const keys = await redisHandle.client.keys(`ls:${tenantId}:*`).catch(() => []);
    if (keys.length > 0) await redisHandle.client.del(...keys).catch(() => undefined);
    await redisHandle.close();
    await dbHandle.close();
  });

  it('AC-01/02/03/04/05：台账权限隔离、续约建新档、Playbook 20条上限与历史不可变、模板标准导出与 908 探针', async () => {
    const playbookService = createLegalPlaybookService({ db: dbHandle.db });
    const ledgerService = createContractLedgerService({ db: dbHandle.db, redis: redisHandle.client });
    const templateService = createLegalTemplateDraftService({
      db: dbHandle.db,
      redis: redisHandle.client,
      playbookQuery: playbookService,
    });

    // 1. 运营直调台账与底线必须 403
    await expect(ledgerService.listLedgers(opM1Ctx, { page: 1, pageSize: 20 })).rejects.toMatchObject({ httpStatus: 403 });
    await expect(playbookService.listPlaybooks(opM1Ctx)).rejects.toMatchObject({ httpStatus: 403 });

    // 2. 老板创建总部级临期合同（5天后到期）+ M1 门店合同（14天后到期）
    const now = new Date();
    const d5 = new Date(now.getTime() + 5 * 86_400_000).toISOString().slice(0, 10);
    const d14 = new Date(now.getTime() + 14 * 86_400_000).toISOString().slice(0, 10);

    const hqLedger = await ledgerService.createLedger(ownerCtx, {
      sourceType: 'MANUAL',
      title: '总部核心商铺租约',
      contractType: 'LEASE',
      counterpartyName: '上海商业地产有限公司',
      storeId: null,
      expiryDate: d5,
      autoRenew: false,
      sourceFileIds: [],
      nodes: [],
    });
    const m1Ledger = await ledgerService.createLedger(ownerCtx, {
      sourceType: 'MANUAL',
      title: '静安一店食材供货协议',
      contractType: 'SUPPLY',
      counterpartyName: '优选供应链有限公司',
      storeId: storeM1,
      expiryDate: d14,
      autoRenew: false,
      sourceFileIds: [],
      nodes: [],
    });

    // M1 店长只见 M1 合同，绝不见总部级合同
    const mgrList = await ledgerService.listLedgers(mgrM1Ctx, { page: 1, pageSize: 20 });
    expect(mgrList.items.map((i) => i.id)).toEqual([m1Ledger.id]);
    await expect(ledgerService.getLedgerDetail(mgrM1Ctx, hqLedger.id)).rejects.toMatchObject({ httpStatus: 403 });

    // 3. 908 驾驶舱法务探针：老板见 2 份（1 份 <=7d 标 critical），店长仅见 1 份，运营物理不查表为 0
    const ownerProbe = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      dashboardAlertsRepository.probeAlerts(tx, tenantId, [storeM1, storeM2], now, {
        includeLegalProbes: true,
        isOwner: true,
        isPartialStoreScope: false,
      }),
    );
    expect(ownerProbe.legalExpiringTotal).toBe(2);
    expect(ownerProbe.legalExpiringCritical).toBe(1);

    const opProbe = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      dashboardAlertsRepository.probeAlerts(tx, tenantId, [storeM1], now, {
        includeLegalProbes: false,
        isOwner: false,
        isPartialStoreScope: true,
      }),
    );
    expect(opProbe.legalExpiringTotal).toBe(0);

    // 4. 续约顺手创建新台账并消警原台账
    const renewRes = await ledgerService.updateLedger(ownerCtx, hqLedger.id, {
      status: 'RENEWED',
      createRenewedCopy: { expiryDate: '2028-12-31' },
    });
    expect(renewRes.ledger.status).toBe('RENEWED');
    expect(renewRes.renewedCopy?.renewedFromLedgerId).toBe(hqLedger.id);

    // 5. 模板标准填表 0 积分生成 + 微调 + 导出 .docx
    const draft = await templateService.createDraft(ownerCtx, 'tpl_shop_lease', {
      mode: 'STANDARD',
      variables: {
        stance: '承租方（门店）',
        partyA: '测试房东',
        partyB: '测试餐饮店',
        address: '南京西路 1 号',
        startDate: '2026-01-01',
        endDate: '2027-01-01',
        rentFreeDays: 30,
        monthlyRentYuan: '20000 元/月',
      },
    });
    expect(draft.chargedPoints).toBe(0);
    const exported = await templateService.exportDraftDocx(ownerCtx, draft.id);
    expect(exported.bufferBytes).toBeGreaterThan(500);

    // 6. Playbook 20 条硬上限（8 预置 + 最多 12 自定义）
    for (let i = 1; i <= 12; i++) {
      await playbookService.createCustomRule(ownerCtx, {
        title: `自定义底线 ${i}`,
        ruleText: `自定义法务规则说明内容第 ${i} 条`,
        contractTypes: ['ALL'],
        source: 'MANUAL',
        enabled: true,
      });
    }
    await expect(
      playbookService.createCustomRule(ownerCtx, {
        title: '超限第 13 条',
        ruleText: '应被 20 条上限拦截',
        contractTypes: ['ALL'],
        source: 'MANUAL',
        enabled: true,
      }),
    ).rejects.toMatchObject({ httpStatus: 422 });

    // 验证 905 审查注入 Playbook 并固化快照（停用后历史记录不回溯篡改）
    const degradedInvoker: PlatformConnectorInvokerPort = {
      async invoke() {
        return { ok: false, degraded: true, reason: 'NOT_CONFIGURED', message: 'test' };
      },
    };
    const reviewService = createContractReviewService({
      db: dbHandle.db,
      redis: redisHandle.client,
      authorityService: createLegalAuthorityService({ invoker: degradedInvoker }),
      counterpartyService: createCounterpartyRiskService({ db: dbHandle.db, invoker: degradedInvoker }),
      playbookQuery: playbookService,
    });
    const scan = await reviewService.quickScan(ownerCtx, {
      title: '测试供货账期合同',
      fileFormat: 'DOCX',
      sourceFileIds: [],
      rawText: '甲方：测试餐饮\n乙方：供应商\n第一条 货款按 90 天账期结算。',
    });
    await reviewService.startDeepReview(ownerCtx, scan.reviewId as never, {
      contractType: 'SUPPLY',
      enableCompanyCheck: false,
      idempotencyKey: `it_pb_${scan.reviewId}`,
    });
    const detail = await reviewService.getReviewDetail(ownerCtx, scan.reviewId as never);
    expect(detail.findings.some((f) => Boolean(f.playbookRuleTitle))).toBe(true);

    // 验证巡检原子占位幂等（连续 claim 同一档位第 2 次必须返回 false）
    const node = m1Ledger.nodes[0]!;
    const firstClaim = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      legalLedgerRepository.claimNodeAlertTierAtomic(tx, tenantId, node.id, 'D15', now),
    );
    const secondClaim = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      legalLedgerRepository.claimNodeAlertTierAtomic(tx, tenantId, node.id, 'D15', now),
    );
    expect(firstClaim).toBe(true);
    expect(secondClaim).toBe(false);
    expect(proactiveBroadcastRepository).toBeDefined();
  });

  it('P0-2/P1-2/AC-02/AC-04：模板跨店 IDOR 拦截、PENDING_DATE 补日期自动生节点、入账防重与 AI 定制微调重导', async () => {
    const playbookService = createLegalPlaybookService({ db: dbHandle.db });
    const ledgerService = createContractLedgerService({ db: dbHandle.db, redis: redisHandle.client });
    const templateService = createLegalTemplateDraftService({
      db: dbHandle.db,
      redis: redisHandle.client,
      playbookQuery: playbookService,
    });

    const baseVars = {
      stance: '承租方（门店）',
      partyA: '某商业管理公司',
      partyB: '静安测试店',
      address: '静安区测试路 88 号',
      startDate: '2026-06-01',
      endDate: '2027-06-01',
      rentFreeDays: 30,
      monthlyRentYuan: '25000 元/月',
    };

    // 1. P0-2：老板建总部草稿与 M2 草稿；M1 店长越权建 M2、改/导出总部或 M2 草稿、或把总部/M2 草稿转入台账必须全部 403
    const hqDraft = await templateService.createDraft(ownerCtx, 'tpl_shop_lease', {
      mode: 'STANDARD',
      storeId: null,
      variables: baseVars,
    });
    const m2Draft = await templateService.createDraft(ownerCtx, 'tpl_shop_lease', {
      mode: 'STANDARD',
      storeId: storeM2,
      variables: baseVars,
    });

    await expect(
      templateService.createDraft(mgrM1Ctx, 'tpl_shop_lease', {
        mode: 'STANDARD',
        storeId: storeM2,
        variables: baseVars,
      }),
    ).rejects.toMatchObject({ httpStatus: 403 });

    await expect(
      templateService.patchDraftClauses(mgrM1Ctx, hqDraft.id, { clauses: [...hqDraft.renderedClauses] }),
    ).rejects.toMatchObject({ httpStatus: 403 });
    await expect(
      templateService.patchDraftClauses(mgrM1Ctx, m2Draft.id, { clauses: [...m2Draft.renderedClauses] }),
    ).rejects.toMatchObject({ httpStatus: 403 });
    await expect(templateService.exportDraftDocx(mgrM1Ctx, hqDraft.id)).rejects.toMatchObject({ httpStatus: 403 });
    await expect(templateService.exportDraftDocx(mgrM1Ctx, m2Draft.id)).rejects.toMatchObject({ httpStatus: 403 });
    await expect(
      ledgerService.createLedger(mgrM1Ctx, {
        sourceType: 'TEMPLATE_903',
        sourceDraftId: hqDraft.id,
        title: '越权劫持总部草稿',
        contractType: 'LEASE',
        counterpartyName: '某商业管理公司',
        autoRenew: false,
        sourceFileIds: [],
        nodes: [],
      }),
    ).rejects.toMatchObject({ httpStatus: 403 });
    await expect(
      ledgerService.createLedger(mgrM1Ctx, {
        sourceType: 'TEMPLATE_903',
        sourceDraftId: m2Draft.id,
        title: '越权劫持 M2 草稿',
        contractType: 'LEASE',
        counterpartyName: '某商业管理公司',
        autoRenew: false,
        sourceFileIds: [],
        nodes: [],
      }),
    ).rejects.toMatchObject({ httpStatus: 403 });

    // M1 店长操作自己门店的 AI_CUSTOM 草稿（融合生效中的 Playbook）+ 0 分行内微调 + 导出 + 转台账防重 409
    const m1CustomDraft = await templateService.createDraft(mgrM1Ctx, 'tpl_shop_lease', {
      mode: 'AI_CUSTOM',
      variables: baseVars,
      specialRequirement: '必须加注房东协助办理消防审批条款',
    });
    expect(m1CustomDraft.storeId).toBe(storeM1);
    expect(m1CustomDraft.appliedPlaybookTitles.length).toBeGreaterThan(0);

    const patchedClauses = m1CustomDraft.renderedClauses.map((c, idx) =>
      idx === 0 ? { ...c, body: `${c.body}\n【微调补充】甲乙双方按季度对账。` } : c,
    );
    const patched = await templateService.patchDraftClauses(mgrM1Ctx, m1CustomDraft.id, {
      clauses: patchedClauses,
    });
    expect(patched.renderedClauses[0]?.body).toContain('【微调补充】');
    const reExported = await templateService.exportDraftDocx(mgrM1Ctx, m1CustomDraft.id);
    expect(reExported.bufferBytes).toBeGreaterThan(500);

    // AC-02：同 sourceDraftId 二次转台账必须 409 防重
    const draftLedger = await ledgerService.createLedger(mgrM1Ctx, {
      sourceType: 'TEMPLATE_903',
      sourceDraftId: m1CustomDraft.id,
      title: m1CustomDraft.title,
      contractType: 'LEASE',
      counterpartyName: '某商业管理公司',
      autoRenew: false,
      sourceFileIds: [],
      nodes: [],
    });
    expect(draftLedger.status).toBe('PENDING_DATE');
    await expect(
      ledgerService.createLedger(mgrM1Ctx, {
        sourceType: 'TEMPLATE_903',
        sourceDraftId: m1CustomDraft.id,
        title: m1CustomDraft.title,
        contractType: 'LEASE',
        counterpartyName: '某商业管理公司',
        autoRenew: false,
        sourceFileIds: [],
        nodes: [],
      }),
    ).rejects.toMatchObject({ httpStatus: 409 });

    // 2. P1-2：PENDING_DATE 台账补填 10 天后的到期日 + 自动续约 -> 自动生成 CONTRACT_EXPIRY & AUTO_RENEW_NOTICE 节点并推进为 EXPIRING_SOON
    const d10 = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
    const filled = await ledgerService.updateLedger(mgrM1Ctx, draftLedger.id, {
      expiryDate: d10,
      autoRenew: true,
      autoRenewNoticeDays: 15,
    });
    expect(filled.ledger.status).toBe('EXPIRING_SOON');
    expect(filled.ledger.nodes.some((n) => n.nodeType === 'CONTRACT_EXPIRY' && n.dueDate === d10)).toBe(true);
    expect(filled.ledger.nodes.some((n) => n.nodeType === 'AUTO_RENEW_NOTICE')).toBe(true);

    // 3. AC-02：历史合同抽要素预填（不直接入账）
    const extracted = await ledgerService.extractFromFiles(ownerCtx, {
      fileFormat: 'DOCX',
      sourceFileIds: [],
      rawText: '甲方：测试餐饮有限公司\n乙方：上海优选商贸有限公司\n合同金额：总价 120000 元，合同期限至 2027-08-31，到期自动续约。',
    });
    expect(extracted.autoRenew).toBe(true);
    expect(extracted.suggestedNodes.length).toBeGreaterThanOrEqual(0);
  });
});
