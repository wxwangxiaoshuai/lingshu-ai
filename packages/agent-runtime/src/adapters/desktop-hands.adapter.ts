import { AppError, type ErrorCode } from '@lingshu/shared';
import type { DesktopHandsGatewayPort, HandsDispatchPort } from '../ports/hands-dispatch.port.js';

/**
 * 桌面端 WSS Brain-Hands 最薄协议适配器（962 交付协议层，不提前建设在线路由表或重发队列）
 */
export function createDesktopHandsAdapter(gateway: DesktopHandsGatewayPort): HandsDispatchPort {
  return {
    channel: 'DESKTOP_WSS',

    async dispatchExecution(ctx, req) {
      const ack = await gateway.sendDispatch(ctx, {
        executionId: req.executionId,
        turnId: req.turnId,
        toolName: req.toolName,
        args: req.args,
        timeoutMs: req.timeoutMs,
        idempotencyKey: `desktop_exec:${req.executionId}`,
      });
      if (!ack.accepted) {
        throw AppError.of({
          code: (ack.errorCode as ErrorCode | undefined) ?? 'DESKTOP_REJECTED',
          httpStatus: 503,
          message: ack.errorMessage ?? '桌面执行端暂不可用或拒绝受理该指令',
          retryable: true,
        });
      }
      return {
        status: 'ACCEPTED',
        externalJobId: ack.externalJobId,
        evidenceRefs: ack.externalJobId ? { desktopJobId: ack.externalJobId } : undefined,
      };
    },

    async queryExecution(ctx, executionId) {
      return gateway.sendQuery(ctx, { executionId });
    },

    async cancelExecution(ctx, executionId, reason) {
      return gateway.sendCancel(ctx, { executionId, ...(reason ? { reason } : {}) });
    },
  };
}
