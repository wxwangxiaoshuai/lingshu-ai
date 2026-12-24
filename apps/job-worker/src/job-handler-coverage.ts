import {
  JOB_QUEUE_VALUES,
  REQUIRED_QUEUE_JOB_HANDLERS,
  type JobQueueName,
} from '@lingshu/shared';

export interface QueueHandlerMap {
  readonly queueName: JobQueueName;
  readonly handlers: ReadonlyMap<string, unknown>;
}

/** 启动前核对 SSOT 任务名均已挂上处理器，避免调度已注册但消费时报「未注册任务处理器」 */
export function assertRequiredJobHandlers(workers: readonly QueueHandlerMap[]): void {
  const byQueue = new Map(workers.map((worker) => [worker.queueName, worker.handlers]));
  const missing: string[] = [];

  for (const queueName of JOB_QUEUE_VALUES) {
    const handlers = byQueue.get(queueName);
    if (!handlers) {
      missing.push(`${queueName}: <queue>`);
      continue;
    }
    for (const jobName of REQUIRED_QUEUE_JOB_HANDLERS[queueName]) {
      if (!handlers.has(jobName)) missing.push(`${queueName}: ${jobName}`);
    }
  }

  if (missing.length > 0) {
    throw new Error(`任务处理器未完整注册: ${missing.join(', ')}`);
  }
}
