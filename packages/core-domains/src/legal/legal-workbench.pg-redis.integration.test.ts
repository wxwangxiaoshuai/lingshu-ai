import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createLogger,
  type StoreId,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import {
  createDbPool,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import {
  createContractDiffService,
  createContractReviewService,
  createCounterpartyRiskService,
  createLegalAuthorityService,
  createMarketingAuditService,
  type PlatformConnectorInvokerPort,
} from './index.js';

const TEST_DB_URL = process.env.TEST_DATABASE_URL;
const TEST_REDIS_URL = process.env.TEST_REDIS_URL;
const describeReal = TEST_DB_URL && TEST_REDIS_URL ? describe : describe.skip;

describeReal('905 法务合规全链路真机 PG + Redis 集成测试', () => {
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;

  const tenantA = `tn_legal_it_a_${Date.now()}` as TenantId;
  const tenantB = `tn_legal_it_b_${Date.now()}` as TenantId;
  const userA = 'usr_legal_owner_a' as UserId;
  const userB = 'usr_legal_owner_b' as UserId;
  const storeA = 'st_legal_a' as StoreId;
  const traceId = 'trc_legal_it_01' as TraceId;

  const ctxA: TenantContext = {
    tenantId: tenantA,
    storeId: storeA,
    userId: userA,
    role: 'tenant_owner',
    traceId,
    entitlements: { planCode: 'PRO' },
  };
  const ctxB: TenantContext = {
    tenantId: tenantB,
    userId: userB,
    role: 'tenant_owner',
    traceId,
    entitlements: { planCode: 'PRO' },
  };

  // 模拟尚未配置外部 MCP API Key 时的标准优雅降级调用器
  const degradedInvoker: PlatformConnectorInvokerPort = {
    async invoke() {
      return {
        ok: false,
        degraded: true,
        reason: 'NOT_CONFIGURED',
        message: '尚未配置外部 MCP API Key',
      };
    },
  };

  beforeAll(() => {
    dbHandle = createDbPool({ connectionString: TEST_DB_URL! });
    redisHandle = createRedisClient({
      url: TEST_REDIS_URL!,
      purpose: 'general',
      logger: createLogger('legal-it-test'),
    });
  });

  afterAll(async () => {
    // 铁律：彻底清理本次集成测试在共享 PG 与 Redis 中产生的全部临时数据
    const testTenants = [tenantA, tenantB];
    const client = await dbHandle.pool.connect();
    try {
      await client.query("SELECT set_config('app.is_platform_admin', 'true', false)");
      await client.query('DELETE FROM legal_contract_diffs WHERE tenant_id = ANY($1)', [testTenants]);
      await client.query('DELETE FROM legal_contract_reviews WHERE tenant_id = ANY($1)', [testTenants]);
      await client.query('DELETE FROM legal_company_checks WHERE tenant_id = ANY($1)', [testTenants]);
      await client.query('DELETE FROM legal_marketing_audits WHERE tenant_id = ANY($1)', [testTenants]);
      await client.query('DELETE FROM legal_dispute_cases WHERE tenant_id = ANY($1)', [testTenants]);
      await client.query('DELETE FROM legal_trial_quotas WHERE tenant_id = ANY($1)', [testTenants]);
      await client.query('DELETE FROM proactive_broadcast_items WHERE tenant_id = ANY($1)', [testTenants]);
    } finally {
      client.release();
    }

    const keys = await redisHandle.client.keys(`ls:${tenantA}:*`).catch(() => []);
    if (keys.length > 0) await redisHandle.client.del(...keys).catch(() => undefined);
    await redisHandle.close();
    await dbHandle.close();
  });

  it('合同快扫 -> 深度审查降级闭环 -> Redline 采纳/追问 -> 导出 -> 串联防篡改 -> 删除销毁保护快照 -> 多租户隔离', async () => {
    const authorityService = createLegalAuthorityService({ invoker: degradedInvoker });
    const counterpartyService = createCounterpartyRiskService({ db: dbHandle.db, invoker: degradedInvoker });
    const reviewService = createContractReviewService({
      db: dbHandle.db,
      redis: redisHandle.client,
      authorityService,
      counterpartyService,
    });
    const diffService = createContractDiffService({ db: dbHandle.db });

    // 1. 3 秒快扫（0 积分）
    const scan = await reviewService.quickScan(ctxA, {
      title: '朝阳区商铺租赁合同',
      fileFormat: 'DOCX',
      sourceFileIds: [],
      rawText:
        '甲方（出租方）：北京星河商业管理有限公司\n乙方（承租方）：畅营家测试门店\n第一条 租金每月 10000 元，收款户名：王五。\n第二条 乙方提前解约押金概不退还，违约金为合同总额 30%。',
    });
    expect(scan.contractType).toBe('LEASE');
    expect(scan.preliminaryPitfalls.some((p) => p.category === 'PRIVATE_ACCOUNT')).toBe(true);

    // 2. 发起深度审查（无外部 API Key 时自动优雅降级完成）
    await reviewService.startDeepReview(ctxA, scan.reviewId as never, {
      counterpartyName: '北京星河商业管理有限公司',
      enableCompanyCheck: true,
      idempotencyKey: `it_start_${scan.reviewId}`,
    });

    const detail = await reviewService.getReviewDetail(ctxA, scan.reviewId as never);
    expect(detail.status).toBe('COMPLETED');
    expect(detail.authorityDegraded).toBe(true);
    expect(detail.companyCheck?.riskLevel).toBe('UNVERIFIED');
    expect(detail.findings.length).toBeGreaterThan(0);

    // 3. 多租户绝对隔离：租户 B 查询租户 A 的审查单返回 404
    await expect(reviewService.getReviewDetail(ctxB, scan.reviewId as never)).rejects.toThrow();

    // 4. Redline 采纳、微信话术与导出
    await reviewService.acceptAllRedlines(ctxA, scan.reviewId as never);
    const script = await reviewService.generateWechatScript(ctxA, scan.reviewId as never);
    expect(script.scriptText).toContain('朝阳区商铺租赁合同');

    const exported = await reviewService.exportDocx(ctxA, scan.reviewId as never, 'DOCX_REDLINE');
    expect(exported.preSignChecklist).toHaveLength(3);
    expect(exported.bufferBytes).toBeGreaterThan(100);

    // 5. 串联防篡改比对（固化 V1 文本快照）
    const diff = await diffService.createDiff(ctxA, {
      v1SourceReviewId: scan.reviewId as never,
      v1SourceMode: 'CLEAN_SNAPSHOT',
      v2RawText:
        '甲方（出租方）：北京星河商业管理有限公司\n乙方（承租方）：畅营家测试门店\n第一条 租金每月 18000 元，收款户名：王五。\n第二条 乙方提前解约押金概不退还，违约金为合同总额 50%。',
      idempotencyKey: `it_diff_${scan.reviewId}`,
    });
    expect(diff?.status).toBe('COMPLETED');
    expect(diff?.isSubstantivelySame).toBe(false);
    expect((diff?.highRiskCount ?? 0)).toBeGreaterThan(0);

    // 6. 删除销毁原审查记录，但历史防篡改比对仍完整可读
    const purged = await reviewService.deleteAndPurge(ctxA, scan.reviewId as never);
    expect(purged.deleted).toBe(true);
    const diffAfterPurge = await diffService.getById(ctxA, diff!.id as never);
    expect(diffAfterPurge.v1TextSnapshot.length).toBeGreaterThan(0);
  });

  it('营销合规深审留痕、0 积分 DFA 复检与原子高危词反哺', async () => {
    const authorityService = createLegalAuthorityService({ invoker: degradedInvoker });
    const marketingService = createMarketingAuditService({
      db: dbHandle.db,
      authorityService,
    });

    const audit = await marketingService.runMarketingAudit(ctxA, {
      text: '全网最低价！三天根治敏感肌，最终解释权归本店所有。',
      platform: 'DOUYIN',
      sourceChannel: 'LEGAL_PAGE',
      idempotencyKey: `it_mkt_${Date.now()}`,
    });
    expect(audit.verdict).toBe('BLOCK');
    expect(audit.extractedAtomicWords.length).toBeGreaterThan(0);
    expect(audit.rewrites.safe).not.toContain('全网最低');

    const recheck = await marketingService.dfaRecheck(ctxA, {
      editedText: audit.rewrites.safe,
      platform: 'DOUYIN',
    });
    expect(recheck.chargedPoints).toBe(0);
    expect(recheck.passed).toBe(true);

    // P1-3 回归：无 /g 状态污染，连续两次调用 dfaRecheck 对同一违规文案均稳定检出
    const badCheck1 = await marketingService.dfaRecheck(ctxA, {
      editedText: '全网最低价，绝对不能错过',
      platform: 'DOUYIN',
    });
    const badCheck2 = await marketingService.dfaRecheck(ctxA, {
      editedText: '全网最低价，绝对不能错过',
      platform: 'DOUYIN',
    });
    expect(badCheck1.passed).toBe(false);
    expect(badCheck2.passed).toBe(false);

    const pushed = await marketingService.pushWordsToCompliance(
      ctxA,
      audit.id as never,
      audit.extractedAtomicWords,
    );
    expect(pushed.addedCount).toBeGreaterThan(0);
  });

  it('P1-1 并发竞态保护：RUNNING 态并发 cancelReview 与 executeReviewPipeline 互斥，绝不双结算且不覆写 CANCELLED', async () => {
    let releaseLawSearch!: () => void;
    const lawSearchStarted = new Promise<void>((resolve) => {
      releaseLawSearch = resolve;
    });
    let resumeLawSearch!: () => void;
    const lawSearchGate = new Promise<void>((resolve) => {
      resumeLawSearch = resolve;
    });

    const slowAuthority = {
      async searchLaws() {
        releaseLawSearch();
        await lawSearchGate;
        return { citations: [], degraded: true };
      },
      async searchCases() {
        return { citations: [], degraded: true };
      },
      async searchAdminPenalties() {
        return { citations: [], degraded: true };
      },
    };

    const meteringCalls = {
      estimateAndHold: 0,
      settleCommit: 0,
      settleAggregatedCommit: 0,
      releaseHold: 0,
      settledPointsHistory: [] as number[],
    };

    const spyMetering = {
      async estimateAndHold() {
        meteringCalls.estimateAndHold += 1;
        return {
          holdId: `hold_${Date.now()}` as never,
          heldPoints: 40,
          estimatedPoints: 40,
        };
      },
      async settleCommit() {
        meteringCalls.settleCommit += 1;
        meteringCalls.settledPointsHistory.push(40);
        return { actualPoints: 40 };
      },
      async settleAggregatedCommit(_ctx: unknown, input: { actualPoints: number }) {
        meteringCalls.settleAggregatedCommit += 1;
        meteringCalls.settledPointsHistory.push(input.actualPoints);
        return { actualPoints: input.actualPoints };
      },
      async releaseHold() {
        meteringCalls.releaseHold += 1;
      },
    };

    const counterpartyService = createCounterpartyRiskService({ db: dbHandle.db, invoker: degradedInvoker });
    const reviewService = createContractReviewService({
      db: dbHandle.db,
      redis: redisHandle.client,
      authorityService: slowAuthority as never,
      counterpartyService,
      meteringService: spyMetering as never,
    });

    const scan = await reviewService.quickScan(ctxA, {
      title: '并发取消测试租赁合同',
      fileFormat: 'DOCX',
      sourceFileIds: [],
      rawText: '甲方：测试出租方有限公司\n乙方：测试承租门店\n第一条 月租金 12000 元，提前退租押金概不退还。',
    });

    // 异步启动执行管道，在 Step 3 检索法条时挂起，模拟 RUNNING 态并发取消
    const pipelinePromise = reviewService.startDeepReview(ctxA, scan.reviewId as never, {
      counterpartyName: '测试出租方有限公司',
      enableCompanyCheck: true,
      idempotencyKey: `it_concurrent_cancel_${scan.reviewId}`,
    });

    await lawSearchStarted;
    const cancelRes = await reviewService.cancelReview(ctxA, scan.reviewId as never);
    expect(cancelRes.status).toBe('CANCELLED');

    // 放行执行管道，验证其检测到 CANCELLED 后直接退出，既不调用 settleCommit 也不覆写状态
    resumeLawSearch();
    await pipelinePromise;

    const finalDetail = await reviewService.getReviewDetail(ctxA, scan.reviewId as never);
    expect(finalDetail.status).toBe('CANCELLED');
    expect(meteringCalls.estimateAndHold).toBe(1);
    expect(meteringCalls.settleCommit).toBe(0);
    expect(meteringCalls.settleAggregatedCommit + meteringCalls.releaseHold).toBe(1);
  });
});
