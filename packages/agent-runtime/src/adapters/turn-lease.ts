import { agentTurnRepository, withTenantTransaction, type LingShuDb } from '@lingshu/db';
import { AppError, LeaseError, type TenantId, type AgentTurnId } from '@lingshu/shared';
import type { LeaseGuard } from '@lingshu/redis';
import type { DurableCommitPort } from '../core/durable-types.js';

/** 事务内只做同步资格检查，禁止等待 Redis 或 PG 心跳恢复。 */
export function requireLeaseActive(guard: LeaseGuard): void {
  if (guard.checkLocal() !== 'active') throw new LeaseError('LEASE_LOST');
}

/** 远程副作用要求两份资格同时成立，流片只访问本地状态。 */
export function turnLease(db: LingShuDb, tenantId: TenantId, turnId: AgentTurnId,
  fencingToken: number, workerId: string, slot: LeaseGuard, signal: AbortSignal): LeaseGuard {
  const checkLocal = () => {
    if (signal.reason === 'LOCK_LOST') throw new LeaseError('LEASE_LOST');
    return slot.checkLocal();
  };
  return {
    signal, checkLocal,
    async checkpoint(mode) {
      do {
        checkLocal();
        await slot.checkpoint(mode);
        if (mode === 'remote') {
          const valid = await withTenantTransaction(db, tenantId, (tx) =>
            agentTurnRepository.assertFencingToken(tx, tenantId, { turnId, fencingToken, workerId }),
          );
          if (!valid) throw new LeaseError('LEASE_LOST');
        }
      } while (checkLocal() !== 'active');
    },
  };
}

export function guardDurableStore(store: DurableCommitPort, guard: LeaseGuard): DurableCommitPort {
  return {
    ...store,
    commitMilestone(ctx, input) {
      return store.commitMilestone(ctx, { ...input, guard });
    },
  };
}

class PendingHeartbeat extends Error {}

// 必须先回滚释放共享行锁，续期才能完成。只重跑本地事务，不重复上传或发布。
export async function commitAfterHeartbeat<T>(guard: LeaseGuard | undefined, write: () => Promise<T>) {
  for (;;) {
    await guard?.checkpoint('remote');
    try {
      return await write();
    } catch (error) {
      if (!(error instanceof PendingHeartbeat)) throw error;
      await guard?.checkpoint('local');
      if (guard?.checkLocal() !== 'active') throw AppError.conflict('租约待确认');
    }
  }
}

export function requireDurableGuardActive(guard: LeaseGuard | undefined): void {
  if (!guard) return;
  // 待确认只拒绝本次写入，保留转存对象供同一代次重试；永久失权由 checkLocal 抛错。
  if (guard.checkLocal() !== 'active') throw new PendingHeartbeat();
}
