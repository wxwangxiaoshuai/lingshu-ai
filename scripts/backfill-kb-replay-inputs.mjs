#!/usr/bin/env node
/**
 * 切换前回填知识库可重放输入。
 * 扫描 waiting / delayed / active 任务，把纯文本、问答原文和文件解析选项写入重放表。
 */
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const requireDb = createRequire(new URL('../packages/db/package.json', import.meta.url));
const requireRedis = createRequire(new URL('../packages/redis/package.json', import.meta.url));
const pg = requireDb('pg');
const { Queue } = requireRedis('bullmq');

const databaseUrl = process.env.DATABASE_MIGRATE_URL || process.env.DATABASE_URL || process.env.TEST_DATABASE_URL;
const redisUrl = process.env.REDIS_URL || process.env.TEST_REDIS_URL;
if (!databaseUrl || !redisUrl) {
  throw new Error('缺少 DATABASE_URL 或 REDIS_URL，无法回填重放输入');
}

const pool = new pg.Pool({ connectionString: databaseUrl });
const queue = new Queue('async_workload', { connection: { url: redisUrl }, prefix: process.env.BULLMQ_PREFIX || 'ls:bullmq' });

function asPayload(data) {
  return data && typeof data === 'object' ? data.payload ?? data : null;
}

async function upsertReplay(client, payload) {
  if (!payload?.tenantId || !payload?.documentId || !payload?.targetVersion) return false;
  const sourceType = payload.sourceType;
  if (!sourceType) return false;
  await client.query(
    `INSERT INTO kb_document_replay_inputs (
       id, tenant_id, document_id, target_version, source_type, plain_text, qa_items_json, force_ocr, image_parse_mode
     ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9)
     ON CONFLICT (tenant_id, document_id, target_version) DO UPDATE SET
       source_type = EXCLUDED.source_type,
       plain_text = COALESCE(EXCLUDED.plain_text, kb_document_replay_inputs.plain_text),
       qa_items_json = COALESCE(EXCLUDED.qa_items_json, kb_document_replay_inputs.qa_items_json),
       force_ocr = COALESCE(EXCLUDED.force_ocr, kb_document_replay_inputs.force_ocr),
       image_parse_mode = COALESCE(EXCLUDED.image_parse_mode, kb_document_replay_inputs.image_parse_mode)`,
    [
      `kbri_${payload.documentId}_${payload.targetVersion}`.slice(0, 64),
      payload.tenantId,
      payload.documentId,
      payload.targetVersion,
      sourceType,
      payload.plainText ?? null,
      payload.qaItems ? JSON.stringify(payload.qaItems) : null,
      payload.forceOcr ?? null,
      payload.imageParseMode ?? null,
    ],
  );
  return true;
}

async function main() {
  const client = await pool.connect();
  let filled = 0;
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
    const tenantFilter = process.env.BACKFILL_TENANT_ID?.trim() || process.env.DRAIN_TENANT_ID?.trim() || null;
    const jobs = [];
    for (let start = 0; ; start += 500) {
      const batch = await queue.getJobs(['waiting', 'prioritized', 'paused', 'delayed', 'active', 'failed'], start, start + 499, true);
      jobs.push(...batch);
      if (batch.length < 500) break;
    }
    for (const job of jobs) {
      if (job.name !== 'kb.ingest-document') continue;
      const payload = asPayload(job.data);
      if (tenantFilter && payload?.tenantId !== tenantFilter) continue;
      if (await upsertReplay(client, payload)) filled += 1;
    }
    const missing = await client.query(
      `SELECT d.id, d.tenant_id, d.latest_version, d.source_type, d.storage_file_id
         FROM kb_documents d
         LEFT JOIN kb_document_replay_inputs r
           ON r.tenant_id = d.tenant_id AND r.document_id = d.id AND r.target_version = d.latest_version
        WHERE d.deleted_at IS NULL
          AND d.status IN ('QUEUED', 'FAILED')
          AND d.source_type IN ('PLAIN_TEXT', 'QA_SET')
          AND r.id IS NULL
          ${tenantFilter ? 'AND d.tenant_id = $1' : ''}`,
      tenantFilter ? [tenantFilter] : [],
    );
    for (const row of missing.rows) {
      await client.query(
        `UPDATE kb_documents
            SET status = 'FAILED',
                error_code = 'KB_DOCUMENT_SOURCE_MISSING',
                error_message = '找不到该版本提交时的原文，请重新提交',
                updated_at = NOW()
          WHERE id = $1 AND tenant_id = $2`,
        [row.id, row.tenant_id],
      );
    }
    await client.query('COMMIT');
    process.stdout.write(`回填完成：写入或更新 ${filled} 条重放输入，缺原文文档 ${missing.rowCount} 条已标失败\n`);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
    await queue.close();
    await pool.end();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}

export { main as backfillKbReplayInputs };
