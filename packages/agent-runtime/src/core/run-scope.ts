import type {
  AgentRunId,
  ResolvedHarnessRunPolicy,
  SessionId,
  TenantContext,
} from '@lingshu/shared';
import type { RunScope } from './types.js';

export interface CreateRunScopeInput {
  readonly tenantContext: TenantContext;
  readonly sessionId: SessionId;
  readonly runId: AgentRunId;
  readonly policy: ResolvedHarnessRunPolicy;
  readonly parentSignal?: AbortSignal;
}

/**
 * 零外部依赖的不可变 RunScope：
 * 为每次 Run 派生完全隔离的多租户执行作用域与 AbortController，
 * 精准区分 USER_ABORTED / LOCK_LOST / RUN_TIMEOUT，Run 结束立即 dispose 回收监听。
 */
export function createRunScope(input: CreateRunScopeInput): RunScope {
  const abortController = new AbortController();
  let lockLost = false;
  let userAborted = false;
  let adminKilled = false;

  const abortWithReason: RunScope['abortWithReason'] = (reason) => {
    if (reason === 'LOCK_LOST') lockLost = true;
    if (reason === 'USER_ABORTED') userAborted = true;
    if (reason === 'ADMIN_KILLED') adminKilled = true;
    if (!abortController.signal.aborted) {
      abortController.abort(reason);
    }
  };

  const onParentAbort = () => {
    const rawReason = input.parentSignal?.reason;
    if (rawReason === 'ADMIN_KILLED') {
      abortWithReason('ADMIN_KILLED');
    } else if (rawReason === 'USER_ABORTED') {
      abortWithReason('USER_ABORTED');
    } else if (rawReason === 'LOCK_LOST') {
      abortWithReason('LOCK_LOST');
    } else {
      abortWithReason('PARENT_ABORTED');
    }
  };

  if (input.parentSignal) {
    if (input.parentSignal.aborted) {
      onParentAbort();
    } else {
      input.parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
  }

  return Object.freeze({
    runId: input.runId,
    sessionId: input.sessionId,
    tenantContext: Object.freeze({ ...input.tenantContext }),
    policy: Object.freeze({ ...input.policy }),
    abortController,
    signal: abortController.signal,
    isLockLost: () => lockLost || abortController.signal.reason === 'LOCK_LOST',
    isUserAborted: () => userAborted || abortController.signal.reason === 'USER_ABORTED',
    isAdminKilled: () => adminKilled || abortController.signal.reason === 'ADMIN_KILLED',
    abortWithReason,
    dispose() {
      if (input.parentSignal) {
        input.parentSignal.removeEventListener('abort', onParentAbort);
      }
    },
  });
}
