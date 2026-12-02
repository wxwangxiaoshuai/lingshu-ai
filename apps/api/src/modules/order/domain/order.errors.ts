import { AppError } from '@lingshu/shared';

/**
 * 业务履约快照冲突异常：
 * 上层业务履约处理器在检测到订单下单时快照（bizSnapshot）与当前业务状态冲突时抛出，
 * 订单中心捕获后在 SAVEPOINT 回滚业务写操作，保全已收款事实并将订单置为 fulfillmentStatus = 'CONFLICT'。
 */
export class OrderSnapshotConflictError extends AppError {
  constructor(message = '业务快照已发生变更，无法自动履约', detail?: unknown) {
    super({
      code: 'ORDER_SNAPSHOT_CONFLICT',
      httpStatus: 409,
      message,
      detail,
    });
    this.name = 'OrderSnapshotConflictError';
  }
}
