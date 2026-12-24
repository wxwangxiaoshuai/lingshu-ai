import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDbPool,
  kbDocumentRepository,
  kbRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import {
  createModerationCapability,
  createModelConfigCache,
  createRedisCircuitBreaker,
  createRedisRateLimiter,
  type ModelBillingPort,
  type ModerationProtocolDriver,
} from '@lingshu/model-runtime';
import {
  acquireBatchWalkSerialLock,
  BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS,
  createRedisClient,
  type BatchWalkSerialLock,
  type RedisHandle,
} from '@lingshu/redis';
import {
  createLogger,
  IdFactory,
  SYSTEM_ROUTING_PROFILE_KEYS,
  type KbId,
  type KbParentChunkId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { assertTestPing, requireTestEnv, runSuiteSetupOnce } from '@lingshu/shared/test-env';
import { createKbManagementService } from './kb-management.service.js';

const dbUrl = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const redisUrl = process.env.TEST_REDIS_URL;

describe('AC-11 审核按模态分流与 2001 字切片拆窗（真机 PG+Redis，零 mock moderation.check）', () => {
  let pool: DbPoolHandle;
  let redis: RedisHandle;
  let serial: BatchWalkSerialLock;
  const logger = createLogger('test:kb-mod-routing', 'silent');
  const suffix = randomUUID().replace(/-/g, '').slice(0, 10);
  const tenantId = `tn_mod929_${suffix}` as TenantId;
  const userId = `usr_mod929_${suffix}` as UserId;

  const ctx: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId,
    userId,
    role: 'tenant_owner',
    entitlements: { planCode: 'PRO', cloudConcurrencyLimit: 5 },
  };

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true, redis: true });
    serial = await acquireBatchWalkSerialLock(redisUrl!);
    pool = createDbPool({ connectionString: dbUrl!, logger });
    await assertTestPing(await pool.ping(), 'PostgreSQL');
    redis = createRedisClient({ url: redisUrl!, purpose: 'general', logger });
    await assertTestPing(await redis.ping(), 'Redis');

    const client = await pool.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
      await client.query(`INSERT INTO tenants (id, name, status) VALUES ($1, $2, 'ACTIVE')`, [
        tenantId,
        `AC11审核分流测试_${suffix}`,
      ]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  });
  beforeEach(ensureSuiteReady, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS);

  afterAll(async () => {
    try {
      if (pool) {
        await withPlatformAdminTransaction(pool.db, async (tx) => {
          await tx.execute(`DELETE FROM model_invocation_logs WHERE tenant_id = '${tenantId}'`);
          await tx.execute(`DELETE FROM kb_chunk_vectors WHERE tenant_id = '${tenantId}'`);
          await tx.execute(`DELETE FROM kb_child_chunks WHERE tenant_id = '${tenantId}'`);
          await tx.execute(`DELETE FROM kb_parent_chunks WHERE tenant_id = '${tenantId}'`);
          await tx.execute(`DELETE FROM kb_documents WHERE tenant_id = '${tenantId}'`);
          await tx.execute(`DELETE FROM knowledge_bases WHERE tenant_id = '${tenantId}'`);
          await tx.execute(`DELETE FROM tenants WHERE id = '${tenantId}'`);
        });
      }
      if (redis) {
        const keys = await redis.client.keys(`ls:${tenantId}:*`);
        if (keys.length > 0) await redis.client.del(...keys);
      }
    } finally {
      await serial?.release();
      await redis?.close();
      await pool?.close();
    }
  });

  it('纯文字 2001 字、纯图片、图文联合真实路由并落库 model_invocation_logs，model_key 与 t0/t1 idempotency_key 严格命中', async () => {
    const configCache = createModelConfigCache({
      db: pool.db,
      redis: redis.client,
      credentialSecret:
        process.env.MODEL_CREDENTIAL_SECRET ?? 'lingshu-dev-model-credential-secret-32chars!',
    });
    const rateLimiter = createRedisRateLimiter(redis.client);
    const circuitBreaker = createRedisCircuitBreaker(redis.client);
    const billingPort: ModelBillingPort = {
      getActiveMeterPolicy: vi.fn(async () => ({ active: true, freeOnFailure: true, mode: 'FLAT_UNIT' as const })),
      estimateAndHold: vi.fn(async (_c, i) => ({ holdId: `hld_${i.meterKey}` })),
      settleCommit: vi.fn(async () => ({ ledgerId: 'ldg_ac11', actualPoints: 1, costCnyMicros: 100 })),
      releaseHold: vi.fn(async () => undefined),
      calculateSubCallMetering: vi.fn(async () => ({ points: 1, costCnyMicros: 100 })),
      calculatePlatformCost: vi.fn(async () => ({ costCnyMicros: 100 })),
      renewHold: vi.fn(async () => ({ renewed: true, status: 'HELD' })),
    };

    // 仅桩化外部云 HTTP 传输层；路由策略、模态过滤、Redis 限流/熔断、PG model_invocation_logs 100% 走真实链路
    const stubDriver: ModerationProtocolDriver = {
      check: vi.fn(async () => ({
        categories: [],
        reasonSummary: undefined,
        tokenUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        providerRequestId: `req_${randomUUID().slice(0, 8)}`,
        rawResponseSummary: { ok: true },
      })) as never,
    };

    const moderation = createModerationCapability(
      {
        db: pool.db,
        configCache,
        rateLimiter,
        circuitBreaker,
        billingPort,
      },
      stubDriver,
    );

    // 1) 真实 updateChunk 2001 字纯文字 → 拆 2 窗（:t0, :t1），落库 mod.qianwen.query_security_check_pro
    const kbId = IdFactory.kb() as KbId;
    const docId = IdFactory.kbDocument();
    const chunkId = IdFactory.kbParentChunk() as KbParentChunkId;
    await withTenantTransaction(pool.db, tenantId, async (tx) => {
      await kbRepository.create(tx, tenantId, {
        id: kbId,
        name: 'AC11审核库',
        scope: 'TENANT_GLOBAL',
        status: 'ACTIVE',
        embeddingModelKey: 'emb.aliyun.text-embedding-v3',
        embeddingDimensions: 4,
        createdBy: userId,
      });
      await kbDocumentRepository.createDocument(tx, tenantId, {
        id: docId,
        kbId,
        title: '长文本切片测试',
        sourceType: 'FILE',
        sourceChannel: 'manual_upload',
        createdBy: userId,
      });
      await kbDocumentRepository.insertParentChunks(tx, tenantId, [
        {
          id: chunkId,
          kbId,
          documentId: docId,
          docVersion: 1,
          chunkIndex: 0,
          chunkType: 'TEXT',
          sectionPath: ['第一章'],
          content: '初始切片文本',
        },
      ]);
    });

    const kbSvc = createKbManagementService({
      db: pool.db,
      modelRuntime: {
        moderation,
        embedding: {
          embedBatch: vi.fn(async (_c, req: { texts: string[] }) => ({
            meta: { invocationId: 'inv_emb_ac11', modelKey: 'emb.aliyun.text-embedding-v3' },
            dimensions: 4,
            vectors: req.texts.map(() => [0.25, 0.25, 0.25, 0.25]),
            billingSummary: { points: 1, costCnyMicros: 10 },
          })),
        },
      } as never,
      meteringService: {
        estimateAndHold: vi.fn(async () => ({ holdId: `hld_kb_${suffix}` })),
        settleAggregatedCommit: vi.fn(async () => undefined),
        releaseHold: vi.fn(async () => undefined),
      } as never,
      tokenizer: { tokenizeForIndex: (s: string) => s } as never,
      logger,
    } as never);

    await kbSvc.updateChunk(ctx, kbId, chunkId, { content: '审'.repeat(2001) });

    // 2) 纯图片审核 → 落库 mod.qianwen.img_query_security_check
    const imgKey = `kb_ac11_img:${suffix}:i0`;
    await moderation.check(ctx, {
      target: { mode: 'profile', profileKey: SYSTEM_ROUTING_PROFILE_KEYS.SAFETY_MODERATION },
      idempotencyKey: imgKey,
      items: [{ type: 'image', imageUrl: 'https://example.invalid/menu.png' }],
      inputModerationOnly: true,
    });

    // 3) 图文联合审核 → 落库 mod.qianwen.text_img_security_check
    const mixedKey = `kb_ac11_mix:${suffix}:t0:m0`;
    await moderation.check(ctx, {
      target: { mode: 'profile', profileKey: SYSTEM_ROUTING_PROFILE_KEYS.SAFETY_MODERATION },
      idempotencyKey: mixedKey,
      items: [
        { type: 'text', text: '带图问答正文' },
        { type: 'image', imageUrl: 'https://example.invalid/qa.png' },
      ],
      inputModerationOnly: true,
    });

    // 直接查真实 PG model_invocation_logs 核验 model_key 与 idempotency_key（使用事务级管理员上下文避免污染连接池）
    const rows = await withPlatformAdminTransaction(pool.db, async (tx) => {
      const res = await tx.execute(
        `SELECT model_key, idempotency_key FROM model_invocation_logs WHERE tenant_id = '${tenantId}' ORDER BY created_at ASC`,
      );
      return res.rows as Array<{ model_key: string; idempotency_key: string }>;
    });
    const t0 = rows.find((r) => r.idempotency_key.startsWith(`kb_chunk_mod:${chunkId}:`) && r.idempotency_key.endsWith(':t0'));
    const t1 = rows.find((r) => r.idempotency_key.startsWith(`kb_chunk_mod:${chunkId}:`) && r.idempotency_key.endsWith(':t1'));
    const img = rows.find((r) => r.idempotency_key === imgKey);
    const mix = rows.find((r) => r.idempotency_key === mixedKey);

    expect(t0?.model_key).toBe('mod.qianwen.query_security_check_pro');
    expect(t1?.model_key).toBe('mod.qianwen.query_security_check_pro');
    expect(img?.model_key).toBe('mod.qianwen.img_query_security_check');
    expect(mix?.model_key).toBe('mod.qianwen.text_img_security_check');
  });
});
