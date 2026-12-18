import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { IdFactory, type FileId, type TenantId } from '@lingshu/shared';
import { createDbPool, withTenantTransaction } from '../client.js';
import { fileParseCacheRepository } from './file-parse-cache.repo.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

const TEST_DB_URL = process.env['TEST_DATABASE_URL'];
const describePg = describe;

describePg('fileParseCacheRepository PG 集成测试（租户隔离与幂等 upsert）', () => {
  const tenantA = IdFactory.tenant();
  const tenantB = IdFactory.tenant();
  const fileId = IdFactory.file();
  let poolHandle: ReturnType<typeof createDbPool>;

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true });
    poolHandle = createDbPool({ connectionString: TEST_DB_URL! });
    await assertTestPing(await poolHandle.ping(), 'PostgreSQL');
  });
  beforeEach(ensureSuiteReady);

  afterAll(async () => {
    await withTenantTransaction(poolHandle.db, tenantA, (tx) =>
      fileParseCacheRepository.deleteByFileId(tx, tenantA, fileId),
    );
    await withTenantTransaction(poolHandle.db, tenantB, (tx) =>
      fileParseCacheRepository.deleteByFileId(tx, tenantB, fileId),
    );
    await poolHandle.pool.end();
  });

  it('同租户写入与幂等 upsert 更新生效，跨租户完全隔离', async () => {
    await withTenantTransaction(poolHandle.db, tenantA, (tx) =>
      fileParseCacheRepository.upsertCache(tx, tenantA, {
        fileId,
        modality: 'audio',
        bridgeStrategyVersion: 'ver_001',
        parseSource: 'bridge_asr',
        parsedText: '第一版语音转写内容',
        charCount: 9,
        durationMs: 12_500,
        summaryPreview: '第一版语音转写内容',
      }),
    );

    const hitA = await withTenantTransaction(poolHandle.db, tenantA, (tx) =>
      fileParseCacheRepository.findByFileAndVersion(tx, tenantA, fileId, 'ver_001'),
    );
    expect(hitA?.parsedText).toBe('第一版语音转写内容');
    expect(hitA?.durationMs).toBe(12_500);

    // 跨租户不可见
    const hitB = await withTenantTransaction(poolHandle.db, tenantB, (tx) =>
      fileParseCacheRepository.findByFileAndVersion(tx, tenantB, fileId, 'ver_001'),
    );
    expect(hitB).toBeNull();

    // 幂等 upsert 覆盖同版本
    await withTenantTransaction(poolHandle.db, tenantA, (tx) =>
      fileParseCacheRepository.upsertCache(tx, tenantA, {
        fileId,
        modality: 'audio',
        bridgeStrategyVersion: 'ver_001',
        parseSource: 'bridge_asr',
        parsedText: '更新后的语音转写内容',
        charCount: 10,
        durationMs: 13_000,
        summaryPreview: '更新后的语音转写内容',
      }),
    );

    const updatedA = await withTenantTransaction(poolHandle.db, tenantA, (tx) =>
      fileParseCacheRepository.findLatestByFile(tx, tenantA, fileId as FileId),
    );
    expect(updatedA?.parsedText).toBe('更新后的语音转写内容');
    expect(updatedA?.charCount).toBe(10);
    expect(tenantA as TenantId).not.toBe(tenantB);
  });
});
