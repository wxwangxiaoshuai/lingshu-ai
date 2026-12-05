import { createLogger } from '@lingshu/shared';
import { loadEnv } from './config/env.js';
import { buildApp } from './app.js';

const env = loadEnv();
const logger = createLogger('lingshu-api-boot', env.LOG_LEVEL);

async function start(): Promise<void> {
  const app = await buildApp({ env });

  // 按配置可选启用超时未支付订单定时关单扫描（默认 0 禁用，多实例靠系统级分布式锁互斥）
  let sweepTimer: ReturnType<typeof setInterval> | undefined;
  if (env.ORDER_TIMEOUT_SWEEP_INTERVAL_MS > 0) {
    sweepTimer = setInterval(() => {
      void app.orderCenter.timeoutSweepJob.sweepExpiredOrders().catch((err) => {
        logger.warn({ err }, '超时未支付订单定时扫描任务异常');
      });
    }, env.ORDER_TIMEOUT_SWEEP_INTERVAL_MS);
    sweepTimer.unref();
    logger.info(
      { intervalMs: env.ORDER_TIMEOUT_SWEEP_INTERVAL_MS },
      '已启动超时未支付订单定时自动关单扫描任务',
    );
  }

  // 按配置可选启用对象存储孤儿与已删文件定时清理任务（默认 0 禁用）
  let storageSweepTimer: ReturnType<typeof setInterval> | undefined;
  if (env.STORAGE_ORPHAN_SWEEP_INTERVAL_MS > 0 && app.fileCenter) {
    const orphanSweepJob = app.fileCenter.orphanSweepJob;
    storageSweepTimer = setInterval(() => {
      void orphanSweepJob.runOnce().catch((err) => {
        logger.warn({ err }, '对象存储孤儿与已删文件定时清理任务异常');
      });
    }, env.STORAGE_ORPHAN_SWEEP_INTERVAL_MS);
    storageSweepTimer.unref();
    logger.info(
      { intervalMs: env.STORAGE_ORPHAN_SWEEP_INTERVAL_MS },
      '已启动对象存储孤儿与已删文件定时清理任务',
    );
  }

  // 按配置可选启用订阅生命周期三大守护任务轮询（默认 0 禁用，多实例靠系统级分布式锁互斥）
  let subscriptionSweepTimer: ReturnType<typeof setInterval> | undefined;
  if (env.SUBSCRIPTION_LIFECYCLE_SWEEP_INTERVAL_MS > 0 && app.subscriptionCenter) {
    const jobs = app.subscriptionCenter.lifecycleJobs;
    subscriptionSweepTimer = setInterval(() => {
      void Promise.all([
        jobs.runMonthlyGrantJob(),
        jobs.runDowngradeSwitchJob(),
        jobs.runLifecycleExpiryJob(),
      ]).catch((err) => {
        logger.warn({ err }, '订阅生命周期守护任务定时执行异常');
      });
    }, env.SUBSCRIPTION_LIFECYCLE_SWEEP_INTERVAL_MS);
    subscriptionSweepTimer.unref();
    logger.info(
      { intervalMs: env.SUBSCRIPTION_LIFECYCLE_SWEEP_INTERVAL_MS },
      '已启动订阅生命周期定时守护任务',
    );
  }

  // 优雅停机（Graceful Shutdown）：停接新流量，等待在途请求与计费 Commit 完成后安全退出
  const shutdown = async (signal: string) => {
    logger.info({ signal }, '收到停机信号，开始执行优雅停机');
    if (sweepTimer) clearInterval(sweepTimer);
    if (storageSweepTimer) clearInterval(storageSweepTimer);
    if (subscriptionSweepTimer) clearInterval(subscriptionSweepTimer);
    const forceTimer = setTimeout(() => {
      logger.error('优雅停机超过 15 秒宽限期，强制退出');
      process.exit(1);
    }, 15_000);
    forceTimer.unref();

    try {
      await app.close();
      logger.info('优雅停机完成');
      process.exit(0);
    } catch (err) {
      logger.error({ err }, '优雅停机过程中发生异常');
      process.exit(1);
    }
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  await app.listen({ host: env.API_HOST, port: env.API_PORT });
  logger.info({ host: env.API_HOST, port: env.API_PORT }, '灵枢 AI API 服务启动成功');
}

start().catch((err) => {
  logger.error({ err }, 'API 服务启动失败');
  process.exit(1);
});
