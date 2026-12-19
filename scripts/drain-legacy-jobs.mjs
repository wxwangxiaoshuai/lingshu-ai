#!/usr/bin/env node
/**
 * 排空缺 deliveryId 的旧信封任务。发布后只认新身份，不做双读。
 */
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import {
  drainLegacyJobsFromQueue,
  listLiveIngestTargets,
  loadDrainRuntime,
  pauseAndRemoveSchedulers,
  waitForActiveIdle,
} from './drain-legacy-support.mjs';

const requireDb = createRequire(new URL('../packages/db/package.json', import.meta.url));
const requireRedis = createRequire(new URL('../packages/redis/package.json', import.meta.url));
const pg = requireDb('pg');
const { Queue } = requireRedis('bullmq');

const databaseUrl = process.env.DATABASE_MIGRATE_URL || process.env.DATABASE_URL || process.env.TEST_DATABASE_URL;
const redisUrl = process.env.REDIS_URL || process.env.TEST_REDIS_URL;
if (!databaseUrl || !redisUrl) {
  throw new Error('缺少 DATABASE_URL 或 REDIS_URL，无法排空旧任务');
}

const pool = new pg.Pool({ connectionString: databaseUrl });
const bullmqPrefix = process.env.BULLMQ_PREFIX || 'ls:bullmq';
const tenantFilter = process.env.DRAIN_TENANT_ID?.trim() || null;
const activeWaitMs = Number(process.env.DRAIN_ACTIVE_WAIT_MS || 330_000);
const asyncQueue = new Queue('async_workload', { connection: { url: redisUrl }, prefix: bullmqPrefix });
const businessQueues = [
  asyncQueue,
  new Queue('system_maintenance', { connection: { url: redisUrl }, prefix: bullmqPrefix }),
];
const queues = [
  ...businessQueues,
  new Queue('async_workload_dlq', { connection: { url: redisUrl }, prefix: bullmqPrefix }),
  new Queue('system_maintenance_dlq', { connection: { url: redisUrl }, prefix: bullmqPrefix }),
];

function tenantClause(alias = 'd') {
  return tenantFilter ? ` AND ${alias}.tenant_id = $1` : '';
}

function tenantParams() {
  return tenantFilter ? [tenantFilter] : [];
}

async function recoverInterruptedDocuments(client, liveKeys) {
  const docs = await client.query(
    `SELECT d.id, d.tenant_id, d.kb_id, d.latest_version, d.source_type, d.storage_file_id, d.active_hold_id, d.active_version, d.status
       FROM kb_documents d
      WHERE d.deleted_at IS NULL
        AND d.status IN ('PARSING', 'MODERATION', 'EMBEDDING')${tenantClause()}`,
    tenantParams(),
  );
  const requeued = [];
  const failedHolds = [];
  let failed = 0;
  for (const doc of docs.rows) {
    if (liveKeys.has(`${doc.id}:v${doc.latest_version}`)) continue;
    const replay = await client.query(
      `SELECT plain_text, qa_items_json FROM kb_document_replay_inputs
        WHERE tenant_id = $1 AND document_id = $2 AND target_version = $3`,
      [doc.tenant_id, doc.id, doc.latest_version],
    );
    const replayRow = replay.rows[0];
    const textReady =
      (doc.source_type === 'PLAIN_TEXT' && Boolean(replayRow?.plain_text?.trim())) ||
      (doc.source_type === 'QA_SET' && Array.isArray(replayRow?.qa_items_json) && replayRow.qa_items_json.length > 0);
    const fileReady = (doc.source_type === 'FILE' || doc.source_type === 'IMAGE') && Boolean(doc.storage_file_id);
    if (textReady || fileReady) {
      await client.query(
        `UPDATE kb_documents SET status = 'QUEUED', error_code = NULL, error_message = NULL, updated_at = NOW()
          WHERE id = $1 AND tenant_id = $2`,
        [doc.id, doc.tenant_id],
      );
      requeued.push({ ...doc, replayRow });
      continue;
    }
    await client.query(
      `UPDATE kb_documents
          SET status = 'FAILED',
              error_code = 'KB_DOCUMENT_SOURCE_MISSING',
              error_message = '找不到该版本提交时的原文',
              updated_at = NOW()
        WHERE id = $1 AND tenant_id = $2`,
      [doc.id, doc.tenant_id],
    );
    if (doc.active_hold_id) failedHolds.push({ tenantId: doc.tenant_id, documentId: doc.id, holdId: doc.active_hold_id });
    failed += 1;
  }
  return { requeued, failed, failedHolds };
}

async function listOrphanQueuedDocuments(client, liveKeys) {
  const docs = await client.query(
    `SELECT d.id, d.tenant_id, d.kb_id, d.latest_version, d.source_type, d.storage_file_id, d.active_hold_id, d.active_version
       FROM kb_documents d
      WHERE d.deleted_at IS NULL
        AND d.status = 'QUEUED'${tenantClause()}`,
    tenantParams(),
  );
  const orphans = [];
  const failedHolds = [];
  let failed = 0;
  for (const doc of docs.rows) {
    if (liveKeys.has(`${doc.id}:v${doc.latest_version}`)) continue;
    const replay = await client.query(
      `SELECT plain_text, qa_items_json FROM kb_document_replay_inputs
        WHERE tenant_id = $1 AND document_id = $2 AND target_version = $3`,
      [doc.tenant_id, doc.id, doc.latest_version],
    );
    const replayRow = replay.rows[0];
    const textReady =
      (doc.source_type === 'PLAIN_TEXT' && Boolean(replayRow?.plain_text?.trim())) ||
      (doc.source_type === 'QA_SET' && Array.isArray(replayRow?.qa_items_json) && replayRow.qa_items_json.length > 0);
    const fileReady = (doc.source_type === 'FILE' || doc.source_type === 'IMAGE') && Boolean(doc.storage_file_id);
    if (textReady || fileReady) {
      orphans.push({ ...doc, replayRow });
      continue;
    }
    await client.query(
      `UPDATE kb_documents
          SET status = 'FAILED',
              error_code = 'KB_DOCUMENT_SOURCE_MISSING',
              error_message = '找不到该版本提交时的原文',
              updated_at = NOW()
        WHERE id = $1 AND tenant_id = $2 AND status = 'QUEUED'`,
      [doc.id, doc.tenant_id],
    );
    if (doc.active_hold_id) failedHolds.push({ tenantId: doc.tenant_id, documentId: doc.id, holdId: doc.active_hold_id });
    failed += 1;
  }
  return { orphans, failedHolds, failed };
}

async function listFailedHolds(client) {
  const rows = await client.query(
    `SELECT id, tenant_id, active_hold_id
       FROM kb_documents
      WHERE deleted_at IS NULL
        AND status = 'FAILED'
        AND error_code = 'KB_DOCUMENT_SOURCE_MISSING'
        AND active_hold_id IS NOT NULL${tenantClause('kb_documents')}`,
    tenantParams(),
  );
  return rows.rows.map((row) => ({ tenantId: row.tenant_id, documentId: row.id, holdId: row.active_hold_id }));
}

async function enqueueRecovered(docs) {
  if (docs.length === 0) return;
  const runtime = await loadDrainRuntime();
  const logger = runtime.shared.createLogger('drain-legacy-jobs', 'silent');
  const registry = runtime.redis.createBullMqQueueRegistry({
    redisUrl,
    logger,
    prefix: bullmqPrefix,
  });
  try {
    for (const doc of docs) {
      await registry.enqueue('async_workload', 'kb.ingest-document', {
        traceId: `trc_drain_${doc.id}`.slice(0, 64),
        tenantId: doc.tenant_id,
        idempotencyKey: `kb.ingest:${doc.id}:v${doc.latest_version}`,
        deliveryId: runtime.shared.buildFreshDeliveryId(),
        triggerSource: 'schedule',
        payload: {
          tenantId: doc.tenant_id,
          kbId: doc.kb_id,
          documentId: doc.id,
          targetVersion: doc.latest_version,
          sourceType: doc.source_type,
          ...(doc.storage_file_id ? { storageFileId: doc.storage_file_id } : {}),
          ...(doc.replayRow?.plain_text ? { plainText: doc.replayRow.plain_text } : {}),
          ...(Array.isArray(doc.replayRow?.qa_items_json) ? { qaItems: doc.replayRow.qa_items_json } : {}),
        },
      });
    }
  } finally {
    await registry.close();
  }
}

async function releaseMissingInputHolds(holds) {
  if (holds.length === 0) return;
  const runtime = await loadDrainRuntime();
  const logger = runtime.shared.createLogger('drain-legacy-jobs', 'silent');
  const dbHandle = runtime.db.createDbPool({ connectionString: databaseUrl, applicationName: 'drain-legacy-jobs' });
  const redisHandle = runtime.redis.createRedisClient({ url: redisUrl, purpose: 'general', logger });
  const lock = runtime.redis.createRedisLock(redisHandle.client, logger);
  const creditStore = runtime.credit.createPgCreditStore(dbHandle.db);
  const creditService = runtime.credit.createCreditService({
    store: creditStore,
    gate: runtime.billing.createRedisCreditGateAdapter(redisHandle.client),
    lock,
    logger,
    config: { redisAvailTtlSeconds: 21_600, maxActiveHoldsPerTenant: 100, maxSingleHoldPoints: 1_000_000, lowBalanceThresholdPoints: 100 },
  });
  const meteringService = runtime.pricing.createMeteringService({
    pricingService: runtime.pricing.createPricingService({
      store: runtime.pricing.createPgCatalogPricingStore(dbHandle.db),
      cache: runtime.pricing.createRedisCatalogPricingCache(redisHandle.client, logger),
      logger,
    }),
    creditService,
    creditQueryPort: runtime.credit.createCreditQueryPort(creditStore),
    tenantAccessGuard: runtime.pricing.createPgTenantAccessGuard(dbHandle.db),
    logger,
  });
  try {
    for (const item of holds) {
      const ctx = {
        traceId: `trc_drain_${item.documentId}`.slice(0, 64),
        tenantId: item.tenantId,
        userId: 'usr_system_kb',
        role: 'tenant_owner',
      };
      await meteringService.releaseHold(ctx, { holdId: item.holdId, failureReason: 'KB_DOCUMENT_SOURCE_MISSING' });
      await runtime.db.withTenantTransaction(dbHandle.db, item.tenantId, (tx) =>
        runtime.db.kbDocumentRepository.clearActiveHoldId(tx, item.tenantId, item.documentId),
      );
    }
  } finally {
    await redisHandle.close();
    await dbHandle.close();
  }
}

async function closeAll() {
  await Promise.all(queues.map((queue) => queue.close()));
  await pool.end();
}

async function main() {
  const rescan = process.env.DRAIN_RESCAN === '1';
  const queueOnly = process.env.DRAIN_QUEUE_ONLY === '1';
  // 恢复是独立的全局操作，不能再次删除已就绪进程注册的调度器。
  if (process.env.DRAIN_RESUME === '1') {
    if (tenantFilter || queueOnly || rescan) throw new Error('恢复队列必须单独全局执行');
    await Promise.all(businessQueues.map((queue) => queue.resume()));
    await closeAll();
    return;
  }
  // 局部补救只允许在已暂停的队列上执行，不改变其他租户的消费和调度状态。
  if (tenantFilter || rescan) {
    const paused = await Promise.all(businessQueues.map((queue) => queue.isPaused()));
    if (!paused.every(Boolean)) throw new Error('补扫或限定租户排空前必须先暂停业务队列');
  } else if (!queueOnly) {
    await pauseAndRemoveSchedulers(businessQueues);
  }
  await waitForActiveIdle(businessQueues, Number.isFinite(activeWaitMs) ? activeWaitMs : 330_000);
  let removed = 0;
  if (!rescan) {
    for (const queue of queues) removed += await drainLegacyJobsFromQueue(queue, tenantFilter);
  }
  if (queueOnly) {
    await closeAll();
    process.stdout.write(`排空完成：清除旧任务 ${removed} 条\n`);
    return;
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
    const liveKeys = await listLiveIngestTargets(asyncQueue);
    const recovered = await recoverInterruptedDocuments(client, liveKeys);
    await client.query('COMMIT');
    // set_config(..., true) 只在事务内有效，提交后必须重新打开平台管理员会话
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
    const orphanScan = await listOrphanQueuedDocuments(client, liveKeys);
    await client.query('COMMIT');
    const recoveredIds = new Set(recovered.requeued.map((doc) => doc.id));
    const freshOrphans = orphanScan.orphans.filter((doc) => !recoveredIds.has(doc.id));
    await enqueueRecovered([...recovered.requeued, ...freshOrphans]);
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
    const leftoverHolds = await listFailedHolds(client);
    await client.query('COMMIT');
    const holdMap = new Map();
    for (const item of [...recovered.failedHolds, ...orphanScan.failedHolds, ...leftoverHolds]) {
      holdMap.set(item.holdId, item);
    }
    await releaseMissingInputHolds([...holdMap.values()]);
    process.stdout.write(
      `排空完成：清除旧任务 ${removed} 条，收回排队 ${recovered.requeued.length + freshOrphans.length} 条，缺输入失败 ${recovered.failed + orphanScan.failed} 条\n`,
    );
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
    await closeAll();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}

export { main as drainLegacyJobs };
