import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDbPool,
  creditRepository,
  kbDocumentRepository,
  kbRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { acquireBatchWalkSerialLock, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS, createRedisClient, type BatchWalkSerialLock, type RedisHandle } from '@lingshu/redis';
import {
  createLogger,
  IdFactory,
  type HoldId,
  type KbChildChunkId,
  type TenantContext,
  type TenantId,
} from '@lingshu/shared';
import type { MeteringService } from '@lingshu/core-domains/catalog-pricing';
import { createKbIngestPipeline } from './kb-ingest.pipeline.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

const dbUrl = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const redisUrl = process.env.TEST_REDIS_URL;
const describeLive = describe;

describeLive('952 知识库计量快照不因冻结过期免单（真机 PG）', () => {
  let pool: DbPoolHandle;
  let redis: RedisHandle;
  let serial: BatchWalkSerialLock;
  const tenants: TenantId[] = [];
  const logger = createLogger('test:kb-metering-hold', 'silent');
  const settled: Array<{ holdId: string; points: number }> = [];

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true, redis: true });
    serial = await acquireBatchWalkSerialLock(redisUrl!);
    pool = createDbPool({ connectionString: dbUrl!, logger });
    await assertTestPing(await pool.ping(), 'PostgreSQL');
    redis = createRedisClient({ url: redisUrl!, purpose: 'general', logger });
    await assertTestPing(await redis.ping(), 'Redis');
  });
  beforeEach(ensureSuiteReady, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS);

  afterAll(async () => {
    if (!pool) {
      await serial?.release();
      return;
    }
    const client = await pool.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
      for (const tenantId of tenants) {
        await client.query(`DELETE FROM kb_chunk_vectors WHERE tenant_id = $1`, [tenantId]);
        await client.query(`DELETE FROM kb_documents WHERE tenant_id = $1`, [tenantId]);
        await client.query(`DELETE FROM knowledge_bases WHERE tenant_id = $1`, [tenantId]);
        await client.query(`DELETE FROM credit_holds WHERE tenant_id = $1`, [tenantId]);
        await client.query(`DELETE FROM credit_accounts WHERE tenant_id = $1`, [tenantId]);
        await client.query(`DELETE FROM tenants WHERE id = $1`, [tenantId]);
      }
      await client.query('COMMIT');
    } finally {
      client.release();
      await serial?.release();
      await redis.close();
      await pool.close();
    }
  });

  it('已发布文档的计量冻结过期后仍扣一次，删除后不恢复检索', async () => {
    const suffix = randomUUID().replace(/-/g, '').slice(0, 10);
    const tenantId = `tn_kb952_${suffix}` as TenantId;
    tenants.push(tenantId);
    const kbId = IdFactory.kb();
    const docId = IdFactory.kbDocument();
    const holdId = IdFactory.hold();
    const vectorId = IdFactory.kbChunkVector();
    const userId = IdFactory.user();
    const client = await pool.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
      await client.query(`INSERT INTO tenants (id, name, status) VALUES ($1, $2, 'ACTIVE')`, [tenantId, '952知识库计量']);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    await withTenantTransaction(pool.db, tenantId, async (tx) => {
      await kbRepository.create(tx, tenantId, {
        id: kbId, name: '计量库', scope: 'TENANT_GLOBAL', status: 'ACTIVE', embeddingModelKey: 'emb.test', embeddingDimensions: 4, createdBy: userId,
      });
      await kbDocumentRepository.createDocument(tx, tenantId, {
        id: docId, kbId, title: '价目表', sourceType: 'FILE', sourceChannel: 'manual_upload', createdBy: userId,
      });
      await kbDocumentRepository.updateDocument(tx, tenantId, docId, { status: 'READY', activeVersion: 1, activeHoldId: holdId });
      await creditRepository.insertHold(tx, {
        id: holdId,
        tenantId,
        idempotencyKey: `kbhold:${docId}`,
        requestFingerprint: 'fp',
        meterKey: 'kb.ingest',
        estimatedPoints: 7,
        status: 'HELD',
        expiresAt: new Date(Date.now() - 3_600_000),
        actorId: userId,
        meta: { kbMetering: { actualPoints: 7, costCnyMicros: 900, breakdown: [] } },
      });
      await kbDocumentRepository.insertChunkVectors(tx, tenantId, [{
        id: vectorId, kbId, documentId: docId, childChunkId: `chk_${suffix}` as KbChildChunkId,
        docVersion: 1, indexVersion: 1, embeddingModelKey: 'emb.test', embeddingDimensions: 4, embedding: [0.1, 0.2, 0.3, 0.4],
      }]);
      await kbDocumentRepository.softDeleteDocument(tx, tenantId, docId);
    });
    const stamp = await pool.pool.connect();
    try {
      await stamp.query('BEGIN');
      await stamp.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
      await stamp.query(
        `UPDATE kb_documents SET updated_at = clock_timestamp() - interval '2 minutes' WHERE id = $1 AND tenant_id = $2`,
        [docId, tenantId],
      );
      await stamp.query('COMMIT');
    } catch (error) {
      await stamp.query('ROLLBACK');
      throw error;
    } finally {
      stamp.release();
    }

    const now = new Date();
    const expired = await withTenantTransaction(pool.db, tenantId, (tx) =>
      creditRepository.markHoldExpiredIfStillHeld(tx, tenantId, holdId, now));
    expect(expired).toBeNull();
    const scanned = await withPlatformAdminTransaction(pool.db, (tx) =>
      creditRepository.findExpiredHoldKeys(tx, { now, limit: 50, tenantId }));
    expect(scanned.some((item) => item.holdId === holdId)).toBe(false);

    const metering = {
      settleAggregatedCommit: vi.fn(async (_ctx: TenantContext, input: { holdId: HoldId; actualPoints: number }) => {
        settled.push({ holdId: input.holdId, points: input.actualPoints });
        return { settledMode: 'COMMITTED', holdId: input.holdId, actualPoints: input.actualPoints, costCnyMicros: 900, revenueCnyMicros: 0, rateCardVersion: 1, isOffPeak: false, replayed: false };
      }),
    };
    const pipeline = createKbIngestPipeline({
      db: pool.db,
      redis: redis.client,
      modelRuntime: {} as never,
      meteringService: metering as unknown as MeteringService,
      fileService: {} as never,
      fileQueryPort: {} as never,
      tokenizer: {} as never,
      logger,
    });
    expect((await pipeline.resettleReadyHolds(20, tenantId)).settled).toBe(1);
    expect(settled).toEqual([{ holdId, points: 7 }]);
    expect((await pipeline.resettleReadyHolds(20, tenantId)).settled).toBe(0);

    const lookup = await pool.pool.connect();
    let active: { searchable: boolean; deleted: boolean; hold: string | null };
    try {
      await lookup.query('BEGIN');
      await lookup.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
      const rows = await lookup.query<{ is_active: boolean; deleted_at: Date | null; active_hold_id: string | null }>(
        `SELECT v.is_active, d.deleted_at, d.active_hold_id
         FROM kb_chunk_vectors v
         JOIN kb_documents d ON d.id = v.document_id AND d.tenant_id = v.tenant_id
         WHERE v.tenant_id = $1 AND v.id = $2`,
        [tenantId, vectorId],
      );
      await lookup.query('COMMIT');
      const row = rows.rows[0];
      active = { searchable: row?.is_active === true, deleted: Boolean(row?.deleted_at), hold: row?.active_hold_id ?? null };
    } catch (error) {
      await lookup.query('ROLLBACK');
      throw error;
    } finally {
      lookup.release();
    }
    expect(active).toEqual({ searchable: false, deleted: true, hold: null });
  });
});