import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { decodeSessionArchiveZstd } from '@lingshu/agent-runtime';
import {
  createFileQueryPort,
  createFileScenePolicyRegistry,
  createFileService,
  createPgFileStore,
  registerAgentFileScenePolicies,
} from '@lingshu/core-domains/file';
import {
  createMockTencentCosAdapter,
  createStorageProviderRegistry,
  type StorageProviderPort,
} from '@lingshu/core-domains/infra/storage';
import {
  agentEventRepository,
  agentSessionRepository,
  agentThreadRepository,
  createDbPool,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import {
  createLogger,
  IdFactory,
  type AgentThreadId,
  type FileId,
  type SessionId,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { createAgentColdArchiveJob } from './agent-cold-archive.handler.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

const testDbUrl = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const logger = createLogger('test-agent-cold-archive-pg', 'silent');

describe('AC-09: agent-cold-archive real PG + COS fault isolation integration', () => {
  let dbHandle: DbPoolHandle;
  const tenantId: TenantId = IdFactory.tenant();
  const userId: UserId = IdFactory.user();

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true });
    dbHandle = createDbPool({ connectionString: testDbUrl!, logger });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
  });
  beforeEach(ensureSuiteReady);

  afterAll(async () => {
    const client = await dbHandle.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.is_platform_admin', 'true', true)");
      await client.query('DELETE FROM agent_events WHERE tenant_id = $1', [tenantId]);
      await client.query('DELETE FROM agent_turns WHERE tenant_id = $1', [tenantId]);
      await client.query('DELETE FROM agent_threads WHERE tenant_id = $1', [tenantId]);
      await client.query('DELETE FROM agent_sessions WHERE tenant_id = $1', [tenantId]);
      await client.query('DELETE FROM storage_files WHERE tenant_id = $1', [tenantId]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    await dbHandle.close();
  });

  it('isolates COS outage with warning only, then uploads .jsonl.zst & advances cold_archived_seq on recovery', async () => {
    let failCos = true;
    const mockCos = createMockTencentCosAdapter();
    const wrappedAdapter: StorageProviderPort = {
      ...mockCos.adapter,
      async putObjectStream(req) {
        if (failCos) throw new Error('INJECTED_COS_COLD_ARCHIVE_OUTAGE');
        return mockCos.adapter.putObjectStream(req);
      },
    };
    const storageRegistry = createStorageProviderRegistry('TENCENT_COS');
    storageRegistry.register(wrappedAdapter);
    const policyRegistry = createFileScenePolicyRegistry();
    registerAgentFileScenePolicies(policyRegistry);
    const fileStore = createPgFileStore(dbHandle.db);
    const fileService = createFileService({ fileStore, policyRegistry, storageRegistry, logger });
    const fileQueryPort = createFileQueryPort({ fileStore, storageRegistry });

    const sessionId: SessionId = IdFactory.session();
    const spillFileId = IdFactory.file();

    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await agentSessionRepository.create(tx, tenantId, {
        id: sessionId,
        createdBy: userId,
        title: 'AC-09 冷归档故障隔离测试',
      });
      const thread = await agentThreadRepository.lockOrCreatePrimaryForUpdate(tx, tenantId, {
        sessionId,
        agentCode: 'orchestrator',
      });
      await agentEventRepository.appendEventsAtomic(tx, tenantId, {
        sessionId,
        threadId: thread.id as AgentThreadId,
        events: [
          { eventType: 'user/message', payloadJson: { text: '你好，帮我复盘本月数据' } },
          {
            eventType: 'assistant/message',
            payloadJson: {
              __spilled: true,
              fileId: spillFileId,
              byteLength: 81_920,
              preview: '超长回复摘要...',
            },
          },
        ],
      });
    });

    // 将会话 last_active_at 置为 1 小时前，满足静默 >= 30 分钟冷归档条件（需注入 RLS 上下文）
    const uClient = await dbHandle.pool.connect();
    try {
      await uClient.query('BEGIN');
      await uClient.query("SELECT set_config('app.is_platform_admin', 'true', true)");
      await uClient.query(
        `UPDATE agent_sessions SET last_active_at = NOW() - INTERVAL '60 minutes' WHERE tenant_id = $1 AND id = $2`,
        [tenantId, sessionId],
      );
      await uClient.query('COMMIT');
    } finally {
      uClient.release();
    }

    const coldArchiveJob = createAgentColdArchiveJob({
      db: dbHandle.db,
      fileService,
      fileQueryPort,
      logger,
    });

    // 阶段 1：COS 不可用 -> 不抛错、仅告警计数 failed >= 1、cold_archived_seq 保持 0、在线热事件完好
    const failRes = await coldArchiveJob.runOnce({ batchSize: 50 });
    expect(failRes.failed).toBeGreaterThanOrEqual(1);
    const sessionAfterFail = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentSessionRepository.findById(tx, tenantId, sessionId),
    );
    expect(sessionAfterFail?.coldArchivedSeq).toBe(0);
    expect(sessionAfterFail?.coldArchiveFileId).toBeNull();
    expect(sessionAfterFail?.lastEventSeq).toBe(2);

    // 阶段 2：COS 恢复 -> 成功上传 .jsonl.zst、推进 cold_archived_seq 至 2 且原样保留 Spill 指针
    failCos = false;
    const okRes = await coldArchiveJob.runOnce({ batchSize: 50 });
    expect(okRes.archived).toBeGreaterThanOrEqual(1);
    expect(okRes.failed).toBe(0);

    const sessionAfterOk = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentSessionRepository.findById(tx, tenantId, sessionId),
    );
    expect(sessionAfterOk?.coldArchivedSeq).toBe(2);
    expect(sessionAfterOk?.coldArchiveFileId).toBeTruthy();

    const archiveObj = await fileQueryPort.getObjectBuffer(
      tenantId,
      sessionAfterOk!.coldArchiveFileId as FileId,
    );
    const decoded = await decodeSessionArchiveZstd(archiveObj.buffer);
    expect(decoded.header.id).toBe(sessionId);
    expect(decoded.events).toHaveLength(2);
    expect(decoded.events[0]?.type).toBe('user/message');
    expect(decoded.events[1]?.data['__spilled']).toBe(true);
    expect(decoded.events[1]?.data['fileId']).toBe(spillFileId);
  });
});
