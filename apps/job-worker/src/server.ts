import { loadJobWorkerEnv } from './config/env.js';
import { startHealthServer } from './health-server.js';
import { buildJobWorkerApp } from './worker-app.js';

async function main(): Promise<void> {
  const env = loadJobWorkerEnv();
  const app = await buildJobWorkerApp({ env });

  await app.start();
  const health = await startHealthServer({
    host: env.JOB_WORKER_HEALTH_HOST,
    port: env.JOB_WORKER_HEALTH_PORT,
    isReady: () => app.isReady(),
    logger: app.logger,
  });

  app.logger.info(
    {
      host: env.JOB_WORKER_HEALTH_HOST,
      port: health.port,
      schedulersEnabled: env.JOB_SCHEDULERS_ENABLED,
    },
    '灵枢 AI job-worker 独立进程已就绪',
  );

  let exiting = false;
  const shutdown = async (signal: NodeJS.Signals) => {
    if (exiting) return;
    exiting = true;
    app.logger.info({ signal, graceMs: env.JOB_SHUTDOWN_GRACE_MS }, '收到停机信号，开始优雅退出 job-worker');

    const forceExitTimer = setTimeout(() => {
      app.logger.error({ graceMs: env.JOB_SHUTDOWN_GRACE_MS }, 'job-worker 优雅停机超时，强制退出');
      process.exit(1);
    }, env.JOB_SHUTDOWN_GRACE_MS);
    forceExitTimer.unref();

    try {
      await health.close();
      await app.close();
      clearTimeout(forceExitTimer);
      app.logger.info('job-worker 已完成全部在途任务并优雅退出');
      process.exit(0);
    } catch (err) {
      app.logger.error({ err }, 'job-worker 优雅退出异常');
      process.exit(1);
    }
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  process.stderr.write(`job-worker 启动失败: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
  process.exit(1);
});
