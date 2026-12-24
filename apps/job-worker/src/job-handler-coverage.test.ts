import { describe, expect, it } from 'vitest';
import { JOB_QUEUE_VALUES, REQUIRED_QUEUE_JOB_HANDLERS } from '@lingshu/shared';
import { assertRequiredJobHandlers } from './job-handler-coverage.js';

function completeWorkers() {
  return JOB_QUEUE_VALUES.map((queueName) => ({
    queueName,
    handlers: new Map(REQUIRED_QUEUE_JOB_HANDLERS[queueName].map((jobName) => [jobName, async () => ({ ok: true })])),
  }));
}

describe('job-handler-coverage', () => {
  it('全部 SSOT 队列任务名齐备时通过', () => {
    expect(() => assertRequiredJobHandlers(completeWorkers())).not.toThrow();
  });

  it('缺少任一已调度任务处理器时启动失败', () => {
    const workers = completeWorkers().map((worker) => {
      if (worker.queueName !== 'system_maintenance') return worker;
      const handlers = new Map(worker.handlers);
      handlers.delete('wecom.action_job_sweep');
      handlers.delete('geo.syndicate-schedule-sweep');
      return { ...worker, handlers };
    });
    expect(() => assertRequiredJobHandlers(workers)).toThrow(
      /wecom\.action_job_sweep.*geo\.syndicate-schedule-sweep|geo\.syndicate-schedule-sweep.*wecom\.action_job_sweep/,
    );
  });
});
