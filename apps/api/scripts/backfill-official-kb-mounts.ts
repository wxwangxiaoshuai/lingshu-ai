import { createDbPool } from '@lingshu/db';
import { createOfficialKbMountService } from '@lingshu/kb';
import { createLogger } from '@lingshu/shared';

const logger = createLogger('backfill-official-kb-mounts');

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('缺少环境变量 DATABASE_URL，无法执行存量租户官方知识库批量补齐');
  }

  const dbHandle = createDbPool({
    connectionString: databaseUrl,
    applicationName: 'lingshu-backfill-official-kb',
    logger,
  });
  try {
    const mountService = createOfficialKbMountService({ db: dbHandle.db, logger });
    const result = await mountService.backfillAllTenantsOfficialKbMounts({ batchSize: 100 });
    logger.info({ result }, '存量租户官方知识库批量补齐执行完成');
  } finally {
    await dbHandle.close();
  }
}

main().catch((err) => {
  logger.error({ err }, '存量租户官方知识库批量补齐失败');
  process.exit(1);
});
