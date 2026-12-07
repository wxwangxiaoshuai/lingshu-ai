import type { Logger } from '@lingshu/shared';
import type { ModelAsyncJobCompletionRegistry, ModelAsyncJobDoneEvent } from '../types.js';

/** 范式 B 异步作业终态内部领域回调注册表（按 bizType 路由，单回调异常不阻断主状态机） */
export function createModelAsyncJobCompletionRegistry(
  logger?: Logger,
): ModelAsyncJobCompletionRegistry {
  const handlers = new Map<string, Array<(event: ModelAsyncJobDoneEvent) => Promise<void>>>();

  return {
    register(bizType, handler) {
      const list = handlers.get(bizType) ?? [];
      list.push(handler);
      handlers.set(bizType, list);
    },

    async dispatch(event) {
      if (!event.bizType) return;
      const list = handlers.get(event.bizType);
      if (!list || list.length === 0) return;
      for (const handler of list) {
        try {
          await handler(event);
        } catch (err) {
          logger?.warn(
            { err, jobId: event.jobId, bizType: event.bizType, tenantId: event.tenantId },
            '异步模型作业终态业务回调执行失败',
          );
        }
      }
    },
  };
}
