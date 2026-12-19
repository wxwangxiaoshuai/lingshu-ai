import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ASYNC_WORKLOAD_JOB_NAMES,
  createLogger,
  IdFactory,
  JOB_QUEUES,
  type KbDocumentId,
  type KbId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import {
  createDbPool,
  kbDocumentRepository,
  kbReplayRepository,
  kbRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisCreditGateAdapter } from '@lingshu/billing';
import { createCreditQueryPort, createCreditService, createPgCreditStore } from '@lingshu/core-domains/credit';
import {
  createMeteringService,
  createPgCatalogPricingStore,
  createPgTenantAccessGuard,
  createPricingService,
  createRedisCatalogPricingCache,
} from '@lingshu/core-domains/catalog-pricing';
import { createBullMqQueueRegistry, createBullMqWorkerHost, createRedisClient, createRedisLock, type RedisHandle } from '@lingshu/redis';
import type { ModelRuntimeClient } from '@lingshu/model-runtime';
import { createJiebaTokenizer, createKbIngestPipeline } from '@lingshu/kb';
import { createKbWorkerHandlers } from './kb-handlers.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';
import { acquireBatchWalkSerialLock, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS, type BatchWalkSerialLock } from '../batch-walk-serial-lock.js';

const TEST_DB_URL = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const TEST_REDIS_URL = process.env.TEST_REDIS_URL;

function makeUnitVector(dim: number, seed: number): number[] {
  const vec = Array.from({ length: dim }, (_, i) => Math.sin((i + 1) * seed));
  const norm = Math.sqrt(vec.reduce((s, v) => s + v * v, 0)) || 1;
  return vec.map((v) => Number((v / norm).toFixed(6)));
}

function runNodeScript(script: string, env: Record<string, string | undefined>): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script], { env: { ...process.env, ...env } });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('exit', (code) => resolve({ code: code ?? 1, stderr }));
    child.on('error', reject);
  });
}

describe('941 切换排空与在途恢复', () => {
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  let serial: BatchWalkSerialLock | undefined;
  const logger = createLogger('test:kb-941-drain', 'silent');
  const suffix = Date.now().toString(36);
  const tenantId = `tn_drain941_${suffix}` as TenantId;
  const userId = `usr_drain941_${suffix}` as UserId;
  const prefix = `ls:bullmq:t941drain_${suffix}`;
  const ctx: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId,
    userId,
    role: 'tenant_owner',
    entitlements: { planCode: 'PRO' },
  };

  const fakeModelRuntime = {
    embedding: {
      embedBatch: vi.fn(async (_c, req) => ({
        vectors: req.texts.map((t: string) => makeUnitVector(req.dimensions ?? 1024, t.length)),
        dimensions: req.dimensions ?? 1024,
        batchCount: req.texts.length,
        meta: {
          invocationId: IdFactory.modelInvocation(),
          modelKey: 'emb.test',
          protocol: 'embedding_openai' as const,
          usage: { inputUncachedTokens: 10, inputCachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, reasoningTokens: 0 },
          latencyMs: 5,
          attempts: [],
        },
        billingSummary: { billingMode: 'AGGREGATED_SUB_CALL' as const, points: 1, costCnyMicros: 100 },
      })),
    },
    moderation: {
      check: vi.fn(async () => ({
        decision: 'pass',
        categories: [],
        reasonSummary: '通过',
        meta: {
          invocationId: IdFactory.modelInvocation(),
          modelKey: 'mod.test',
          protocol: 'moderation_aliyun' as const,
          usage: { inputUncachedTokens: 0, inputCachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, reasoningTokens: 0 },
          latencyMs: 3,
          attempts: [],
        },
        billingSummary: { billingMode: 'AGGREGATED_SUB_CALL' as const, points: 1, costCnyMicros: 50 },
      })),
    },
  } as unknown as ModelRuntimeClient;

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true, redis: true });
    // 本套件会在共享库开户，必须与全量对账真机共用同一把串行锁。
    serial = await acquireBatchWalkSerialLock(TEST_REDIS_URL!);
    dbHandle = createDbPool({ connectionString: TEST_DB_URL!, applicationName: 'kb-941-drain' });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    redisHandle = createRedisClient({ url: TEST_REDIS_URL!, purpose: 'general', logger });
    await assertTestPing(await redisHandle.ping(), 'Redis');
  });
  beforeEach(ensureSuiteReady, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS);

  afterAll(async () => {
    try {
      if (dbHandle) {
        await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
          await tx.execute(`DELETE FROM kb_document_replay_inputs WHERE tenant_id = '${tenantId}'`);
          await tx.execute(`DELETE FROM kb_chunk_vectors WHERE tenant_id = '${tenantId}'`);
          await tx.execute(`DELETE FROM kb_child_chunks WHERE tenant_id = '${tenantId}'`);
          await tx.execute(`DELETE FROM kb_parent_chunks WHERE tenant_id = '${tenantId}'`);
          await tx.execute(`DELETE FROM kb_documents WHERE tenant_id = '${tenantId}'`);
          await tx.execute(`DELETE FROM knowledge_bases WHERE tenant_id = '${tenantId}'`);
          await tx.execute(`DELETE FROM credit_ledger_allocations WHERE tenant_id = '${tenantId}'`);
          await tx.execute(`DELETE FROM credit_ledger WHERE tenant_id = '${tenantId}'`);
          await tx.execute(`DELETE FROM credit_holds WHERE tenant_id = '${tenantId}'`);
          await tx.execute(`DELETE FROM credit_buckets WHERE tenant_id = '${tenantId}'`);
          await tx.execute(`DELETE FROM credit_accounts WHERE tenant_id = '${tenantId}'`);
          await tx.execute(`DELETE FROM tenants WHERE id = '${tenantId}'`);
        });
      }
      if (redisHandle) {
        const keys = await redisHandle.client.keys(`${prefix}:*`);
        const tenantKeys = await redisHandle.client.keys(`ls:${tenantId}:*`);
        const all = [...keys, ...tenantKeys];
        if (all.length > 0) await redisHandle.client.del(...all);
      }
    } finally {
      await serial?.release();
      await redisHandle?.close();
      await dbHandle?.close();
    }
  }, 120_000);

  it('AC-20：锁定 active 时排空失败且不半清队列', async () => {
    const registry = createBullMqQueueRegistry({ redisUrl: TEST_REDIS_URL!, logger, prefix });
    let releaseHang: (() => void) | undefined;
    const hang = new Promise<void>((resolve) => {
      releaseHang = resolve;
    });
    const host = createBullMqWorkerHost({
      redisUrl: TEST_REDIS_URL!,
      queueRegistry: registry,
      logger,
      workers: [
        {
          queueName: JOB_QUEUES.ASYNC_WORKLOAD,
          concurrency: 1,
          handlers: new Map([[ASYNC_WORKLOAD_JOB_NAMES.KB_INGEST_DOCUMENT, async () => hang.then(() => ({ ok: true }))]]),
        },
      ],
    });
    await host.start();
    try {
      const queue = registry.getQueue(JOB_QUEUES.ASYNC_WORKLOAD);
      await registry.enqueue(JOB_QUEUES.ASYNC_WORKLOAD, ASYNC_WORKLOAD_JOB_NAMES.KB_INGEST_DOCUMENT, {
        traceId: IdFactory.trace(),
        tenantId,
        idempotencyKey: `active_lock_${suffix}`,
        deliveryId: `dlv_active_${suffix}`,
        triggerSource: 'event',
        payload: { documentId: 'kbd_active' },
      });
      await queue.add('kb.ingest-document', {
        traceId: IdFactory.trace(),
        tenantId,
        idempotencyKey: `legacy_wait_${suffix}`,
        triggerSource: 'event',
        payload: { documentId: 'kbd_wait' },
      });
      const deadline = Date.now() + 8_000;
      while (Date.now() < deadline && ((await queue.getJobCounts('active')).active ?? 0) < 1) {
        await new Promise((r) => setTimeout(r, 50));
      }
      expect((await queue.getJobCounts('active')).active ?? 0).toBeGreaterThan(0);
      const script = fileURLToPath(new URL('../../../../scripts/drain-legacy-jobs.mjs', import.meta.url));
      const result = await runNodeScript(script, {
        TEST_DATABASE_URL: TEST_DB_URL,
        TEST_REDIS_URL: TEST_REDIS_URL,
        BULLMQ_PREFIX: prefix,
        DRAIN_QUEUE_ONLY: '1',
        DRAIN_ACTIVE_WAIT_MS: '800',
      });
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain('仍有 active 任务未结束');
      const leftover = await queue.getJobs(['waiting', 'delayed', 'active'], 0, 20, true);
      expect(leftover.some((job) => (job.data as { idempotencyKey?: string }).idempotencyKey === `legacy_wait_${suffix}`)).toBe(true);
    } finally {
      releaseHang?.();
      await host.close();
      await registry.close();
    }
  });

  it('AC-09/AC-20：完整排空后立即补投 QUEUED 与失联文档，缺输入释放 Hold', async () => {
    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.execute(`INSERT INTO tenants (id, name, status) VALUES ('${tenantId}', '941排空库_${suffix}', 'ACTIVE')`);
    });
    const lock = createRedisLock(redisHandle.client, logger);
    const creditStore = createPgCreditStore(dbHandle.db);
    const creditService = createCreditService({
      store: creditStore,
      gate: createRedisCreditGateAdapter(redisHandle.client),
      lock,
      logger,
      config: { redisAvailTtlSeconds: 3600, maxActiveHoldsPerTenant: 20, maxSingleHoldPoints: 100_000, lowBalanceThresholdPoints: 10 },
    });
    const meteringService = createMeteringService({
      pricingService: createPricingService({
        store: createPgCatalogPricingStore(dbHandle.db),
        cache: createRedisCatalogPricingCache(redisHandle.client, logger),
        logger,
      }),
      creditService,
      creditQueryPort: createCreditQueryPort(creditStore),
      tenantAccessGuard: createPgTenantAccessGuard(dbHandle.db),
      logger,
    });
    await creditService.grantCredits(ctx, {
      points: 1_000,
      bucketCategory: 'TOPUP',
      priority: 30,
      unitValueMicros: 10_000,
      sourceDomain: 'test_941',
      sourceType: 'TOPUP',
      sourceRefId: `drain_${suffix}`,
      idempotencyKey: `grant_drain_${suffix}`,
    });

    const kbId = IdFactory.kb();
    const queuedId = IdFactory.kbDocument();
    const parsingId = IdFactory.kbDocument();
    const missingId = IdFactory.kbDocument();
    const queuedHold = await meteringService.estimateAndHold(ctx, {
      meterKey: 'kb.ingest',
      estimatedUsage: { mode: 'FLAT_UNIT', quantity: 1 },
      idempotencyKey: `kb_ingest:${parsingId}:v1:drain`,
    });
    const missingHold = await meteringService.estimateAndHold(ctx, {
      meterKey: 'kb.ingest',
      estimatedUsage: { mode: 'FLAT_UNIT', quantity: 1 },
      idempotencyKey: `kb_ingest:${missingId}:v1:drain`,
    });
    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await kbRepository.create(tx, tenantId, {
        id: kbId,
        name: '排空库',
        scope: 'TENANT_GLOBAL',
        status: 'ACTIVE',
        embeddingModelKey: 'emb.test',
        embeddingDimensions: 4,
        createdBy: userId,
      });
      for (const [id, title] of [
        [queuedId, '排队文档'],
        [parsingId, '失联文档'],
        [missingId, '缺原文文档'],
      ] as const) {
        await kbDocumentRepository.createDocument(tx, tenantId, {
          id,
          kbId,
          title,
          sourceType: 'PLAIN_TEXT',
          sourceChannel: 'manual_upload',
          createdBy: userId,
        });
      }
      await kbReplayRepository.upsert(tx, tenantId, {
        id: `kbri_${queuedId}_1`.slice(0, 64),
        documentId: queuedId,
        targetVersion: 1,
        sourceType: 'PLAIN_TEXT',
        plainText: `# 手册\n排队恢复_${suffix}`,
      });
      await kbReplayRepository.upsert(tx, tenantId, {
        id: `kbri_${parsingId}_1`.slice(0, 64),
        documentId: parsingId,
        targetVersion: 1,
        sourceType: 'PLAIN_TEXT',
        plainText: `# 手册\n失联恢复_${suffix}`,
      });
      await kbDocumentRepository.updateDocument(tx, tenantId, parsingId, {
        status: 'PARSING',
        activeHoldId: queuedHold.holdId,
      });
      await kbDocumentRepository.updateDocument(tx, tenantId, missingId, {
        status: 'PARSING',
        activeHoldId: missingHold.holdId,
      });
    });

    const registry = createBullMqQueueRegistry({ redisUrl: TEST_REDIS_URL!, logger, prefix });
    const queue = registry.getQueue(JOB_QUEUES.ASYNC_WORKLOAD);
    await queue.add('kb.ingest-document', {
      traceId: IdFactory.trace(),
      tenantId,
      idempotencyKey: `legacy_drain_${suffix}`,
      triggerSource: 'event',
      payload: { documentId: queuedId, targetVersion: 1, plainText: `# 手册\n排队恢复_${suffix}` },
    });

    const maintenance = registry.getQueue(JOB_QUEUES.SYSTEM_MAINTENANCE);
    await Promise.all([queue.pause(), maintenance.pause()]);
    const other = await queue.add('legacy-other', { tenantId: IdFactory.tenant() }, { priority: 2 });
    const priority = await queue.add('legacy-own', { tenantId }, { priority: 5 });
    const backfill = fileURLToPath(new URL('../../../../scripts/backfill-kb-replay-inputs.mjs', import.meta.url));
    const drain = fileURLToPath(new URL('../../../../scripts/drain-legacy-jobs.mjs', import.meta.url));
    const env = {
      TEST_DATABASE_URL: TEST_DB_URL,
      TEST_REDIS_URL: TEST_REDIS_URL,
      BULLMQ_PREFIX: prefix,
      DRAIN_TENANT_ID: tenantId,
      BACKFILL_TENANT_ID: tenantId,
      DRAIN_ACTIVE_WAIT_MS: '3000',
    };
    expect((await runNodeScript(backfill, env)).code).toBe(0);
    const drained = await runNodeScript(drain, env);
    expect(drained.code, drained.stderr).toBe(0);
    expect(await queue.isPaused()).toBe(true);
    expect(await queue.getJob(priority.id!)).toBeUndefined();
    expect(await queue.getJob(other.id!)).toBeDefined();
    await other.remove();
    const afterDrain = await queue.getJobs(['waiting', 'delayed', 'failed', 'paused'] as never, 0, 50, true);
    expect(afterDrain.some((job) => !(job.data as { deliveryId?: string }).deliveryId)).toBe(false);
    expect(afterDrain.filter((job) => (job.data as { payload?: { documentId?: string } }).payload?.documentId === queuedId).length).toBe(1);
    expect(afterDrain.filter((job) => (job.data as { payload?: { documentId?: string } }).payload?.documentId === parsingId).length).toBe(1);
    expect(afterDrain.every((job) => (job.opts.attempts ?? 0) >= 3)).toBe(true);

    const missing = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      kbDocumentRepository.findDocumentById(tx, tenantId, missingId),
    );
    expect(missing?.status).toBe('FAILED');
    expect(missing?.errorCode).toBe('KB_DOCUMENT_SOURCE_MISSING');
    const holdClient = await dbHandle.pool.connect();
    let missingHoldRow: { rows: Array<{ status: string }> };
    try {
      await holdClient.query('BEGIN');
      await holdClient.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
      missingHoldRow = await holdClient.query(
        `SELECT status FROM credit_holds WHERE tenant_id = $1 AND id = $2`,
        [tenantId, missingHold.holdId],
      );
      await holdClient.query('COMMIT');
    } finally {
      holdClient.release();
    }
    expect(missingHoldRow.rows[0]?.status).toBe('RELEASED');

    const tokenizer = createJiebaTokenizer();
    const ingest = createKbIngestPipeline({
      db: dbHandle.db,
      redis: redisHandle.client,
      modelRuntime: fakeModelRuntime,
      meteringService,
      fileService: {} as never,
      fileQueryPort: {} as never,
      tokenizer,
      logger,
    });
    const handlers = createKbWorkerHandlers({
      db: dbHandle.db,
      jobQueue: registry,
      kbIngestPipeline: ingest,
      kbReindexService: { executeReindexJob: async () => undefined } as never,
    });
    const queuedJobs = (await queue.getJobs(['waiting', 'delayed', 'failed', 'paused'] as never, 0, 50, true)).filter(
      (job) => (job.data as { payload?: { documentId?: string } }).payload?.documentId === queuedId,
    );
    for (const job of queuedJobs) await job.remove();
    await dbHandle.pool.query(
      `UPDATE kb_documents SET status = 'QUEUED', updated_at = NOW() - interval '3 minutes' WHERE id = $1 AND tenant_id = $2`,
      [queuedId, tenantId],
    );
    await maintenance.upsertJobScheduler('cutover-check', { every: 60_000 });
    const rescanned = await runNodeScript(drain, { ...env, DRAIN_RESCAN: '1' });
    expect(rescanned.code, rescanned.stderr).toBe(0);
    expect(await queue.isPaused()).toBe(true);
    const pending = await queue.getJobs(['waiting', 'prioritized', 'delayed']);
    expect(pending.filter((job) => job.data.payload?.documentId === queuedId)).toHaveLength(1);
    const resumed = await runNodeScript(drain, { ...env, DRAIN_TENANT_ID: undefined, DRAIN_RESUME: '1' });
    expect(resumed.code, resumed.stderr).toBe(0);
    expect(await queue.isPaused()).toBe(false);
    expect(await maintenance.getJobScheduler('cutover-check')).toBeDefined();
    await maintenance.removeJobScheduler('cutover-check');
    const host = createBullMqWorkerHost({
      redisUrl: TEST_REDIS_URL!,
      queueRegistry: registry,
      logger,
      workers: [
        {
          queueName: JOB_QUEUES.ASYNC_WORKLOAD,
          concurrency: 2,
          handlers: new Map([[ASYNC_WORKLOAD_JOB_NAMES.KB_INGEST_DOCUMENT, handlers.ingestDocument]]),
        },
      ],
    });
    await host.start();
    try {
      const deadline = Date.now() + 20_000;
      let queuedReady = false;
      let parsingReady = false;
      let holds: { rows: Array<{ status: string; idempotency_key: string }> } = { rows: [] };
      // READY 先于独立结算落库，必须等到冻结离开 HELD 再断言扣费次数
      while (Date.now() < deadline) {
        const queued = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
          kbDocumentRepository.findDocumentById(tx, tenantId, queuedId),
        );
        const parsing = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
          kbDocumentRepository.findDocumentById(tx, tenantId, parsingId),
        );
        queuedReady = queued?.status === 'READY' && queued.activeVersion === 1;
        parsingReady = parsing?.status === 'READY' && parsing.activeVersion === 1;
        const holdClient = await dbHandle.pool.connect();
        try {
          await holdClient.query('BEGIN');
          await holdClient.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
          holds = await holdClient.query(
            `SELECT status, idempotency_key FROM credit_holds WHERE tenant_id = $1`,
            [tenantId],
          );
          await holdClient.query('COMMIT');
        } finally {
          holdClient.release();
        }
        const heldLeft = holds.rows.filter((row) => row.status === 'HELD').length;
        if (queuedReady && parsingReady && heldLeft === 0) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      expect(queuedReady).toBe(true);
      expect(parsingReady).toBe(true);
      expect(holds.rows.filter((row) => row.status === 'HELD')).toHaveLength(0);
      expect(holds.rows.filter((row) => row.idempotency_key.startsWith(`kb_ingest:${parsingId}:v1`) && row.status === 'COMMITTED')).toHaveLength(1);
      expect(holds.rows.filter((row) => row.idempotency_key.startsWith(`kb_ingest:${queuedId}:v1`) && row.status === 'COMMITTED')).toHaveLength(1);
    } finally {
      await host.close();
      await registry.close();
    }
  }, 30_000);
});
