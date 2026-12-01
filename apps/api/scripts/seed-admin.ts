import { authRepository, createDbPool } from '@lingshu/db';
import { createLogger } from '@lingshu/shared';
import { hashPassword, isStrongPassword } from '../src/modules/auth/password.js';
import { maskMobile } from '../src/modules/auth/sms.port.js';

const logger = createLogger('seed-admin');

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  const mobile = process.env.ADMIN_SEED_MOBILE?.trim();
  const password = process.env.ADMIN_SEED_PASSWORD;
  const displayName = process.env.ADMIN_SEED_NAME?.trim() || '平台管理员';

  if (!databaseUrl) {
    throw new Error('缺少环境变量 DATABASE_URL，无法初始化平台管理员');
  }
  if (!mobile || !/^1\d{10}$/.test(mobile)) {
    throw new Error('缺少或无效的环境变量 ADMIN_SEED_MOBILE（需为 11 位手机号）');
  }
  if (!password || !isStrongPassword(password)) {
    throw new Error('缺少或不符合强度要求的 ADMIN_SEED_PASSWORD（8~32 位，需同时包含字母和数字）');
  }

  const handle = createDbPool({ connectionString: databaseUrl, applicationName: 'lingshu-seed-admin', logger });
  try {
    const passwordHash = await hashPassword(password);
    const admin = await authRepository.upsertPlatformAdmin(handle.db, {
      mobile,
      displayName,
      passwordHash,
    });
    logger.info(
      { userId: admin.id, mobile: maskMobile(admin.mobile), displayName: admin.displayName },
      '平台管理员初始化/更新成功',
    );
  } finally {
    await handle.close();
  }
}

main().catch((err) => {
  logger.error({ err }, '平台管理员初始化失败');
  process.exit(1);
});
